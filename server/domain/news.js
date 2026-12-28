'use strict';
/**
 * News (12-04; migrations 0013, 0019; the owner: "track news on that … uses the AI features to keep constantly updated"):
 * the people and companies the filings make interesting (signals, big trades), and the members of Congress who reported
 * trades in the last two weeks (the most trades first), are searched through OpenVibe.Exchange's
 * search (OpenVibe.AI POST /v1/search, category news, free engines only) every few hours, and each result is kept with
 * its source, its date and the words it was found by. Only what a search returned is kept; nothing is written by a model.
 *
 *   due(n)              subjects to search now: a recent signal or a big trade, not searched in the last few hours
 *   searchFor(subject)  one search, its new results kept → { found, kept }
 *   tick(n)             due() then searchFor() each
 *   forPerson(id), forIssuer(cik), forMember(id), recent({ limit })   → { data, left_out }: what the sites' terms let go out
 *                       for `use` ('pass_on' unless a page asks for 'show'; domain/news-rights.js)
 *   undecided()         the sites news came from that nobody has read the terms of, each once, for the staff
 */
const { newId } = require('./helpers');
const newsRights = require('./news-rights');

const EVERY_MS = 6 * 3_600_000;
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return null; } };
const day = (v) => { const t = Date.parse(String(v || '')); return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null; };

const escRe = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const GENERIC = new Set(['inc', 'corp', 'corporation', 'holdings', 'ltd', 'plc', 'co', 'group', 'trust', 'company', 'the', 'and', 'of', 'reit']);
/**
 * Whether a result names the subject its search was for (12-16, UI note #1373: SEVN's first six results were the 1995
 * film Seven and the number 7). From the query it was found by: a quoted person or member by their last name; an issuer
 * by the first two words of its name, or its ticker in capitals (a ticker of one or two letters only after $, "(" or a
 * market). A query of another shape is not judged.
 */
const FILING_CASED = /\b(?:SEC|Form 4)\b/;
const FILING = /\b(?:insiders?|10b5-1)\b|\b(?:sells?|sold|buys?|bought|purchase[sd]?|acquire[sd]?)\b[^.]{0,40}\bshares\b/i;
const OFFICER = /\b(?:CEO|CFO|COO|CTO|chief (?:executive|financial|operating|technology) officer|chair(?:man|woman)?|co-?founder|founder|board of directors)\b/i;
const squash = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');
/**
 * Whether a result about a person is about them as an insider: a filing's words, an officer's title, their company
 * (a word of it, or its letters run together: "C3.ai" in "C3 AI", "CLEVELAND-CLIFFS" in "Cleveland-Cliffs"), or its
 * ticker.
 */
function insiderContext(company, text) {
    if (FILING_CASED.test(text) || FILING.test(text) || OFFICER.test(text)) return true;
    const words = String(company || '').split(/[^A-Za-z0-9&]+/).filter((w) => w && !GENERIC.has(w.toLowerCase()));
    const whole = squash(words.join(''));
    if (whole.length >= 4 && squash(text).includes(whole)) return true;
    return words.some((w) => (w.length >= 4 ? new RegExp(`\\b${escRe(w)}\\b`, 'i').test(text)
        : new RegExp(`(?:\\$|\\(|(?:NASDAQ|NYSE|AMEX)\\s*:\\s*)${escRe(w)}\\b`).test(text)));
}

