'use strict';
/**
 * Stock prices (12-04; domain/stocks.js): one end-of-day summary per trading day for every US stock, from a provider
 * behind one small interface, so another provider is one more adapter here.
 *
 *   createStocks({ config })  null without a key (Trade then shows no stock prices and says so)
 *   stocks.day('2026-12-03')  { date, rows: [{ symbol, open, high, low, close, volume, vwap, trades, at }] }; rows is
 *                             empty on a day the market was closed
 *   stocks.provider, stocks.name, stocks.recency
 *
 * Massive (massive.com, Polygon before) answers every US stock's day in one call: GET /v2/aggs/grouped/locale/us/market/
 * stocks/{date}. Its free plan (Stocks Basic) includes it at end of day, five calls a minute, two years back; a day is
 * there after midnight Eastern, and the day in progress is refused (403). The key goes in a header, never in a URL.
 */
const PROVIDERS = {
    massive: {
        name: 'Massive',
        base: 'https://api.massive.com',
        gapMs: 12_500,                       // five calls a minute
        request: (base, date, key) => ({ url: `${base}/v2/aggs/grouped/locale/us/market/stocks/${date}?adjusted=true`, headers: { Authorization: `Bearer ${key}` } }),
        parse(body, date) {
            if (!body || (body.status && !['OK', 'DELAYED'].includes(String(body.status)))) throw new Error(`Massive answered ${body && body.status}`);
            const rows = [];
            for (const r of body.results || []) {
                if (!r || typeof r.T !== 'string' || !Number.isFinite(Number(r.c)) || Number(r.c) <= 0) continue;
                rows.push({ symbol: r.T, open: num(r.o), high: num(r.h), low: num(r.l), close: Number(r.c), volume: num(r.v), vwap: num(r.vw), trades: num(r.n),
                    at: Number.isFinite(Number(r.t)) ? Number(r.t) : Date.parse(`${date}T21:00:00Z`) });
            }
            return rows;
        },
    },
};
const num = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));

function createStocks({ config, fetchImpl = fetch, now = Date.now } = {}) {
    const c = (config && config.stocks) || {};
    const p = PROVIDERS[c.provider || 'massive'];
    if (!p || !c.key) return null;
    const base = c.base || p.base;
    const gapMs = c.gapMs != null ? c.gapMs : p.gapMs;
    let last = -Infinity;
    return {
        provider: c.provider || 'massive',
        name: p.name,
        recency: 'end of day',
        async day(date) {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) throw new Error('a day is YYYY-MM-DD');
            const wait = last + gapMs - now();
            if (wait > 0) await new Promise((r) => setTimeout(r, wait));
            last = now();
            const { url, headers } = p.request(base, date, c.key);
            const res = await fetchImpl(url, { headers: { Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(60_000) });
            if (!res.ok) {
                // 403: not on this plan or not yet (the day in progress); 429: too many calls, stop for now.
                throw Object.assign(new Error(`${p.name} ${res.status} for ${date}`), { status: res.status, stop: res.status === 429 || res.status === 401 });
            }
            return { date, rows: p.parse(await res.json(), date) };
        },
    };
}

module.exports = { createStocks, PROVIDERS };
