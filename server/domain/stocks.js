'use strict';
/**
 * Stock prices (12-04; migration 0017; clients/stocks.js): every US stock Trade knows (its equity instruments, from SEC's
 * company list) priced at each trading day's close, from the stock price provider's one-call summary of the day.
 *
 *   tick({ perTick })   up to perTick trading days read: the newest finished day first (a day is there after midnight in
 *                       New York), then older days back to backfillDays, so charts and changes fill in
 *   stats()             days read, the newest, how many stocks priced
 *
 * Each day: a price point per stock at its close; the quote moves only forward (a backfilled day never replaces a newer
 * quote); after each day the 24-hour and 7-day changes are worked out again from the points (the trading day before,
 * the close seven days before). A weekend is never asked; a weekday with no prices is a closed market once it is two
 * days old (before that the provider may simply not have it yet: asked again an hour later). The provider's ticker
 * BRK.B is Trade's BRK-B (SEC writes classes with a dash).
 */
const HOUR = 3_600_000;
const DAY = 86_400_000;
const RETRY_MS = HOUR;
const MAX_TRIES = 24;
const nyDay = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
const minus = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) - n * DAY).toISOString().slice(0, 10);
const weekend = (day) => { const d = new Date(`${day}T12:00:00Z`).getUTCDay(); return d === 0 || d === 6; };
const tradeSymbol = (s) => String(s || '').toUpperCase().replace(/\./g, '-');