function namesSubject(query, title, snippet) {
    const q = String(query || '').trim(), text = `${title || ''} ${snippet || ''}`;
    const quoted = /"([^"]+)"/.exec(q);
    if (quoted) {
        const last = quoted[1].trim().split(/\s+/).pop();
        if (!last || !new RegExp(`\\b${escRe(last)}\\b`, 'i').test(text)) return false;
        // An insider ("Name" Company shares) also needs their company or a filing in the result: the namesake's pages
        // (12-16, UI note #1455: four John Glenn topic pages, the astronaut, under IRADIMED's John Glenn) say neither.
        // A member of Congress ("Name" senator stock trades) is judged by the name.
        const insider = /^\s*(.*?)\s*shares\s*$/.exec(q.slice(quoted.index + quoted[0].length));
        return !insider || insiderContext(insider[1], text);
    }
    const m = /^(.*?)\s*(?:\(([A-Z][A-Z0-9.-]{0,6})\))?\s*stock insiders$/.exec(q);
    if (!m) return true;
    const name = (m[1] || '').trim();
    const sym = m[2] || (/^[A-Z][A-Z0-9.-]{0,6}$/.test(name) ? name : '');
    // Two distinctive words of the name together; a name with one ("Porch Group") must appear whole, and a one-word name
    // ("Alcoa") with a company word after it, so a namesake (PORCH Communities, a nonprofit) is not the company (12-16,
    // UI note #1429).
    const raw = name === sym ? [] : name.split(/\s+/).map((w) => w.replace(/[^A-Za-z0-9&]/g, '')).filter(Boolean);
    const words = raw.map((w) => w.toLowerCase()).filter((w) => !GENERIC.has(w));
    const phrase = (list) => new RegExp(`\\b${list.map(escRe).join('\\W+')}\\b`, 'i');
    const nameHit = words.length >= 2 ? phrase(words.slice(0, 2)).test(text)
        : words.length === 1 && raw.length >= 2 ? (() => {
            const i = raw.findIndex((w) => w.toLowerCase() === words[0]);
            return phrase(i < raw.length - 1 ? raw.slice(i, i + 2) : raw.slice(i - 1, i + 1)).test(text);
        })()
            : words.length === 1 ? new RegExp(`\\b${escRe(words[0])}(?:'s)?\\s+(?:inc|corp|corporation|co|ltd|plc|group|holdings|stock|shares)\\b`, 'i').test(text)
                : false;
    const symHit = !!sym && (sym.length > 2 ? new RegExp(`\\b${escRe(sym)}\\b`).test(text) : new RegExp(`(?:\\$|\\(|(?:NASDAQ|NYSE|AMEX)\\s*:\\s*)${escRe(sym)}\\b`).test(text));
    return nameHit || symHit;
}

/**
 * A quote or research page is not news (12-16, UI note #1488: /news listed an OKLO options chain, a stock grade and
 * "Stock Price, Quote, News & Analysis" pages; about 1,380 such titles were stored): its title names a ticker page's
 * parts, a price, a chart, an options chain, a grade, a forecast or price history.
 */
const QUOTE_PAGE = /\b(?:options?\s+chain|stock\s+(?:quote|grades?|rating|forecast)\b|(?:stock|share)\s+price\s*(?:[,&|—–-]|and\b|$)|price\s*(?:,|&|and)\s*(?:chart|news|quote|history)\b|price\s+(?:chart|history)\b|dividend\s+history|historical\s+(?:prices|data|calls)|earnings\s+(?:date|calendar))/i;
// 12-16, UI notes #1519 and #1534 (rechecks of #1488): a ticker's other evergreen pages (a growth grade and its rates, the
// latest stock analysis, "Latest News & Price"), a company's landing pages (its business units) and a bank's sign-in and
// terms pages still came in as news. A page whose title is one of those is not news; a headline about them still is.
const EVERGREEN_PAGE = /\b(?:growth\s+grade|grades?\s*(?:&|and)\s*rates?|latest\s+(?:stock\s+)?analysis|latest\s+news\s*(?:&|and)\s*price|(?:stock|price)\s+overview|rates?\s*(?:&|and)\s*terms|terms\s*(?:&|and)\s*conditions)\b|\bbusiness\s+units?\s*(?:$|[|—–-])|\b(?:\w+\s+)?(?:online\s+)?(?:banking\s+)?log\s?in(?:\s+page)?\s*(?:$|[|—–-])/i;
function quotePage(title) { const t = String(title || ''); return QUOTE_PAGE.test(t) || EVERGREEN_PAGE.test(t); }
/** A result worth showing as news: it names its subject and is reporting, not a quote page. */
function newsworthy(query, title, snippet) { return !quotePage(title) && namesSubject(query, title, snippet); }

