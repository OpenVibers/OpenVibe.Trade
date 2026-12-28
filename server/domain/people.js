'use strict';
/**
 * People (12-04; migration 0011): every insider SEC's ownership filings name, what they reported, what they hold, and
 * the signals read from it. The filings come from clients/edgar.js (the live feed every few minutes, the daily indexes
 * for the days before) and are parsed by domain/form4.js.
 *
 *   queue(entries)      filings to read (idempotent by accession)
 *   readDue(n)          read up to n queued filings: record each, or mark it skipped (no ownership document) or failed
 *   record(filing)      one parsed filing: people, roles, rows, holdings, signals (one transaction)
 *   person(cikOrSlug)   a person: roles, holdings with their value, rows, signals, their automatic portfolio
 *   search(q), movers({ days, side }), feed({ … }), issuer(cik), signals({ … })
 *
 * Values: shares × a price. Until Trade has a price feed, the price is the last one an insider reported to SEC for that
 * company's common stock, with its date, and it is labelled as such.
 */
const { newId } = require('./helpers');
const { parseSubmission, displayName, isEntity, tickerOf, CODES } = require('./form4');
const { newYorkDay, ZONE } = require('./sec-time');
const { ApiError } = require('../http/errors');
const { versionJoin, restored } = require('../http/as-of');

const COMMON = /\b(common|ordinary|class [a-c]\b|capital stock|shares?)\b/i;
const NOT_COMMON = /\b(option|warrant|right|unit|rsu|restricted stock unit|preferred|note|debenture|performance|phantom|swap|convertible)\b/i;
const isCommon = (security, derivative) => !derivative && COMMON.test(String(security || '')) && !NOT_COMMON.test(String(security || ''));
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const slugOf = (name) => norm(name).replace(/ /g, '-').slice(0, 60) || 'person';
const daysAgo = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) - n * 86400000).toISOString().slice(0, 10);
const money = (shares, price) => (Number.isFinite(Number(shares)) && Number.isFinite(Number(price)) ? Number(shares) * Number(price) : null);
const n = (v) => (v == null ? null : Number(v));
// A time as UTC ISO with seconds and Z; null when unknown.
const isoOf = (ms) => (ms == null || !Number.isFinite(Number(ms)) ? null : new Date(Number(ms)).toISOString().replace(/\.\d{3}Z$/, 'Z'));

/**
 * The cursor of a list: the last row's whole sort key (unique to the row), opaque to callers. The insiders' key is
 * (the day it sorts by, accepted_at, accession, person, seq): a trade dated after its own filing sorts by its filing day.
 */
const CURSORS = {
    i: (k) => k.length === 5 && typeof k[0] === 'string' && k[0].length <= 10 && Number.isSafeInteger(k[1]) && typeof k[2] === 'string' && k[2].length <= 40
        && typeof k[3] === 'string' && k[3].length <= 40 && Number.isSafeInteger(k[4]),
    s: (k) => k.length === 3 && typeof k[0] === 'string' && k[0].length <= 10 && Number.isSafeInteger(k[1]) && typeof k[2] === 'string' && k[2].length <= 60,
};
const cursorOf = (kind, key) => `${kind}${Buffer.from(JSON.stringify(key)).toString('base64url')}`;
function readCursor(kind, text) {
    if (text == null) return null;
    let key = null;
    try { key = String(text)[0] === kind && String(text).length <= 400 ? JSON.parse(Buffer.from(String(text).slice(1), 'base64url').toString('utf8')) : null; } catch { key = null; }
    if (!Array.isArray(key) || !CURSORS[kind](key)) throw new ApiError(400, 'cursor.invalid', 'cursor is not one this list returned as next');
    return key;
}
// The insiders' sort key in SQL (migration 0024 indexes exactly these expressions).
const ROW_DAY = "COALESCE(LEAST(r.tx_date, r.filed), '')";
const ROW_COLS = [ROW_DAY, 'COALESCE(r.accepted_at, 0)', 'r.accession', 'r.person_id', 'r.seq'];
const ROW_FROM = `trade_insider_rows r JOIN trade_people p ON p.id = r.person_id
    LEFT JOIN trade_insider_filings tf ON tf.accession = r.accession LEFT JOIN trade_instruments ti ON ti.cik = r.issuer_cik`;

// The signals putSignal rewrites as later filings arrive (the others are one filing's row and never change).
const REWRITTEN = new Set(['stake_sold', 'cluster_selling', 'first_sale']);

const SIGNALS = Object.freeze({
    big_sale: { min_usd: 1_000_000 },
    stake_sold: { days: 30, share: 0.25, min_usd: 100_000 },
    first_sale: { years: 2 },
    cluster_selling: { days: 14, people: 3 },
    own_money_buy: { min_usd: 50_000 },
});