function createStocks({ store, stocks = null, log = console, backfillDays = 365 }) {
    const { db } = store;
    const q = {
        day: db.prepare(`INSERT INTO trade_stock_days (day, status, source, symbols, priced, tries, error, read_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)
            ON CONFLICT (day) DO UPDATE SET status = EXCLUDED.status, source = EXCLUDED.source, symbols = EXCLUDED.symbols, priced = EXCLUDED.priced,
                tries = trade_stock_days.tries + 1, error = EXCLUDED.error, read_at = EXCLUDED.read_at`),
        known: db.prepare(`SELECT id, symbol FROM trade_instruments WHERE kind = 'equity' AND status = 'active' AND symbol = ANY(?::text[])`),
        points: db.prepare(`INSERT INTO trade_price_points (instrument_id, at, price, source)
            SELECT * FROM unnest(?::text[], ?::bigint[], ?::numeric[], ?::text[]) ON CONFLICT (instrument_id, at) DO UPDATE SET price = EXCLUDED.price, source = EXCLUDED.source`),
        quotes: db.prepare(`INSERT INTO trade_quotes (instrument_id, source, price, currency, market_cap, volume_24h, high_24h, low_24h, extra, as_of, retrieved_at)
            SELECT u.id, ?, u.price, 'USD', NULL, u.dollars, u.high, u.low, jsonb_build_object('open', u.open, 'shares_volume', u.shares, 'trades', u.trades, 'day', ?::text), u.at, ?
              FROM unnest(?::text[], ?::numeric[], ?::numeric[], ?::numeric[], ?::numeric[], ?::numeric[], ?::numeric[], ?::numeric[], ?::bigint[])
                AS u(id, price, open, high, low, shares, dollars, trades, at)
            ON CONFLICT (instrument_id) DO UPDATE SET source = EXCLUDED.source, price = EXCLUDED.price, volume_24h = EXCLUDED.volume_24h, high_24h = EXCLUDED.high_24h,
                low_24h = EXCLUDED.low_24h, extra = EXCLUDED.extra, as_of = EXCLUDED.as_of, retrieved_at = EXCLUDED.retrieved_at
            WHERE trade_quotes.as_of <= EXCLUDED.as_of`),
        // The changes from the points: the close the trading day before, and the newest close at least seven days before.
        changes: db.prepare(`UPDATE trade_quotes q SET
                change_24h_pct = (SELECT round((q.price / p.price - 1) * 100, 4) FROM trade_price_points p
                    WHERE p.instrument_id = q.instrument_id AND p.at < q.as_of - 12 * ${HOUR} AND p.at >= q.as_of - 5 * ${DAY} AND p.price > 0 ORDER BY p.at DESC LIMIT 1),
                change_7d_pct = (SELECT round((q.price / p.price - 1) * 100, 4) FROM trade_price_points p
                    WHERE p.instrument_id = q.instrument_id AND p.at <= q.as_of - 7 * ${DAY} + 12 * ${HOUR} AND p.at >= q.as_of - 12 * ${DAY} AND p.price > 0 ORDER BY p.at DESC LIMIT 1)
            WHERE q.source = ? AND q.instrument_id = ANY(?::text[])`),
        settled: db.prepare(`SELECT day FROM trade_stock_days WHERE day >= ? AND (status IN ('read', 'closed') OR tries >= ${MAX_TRIES} OR read_at > ?)`),
    };

    /** The trading days to ask, the newest first: weekdays before today in New York, not read, closed or tried within the hour. */
    async function due(limit) {
        const today = nyDay(store.now());
        const oldest = minus(today, backfillDays);
        const done = new Set((await q.settled.all(oldest, store.now() - RETRY_MS)).map((r) => r.day));
        const out = [];
        for (let k = 1; k <= backfillDays && out.length < limit; k++) {
            const day = minus(today, k);
            if (!weekend(day) && !done.has(day)) out.push(day);
        }
        return out;
    }

    /** One day: its points, the quotes it is newest for, the changes again. */
    async function readDay(day) {
        const got = await stocks.day(day);
        const today = nyDay(store.now());
        if (!got.rows.length) {
            const status = day <= minus(today, 2) ? 'closed' : 'failed';
            await q.day.run(day, status, stocks.provider, 0, 0, status === 'failed' ? 'no prices yet' : null, store.now());
            return { closed: status === 'closed' ? 1 : 0, priced: 0 };
        }
        const bySymbol = new Map();
        for (const r of got.rows) bySymbol.set(tradeSymbol(r.symbol), r);
        const known = await q.known.all([...bySymbol.keys()]);
        const rows = known.map((i) => ({ id: i.id, r: bySymbol.get(i.symbol) }));
        const ids = rows.map((x) => x.id);
        await store.tx(async () => {
            if (rows.length) {
                await q.points.run(ids, rows.map((x) => x.r.at), rows.map((x) => x.r.close), rows.map(() => stocks.provider));
                await q.quotes.run(stocks.provider, day, store.now(), ids, rows.map((x) => x.r.close), rows.map((x) => x.r.open), rows.map((x) => x.r.high), rows.map((x) => x.r.low),
                    rows.map((x) => x.r.volume), rows.map((x) => (x.r.volume != null ? Math.round(x.r.volume * (x.r.vwap || x.r.close)) : null)), rows.map((x) => x.r.trades), rows.map((x) => x.r.at));
                await q.changes.run(stocks.provider, ids);
            }
            await q.day.run(day, 'read', stocks.provider, got.rows.length, rows.length, null, store.now());
        });
        return { read: 1, priced: rows.length };
    }

    async function tick({ perTick = 3 } = {}) {
        const out = { read: 0, closed: 0, priced: 0, failed: 0 };
        if (!stocks) return out;
        for (const day of await due(perTick)) {
            try {
                const r = await readDay(day);
                out.read += r.read || 0; out.closed += r.closed || 0; out.priced += r.priced;
            } catch (err) {
                out.failed++;
                log.warn(`[Trade] stock prices ${day}: ${err.message}`);
                await q.day.run(day, 'failed', stocks.provider, 0, 0, String(err.message).slice(0, 200), store.now());
                if (err.stop) break;
            }
        }
        return out;
    }

    async function stats() {
        const r = await db.prepare(`SELECT count(*) FILTER (WHERE status = 'read')::int AS days, max(day) FILTER (WHERE status = 'read') AS newest,
            (SELECT count(*) FROM trade_quotes WHERE source = ?)::int AS stocks FROM trade_stock_days`).get(stocks ? stocks.provider : 'massive');
        return { on: Boolean(stocks), source: stocks ? stocks.name : null, days: r.days, newest: r.newest, stocks: r.stocks };
    }

    return { tick, readDay, due, stats };
}

module.exports = { createStocks, nyDay, tradeSymbol };
