'use strict';
/**
 * CoinGecko's public API (fixed host, no key; https://docs.coingecko.com): the top coins by market cap with their
 * prices, changes, caps and volumes in one call, and a few named coins (the gold and silver tokens). Calls are spaced
 * at least TRADE_MARKETS_MIN_INTERVAL_MS apart (the public tier allows a handful a minute). A Demo key, when set
 * (TRADE_COINGECKO_KEY), is sent as CoinGecko asks.
 *
 *   markets(top)        → [{ id, symbol, name, price, change_24h_pct, change_7d_pct, market_cap, volume_24h, high_24h,
 *                           low_24h, rank, ath, ath_date, circulating_supply, max_supply, as_of }]
 *   prices(ids)         → { id: { price, change_24h_pct, market_cap, as_of } }
 */
const BASE = 'https://api.coingecko.com/api/v3';

function createCoinGecko({ config, fetchImpl = globalThis.fetch, now = () => Date.now() }) {
    const gap = Math.max(1000, Number(config.markets && config.markets.minIntervalMs) || 6000);
    let last = 0;
    let chain = Promise.resolve();
    const spaced = (fn) => {
        const run = chain.then(async () => {
            const wait = last + gap - now();
            if (wait > 0) await new Promise((r) => setTimeout(r, wait));
            last = now();
            return await fn();
        });
        chain = run.catch(() => {});
        return run;
    };
    const get = (path) => spaced(async () => {
        const headers = { Accept: 'application/json', 'User-Agent': 'OpenVibe.Trade/1 (+https://openvibe.trade)' };
        if (config.markets && config.markets.coingeckoKey) headers['x-cg-demo-api-key'] = config.markets.coingeckoKey;
        const res = await fetchImpl(`${BASE}${path}`, { headers, signal: AbortSignal.timeout(20_000), redirect: 'error' });
        if (res.status === 429) throw new Error('CoinGecko asked to slow down (429)');
        if (!res.ok) throw new Error(`CoinGecko answered ${res.status}`);
        const text = await res.text();
        if (text.length > 4 * 1024 * 1024) throw new Error('CoinGecko answered more than expected');
        return JSON.parse(text);
    });
    const num = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));
    const ms = (v) => { const t = typeof v === 'number' ? v * 1000 : Date.parse(v); return Number.isFinite(t) ? t : now(); };

    async function markets(top = 100) {
        const n = Math.min(250, Math.max(1, top));
        const rows = await get(`/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=${n}&page=1&price_change_percentage=24h%2C7d&sparkline=false`);
        if (!Array.isArray(rows)) throw new Error('CoinGecko answered something other than a list');
        return rows.filter((r) => r && typeof r.id === 'string' && Number.isFinite(Number(r.current_price))).map((r) => ({
            id: r.id, symbol: String(r.symbol || '').toUpperCase().slice(0, 10), name: String(r.name || r.id).slice(0, 120),
            price: Number(r.current_price), change_24h_pct: num(r.price_change_percentage_24h_in_currency ?? r.price_change_percentage_24h), change_7d_pct: num(r.price_change_percentage_7d_in_currency),
            market_cap: num(r.market_cap), volume_24h: num(r.total_volume), high_24h: num(r.high_24h), low_24h: num(r.low_24h), rank: Number.isInteger(r.market_cap_rank) ? r.market_cap_rank : null,
            ath: num(r.ath), ath_date: r.ath_date || null, circulating_supply: num(r.circulating_supply), max_supply: num(r.max_supply), as_of: ms(r.last_updated),
        }));
    }

    async function prices(ids) {
        const list = (ids || []).filter((x) => /^[a-z0-9-]{1,64}$/.test(x));
        if (!list.length) return {};
        const doc = await get(`/simple/price?ids=${list.join(',')}&vs_currencies=usd&include_24hr_change=true&include_market_cap=true&include_last_updated_at=true`);
        const out = {};
        for (const id of list) {
            const d = doc && doc[id];
            if (d && Number.isFinite(Number(d.usd))) out[id] = { price: Number(d.usd), change_24h_pct: num(d.usd_24h_change), market_cap: num(d.usd_market_cap), as_of: ms(d.last_updated_at) };
        }
        return out;
    }

    return { markets, prices };
}

module.exports = { createCoinGecko };
