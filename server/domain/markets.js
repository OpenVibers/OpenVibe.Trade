'use strict';
/**
 * Markets (12-04; migration 0012): priced instruments, their latest quote and their history.
 *
 *   tick()                  read the sources (CoinGecko's top coins; gold and silver by their tokens) and record
 *   record(instr, q, src)   one quote: the latest row and a point in its five-minute bucket
 *   compact()               thin the history: five-minute points for a day, hourly for a month, daily after
 *   list({ kind, limit })   the quotes of a kind, by rank (crypto) or name
 *   quote(id), history(id, range), stats()
 *
 * Each instrument is created the first time a source prices it (by svc:trade-markets), as an editor would. Gold and
 * silver are priced by tokens backed one to one by a troy ounce, and say so.
 */
const METALS = Object.freeze([
    { symbol: 'XAU-USD', name: 'Gold, one troy ounce', via: 'pax-gold', via_name: 'PAX Gold (PAXG)', note: 'priced by PAX Gold, a token backed one to one by a troy ounce of London Good Delivery gold' },
    { symbol: 'XAG-USD', name: 'Silver, one troy ounce', via: 'kinesis-silver', via_name: 'Kinesis Silver (KAG)', note: 'priced by Kinesis Silver, a token backed one to one by a troy ounce of silver' },
]);
const BY = 'svc:trade-markets';
const MIN5 = 5 * 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const RANGES = { '1d': DAY, '7d': 7 * DAY, '30d': 30 * DAY, '1y': 365 * DAY, 'all': 50 * 365 * DAY };
const n = (v) => (v == null ? null : Number(v));
/** Epoch ms as an ISO moment, or null when it is no moment a Date can name (past the last, or not a number). */
const isoOf = (v) => {
    if (v == null) return null;
    const d = new Date(Number(v));
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

function createMarkets({ store, ctx, coingecko = null, config = {}, log = console }) {
    const { db } = store;
    // Only sources whose terms allow this use (ctx.rights); a price point carries its source as well.
    const MAY = (column) => `split_part(${column}, ':', 1) = ANY(?::text[])`;
    const ids = (use) => ctx.rights.allowed(use);
    const top = Math.min(250, Math.max(10, Number(config.top) || 100));
    const q = {
        quote: db.prepare(`INSERT INTO trade_quotes (instrument_id, source, price, currency, change_24h_pct, change_7d_pct, market_cap, volume_24h, high_24h, low_24h, rank, extra, as_of, retrieved_at)
            VALUES (@id, @source, @price, 'USD', @c24, @c7, @cap, @vol, @hi, @lo, @rank, @extra, @asof, @at)
            ON CONFLICT (instrument_id) DO UPDATE SET source = @source, price = @price, change_24h_pct = @c24, change_7d_pct = @c7, market_cap = @cap, volume_24h = @vol,
                high_24h = @hi, low_24h = @lo, rank = @rank, extra = @extra, as_of = @asof, retrieved_at = @at`),
        point: db.prepare(`INSERT INTO trade_price_points (instrument_id, at, price, source) VALUES (?, ?, ?, ?) ON CONFLICT (instrument_id, at) DO UPDATE SET price = EXCLUDED.price`),
        quoteOf: db.prepare('SELECT q.*, i.symbol, i.name, i.kind FROM trade_quotes q JOIN trade_instruments i ON i.id = q.instrument_id WHERE q.instrument_id = ?'),
        quoteFor: db.prepare(`SELECT q.*, i.symbol, i.name, i.kind FROM trade_quotes q JOIN trade_instruments i ON i.id = q.instrument_id WHERE q.instrument_id = ? AND ${MAY('q.source')}`),
        unrank: db.prepare(`UPDATE trade_quotes SET rank = NULL WHERE rank IS NOT NULL AND source = 'coingecko' AND retrieved_at < ?`),
    };

    async function ensure({ symbol, name, kind, extra = {} }) {
        const have = await ctx.instruments.bySymbol(symbol);
        if (have) {
            // A symbol another coin already holds (two coins share a ticker): the first keeps it.
            const qd = await q.quoteOf.get(have.id);
            if (qd && extra.coingecko_id && qd.extra && qd.extra.coingecko_id && qd.extra.coingecko_id !== extra.coingecko_id) return null;
            return have;
        }
        try { return await ctx.instruments.create({ symbol, name, kind, currency: 'USD' }, BY); } catch (err) { log.warn(`[Trade] markets: ${symbol} not added: ${err.message}`); return null; }
    }

    async function record(instrument, x, source) {
        const at = store.now();
        await q.quote.run({ id: instrument.id, source, price: x.price, c24: x.change_24h_pct ?? null, c7: x.change_7d_pct ?? null, cap: x.market_cap ?? null, vol: x.volume_24h ?? null,
            hi: x.high_24h ?? null, lo: x.low_24h ?? null, rank: x.rank ?? null, extra: JSON.stringify(x.extra || {}), asof: x.as_of || at, at });
        await q.point.run(instrument.id, Math.floor((x.as_of || at) / MIN5) * MIN5, x.price, source);
    }

    /** One read of every source. → { priced, added, failed } */
    async function tick() {
        const out = { priced: 0, failed: 0 };
        if (!coingecko) return out;
        const started = store.now();
        try {
            for (const c of await coingecko.markets(top)) {
                const inst = await ensure({ symbol: `${c.symbol.replace(/[^A-Z0-9]/g, '').slice(0, 10)}-USD`, name: c.name, kind: 'crypto', extra: { coingecko_id: c.id } });
                if (!inst) continue;
                await record(inst, { ...c, extra: { coingecko_id: c.id, ath: c.ath, ath_date: c.ath_date, circulating_supply: c.circulating_supply, max_supply: c.max_supply } }, 'coingecko');
                out.priced++;
            }
            await q.unrank.run(started);   // a coin that left the top list keeps its last quote, without a rank
        } catch (err) { out.failed++; log.warn('[Trade] markets (crypto):', err.message); }
        try {
            const got = await coingecko.prices(METALS.map((m) => m.via));
            for (const m of METALS) {
                const p = got[m.via];
                if (!p) continue;
                const inst = await ensure({ symbol: m.symbol, name: m.name, kind: 'commodity' });
                if (!inst) continue;
                await record(inst, { ...p, extra: { via: m.via, via_name: m.via_name, note: m.note } }, `coingecko:${m.via}`);
                out.priced++;
            }
        } catch (err) { out.failed++; log.warn('[Trade] markets (metals):', err.message); }
        return out;
    }

    /** Every copy of a source whose terms do not let us keep one, a batch at a time so that nobody waits for it. → rows deleted */
    async function forget(source, batch = 20_000) {
        let n = 0, got;
        do {
            got = (await db.prepare(`DELETE FROM trade_price_points WHERE ctid = ANY(ARRAY(SELECT ctid FROM trade_price_points WHERE split_part(source, ':', 1) = ? LIMIT ${batch}))`).run(source)).changes || 0;
            n += got;
        } while (got === batch);
        n += (await db.prepare(`DELETE FROM trade_quotes WHERE split_part(source, ':', 1) = ?`).run(source)).changes || 0;
        n += (await db.prepare(`DELETE FROM trade_stock_days WHERE split_part(source, ':', 1) = ?`).run(source)).changes || 0;
        if (n) log.warn(`[Trade] deleted ${n} rows from ${source}. ${ctx.rights.why(source, 'store')}`);
        return n;
    }

    /** Five-minute points for a day, then the hour's first point for a month, then the day's first; nothing longer than its source's terms allow. */
    async function compact() {
        const now = store.now();
        let expired = 0;
        for (const { source } of await db.prepare(`SELECT DISTINCT split_part(source, ':', 1) AS source FROM trade_price_points UNION SELECT DISTINCT split_part(source, ':', 1) FROM trade_quotes`).all()) {
            const known = ctx.rights.sourceOf(source);
            if (known && known.uses.store === false && !ctx.rights.may(source, 'store')) { expired += await forget(source); continue; }   // a source nobody has read is hidden, not deleted
            const keep = ctx.rights.keepMs(source);
            if (keep > 0 && keep < Infinity) expired += (await db.prepare(`DELETE FROM trade_price_points WHERE split_part(source, ':', 1) = ? AND at < ?`).run(source, now - keep)).changes || 0;
        }
        const hourly = await db.prepare(`DELETE FROM trade_price_points WHERE at < ? AND at >= ? AND at % ${HOUR} <> 0
            AND EXISTS (SELECT 1 FROM trade_price_points p2 WHERE p2.instrument_id = trade_price_points.instrument_id AND p2.at = trade_price_points.at - (trade_price_points.at % ${HOUR}))`).run(now - DAY, now - 30 * DAY);
        const daily = await db.prepare(`DELETE FROM trade_price_points WHERE at < ? AND at % ${DAY} <> 0
            AND EXISTS (SELECT 1 FROM trade_price_points p2 WHERE p2.instrument_id = trade_price_points.instrument_id AND p2.at = trade_price_points.at - (trade_price_points.at % ${DAY}))`).run(now - 30 * DAY);
        return { hourly: hourly.changes || 0, daily: daily.changes || 0, expired };
    }

    const view = (r) => ({
        symbol: r.symbol, name: r.name, kind: r.kind, price: n(r.price), currency: r.currency, change_24h_pct: n(r.change_24h_pct), change_7d_pct: n(r.change_7d_pct),
        market_cap: n(r.market_cap), volume_24h: n(r.volume_24h), high_24h: n(r.high_24h), low_24h: n(r.low_24h), rank: r.rank, source: r.source, extra: r.extra || {},
        as_of: isoOf(r.as_of), retrieved_at: isoOf(r.retrieved_at),
    });
    /** The quotes of a kind: coins by rank, stocks by the dollars traded on their last day (sort: gainers, losers by the day's change). */
    async function list({ kind = 'crypto', limit = 100, sort = '', use = 'show', withInstrumentId = false } = {}) {
        const order = sort === 'gainers' ? 'q.change_24h_pct DESC NULLS LAST' : sort === 'losers' ? 'q.change_24h_pct ASC NULLS LAST'
            : kind === 'equity' ? 'q.volume_24h DESC NULLS LAST' : 'q.rank NULLS LAST, q.market_cap DESC NULLS LAST';
        // Movers among stocks are the ones with real trading (a million dollars that day), so a thin stock's jump is not news.
        const floor = kind === 'equity' && sort ? 'AND q.volume_24h >= 1000000 AND q.change_24h_pct IS NOT NULL' : '';
        const rows = await db.prepare(`SELECT q.*, i.symbol, i.name, i.kind FROM trade_quotes q JOIN trade_instruments i ON i.id = q.instrument_id
            WHERE i.kind = ? AND i.status = 'active' AND ${MAY('q.source')} ${floor} ORDER BY ${order}, i.name LIMIT ?`).all(kind, ids(use), Math.min(250, limit));
        // Only the HTML listing asks for the identity already carried by the quote row. Keep the JSON shape unchanged.
        return rows.map((r) => withInstrumentId ? { ...view(r), instrument_id: r.instrument_id } : view(r));
    }
    async function quote(instrumentId, { use = 'show' } = {}) { const r = await q.quoteFor.get(instrumentId, ids(use)); return r ? view(r) : null; }
    /** Why a kind (or one instrument) has prices we hold back for this use: one line per source, [] when nothing is held back. */
    async function withheld({ kind = null, instrumentId = null, use = 'pass_on' } = {}) {
        const rows = instrumentId ? await db.prepare('SELECT DISTINCT source FROM trade_quotes WHERE instrument_id = ?').all(instrumentId)
            : await db.prepare('SELECT DISTINCT q.source FROM trade_quotes q JOIN trade_instruments i ON i.id = q.instrument_id WHERE i.kind = ?').all(kind);
        return [...new Set(rows.map((r) => r.source.split(':')[0]))].map((id) => ctx.rights.why(id, use)).filter(Boolean);
    }
    async function history(instrumentId, range = '7d', { use = 'show' } = {}) {
        const span = RANGES[range] || RANGES['7d'];
        const rows = await db.prepare(`SELECT at, price FROM trade_price_points WHERE instrument_id = ? AND at >= ? AND ${MAY('source')} ORDER BY at`).all(instrumentId, store.now() - span, ids(use));
        return rows.map((r) => ({ at: Number(r.at), price: Number(r.price) }));
    }
    /** A company's market quote by its SEC CIK (stocks, once a stock source is set), from the last five days (a long weekend). */
    async function quoteByCik(cik) {
        const r = await db.prepare(`SELECT q.price, q.as_of, q.source FROM trade_quotes q JOIN trade_instruments i ON i.id = q.instrument_id WHERE i.cik = ? AND q.as_of > ? AND ${MAY('q.source')}`).get(cik, store.now() - 5 * DAY, ids('show'));
        if (!r) return null;
        const on = isoOf(r.as_of);
        return { price: Number(r.price), on: on ? on.slice(0, 10) : null, source: r.source };
    }
    async function stats() {
        const r = await db.prepare(`SELECT count(*) AS quotes, max(retrieved_at) AS newest FROM trade_quotes WHERE ${MAY('source')}`).get(ids('show'));
        return { quotes: Number(r.quotes), newest: r.newest ? isoOf(r.newest) : null };
    }

    return { tick, record, compact, list, quote, history, quoteByCik, withheld, stats, METALS, RANGES };
}

module.exports = { createMarkets, METALS, RANGES };