function createPeople({ store, edgar = null, log = console, signals = SIGNALS, quotes = null }) {
    const { db } = store;
    const q = {
        queue: db.prepare(`INSERT INTO trade_insider_filings (accession, path_cik, form, status, live, seen_at) VALUES (@accession, @cik, @form, 'queued', @live, @at)
            ON CONFLICT (accession) DO UPDATE SET live = trade_insider_filings.live OR @live WHERE trade_insider_filings.status = 'queued'`),
        due: db.prepare(`SELECT * FROM trade_insider_filings WHERE status = 'queued' ORDER BY live DESC, seen_at, accession LIMIT ?`),
        stateGet: db.prepare('SELECT value FROM trade_insider_state WHERE id = ?'),
        stateSet: db.prepare(`INSERT INTO trade_insider_state (id, value, updated_at) VALUES (@id, @value, @at) ON CONFLICT (id) DO UPDATE SET value = @value, updated_at = @at`),
        mark: db.prepare('UPDATE trade_insider_filings SET status = @status, tries = tries + @try, error = @error, read_at = @at WHERE accession = @accession'),
        instrument: db.prepare('SELECT id, symbol FROM trade_instruments WHERE cik = ?'),
        person: db.prepare(`INSERT INTO trade_people (id, cik, raw_name, name, slug, kind, first_seen, last_filed, updated_at)
            VALUES (@id, @cik, @raw, @name, @slug, @kind, @at, @filed, @at)
            ON CONFLICT (id) DO UPDATE SET raw_name = @raw, name = @name, slug = @slug, kind = @kind, updated_at = @at,
                last_filed = GREATEST(COALESCE(trade_people.last_filed, ''), COALESCE(@filed, ''))`),
        role: db.prepare(`INSERT INTO trade_person_roles (person_id, issuer_cik, instrument_id, issuer_name, issuer_symbol, director, officer, title, ten_percent, other, last_filed)
            VALUES (@person, @issuer, @instrument, @iname, @symbol, @director, @officer, @title, @ten, @other, @filed)
            ON CONFLICT (person_id, issuer_cik) DO UPDATE SET instrument_id = COALESCE(@instrument, trade_person_roles.instrument_id), issuer_name = @iname,
                issuer_symbol = COALESCE(@symbol, trade_person_roles.issuer_symbol), director = @director, officer = @officer, title = @title, ten_percent = @ten, other = @other, last_filed = @filed
            WHERE COALESCE(trade_person_roles.last_filed, '') <= COALESCE(@filed, '')`),
        // accepted_zone marks accepted_at as read in New York time (migration 0023 corrects only the rows without it).
        row: db.prepare(`INSERT INTO trade_insider_rows (accession, person_id, seq, form, filed, accepted_at, accepted_zone, issuer_cik, instrument_id, issuer_symbol, derivative, holding, security, tx_date, code,
                shares, price, acquired, shares_after, direct, nature, plan_10b5_1, detail, recorded_at)
            VALUES (@accession, @person, @seq, @form, @filed, @accepted, @zone, @issuer, @instrument, @symbol, @derivative, @holding, @security, @date, @code,
                @shares, @price, @acquired, @after, @direct, @nature, @plan, @detail, @at)
            ON CONFLICT (accession, person_id, seq) DO NOTHING RETURNING seq`),
        holding: db.prepare(`INSERT INTO trade_person_holdings (person_id, issuer_cik, security_key, instrument_id, issuer_symbol, security, derivative, direct, nature, shares, as_of, accession, last_price, last_price_on)
            VALUES (@person, @issuer, @key, @instrument, @symbol, @security, @derivative, @direct, @nature, @shares, @asof, @accession, @price, @priceon)
            ON CONFLICT (person_id, issuer_cik, security_key) DO UPDATE SET shares = @shares, as_of = @asof, accession = @accession, instrument_id = COALESCE(@instrument, trade_person_holdings.instrument_id),
                issuer_symbol = COALESCE(@symbol, trade_person_holdings.issuer_symbol),
                last_price = COALESCE(@price, trade_person_holdings.last_price), last_price_on = CASE WHEN @price IS NULL THEN trade_person_holdings.last_price_on ELSE @priceon END
            WHERE (trade_person_holdings.as_of, trade_person_holdings.accession) <= (@asof, @accession)`),
        signal: db.prepare(`INSERT INTO trade_insider_signals (id, kind, key, person_id, issuer_cik, instrument_id, issuer_symbol, value_usd, data, on_date, created_at)
            VALUES (@id, @kind, @key, @person, @issuer, @instrument, @symbol, @value, @data, @on, @at)
            ON CONFLICT (key) DO NOTHING RETURNING id`),
        signalUpdate: db.prepare('UPDATE trade_insider_signals SET value_usd = @value, data = @data, on_date = GREATEST(on_date, @on) WHERE key = @key'),
        // The same run of selling stays one signal: a recent one of its kind (same company, same person) is updated.
        recentKey: db.prepare(`SELECT key FROM trade_insider_signals WHERE kind = ? AND issuer_cik = ? AND COALESCE(person_id, '') = ? AND on_date >= ? ORDER BY on_date DESC LIMIT 1`),
        salesWindow: db.prepare(`SELECT tx_date, shares, price, shares_after, accession FROM trade_insider_rows
            WHERE person_id = ? AND issuer_cik = ? AND code = 'S' AND NOT derivative AND tx_date >= ? ORDER BY tx_date, accession, seq`),
        heldNow: db.prepare(`SELECT COALESCE(SUM(shares), 0) AS shares FROM trade_person_holdings WHERE person_id = ? AND issuer_cik = ? AND NOT derivative`),
        earlierSale: db.prepare(`SELECT max(tx_date) AS last FROM trade_insider_rows WHERE person_id = ? AND issuer_cik = ? AND code = 'S' AND NOT derivative AND tx_date < ?`),
        earliest: db.prepare('SELECT min(tx_date) AS first FROM trade_insider_rows WHERE person_id = ? AND issuer_cik = ?'),
        sellers: db.prepare(`SELECT DISTINCT r.person_id, p.name FROM trade_insider_rows r JOIN trade_people p ON p.id = r.person_id
            WHERE r.issuer_cik = ? AND r.code = 'S' AND NOT r.derivative AND r.tx_date >= ? ORDER BY p.name`),
        refPrice: db.prepare(`SELECT price, tx_date FROM trade_insider_rows WHERE issuer_cik = ? AND code IN ('P', 'S') AND NOT derivative AND price > 0
            ORDER BY tx_date DESC, accepted_at DESC NULLS LAST LIMIT 1`),
    };

    async function queue(entries, { live = false } = {}) {
        let added = 0;
        for (const e of entries || []) {
            const r = await q.queue.run({ accession: e.accession, cik: String(e.cik), form: e.form || null, live, at: store.now() });
            added += r && r.changes ? r.changes : 0;
        }
        return added;
    }
    const state = async (id) => { const r = await q.stateGet.get(id); return r ? r.value : null; };
    const setState = (id, value) => q.stateSet.run({ id, value: JSON.stringify(value), at: store.now() });

    /**
     * One step of the work that is not the live feed: once a day yesterday's whole index (what the feed may have
     * missed), else one more day back until `days` are covered. → filings queued.
     */
    async function catchUp({ days = 30, today = new Date(store.now()).toISOString().slice(0, 10) } = {}) {
        if (!edgar) return 0;
        const yesterday = daysAgo(today, 1);
        const done = (await state('catchup')) || {};
        if (done.day !== yesterday) {
            const list = await edgar.daily(yesterday);
            await setState('catchup', { day: yesterday });
            return list ? queue(list) : 0;
        }
        const back = (await state('backfill')) || { next: daysAgo(today, 2) };
        if (back.next < daysAgo(today, days)) return 0;
        const list = await edgar.daily(back.next);
        await setState('backfill', { next: daysAgo(back.next, 1) });
        return list ? queue(list) : 0;
    }

    /** One parsed filing, written in one transaction. → { people, rows, signals } */
    async function record(f) {
        if (!f || !f.accession || !f.issuer || !f.issuer.cik || !f.owners.length) return { people: 0, rows: 0, signals: 0 };
        return store.tx(async () => {
            const at = store.now();
            const inst = await q.instrument.get(f.issuer.cik);
            const symbol = (inst && inst.symbol) || f.issuer.symbol || null;
            const filed = f.filed || (f.accepted_at ? newYorkDay(f.accepted_at) : null);
            let rows = 0;
            const touched = [];
            for (const o of f.owners) {
                const person = `ppl_${o.cik}`;
                const name = displayName(o.name);
                await q.person.run({ id: person, cik: o.cik, raw: o.name, name, slug: slugOf(name), kind: isEntity(o.name) ? 'entity' : 'person', at, filed });
                await q.role.run({ person, issuer: f.issuer.cik, instrument: inst ? inst.id : null, iname: f.issuer.name, symbol, director: o.director, officer: o.officer, title: o.title,
                    ten: o.ten_percent, other: o.other ? (o.other_text || 'other') : null, filed });
                for (const r of f.rows) {
                    const got = await q.row.get({ accession: f.accession, person, seq: r.seq, form: f.form || '4', filed, accepted: f.accepted_at, zone: f.accepted_at == null ? null : ZONE, issuer: f.issuer.cik, instrument: inst ? inst.id : null, symbol,
                        derivative: r.derivative, holding: r.holding, security: r.security, date: r.date || f.period || filed, code: r.code, shares: r.shares, price: r.price, acquired: r.acquired,
                        after: r.after, direct: r.direct, nature: r.nature, plan: f.plan_10b5_1, detail: JSON.stringify({ ...(r.underlying ? { underlying: r.underlying } : {}), ...(r.exercise_price != null ? { exercise_price: r.exercise_price } : {}), ...(r.expires ? { expires: r.expires } : {}) }), at });
                    if (got) rows++;
                    if (r.after == null) continue;
                    const priced = !r.derivative && (r.code === 'P' || r.code === 'S') && r.price > 0;
                    await q.holding.run({ person, issuer: f.issuer.cik, key: `${norm(r.security)}|${r.direct}|${norm(r.nature)}`, instrument: inst ? inst.id : null, symbol, security: r.security, derivative: r.derivative,
                        direct: r.direct, nature: r.nature, shares: r.after, asof: r.date || f.period || filed || '', accession: f.accession, price: priced ? r.price : null, priceon: priced ? r.date : null });
                }
                touched.push(person);
            }
            let made = 0;
            for (const person of touched) made += await readSignals(person, f, inst, symbol);
            made += await clusterSignal(f, inst, symbol);
            return { people: touched.length, rows, signals: made };
        });
    }

    async function putSignal(s) {
        const row = { id: newId('tsg', store.now()), at: store.now(), person: s.person || null, ...s, data: JSON.stringify(s.data || {}), value: s.value == null ? null : Math.round(s.value) };
        // A new signal counts; one already there keeps its id and takes the newest numbers.
        if (await q.signal.get(row)) return 1;
        await q.signalUpdate.run({ key: row.key, value: row.value, data: row.data, on: row.on });
        return 0;
    }
    /** A person's signals about one company, from what is recorded now (idempotent: each has its own key). */
    async function readSignals(person, f, inst, symbol) {
        let made = 0;
        const base = { issuer: f.issuer.cik, instrument: inst ? inst.id : null, symbol };
        for (const r of f.rows) {
            if (r.derivative || r.holding || !r.date) continue;
            const value = money(r.shares, r.price);
            if (r.code === 'S' && value != null && value >= signals.big_sale.min_usd) {
                made += await putSignal({ ...base, kind: 'big_sale', key: `big_sale|${f.accession}|${person}|${r.seq}`, person, value, on: r.date, data: { shares: r.shares, price: r.price, plan_10b5_1: f.plan_10b5_1, accession: f.accession } });
            }
            if (r.code === 'P' && value != null && value >= signals.own_money_buy.min_usd) {
                made += await putSignal({ ...base, kind: 'own_money_buy', key: `own_money_buy|${f.accession}|${person}|${r.seq}`, person, value, on: r.date, data: { shares: r.shares, price: r.price, accession: f.accession } });
            }
            if (r.code === 'S') {
                // The first sale in years: only when the record reaches back that far (so a short history never says "first").
                const earliest = (await q.earliest.get(person, f.issuer.cik) || {}).first;
                const prev = (await q.earlierSale.get(person, f.issuer.cik, r.date) || {}).last;
                const since = daysAgo(r.date, 365 * signals.first_sale.years);
                if (earliest && earliest <= since && (!prev || prev < since)) {
                    made += await putSignal({ ...base, kind: 'first_sale', key: `first_sale|${person}|${f.issuer.cik}|${r.date}`, person, value, on: r.date, data: { previous_sale: prev || null, years: signals.first_sale.years, accession: f.accession } });
                }
            }
        }
        // A big share of the stake sold within the window (direct and indirect together).
        const lastSale = f.rows.filter((r) => r.code === 'S' && !r.derivative && r.date).map((r) => r.date).sort().pop();
        if (lastSale) {
            const sales = await q.salesWindow.all(person, f.issuer.cik, daysAgo(lastSale, signals.stake_sold.days));
            const sold = sales.reduce((a, s) => a + Number(s.shares || 0), 0);
            const value = sales.reduce((a, s) => a + (money(s.shares, s.price) || 0), 0);
            const held = Number((await q.heldNow.get(person, f.issuer.cik) || {}).shares || 0);
            const share = sold / Math.max(1, sold + held);
            if (share >= signals.stake_sold.share && value >= signals.stake_sold.min_usd) {
                const had = await q.recentKey.get('stake_sold', f.issuer.cik, person, daysAgo(lastSale, signals.stake_sold.days));
                made += await putSignal({ ...base, kind: 'stake_sold', key: had ? had.key : `stake_sold|${person}|${f.issuer.cik}|${sales[0].tx_date}`, person, value, on: lastSale,
                    data: { sold, held_after: held, share: Math.round(share * 1000) / 1000, days: signals.stake_sold.days, sales: sales.length } });
            }
        }
        return made;
    }
    async function clusterSignal(f, inst, symbol) {
        const lastSale = f.rows.filter((r) => r.code === 'S' && !r.derivative && r.date).map((r) => r.date).sort().pop();
        if (!lastSale) return 0;
        const sellers = await q.sellers.all(f.issuer.cik, daysAgo(lastSale, signals.cluster_selling.days));
        if (sellers.length < signals.cluster_selling.people) return 0;
        const had = await q.recentKey.get('cluster_selling', f.issuer.cik, '', daysAgo(lastSale, signals.cluster_selling.days));
        return putSignal({ issuer: f.issuer.cik, instrument: inst ? inst.id : null, symbol, kind: 'cluster_selling', key: had ? had.key : `cluster_selling|${f.issuer.cik}|${lastSale}`, person: null, value: null, on: lastSale,
            data: { people: sellers.map((s) => ({ id: s.person_id, name: s.name })), days: signals.cluster_selling.days } });
    }

    /** Read up to n queued filings. → { read, skipped, failed, rows, signals } */
    async function readDue(limit = 50) {
        const out = { read: 0, skipped: 0, failed: 0, rows: 0, signals: 0 };
        if (!edgar) return out;
        for (const e of await q.due.all(limit)) {
            try {
                const text = await edgar.submission(e.path_cik, e.accession);
                const f = parseSubmission(text);
                if (!f) { await q.mark.run({ accession: e.accession, status: 'skipped', try: 1, error: 'no ownership document', at: store.now() }); out.skipped++; continue; }
                const r = await record(f);
                await q.mark.run({ accession: e.accession, status: 'read', try: 1, error: null, at: store.now() });
                out.read++; out.rows += r.rows; out.signals += r.signals;
            } catch (err) {
                const failedNow = (e.tries || 0) + 1 >= 3;
                await q.mark.run({ accession: e.accession, status: failedNow ? 'failed' : 'queued', try: 1, error: String(err.message || err).slice(0, 300), at: store.now() });
                if (failedNow) out.failed++;
                log.warn(`[Trade] insider filing ${e.accession}: ${err.message}`);
            }
        }
        return out;
    }

    // ── Reads ──
    const priceCache = new Map();
    async function refPrice(issuerCik) {
        const hit = priceCache.get(issuerCik);
        if (hit && hit.at > store.now() - 60_000) return hit.v;
        // A fresh market quote when there is one (domain/markets.js), else the last price an insider reported.
        const m = quotes ? await quotes(issuerCik).catch(() => null) : null;
        const r = m ? null : await q.refPrice.get(issuerCik);
        const v = m ? { price: m.price, on: m.on, source: 'market' } : r ? { price: Number(r.price), on: r.tx_date, source: 'insider_report' } : null;
        priceCache.set(issuerCik, { at: store.now(), v });
        if (priceCache.size > 5000) priceCache.clear();
        return v;
    }
    const rowView = (r) => ({
        accession: r.accession, form: r.form, filed: r.filed, date: r.tx_date, date_suspect: Boolean(r.tx_date && r.filed && r.tx_date > r.filed),
        accepted_at: isoOf(r.accepted_at), first_seen_at: isoOf(r.first_seen), issuer_cik: r.issuer_cik, symbol: tickerOf(r.issuer_symbol) || tickerOf(r.instrument_symbol), security: r.security, derivative: r.derivative, holding: r.holding,
        code: r.code, what: r.code ? (CODES[r.code] || r.code) : (r.holding ? 'Holding reported' : null), shares: n(r.shares), price: n(r.price), value_usd: money(r.shares, r.price),
        acquired: r.acquired, shares_after: n(r.shares_after), direct: r.direct, nature: r.nature, plan_10b5_1: r.plan_10b5_1, detail: r.detail || {},
        ...(r.person_id ? { person: { id: r.person_id, cik: r.person_id.slice(4), name: r.name, slug: r.slug } } : {}),
        sec_url: `https://www.sec.gov/Archives/edgar/data/${Number(r.issuer_cik)}/${String(r.accession).replace(/-/g, '')}/${r.accession}-index.htm`,
    });
    const signalView = (s) => ({ id: s.id, kind: s.kind, on: s.on_date, accepted_at: isoOf(s.accepted_at), first_seen_at: isoOf(s.created_at),
        issuer_cik: s.issuer_cik, symbol: tickerOf(s.issuer_symbol) || tickerOf(s.instrument_symbol), value_usd: n(s.value_usd), data: s.data || {},
        ...(s.person_id ? { person: { id: s.person_id, cik: s.person_id.slice(4), name: s.name, slug: s.slug } } : {}) });

    async function person(ref) {
        const key = String(ref || '').trim();
        const cik = (key.match(/^(\d{1,10})(?:-|$)/) || [])[1];
        const p = cik ? await db.prepare('SELECT * FROM trade_people WHERE cik = ?').get(cik.padStart(10, '0')) : null;
        if (!p) return null;
        const roles = await db.prepare('SELECT * FROM trade_person_roles WHERE person_id = ? ORDER BY last_filed DESC NULLS LAST').all(p.id);
        const holdingsRaw = await db.prepare('SELECT * FROM trade_person_holdings WHERE person_id = ? AND shares > 0 ORDER BY derivative, issuer_symbol').all(p.id);
        const holdings = [];
        for (const h of holdingsRaw) {
            const common = isCommon(h.security, h.derivative);
            const price = common ? await refPrice(h.issuer_cik) : null;
            holdings.push({ issuer_cik: h.issuer_cik, symbol: h.issuer_symbol, security: h.security, derivative: h.derivative, direct: h.direct, nature: h.nature, shares: n(h.shares), as_of: h.as_of,
                accession: h.accession, common, price: price ? price.price : null, price_on: price ? price.on : null, price_source: price ? price.source : null, value_usd: price ? money(h.shares, price.price) : null });
        }
        const rows = (await db.prepare(`SELECT r.*, tf.seen_at AS first_seen, ti.symbol AS instrument_symbol FROM ${ROW_FROM} WHERE r.person_id = ? ORDER BY r.tx_date DESC NULLS LAST, r.accepted_at DESC NULLS LAST, r.seq LIMIT 300`).all(p.id)).map(rowView);
        const sig = (await db.prepare(`SELECT s.*, NULL AS name, NULL AS slug FROM trade_insider_signals s WHERE s.person_id = ? ORDER BY on_date DESC LIMIT 50`).all(p.id)).map(signalView);
        // The automatic portfolio: their valued holdings by company, with each one's weight.
        const byIssuer = new Map();
        for (const h of holdings) {
            if (h.value_usd == null) continue;
            const k = h.issuer_cik;
            const g = byIssuer.get(k) || { issuer_cik: k, symbol: h.symbol, name: (roles.find((r) => r.issuer_cik === k) || {}).issuer_name || h.symbol, shares: 0, value_usd: 0, price: h.price, price_on: h.price_on };
            g.shares += h.shares; g.value_usd += h.value_usd;
            byIssuer.set(k, g);
        }
        const total = [...byIssuer.values()].reduce((a, g) => a + g.value_usd, 0);
        const portfolio = { total_usd: total, priced_by: 'the last price insiders reported to SEC', positions: [...byIssuer.values()].sort((a, b) => b.value_usd - a.value_usd).map((g) => ({ ...g, weight: total ? Math.round((g.value_usd / total) * 10000) / 10000 : 0 })) };
        const sold90 = rows.filter((r) => r.code === 'S' && !r.derivative && r.date >= daysAgo(new Date(store.now()).toISOString().slice(0, 10), 90)).reduce((a, r) => a + (r.value_usd || 0), 0);
        const bought90 = rows.filter((r) => r.code === 'P' && !r.derivative && r.date >= daysAgo(new Date(store.now()).toISOString().slice(0, 10), 90)).reduce((a, r) => a + (r.value_usd || 0), 0);
        return {
            id: p.id, cik: p.cik, name: p.name, raw_name: p.raw_name, slug: p.slug, kind: p.kind, last_filed: p.last_filed,
            roles: roles.map((r) => ({ issuer_cik: r.issuer_cik, symbol: r.issuer_symbol, issuer: r.issuer_name, director: r.director, officer: r.officer, title: r.title, ten_percent: r.ten_percent, other: r.other, last_filed: r.last_filed })),
            holdings, portfolio, rows, signals: sig, last_90_days: { sold_usd: sold90, bought_usd: bought90 },
        };
    }

    async function search(text, limit = 20) {
        const t = String(text || '').trim().slice(0, 80);
        if (!t) return [];
        const like = `%${t.toLowerCase().replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
        return (await db.prepare(`SELECT p.id, p.cik, p.name, p.slug, p.kind, p.last_filed,
                (SELECT string_agg(DISTINCT COALESCE(r.issuer_symbol, r.issuer_name), ', ') FROM trade_person_roles r WHERE r.person_id = p.id) AS companies
            FROM trade_people p WHERE lower(p.name) LIKE ? OR lower(p.raw_name) LIKE ? ORDER BY p.last_filed DESC NULLS LAST LIMIT ?`).all(like, like, Math.min(50, limit)));
    }

    /** Who sold (or bought) the most on the market in the last `days`, by value. */
    async function movers({ days = 30, side = 'S', limit = 20, today = new Date(store.now()).toISOString().slice(0, 10) } = {}) {
        return (await db.prepare(`SELECT r.person_id, p.name, p.slug, p.cik, r.issuer_cik, max(r.issuer_symbol) AS symbol, sum(r.shares * r.price) AS value_usd, sum(r.shares) AS shares, count(*) AS trades, max(r.tx_date) AS last
            FROM trade_insider_rows r JOIN trade_people p ON p.id = r.person_id
            WHERE r.code = ? AND NOT r.derivative AND r.tx_date >= ? AND r.price > 0
            GROUP BY r.person_id, p.name, p.slug, p.cik, r.issuer_cik ORDER BY value_usd DESC LIMIT ?`).all(side === 'P' ? 'P' : 'S', daysAgo(today, days), Math.min(100, limit)))
            .map((x) => ({ person: { id: x.person_id, cik: x.cik, name: x.name, slug: x.slug }, issuer_cik: x.issuer_cik, symbol: x.symbol, value_usd: n(x.value_usd), shares: n(x.shares), trades: Number(x.trades), last: x.last }));
    }

    /**
     * The newest rows across everyone: market buys and sells by default. → { rows, next }: next is the cursor of the
     * page after this one (null at the end). `since` (ms): only rows from filings first seen at or after it. `asOf`
     * ({ at, kept }, http/as-of.js): only rows first seen and recorded by then, each as it read then; changed_since
     * where it may have been rewritten before Trade kept earlier values (the one such rewrite: 0023's acceptance times).
     */
    async function feedPage({ codes = ['P', 'S'], symbol = null, issuer = null, minUsd = 0, before = null, cursor = null, since = null, asOf = null, limit = 50 } = {}) {
        const where = ['NOT r.derivative', 'NOT r.holding'];
        const args = [];
        if (codes && codes.length) { where.push(`r.code IN (${codes.map(() => '?').join(', ')})`); args.push(...codes); }
        if (symbol) { where.push('r.issuer_symbol = ?'); args.push(String(symbol).toUpperCase()); }
        if (issuer) { where.push('r.issuer_cik = ?'); args.push(issuer); }
        if (minUsd > 0) { where.push('r.shares * COALESCE(r.price, 0) >= ?'); args.push(minUsd); }
        if (before) { where.push(`${ROW_DAY} < ?`); args.push(before); }
        const key = readCursor('i', cursor);
        if (key) { where.push(`(${ROW_COLS.join(', ')}) < (?, ?, ?, ?, ?)`); args.push(...key); }
        if (since != null) { where.push('tf.seen_at >= ?'); args.push(since); }
        if (asOf) { where.push('GREATEST(COALESCE(tf.seen_at, 0), r.recorded_at) <= ?'); args.push(asOf.at); }
        const size = Math.max(1, Math.min(200, limit));
        // as_of: the row's own stored symbol only (an instrument added later would change the answer).
        const got = await db.prepare(`SELECT r.*, p.name, p.slug, tf.seen_at AS first_seen, ${asOf ? 'NULL' : 'ti.symbol'} AS instrument_symbol, ${ROW_DAY} AS sort_day${asOf ? ', ver.as_of_old' : ''}
            FROM ${ROW_FROM} ${asOf ? versionJoin('insider', "r.accession || ':' || r.person_id || ':' || r.seq") : ''}
            WHERE ${where.join(' AND ')} ORDER BY ${ROW_COLS.map((c) => `${c} DESC`).join(', ')} LIMIT ?`).all(...(asOf ? [asOf.at] : []), ...args, size + 1);
        const last = got.length > size ? got[size - 1] : null;
        const view = asOf
            ? (r) => ({ ...rowView(restored(r)), changed_since: asOf.at < asOf.kept && Number(r.recorded_at) < asOf.kept && r.accepted_at != null })
            : rowView;
        return { rows: got.slice(0, size).map(view), next: last && cursorOf('i', [last.sort_day, Number(last.accepted_at || 0), last.accession, last.person_id, Number(last.seq)]) };
    }
    const feed = async (o) => (await feedPage(o)).rows;

    /** A company's insiders: who they are, what they hold, the last 90 days' buying and selling. */
    async function issuer(cik, { today = new Date(store.now()).toISOString().slice(0, 10) } = {}) {
        const c = String(cik || '').replace(/\D/g, '').padStart(10, '0');
        const people = await db.prepare(`SELECT r.*, p.name, p.slug, p.kind,
                (SELECT COALESCE(sum(h.shares), 0) FROM trade_person_holdings h WHERE h.person_id = r.person_id AND h.issuer_cik = r.issuer_cik AND NOT h.derivative) AS shares
            FROM trade_person_roles r JOIN trade_people p ON p.id = r.person_id WHERE r.issuer_cik = ? ORDER BY shares DESC, p.name LIMIT 60`).all(c);
        const rows = await feed({ issuer: c, codes: ['P', 'S'], limit: 100 });
        const since = daysAgo(today, 90);
        const recent = rows.filter((r) => r.date >= since);
        const price = await refPrice(c);
        const sig = (await db.prepare(`SELECT s.*, p.name, p.slug FROM trade_insider_signals s LEFT JOIN trade_people p ON p.id = s.person_id WHERE s.issuer_cik = ? ORDER BY s.on_date DESC LIMIT 20`).all(c)).map(signalView);
        return {
            issuer_cik: c, price,
            insiders: people.map((x) => ({ person: { id: x.person_id, cik: x.person_id.slice(4), name: x.name, slug: x.slug, kind: x.kind }, director: x.director, officer: x.officer, title: x.title, ten_percent: x.ten_percent, other: x.other,
                shares: n(x.shares), value_usd: price ? money(x.shares, price.price) : null, last_filed: x.last_filed })),
            last_90_days: { sold_usd: recent.filter((r) => r.code === 'S').reduce((a, r) => a + (r.value_usd || 0), 0), bought_usd: recent.filter((r) => r.code === 'P').reduce((a, r) => a + (r.value_usd || 0), 0),
                sellers: new Set(recent.filter((r) => r.code === 'S').map((r) => r.person.id)).size, buyers: new Set(recent.filter((r) => r.code === 'P').map((r) => r.person.id)).size },
            rows, signals: sig,
        };
    }

    /**
     * Signals, newest first → { list, next } (as feedPage). accepted_at is the filing's that made it, when the signal
     * names one. asOf as feedPage's: the day a signal sorts by is the one it had then (a run of sales moves it later).
     */
    async function signalPage({ kinds = null, before = null, cursor = null, since = null, asOf = null, limit = 50 } = {}) {
        const day = asOf ? "COALESCE(ver.as_of_old->>'on_date', s.on_date)" : 's.on_date';
        const where = ['true'];
        const args = [];
        if (kinds && kinds.length) { where.push(`s.kind IN (${kinds.map(() => '?').join(', ')})`); args.push(...kinds); }
        if (before) { where.push(`${day} < ?`); args.push(before); }
        const key = readCursor('s', cursor);
        if (key) { where.push(`(${day}, s.created_at, s.id) < (?, ?, ?)`); args.push(...key); }
        if (since != null) { where.push('s.created_at >= ?'); args.push(since); }
        if (asOf) { where.push('s.created_at <= ?'); args.push(asOf.at); }
        const size = Math.max(1, Math.min(200, limit));
        const got = (await db.prepare(`SELECT s.*, p.name, p.slug, ${asOf ? 'NULL' : 'ti.symbol'} AS instrument_symbol${asOf ? ', ver.as_of_old' : ''},
                (SELECT max(r.accepted_at) FROM trade_insider_rows r WHERE r.accession = s.data->>'accession') AS accepted_at
            FROM trade_insider_signals s LEFT JOIN trade_people p ON p.id = s.person_id LEFT JOIN trade_instruments ti ON ti.cik = s.issuer_cik
            ${asOf ? versionJoin('signal', 's.id') : ''}
            WHERE ${where.join(' AND ')} ORDER BY ${day} DESC, s.created_at DESC, s.id DESC LIMIT ?`).all(...(asOf ? [asOf.at] : []), ...args, size + 1))
            .map((s) => (asOf ? restored(s) : s));
        const last = got.length > size ? got[size - 1] : null;
        // Rewritten in place as later filings came, before earlier values were kept: may read otherwise now.
        const view = asOf ? (s) => ({ ...signalView(s), changed_since: asOf.at < asOf.kept && Number(s.created_at) < asOf.kept && REWRITTEN.has(s.kind) }) : signalView;
        return { list: got.slice(0, size).map(view), next: last && cursorOf('s', [last.on_date, Number(last.created_at), last.id]) };
    }
    const recentSignals = async (o) => (await signalPage(o)).list;

    async function stats() {
        const r = await db.prepare(`SELECT (SELECT count(*) FROM trade_people) AS people, (SELECT count(*) FROM trade_insider_rows) AS rows,
            (SELECT count(*) FROM trade_insider_filings WHERE status = 'queued') AS queued, (SELECT max(filed) FROM trade_insider_rows) AS newest`).get();
        return { people: Number(r.people), rows: Number(r.rows), queued: Number(r.queued), newest: r.newest };
    }

    return { queue, catchUp, readDue, record, person, search, movers, feed, feedPage, issuer, recentSignals, signalPage, stats, SIGNALS: signals };
}

module.exports = { createPeople, SIGNALS, isCommon };
