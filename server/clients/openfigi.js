'use strict';
/**
 * OpenFIGI's mapping API (https://www.openfigi.com/api; fixed host): a CUSIP → its US ticker and name, for the 13F
 * holdings (domain/funds.js), which name securities only by CUSIP. Without a key the API takes 25 requests a minute of
 * up to 10 jobs each: requests here are spaced TRADE_OPENFIGI_MIN_INTERVAL_MS apart (2.6 s). A key, when set
 * (TRADE_OPENFIGI_KEY), is sent as OpenFIGI asks.
 *
 *   map(cusips) → { cusip: { ticker, name } | null }   (null: OpenFIGI knows no US listing for it)
 */
function createOpenFigi({ config, fetchImpl = globalThis.fetch, now = () => Date.now() }) {
    const key = config.funds && config.funds.openfigiKey;
    const gap = Math.max(200, Number(config.funds && config.funds.openfigiMinIntervalMs) || (key ? 300 : 2600));
    const per = key ? 100 : 10;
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
    async function map(cusips) {
        const list = [...new Set((cusips || []).filter((c) => /^[0-9A-Z]{9}$/.test(String(c))))];
        const out = {};
        for (let i = 0; i < list.length; i += per) {
            const batch = list.slice(i, i + per);
            const answer = await spaced(async () => {
                const res = await fetchImpl('https://api.openfigi.com/v3/mapping', {
                    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
                    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(key ? { 'X-OPENFIGI-APIKEY': key } : {}) },
                    body: JSON.stringify(batch.map((c) => ({ idType: 'ID_CUSIP', idValue: c, exchCode: 'US' }))),
                });
                if (res.status === 429) throw new Error('OpenFIGI asked to slow down (429)');
                if (!res.ok) throw new Error(`OpenFIGI answered ${res.status}`);
                return res.json();
            });
            batch.forEach((c, j) => {
                const rows = answer && answer[j] && Array.isArray(answer[j].data) ? answer[j].data : [];
                const pick = rows.find((r) => r.marketSector === 'Equity' && r.ticker) || rows.find((r) => r.ticker) || null;
                out[c] = pick ? { ticker: String(pick.ticker).toUpperCase().replace(/\//g, '.').slice(0, 16), name: String(pick.name || '').slice(0, 200) } : null;
            });
        }
        return out;
    }
    return { map };
}

module.exports = { createOpenFigi };
