'use strict';
/**
 * SEC ownership filings (Forms 3, 4 and 5, and their amendments), read from the EDGAR submission text file
 * (edgar/data/<cik>/<accession>.txt): its header (accession, form, filed date) and the XML ownership document inside
 * it. The XML's schema is SEC's own (EDGAR Ownership XML Technical Specification), so a small, strict reader is enough:
 * elements, text, the five entities and numeric references; no attributes are needed but footnote ids.
 *
 * parseSubmission(text) → { accession, form, filed, accepted_at (epoch ms; the header's New York time), period, issuer: { cik, name, symbol }, owners: [{ cik, name,
 *   director, officer, title, ten_percent, other, other_text }], plan_10b5_1, rows: [{ seq, derivative, holding,
 *   security, date, code, shares, price, acquired, after, direct, nature, underlying, exercise_price, expires }] }
 *
 * Addresses in the filing are never read: Trade keeps names, CIKs and roles only.
 */

const { newYorkTime } = require('./sec-time');

/** A minimal XML tree: { name, kids: [...], text, attrs }. Throws on markup it cannot read. */
function parseXml(src) {
    const s = String(src || '');
    const root = { name: '#root', kids: [], text: '', attrs: {} };
    const stack = [root];
    const decode = (t) => t.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (m, e) => (e === 'lt' ? '<' : e === 'gt' ? '>' : e === 'amp' ? '&' : e === 'quot' ? '"' : e === 'apos' ? "'"
        : e[1] === 'x' ? String.fromCodePoint(parseInt(e.slice(2), 16)) : String.fromCodePoint(parseInt(e.slice(1), 10))));
    let i = 0;
    while (i < s.length) {
        const lt = s.indexOf('<', i);
        if (lt < 0) { stack[stack.length - 1].text += decode(s.slice(i)); break; }
        if (lt > i) stack[stack.length - 1].text += decode(s.slice(i, lt));
        if (s.startsWith('<!--', lt)) { const e = s.indexOf('-->', lt); if (e < 0) throw new Error('unclosed comment'); i = e + 3; continue; }
        if (s.startsWith('<![CDATA[', lt)) { const e = s.indexOf(']]>', lt); if (e < 0) throw new Error('unclosed CDATA'); stack[stack.length - 1].text += s.slice(lt + 9, e); i = e + 3; continue; }
        if (s[lt + 1] === '?' || s[lt + 1] === '!') { const e = s.indexOf('>', lt); if (e < 0) throw new Error('unclosed declaration'); i = e + 1; continue; }
        const gt = s.indexOf('>', lt);
        if (gt < 0) throw new Error('unclosed tag');
        const raw = s.slice(lt + 1, gt).trim();
        i = gt + 1;
        if (raw[0] === '/') {
            const name = raw.slice(1).trim();
            const top = stack.pop();
            if (!top || top.name !== name) throw new Error(`mismatched </${name}>`);
            continue;
        }
        const selfClose = raw.endsWith('/');
        const body = selfClose ? raw.slice(0, -1).trim() : raw;
        const m = body.match(/^([A-Za-z_][\w.:-]*)([\s\S]*)$/);
        if (!m) throw new Error('bad tag');
        const attrs = {};
        for (const a of m[2].matchAll(/([\w.:-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) attrs[a[1]] = decode(a[3] != null ? a[3] : a[4]);
        const node = { name: m[1], kids: [], text: '', attrs };
        stack[stack.length - 1].kids.push(node);
        if (!selfClose) stack.push(node);
        if (stack.length > 64) throw new Error('too deep');
    }
    if (stack.length !== 1) throw new Error('unclosed elements');
    return root;
}
const kid = (n, name) => (n ? n.kids.find((k) => k.name === name) : null) || null;
const kids = (n, name) => (n ? n.kids.filter((k) => k.name === name) : []);
const path = (n, ...names) => names.reduce((x, k) => kid(x, k), n);
const txt = (n) => (n ? n.text.trim() : '');
/** A <x><value>…</value></x> field (a bare text field too); '' when it is only a footnote. */
const val = (n) => (n ? (kid(n, 'value') ? txt(kid(n, 'value')) : txt(n)) : '');
const flag = (v) => v === '1' || /^true$/i.test(v);
const num = (v) => { const s = String(v || '').replace(/,/g, '').trim(); if (!s) return null; const n = Number(s); return Number.isFinite(n) ? n : null; };
const day = (v) => (/^\d{4}-\d{2}-\d{2}/.test(v || '') ? v.slice(0, 10) : null);
const cik10 = (v) => { const d = String(v || '').replace(/\D/g, ''); return d ? d.padStart(10, '0') : null; };
// What filers type into the ticker box when the issuer has none (NONE, N/A, NULL, '-', …) is not a ticker: null.
const NO_TICKER = new Set(['NONE', 'NA', 'NULL', 'NIL', 'NAN', 'TBD', 'TBA', 'UNKNOWN', 'NOTAPPLICABLE', 'NOTICKER', 'NOSYMBOL', 'NOTLISTED', 'UNLISTED', 'NOTRADED', 'PRIVATE']);
const tickerOf = (v) => {
    const t = String(v == null ? '' : v).trim().toUpperCase();
    return /^[A-Z][A-Z0-9.\-]{0,9}$/.test(t) && !NO_TICKER.has(t.replace(/[^A-Z]/g, '')) ? t : null;
};

function rowOf(n, { derivative, holding, seq }) {
    const coding = kid(n, 'transactionCoding');
    const amounts = kid(n, 'transactionAmounts');
    const post = kid(n, 'postTransactionAmounts');
    const nature = kid(n, 'ownershipNature');
    const under = kid(n, 'underlyingSecurity');
    return {
        seq, derivative, holding,
        security: val(kid(n, 'securityTitle')).slice(0, 200) || null,
        date: day(val(kid(n, 'transactionDate'))),
        code: holding ? null : (txt(kid(coding, 'transactionCode')).slice(0, 2) || null),
        shares: holding ? null : num(val(kid(amounts, 'transactionShares'))),
        price: holding ? null : num(val(kid(amounts, 'transactionPricePerShare'))),
        acquired: holding ? null : (val(kid(amounts, 'transactionAcquiredDisposedCode')) === 'A' ? 'A' : val(kid(amounts, 'transactionAcquiredDisposedCode')) === 'D' ? 'D' : null),
        after: num(val(kid(post, 'sharesOwnedFollowingTransaction'))),
        direct: val(kid(nature, 'directOrIndirectOwnership')) === 'I' ? 'I' : 'D',
        nature: val(kid(nature, 'natureOfOwnership')).slice(0, 200) || null,
        underlying: under ? { security: val(kid(under, 'underlyingSecurityTitle')).slice(0, 200) || null, shares: num(val(kid(under, 'underlyingSecurityShares'))) } : null,
        exercise_price: derivative ? num(val(kid(n, 'conversionOrExercisePrice'))) : null,
        expires: derivative ? day(val(kid(n, 'expirationDate'))) : null,
    };
}

/** The submission text file → the filing, or null when it carries no ownership document. */
function parseSubmission(text) {
    const s = String(text || '');
    const head = s.slice(0, 4000);
    const accession = (head.match(/ACCESSION NUMBER:\s*(\d{10}-\d{2}-\d{6})/) || [])[1] || null;
    const form = (head.match(/CONFORMED SUBMISSION TYPE:\s*(\S+)/) || [])[1] || null;
    const filedRaw = (head.match(/FILED AS OF DATE:\s*(\d{8})/) || [])[1];
    const accepted = (head.match(/<ACCEPTANCE-DATETIME>(\d{14})/) || [])[1];
    const a = s.indexOf('<ownershipDocument');
    const b = s.indexOf('</ownershipDocument>');
    if (a < 0 || b < 0) return null;
    const doc = kid(parseXml(s.slice(a, b + '</ownershipDocument>'.length)), 'ownershipDocument');
    const issuer = kid(doc, 'issuer');
    const owners = kids(doc, 'reportingOwner').map((o) => {
        const id = kid(o, 'reportingOwnerId');
        const rel = kid(o, 'reportingOwnerRelationship');
        return {
            cik: cik10(txt(kid(id, 'rptOwnerCik'))), name: txt(kid(id, 'rptOwnerName')).slice(0, 200),
            director: flag(txt(kid(rel, 'isDirector'))), officer: flag(txt(kid(rel, 'isOfficer'))), title: txt(kid(rel, 'officerTitle')).slice(0, 120) || null,
            ten_percent: flag(txt(kid(rel, 'isTenPercentOwner'))), other: flag(txt(kid(rel, 'isOther'))), other_text: txt(kid(rel, 'otherText')).slice(0, 120) || null,
        };
    }).filter((o) => o.cik && o.name);
    let seq = 0;
    const rows = [];
    for (const n of kids(kid(doc, 'nonDerivativeTable'), 'nonDerivativeTransaction')) rows.push(rowOf(n, { derivative: false, holding: false, seq: seq++ }));
    for (const n of kids(kid(doc, 'nonDerivativeTable'), 'nonDerivativeHolding')) rows.push(rowOf(n, { derivative: false, holding: true, seq: seq++ }));
    for (const n of kids(kid(doc, 'derivativeTable'), 'derivativeTransaction')) rows.push(rowOf(n, { derivative: true, holding: false, seq: seq++ }));
    for (const n of kids(kid(doc, 'derivativeTable'), 'derivativeHolding')) rows.push(rowOf(n, { derivative: true, holding: true, seq: seq++ }));
    return {
        accession, form: form || txt(kid(doc, 'documentType')) || null,
        filed: filedRaw ? `${filedRaw.slice(0, 4)}-${filedRaw.slice(4, 6)}-${filedRaw.slice(6, 8)}` : null,
        // New York time without a zone (sec-time.js): read as UTC it was 4 or 5 hours early until migration 0023.
        accepted_at: accepted ? newYorkTime(accepted) : null,
        period: day(txt(kid(doc, 'periodOfReport'))),
        issuer: { cik: cik10(txt(kid(issuer, 'issuerCik'))), name: txt(kid(issuer, 'issuerName')).slice(0, 200), symbol: tickerOf(txt(kid(issuer, 'issuerTradingSymbol'))) },
        owners, plan_10b5_1: flag(txt(kid(doc, 'aff10b5One'))), rows,
    };
}

// SEC's transaction codes (Form 4 General Instructions 8), in plain words.
const CODES = Object.freeze({
    P: 'Bought on the market', S: 'Sold on the market', A: 'Granted or awarded', D: 'Given back to the company', F: 'Paid tax or exercise price in shares',
    I: 'Discretionary', M: 'Exercised an option', C: 'Converted', E: 'Short derivative expired', H: 'Long derivative expired', O: 'Exercised out of the money',
    X: 'Exercised in the money', G: 'Gift', L: 'Small acquisition', W: 'Inherited', Z: 'Voting trust', J: 'Other', K: 'Equity swap', U: 'Tender of shares in a change of control', V: 'Reported early',
});

/** "MUSK ELON R" → "Elon R Musk" for a person (SEC writes LAST FIRST MIDDLE); an entity keeps its name. */
function displayName(raw) {
    const s = String(raw || '').trim().replace(/\s+/g, ' ');
    if (!s) return '';
    if (/\b(INC|LLC|L\.?P|LTD|CORP|CORPORATION|TRUST|FUND|PARTNERS|CAPITAL|HOLDINGS|GROUP|COMPANY|CO|PLC|N\.?V|S\.?A|AG|GMBH|FOUNDATION|MANAGEMENT|ADVISORS|INVESTMENTS|BANK)\b\.?/i.test(s)) {
        return s === s.toUpperCase() ? s.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()).replace(/\b(Llc|Lp|Inc|Ltd|Plc|Nv|Sa|Ag|Gmbh)\b/g, (m) => m.toUpperCase()) : s;
    }
    const parts = s.split(' ');
    if (parts.length < 2) return cap(s);
    const suffix = /^(JR|SR|II|III|IV|V)\.?$/i.test(parts[parts.length - 1]) ? parts.pop() : null;
    const [last, ...rest] = parts;
    return [...rest.map(cap), cap(last), ...(suffix ? [suffix.toUpperCase().replace(/^(JR|SR)\.?$/, (m) => `${m[0]}${m[1].toLowerCase()}.`)] : [])].join(' ');
}
function cap(w) { return String(w).toLowerCase().replace(/(^|[-'])([a-z])/g, (m, a, b) => a + b.toUpperCase()).replace(/^Mc([a-z])/, (m, c) => `Mc${c.toUpperCase()}`); }
const isEntity = (raw) => displayName(raw) !== '' && /\b(INC|LLC|L\.?P|LTD|CORP|CORPORATION|TRUST|FUND|PARTNERS|CAPITAL|HOLDINGS|GROUP|COMPANY|CO|PLC|N\.?V|S\.?A|AG|GMBH|FOUNDATION|MANAGEMENT|ADVISORS|INVESTMENTS|BANK)\b/i.test(raw);

module.exports = { parseXml, parseSubmission, displayName, isEntity, tickerOf, CODES };
