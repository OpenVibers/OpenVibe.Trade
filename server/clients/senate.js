'use strict';
/**
 * The Senate's financial disclosures (12-04; domain/congress.js): eFD, the Secretary of the Senate's search at
 * efdsearch.senate.gov. A visitor first agrees to the statute's terms of use (5 U.S.C. 13107: no commercial use other
 * than by news and communications media for dissemination to the general public, which is what Trade does: every report
 * read as filed, free to read), then searches. Each electronic periodic transaction report is an HTML table; a paper
 * report is a scanned image, listed and linked, never read. Calls are spaced a second apart; eFD publishes no rate.
 *
 *   list({ since, start, state })   { total, rows: [{ id, kind: 'ptr'|'paper', title, first, last, office, filed }] },
 *                                   the newest filed first, 100 a page; state (MT) narrows it to that state's senators
 *   report(id)                      an electronic report's page (HTML)
 *   reportUrl(id, kind)
 */
const BASE = 'https://efdsearch.senate.gov';
const PAGE = 100;
const SESSION_MS = 20 * 60_000;
const STATES = Object.freeze(['AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA',
    'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA',
    'WA', 'WV', 'WI', 'WY']);

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ' };
/** Text of an HTML fragment: tags dropped, entities read, spaces collapsed. */
function textOf(fragment) {
    return String(fragment == null ? '' : fragment).replace(/<[^>]*>/g, ' ')
        .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITIES[e.toLowerCase()] ?? m))
        .replace(/\s+/g, ' ').trim();
}
const ymd = (mdy) => { const m = String(mdy || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
const mdy = (iso) => { const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[2]}/${m[3]}/${m[1]}` : ''; };

/** One row of the search's answer: [first, last, office, link, filed]. */
function parseListRow(r) {
    if (!Array.isArray(r) || r.length < 5) return null;
    const m = String(r[3]).match(/href="\/search\/view\/(ptr|paper)\/([0-9a-f-]{36})\/"[^>]*>([^<]*)</i);
    if (!m) return null;
    return { id: m[2].toLowerCase(), kind: m[1].toLowerCase(), title: textOf(m[3]), first: textOf(r[0]), last: textOf(r[1]), office: textOf(r[2]), filed: ymd(textOf(r[4])) };
}

function createSenate({ config, fetchImpl = fetch, now = Date.now } = {}) {
    const ua = (config && config.sec && config.sec.userAgent) || 'OpenVibe.Trade';
    let last = 0;
    let cookies = new Map();
    let csrf = null;
    let agreedAt = 0;

    async function call(path, { form = null, referer = `${BASE}/search/` } = {}) {
        const wait = last + 1000 - now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        last = now();
        const headers = { 'User-Agent': ua, Accept: '*/*', Referer: referer };
        if (cookies.size) headers.Cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
        let body;
        if (form) {
            headers['Content-Type'] = 'application/x-www-form-urlencoded';
            if (csrf) headers['X-CSRFToken'] = csrf;
            body = new URLSearchParams(form).toString();
        }
        const res = await fetchImpl(BASE + path, { method: form ? 'POST' : 'GET', headers, body, redirect: 'manual', signal: AbortSignal.timeout(30_000) });
        const set = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
        for (const c of set) { const m = c.match(/^\s*([^=;\s]+)=([^;]*)/); if (m) cookies.set(m[1], m[2]); }
        return res;
    }

    /** The terms of use, agreed to: a session and its CSRF token. */
    async function agree() {
        cookies = new Map();
        csrf = null;
        const home = await call('/search/home/', { referer: `${BASE}/search/home/` });
        const tok = ((await home.text()).match(/name="csrfmiddlewaretoken" value="([^"]+)"/) || [])[1];
        if (!tok) throw new Error(`Senate eFD: no terms-of-use form (${home.status})`);
        const res = await call('/search/home/', { form: { prohibition_agreement: '1', csrfmiddlewaretoken: tok }, referer: `${BASE}/search/home/` });
        if (res.status >= 400) throw new Error(`Senate eFD ${res.status} for the terms of use`);
        csrf = cookies.get('csrftoken') || null;
        if (!csrf) throw new Error('Senate eFD: the terms of use were not accepted');
        agreedAt = now();
    }

    /** fn in a fresh session; once more after agreeing again when eFD sends the visitor back to its terms. */
    async function session(fn) {
        if (!csrf || now() - agreedAt > SESSION_MS) await agree();
        try { return await fn(); } catch (err) {
            if (!err.again) throw err;
            await agree();
            return fn();
        }
    }
    const refused = (what, res) => Object.assign(new Error(`Senate eFD ${res.status} for ${what}`), { again: (res.status >= 300 && res.status < 400) || res.status === 403 });

    return {
        STATES,
        reportUrl: (id, kind = 'ptr') => `${BASE}/search/view/${kind === 'paper' ? 'paper' : 'ptr'}/${encodeURIComponent(id)}/`,
        async list({ since, start = 0, state = '' } = {}) {
            return session(async () => {
                const res = await call('/search/report/data/', { form: { start: String(start), length: String(PAGE), report_types: '[11]', filer_types: '[]',
                    submitted_start_date: since ? `${mdy(since)} 00:00:00` : '', submitted_end_date: '', candidate_state: '', senator_state: state || '', office_id: '',
                    first_name: '', last_name: '', csrfmiddlewaretoken: csrf } });
                if (res.status !== 200) throw refused('the search', res);
                const d = await res.json();
                return { total: Number(d.recordsFiltered) || 0, rows: (d.data || []).map(parseListRow).filter(Boolean) };
            });
        },
        async report(id) {
            if (!/^[0-9a-f-]{36}$/.test(String(id))) throw new Error('Senate eFD: a report is its id');
            return session(async () => {
                const res = await call(`/search/view/ptr/${id}/`);
                if (res.status !== 200) throw refused('a report', res);
                return res.text();
            });
        },
    };
}

module.exports = { createSenate, parseListRow, textOf, STATES, PAGE };
