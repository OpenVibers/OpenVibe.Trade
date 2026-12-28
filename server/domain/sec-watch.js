'use strict';
/**
 * The companies OpenVibe.Sources reads SEC's own page of every 75 seconds (its source sec-submissions, at most 500):
 * Trade sends the list, PUT /api/v1/sources/sec-submissions/watchlist { ciks }, which replaces Sources' list.
 *
 * The list, in this order, no company twice, cut at 500:
 *   1. fresh: an insider signal, an insider trade or a Congress trade in the last 7 days, the newest first;
 *   2. Trade's public lists: companies held in a public paper portfolio, and companies on the watchlists of at least
 *      MIN_WATCHERS different people, ordered by the dollars traded on their last day (public data);
 *   3. the largest: the companies with the most dollars traded on their last day (the order of /stocks), filling up
 *      to 500. Trade has no market value, so this stands for "the largest".
 *
 * Privacy (watchlists are their owners'): a watchlist counts only through one SQL query that keeps a company when at
 * least MIN_WATCHERS different people watch it; no count, owner or rule leaves the database, and nothing here says
 * which rule brought a company in. The request carries only { ciks }; the log and the metrics carry how many.
 *
 * Timing: tick() runs every config.secWatch.checkMs (5 min). It sends when the list differs from the last one sent, or
 * when the last send is an hour old. Sources down, refusing or slow (timeoutMs): nothing waits on it, nothing else
 * stops, and the next try waits a pause that doubles with each failure in a row (checkMs, 2×, 4× … at most maxPauseMs).
 *
 * Off unless TRADE_SEC_WATCHLIST=on: the address needs a capability (config.secWatch.scope) Sources and Network do not
 * have yet; sources.source.manage would let Trade change and delete any source, and Trade does not ask for it.
 */
const crypto = require('crypto');

const MAX = 500;
const MIN_WATCHERS = 5;
const DAY = 86_400_000;
const PATH = '/api/v1/sources/sec-submissions/watchlist';
const AUDIENCE = 'openvibe.sources';

const cik10 = (v) => {
    const s = String(v ?? '').trim();
    return /^\d{1,10}$/.test(s) && Number(s) > 0 ? s.padStart(10, '0') : null;
};

