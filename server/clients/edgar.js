'use strict';
/**
 * SEC EDGAR's ownership filings (Forms 3, 4, 5), read directly from sec.gov (fixed hosts, never a URL a person chose):
 *   recent(form)        the live "latest filings" Atom feed for that form → [{ accession, cik, form }]
 *   daily(date)         the day's form index (edgar/daily-index/YYYY/QTRn/form.YYYYMMDD.idx) → the same, for 3/4/5
 *   submission(cik, a)  the filing's submission text file (header + the XML ownership document)
 * SEC's fair-access policy: a User-Agent naming the requester with a contact (TRADE_SEC_USER_AGENT), at most 10
 * requests a second. Requests here are spaced TRADE_INSIDERS_MIN_INTERVAL_MS apart (250 ms by default), so this and
 * the XBRL facts client (1 a second) stay well under it together.
 */
const { is8k, parseItemCodes } = require('../domain/sec-items');
const OWNERSHIP = /^(3|4|5)(\/A)?$/;
const MAX_TEXT = 4 * 1024 * 1024;

function createEdgar({ config, fetchImpl = globalThis.fetch, now = () => Date.now() }) {
    const gap = Math.max(110, Number(config.insiders && config.insiders.minIntervalMs) || 250);
    let last = 0;
    let chain = Promise.resolve();
    function spaced(fn) {
        const run = chain.then(async () => {
            const wait = last + gap - now();
            if (wait > 0) await new Promise((r) => setTimeout(r, wait));
            last = now();
            return await fn();
        });
        chain = run.catch(() => {});
        return run;
    }
    const get = (url, { max = MAX_TEXT, okMissing = false, headerOnly = false } = {}) => spaced(async () => {
        const res = await fetchImpl(url, { headers: { 'User-Agent': config.sec.userAgent, Accept: '*/*' }, signal: AbortSignal.timeout(30_000), redirect: 'error' });
        // SEC answers 403, not 404, for an index that does not exist (a holiday): a missing day, unless the body says it
        // is the fair-access block (undeclared tool, rate threshold), which stays an error.
        if (okMissing && res.status === 404) return null;
        if (okMissing && res.status === 403) {
            const body = await res.text().catch(() => '');
            if (!/undeclared automated tool|request rate threshold|exceeded/i.test(body)) return null;
        }
        if (!res.ok) throw new Error(`SEC answered ${res.status}`);
        if (headerOnly && res.body && typeof res.body.getReader === 'function') {
            // The header is at the start of the complete submission; stop once it has arrived.
            // Do not download an entire 8-K with its potentially large exhibits for metadata alone.
            const reader = res.body.getReader(), decoder = new TextDecoder();
            let text = '', bytes = 0;
            try {
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    bytes += value.byteLength;
                    text += decoder.decode(value, { stream: true });
                    const end = text.indexOf('</SEC-HEADER>');
                    if (end >= 0 && Buffer.byteLength(text.slice(0, end + 13)) <= max) return text.slice(0, end + 13);
                    if (bytes > max) throw new Error('SEC filing header too large');
                }
                throw new Error('SEC filing header unavailable');
            } finally { await reader.cancel().catch(() => {}); }
        }
        const text = await res.text();
        if (text.length > max) throw new Error('SEC answered more than expected');
        return text;
    });

    /** The newest filings of one form (SEC's feed matches by prefix: only the ownership forms are kept). */
    async function recent(form = '4', count = 100) {
        const xml = await get(`https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=${encodeURIComponent(form)}&company=&dateb=&owner=include&start=0&count=${count}&output=atom`, { max: 2 * 1024 * 1024 });
        const out = new Map();
        for (const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
            const e = m[1];
            const term = (e.match(/<category[^>]*term="([^"]+)"/) || [])[1];
            const href = (e.match(/<link[^>]*href="([^"]+)"/) || [])[1] || '';
            const acc = (e.match(/accession-number=(\d{10}-\d{2}-\d{6})/) || [])[1];
            const cik = (href.match(/\/edgar\/data\/(\d+)\//) || [])[1];
            if (!term || !OWNERSHIP.test(term) || !acc || !cik || out.has(acc)) continue;
            out.set(acc, { accession: acc, cik, form: term });
        }
        return [...out.values()];
    }

    /** One day's ownership filings from its form index (null on a day without one: a weekend, a holiday). */
    async function daily(date) {
        const d = String(date);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error('date must be YYYY-MM-DD');
        const [y, mo] = d.split('-').map(Number);
        const text = await get(`https://www.sec.gov/Archives/edgar/daily-index/${y}/QTR${Math.ceil(mo / 3)}/form.${d.replace(/-/g, '')}.idx`, { max: 16 * 1024 * 1024, okMissing: true });
        if (text == null) return null;
        const out = new Map();
        for (const line of text.split('\n')) {
            const form = line.slice(0, 12).trim();
            if (!OWNERSHIP.test(form)) continue;
            const m = line.match(/edgar\/data\/(\d+)\/(\d{10}-\d{2}-\d{6})\.txt/);
            if (m && !out.has(m[2])) out.set(m[2], { accession: m[2], cik: m[1], form });
        }
        return [...out.values()];
    }

    const submission = (cik, accession) => {
        if (!/^\d{1,10}$/.test(String(cik)) || !/^\d{10}-\d{2}-\d{6}$/.test(String(accession))) throw new Error('not a filing');
        return get(`https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accession}.txt`);
    };

    /**
     * Funds (12-04, domain/funds.js): a filer's recent filings from SEC's submissions record (data.sec.gov), a
     * filing's file list, and one of its files.
     *   filings(cik)            → { name, recent: [{ accession, form, filed, period }] }
     *   files(cik, accession)   → [names]
     *   file(cik, accession, n) → its text
     */
    async function filings(cik) {
        const c = String(cik).replace(/\D/g, '').padStart(10, '0');
        if (!/^\d{10}$/.test(c)) throw new Error('not a CIK');
        const doc = JSON.parse(await get(`https://data.sec.gov/submissions/CIK${c}.json`, { max: 32 * 1024 * 1024 }));
        const r = (doc.filings && doc.filings.recent) || {};
        const out = [];
        for (let i = 0; i < (r.form || []).length; i++) out.push({ accession: r.accessionNumber[i], form: r.form[i], filed: r.filingDate[i], period: r.reportDate ? r.reportDate[i] || null : null, ...(is8k(r.form[i]) ? { items: parseItemCodes(r.items && r.items[i]) } : {}) });
        return { name: String(doc.name || ''), recent: out };
    }
    const dirOf = (cik, accession) => {
        if (!/^\d{1,10}$/.test(String(Number(cik))) || !/^\d{10}-\d{2}-\d{6}$/.test(String(accession))) throw new Error('not a filing');
        return `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${String(accession).replace(/-/g, '')}`;
    };
    // The canonical complete submission includes its header; only the header's item metadata is retained.
    const filingHeader = (cik, accession) => get(`${dirOf(cik, accession)}/${accession}.txt`, { max: 256 * 1024, headerOnly: true });
    async function files(cik, accession) {
        const doc = JSON.parse(await get(`${dirOf(cik, accession)}/index.json`, { max: 1024 * 1024 }));
        return ((doc.directory && doc.directory.item) || []).map((i) => String(i.name || ''));
    }
    const file = (cik, accession, name) => {
        if (!/^[A-Za-z0-9._-]{1,120}$/.test(String(name))) throw new Error('not a file name');
        return get(`${dirOf(cik, accession)}/${name}`, { max: 64 * 1024 * 1024 });
    };

    return { recent, daily, submission, filings, filingHeader, files, file };
}

module.exports = { createEdgar, OWNERSHIP };