function createNews({ store, ai = null, rights = require('openvibe-sdk/data-rights'), log = console, everyMs = EVERY_MS }) {
    const { db } = store;
    const q = {
        keep: db.prepare(`INSERT INTO trade_news (id, subject_kind, subject_key, url, title, source_host, snippet, published, query, found_at)
            VALUES (@id, @kind, @key, @url, @title, @host, @snippet, @published, @query, @at) ON CONFLICT (subject_kind, subject_key, url) DO NOTHING RETURNING id`),
        searched: db.prepare(`INSERT INTO trade_news_state (subject_kind, subject_key, searched_at, results) VALUES (?, ?, ?, ?)
            ON CONFLICT (subject_kind, subject_key) DO UPDATE SET searched_at = EXCLUDED.searched_at, results = EXCLUDED.results`),
    };

    /** People with a signal in the last 14 days or a market trade over $1M in the last 7, and their companies. */
    async function due(limit = 6) {
        const since = store.now() - everyMs;
        const d14 = new Date(store.now() - 14 * 86_400_000).toISOString().slice(0, 10);
        const d7 = new Date(store.now() - 7 * 86_400_000).toISOString().slice(0, 10);
        const people = await db.prepare(`SELECT p.id AS key, p.name, max(r.issuer_symbol) AS symbol, max(ro.issuer_name) AS company, max(s.on_date) AS latest FROM trade_people p
              JOIN trade_insider_signals s ON s.person_id = p.id AND s.on_date >= ?
              LEFT JOIN trade_insider_rows r ON r.person_id = p.id AND r.issuer_cik = s.issuer_cik
              LEFT JOIN trade_person_roles ro ON ro.person_id = p.id AND ro.issuer_cik = s.issuer_cik
              LEFT JOIN trade_news_state st ON st.subject_kind = 'person' AND st.subject_key = p.id
             WHERE p.kind = 'person' AND (st.searched_at IS NULL OR st.searched_at < ?)
             GROUP BY p.id, p.name ORDER BY latest DESC LIMIT ?`).all(d14, since, limit);
        const issuers = await db.prepare(`SELECT s.issuer_cik AS key, max(s.issuer_symbol) AS symbol, max(i.name) AS company, max(s.on_date) AS latest FROM trade_insider_signals s
              LEFT JOIN trade_instruments i ON i.cik = s.issuer_cik
              LEFT JOIN trade_news_state st ON st.subject_kind = 'issuer' AND st.subject_key = s.issuer_cik
             WHERE s.on_date >= ? AND (st.searched_at IS NULL OR st.searched_at < ?)
               AND (s.kind = 'cluster_selling' OR s.value_usd >= 1000000 OR s.on_date >= ?)
             GROUP BY s.issuer_cik ORDER BY latest DESC LIMIT ?`).all(d14, since, d7, Math.max(1, Math.ceil(limit / 2)));
        const members = await db.prepare(`SELECT m.id::text AS key, m.name, m.chamber, max(f.filed) AS latest, count(*)::int AS trades FROM trade_congress_members m
              JOIN trade_congress_trades t ON t.member_id = m.id JOIN trade_congress_filings f ON f.doc_id = t.doc_id AND f.filed >= ?
              LEFT JOIN trade_news_state st ON st.subject_kind = 'congress' AND st.subject_key = m.id::text
             WHERE st.searched_at IS NULL OR st.searched_at < ?
             GROUP BY m.id, m.name, m.chamber ORDER BY trades DESC, latest DESC LIMIT ?`).all(d14, since, Math.max(1, Math.ceil(limit / 2)));
        return [...people.map((p) => ({ kind: 'person', ...p })), ...issuers.filter((x) => x.company || x.symbol).map((x) => ({ kind: 'issuer', ...x })),
            ...members.map((m) => ({ kind: 'congress', key: m.key, name: m.name, chamber: m.chamber, latest: m.latest }))];
    }

    /** The words a subject is searched by: a person with their company, a company with its ticker. */
    function queryOf(s) {
        const company = String(s.company || '').replace(/\b(INC|CORP|CORPORATION|HOLDINGS|LTD|PLC|CO)\b\.?/gi, '').replace(/\s+/g, ' ').trim();
        if (s.kind === 'congress') return `"${s.name}" ${s.chamber === 'senate' ? 'senator' : 'representative'} stock trades`.slice(0, 200);
        return s.kind === 'person' ? `"${s.name}" ${company || s.symbol || ''} shares`.trim().slice(0, 200) : `${company || s.symbol} ${s.symbol ? `(${s.symbol})` : ''} stock insiders`.trim().slice(0, 200);
    }

    async function searchFor(s) {
        if (!ai || !ai.search) return { found: 0, kept: 0 };
        const query = queryOf(s);
        const r = await ai.search({ q: query, category: 'news', free_only: true, limit: 8 });
        const results = r && r.ok && r.body && Array.isArray(r.body.results) ? r.body.results : [];
        let kept = 0;
        for (const x of results.slice(0, 8)) {
            if (!x || typeof x.url !== 'string' || !/^https:\/\//.test(x.url) || !x.title) continue;
            if (!newsworthy(query, x.title, x.excerpt || x.snippet)) continue;
            const got = await q.keep.get({ id: newId('tnw', store.now()), kind: s.kind, key: s.key, url: x.url.slice(0, 1000), title: String(x.title).slice(0, 300), host: host(x.url),
                snippet: String(x.excerpt || x.snippet || '').slice(0, 500) || null, published: day(x.published), query, at: store.now() });
            if (got) kept++;
        }
        await q.searched.run(s.kind, s.key, store.now(), results.length);
        return { found: results.length, kept };
    }

    async function tick(limit = 6) {
        const out = { searched: 0, kept: 0, failed: 0 };
        for (const s of await due(limit)) {
            try { const r = await searchFor(s); out.searched++; out.kept += r.kept; } catch (err) { out.failed++; log.warn(`[Trade] news for ${s.kind} ${s.key}: ${err.message}`); }
        }
        return out;
    }

    const view = (r) => ({ title: r.title, url: r.url, source: r.source_host, snippet: r.snippet, published: r.published, found_at: new Date(Number(r.found_at)).toISOString(),
        subject: { kind: r.subject_kind, key: r.subject_key, ...(r.name ? { name: r.name, slug: r.slug } : {}), ...(r.symbol ? { symbol: r.symbol } : {}) } });
    const out = (rows, limit, use) => newsRights.gate(rows.filter((r) => newsworthy(r.query, r.title, r.snippet)).slice(0, limit).map(view), rights, use);
    const about = (kind) => async (key, limit = 10, use = 'pass_on') => out(await db.prepare(`SELECT * FROM trade_news WHERE subject_kind = ? AND subject_key = ?
        ORDER BY published DESC NULLS LAST, found_at DESC LIMIT ?`).all(kind, String(key), limit * 3), limit, use);
    const forPerson = about('person'), forMember = about('congress'), forIssuer = about('issuer');
    async function recent({ limit = 50, use = 'pass_on' } = {}) {
        return out(await db.prepare(`SELECT n.*, COALESCE(p.name, cm.name) AS name, COALESCE(p.slug, cm.slug) AS slug, COALESCE(i.symbol, NULL) AS symbol FROM trade_news n
              LEFT JOIN trade_people p ON n.subject_kind = 'person' AND p.id = n.subject_key
              LEFT JOIN trade_congress_members cm ON n.subject_kind = 'congress' AND cm.id::text = n.subject_key
              LEFT JOIN trade_instruments i ON n.subject_kind = 'issuer' AND i.cik = n.subject_key
             ORDER BY n.found_at DESC, n.published DESC NULLS LAST LIMIT ?`).all(Math.min(600, limit * 3)), limit, use);
    }
    /** Each site news came from whose terms nobody has read yet, once, with how many results and the newest. */
    async function undecided() {
        const sites = await db.prepare(`SELECT COALESCE(source_host, '') AS host, count(*)::int AS rows, max(found_at) AS last FROM trade_news
            GROUP BY COALESCE(source_host, '') ORDER BY count(*) DESC, COALESCE(source_host, '')`).all();
        return sites.filter((x) => !newsRights.termsOf(rights, x.host, 'pass_on').name).map((x) => ({ host: x.host || null, rows: Number(x.rows), last: new Date(Number(x.last)).toISOString() }));
    }
    return { due, queryOf, searchFor, tick, forPerson, forIssuer, forMember, recent, undecided };
}

module.exports = { namesSubject, quotePage, newsworthy, createNews };