function createSecWatch({ store, config, fetchImpl = globalThis.fetch, tokens = null, log = console }) {
    const { db } = store;
    const cfg = config.secWatch || {};
    const base = String((config.sources && config.sources.internalUrl) || '').replace(/\/+$/, '');
    const enabled = Boolean(cfg.enabled && base && config.oauth && config.oauth.clientSecret);
    const tokenClient = !enabled ? null : tokens || require('openvibe-sdk/auth').createServiceTokenClient({
        tokenUrl: `${String(config.networkInternalUrl || '').replace(/\/+$/, '')}/oauth/token`,
        clientId: config.oauth.clientId, clientSecret: config.oauth.clientSecret, fetch: fetchImpl, now: store.now,
    });
    const q = {
        fresh: db.prepare(`SELECT cik FROM (
                SELECT issuer_cik AS cik, on_date AS at FROM trade_insider_signals WHERE on_date >= ?
                UNION ALL SELECT issuer_cik, filed FROM trade_insider_rows WHERE filed >= ? AND NOT holding
                UNION ALL SELECT i.cik, GREATEST(t.traded_on, f.filed) FROM trade_congress_trades t
                    JOIN trade_congress_filings f ON f.doc_id = t.doc_id JOIN trade_instruments i ON i.symbol = t.symbol
                   WHERE i.cik IS NOT NULL AND (t.traded_on >= ? OR f.filed >= ?)
            ) x WHERE cik IS NOT NULL GROUP BY cik ORDER BY max(at) DESC, cik`),
        // The only read of watchlists: a company, when at least ? different people watch it. Nothing else comes out.
        lists: db.prepare(`WITH picked AS (
                SELECT m.instrument_id FROM trade_portfolio_moves m JOIN trade_portfolios p ON p.id = m.portfolio_id
                 WHERE p.public GROUP BY m.portfolio_id, m.instrument_id HAVING sum(m.quantity) > 0
                UNION
                SELECT wi.instrument_id FROM trade_watchlist_items wi JOIN trade_watchlists w ON w.id = wi.watchlist_id
                 GROUP BY wi.instrument_id HAVING count(DISTINCT w.owner_subject) >= ?)
            SELECT i.cik FROM picked JOIN trade_instruments i ON i.id = picked.instrument_id LEFT JOIN trade_quotes qt ON qt.instrument_id = i.id
             WHERE i.cik IS NOT NULL AND i.status = 'active' ORDER BY qt.volume_24h DESC NULLS LAST, i.cik`),
        largest: db.prepare(`SELECT i.cik FROM trade_instruments i JOIN trade_quotes qt ON qt.instrument_id = i.id
             WHERE i.kind = 'equity' AND i.status = 'active' AND i.cik IS NOT NULL AND qt.volume_24h IS NOT NULL
             ORDER BY qt.volume_24h DESC, i.cik LIMIT ${MAX}`),
    };
    const st = { hash: null, count: 0, sentAt: null, failures: 0, notBefore: 0, running: false };
    const counters = { ok: 0, failed: 0 };

    /** The list as the rule orders it: CIKs of 10 digits, once each, at most 500. */
    async function candidates() {
        const since = new Date(store.now() - 7 * DAY).toISOString().slice(0, 10);
        const out = new Set();
        const tiers = [
            await q.fresh.all(since, since, since, since),
            await q.lists.all(MIN_WATCHERS),
            await q.largest.all(),
        ];
        for (const rows of tiers) {
            for (const r of rows) {
                if (out.size >= MAX) return [...out];
                const c = cik10(r.cik);
                if (c) out.add(c);
            }
        }
        return [...out];
    }

    async function send(ciks) {
        const ctx = { audience: AUDIENCE, scope: cfg.scope };
        const auth = await tokenClient.authHeaders(ctx);
        const res = await fetchImpl(`${base}${PATH}`, {
            method: 'PUT', body: JSON.stringify({ ciks }), signal: AbortSignal.timeout(cfg.timeoutMs || 10_000),
            headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...auth },
        });
        await res.arrayBuffer().catch(() => null);
        if (res.status === 401) tokenClient.invalidate(ctx);
        if (!res.ok) throw Object.assign(new Error(`OpenVibe.Sources answered ${res.status}`), { status: res.status });
    }

    /** One check: send when the list changed or the last send is an hour old. → what happened (for tests and logs). */
    async function tick() {
        if (!enabled) return { skipped: 'off' };
        if (st.running) return { skipped: 'running' };
        const t = store.now();
        if (t < st.notBefore) return { skipped: 'pause' };
        st.running = true;
        try {
            const ciks = await candidates();
            if (!ciks.length) return { skipped: 'empty' };   // an empty list would make Sources watch nothing
            const hash = crypto.createHash('sha256').update(ciks.join(',')).digest('hex');
            if (hash === st.hash && st.sentAt != null && t - st.sentAt < (cfg.everyMs || 3_600_000)) return { skipped: 'unchanged' };
            try {
                await send(ciks);
            } catch (err) {
                st.failures++;
                counters.failed++;
                const pause = Math.min((cfg.checkMs || 300_000) * 2 ** (st.failures - 1), cfg.maxPauseMs || 7_200_000);
                st.notBefore = t + pause;
                const why = err.status ? `answered ${err.status}` : err.name === 'TimeoutError' ? 'timed out' : 'unreachable';
                log.warn(`[Trade] SEC watch list not sent: OpenVibe.Sources ${why}; next try in ${Math.round(pause / 60_000)} min`);
                return { sent: false, failures: st.failures, pauseMs: pause };
            }
            Object.assign(st, { hash, count: ciks.length, sentAt: t, failures: 0, notBefore: 0 });
            counters.ok++;
            log.log(`[Trade] SEC watch list sent to OpenVibe.Sources: ${ciks.length} companies`);
            return { sent: true, count: ciks.length };
        } finally { st.running = false; }
    }

    /** Gauges for /metrics: how many companies were sent, and the sends by outcome. Never why. */
    function metrics(registry) {
        if (!registry) return;
        registry.gauge({ name: 'trade_sec_watch_companies', help: 'Companies in the last watch list sent to OpenVibe.Sources', collect: () => st.count });
        registry.gauge({ name: 'trade_sec_watch_sends', help: 'Watch list sends to OpenVibe.Sources since start, by outcome', labelNames: ['outcome'],
            collect: () => Object.entries(counters).map(([outcome, value]) => ({ labels: { outcome }, value })) });
    }

    return { enabled, candidates, tick, metrics, status: () => ({ enabled, count: st.count, sent_at: st.sentAt, failures: st.failures }) };
}

module.exports = { createSecWatch, MAX, MIN_WATCHERS, PATH };
