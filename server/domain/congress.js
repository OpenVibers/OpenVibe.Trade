'use strict';
/**
 * Congress (12-04; migration 0016): members of the House and the Senate and their trades from the periodic transaction
 * reports they file, with the House Clerk (clients/house.js, PDFs) and the Secretary of the Senate (clients/senate.js,
 * eFD's HTML tables). The STOCK Act gives a member 45 days from a trade; amounts are ranges.
 *
 *   tick({ perTick })      the indexes (every few hours), then up to perTick reports read, the newest first
 *   parsePtr(text)         a House report's rows from pdftotext -layout: owner, asset, ticker, type, dates, amount range
 *   parseSenatePtr(html)   a Senate report's rows from its table
 *   recent(), page() (with a cursor), members(), member(ref), symbol(ticker), popular(), late(), stats()
 *
 * Rows are read as written. A report with no text is a scanned paper report: recorded as scanned, linked, not guessed.
 * eFD's list names no state: a senator's comes from searching each state once a day while a name is without one.
 */
const { ymd } = require('../clients/house');
const { textOf } = require('../clients/senate');
const { versionJoin, restored } = require('../http/as-of');
const { dayOf, dateFields, orderSql, validSql } = require('./congress-date');

const iso = (ms) => (ms == null ? null : new Date(Number(ms)).toISOString().replace(/\.\d{3}Z$/, 'Z'));

const INDEX_EVERY_MS = 3 * 3_600_000;
const RETRY_MS = 6 * 3_600_000;
const KINDS = Object.freeze({ P: 'Purchase', S: 'Sale', SP: 'Partial sale', E: 'Exchange' });
const OWNERS = Object.freeze({ '': 'Self', SP: 'Spouse', JT: 'Joint', DC: 'Dependent child' });
// The Clerk's asset type codes (fd.house.gov/reference/asset-type-codes.aspx), the ones these reports use most.
const ASSET_TYPES = Object.freeze({ ST: 'Stock', OP: 'Options', EF: 'Exchange-traded fund', MF: 'Mutual fund', GS: 'Government security', CS: 'Corporate bond or note',
    CT: 'Cryptocurrency', PS: 'Private stock', OT: 'Other', RP: 'Real estate', OL: 'Partnership', HN: 'Hedge fund', PE: 'Private equity', DB: 'Defined benefit plan',
    BA: 'Bank account', MA: 'Managed account', AB: 'Asset-backed security', FN: 'Fixed annuity', VA: 'Variable annuity', IH: 'Investment fund', '5P': '529 plan', DO: 'Debt owed' });
const TICKER_TYPES = new Set(['ST', 'OP', 'EF', 'MF', 'CT']);
// eFD's words for the same things.
const SENATE_KINDS = Object.freeze({ 'purchase': 'P', 'sale (full)': 'S', 'sale': 'S', 'sale (partial)': 'SP', 'exchange': 'E' });
const SENATE_OWNERS = Object.freeze({ self: '', spouse: 'SP', joint: 'JT', child: 'DC', 'dependent child': 'DC' });
const SENATE_TYPES = Object.freeze({ 'stock': 'ST', 'stock option': 'OP', 'corporate bond': 'CS', 'non-public stock': 'PS', 'cryptocurrency': 'CT', 'mutual fund': 'MF',
    'exchange traded fund': 'EF', 'exchange-traded fund': 'EF', 'other securities': 'OT', 'government security': 'GS' });
const SUFFIX = /^(?:Jr\.?|Sr\.?|II|III|IV|V)$/;
const STATE_SWEEP_MS = 24 * 3_600_000;
const slugOf = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'member';
const titleCase = (s) => String(s || '').toLowerCase().replace(/(^|[\s'-])([a-z])/g, (m, a, b) => a + b.toUpperCase());
const nameOf = (m) => [m.first, m.last, m.suffix].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();

// ── The report's text ──
const ROW = /^\s*(?:(SP|JT|DC)\s{2,})?(\S.*?)\s+(P|S \(partial\)|S|E)\s+(\d{2}\/\d{2}\/\d{4})\s+(\d{2}\/\d{2}\/\d{4})\s*(.*)$/;
const DETAIL = /^\s*[A-Z](?:\s+[A-Z])?\s*:\s/;                  // "F   S   : New", "S   O : …", "D   : …" (the letter-spaced labels)
const HEADER = /^\s*(ID\s+Owner\s+Asset|Type\s+Date|Gains\s*>|\$200\?|Filing ID|Clerk of the House|Name:|Status:|State\/District:)/;

function amountOf(text) {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    const nums = [...t.matchAll(/\$\s?([\d,]+)/g)].map((m) => Number(m[1].replace(/,/g, ''))).filter(Number.isFinite);
    if (!nums.length) return { low: null, high: null, text: t };
    if (/over/i.test(t)) return { low: nums[0] + 1, high: null, text: t };
    return { low: nums[0], high: nums.length > 1 ? nums[1] : null, text: t };
}

function assetOf(text) {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    const type = (t.match(/\[([A-Z0-9]{2})\]/) || [])[1] || null;
    const tickers = [...t.matchAll(/\(([A-Z][A-Z0-9.\-/]{0,9})\)/g)].map((m) => m[1]);
    // Only a security that trades under a ticker carries one; "(GLAS Funds, LP)" or "(LP)" in a fund's name is not one.
    const symbol = tickers.length && (!type || TICKER_TYPES.has(type)) ? tickers[tickers.length - 1].replace('/', '.') : null;
    const name = t.replace(/\[[A-Z0-9]{2}\]/g, '').replace(symbol ? new RegExp(`\\(${tickers[tickers.length - 1].replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}\\)`) : /$^/, '').replace(/\s+/g, ' ').trim().replace(/[\s-]+$/, '');
    return { name: name || t, symbol, type };
}

/** The rows of one periodic transaction report, from pdftotext -layout. { readable, rows: [...] } */
function parsePtr(text) {
    const lines = String(text || '').split(/\r?\n/);
    const words = String(text || '').replace(/\s+/g, '');
    const rows = [];
    for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(ROW);
        if (!m) continue;
        const assetParts = [m[2]];
        const amountParts = [m[6].replace(/\s{2,}\S{0,2}\s*$/, '')];
        // The asset and the amount wrap onto the lines below, in their own columns, until the details or the next row.
        for (let j = i + 1, n = 0; j < lines.length && n < 4; j++) {
            const line = lines[j];
            if (!line.trim()) continue;
            if (ROW.test(line) || DETAIL.test(line) || /^\s*\*/.test(line) || /^\s*[A-Z](\s{2,}[A-Z]){1,2}\s*$/.test(line)) break;
            if (HEADER.test(line)) continue;
            n++;
            const amt = line.match(/^(.*?)(?:\s{2,}|^\s*)((?:Spouse\/DC\s+)?(?:Over\s+)?\$[\d,]+(?:\s*-\s*(?:\$[\d,]+)?)?)\s*$/);
            if (amt) { if (amt[1].trim()) assetParts.push(amt[1].trim()); amountParts.push(amt[2]); } else assetParts.push(line.trim());
        }
        const asset = assetOf(assetParts.join(' '));
        const amount = amountOf(amountParts.join(' '));
        rows.push({
            row_no: rows.length + 1, owner: m[1] || '', asset: asset.name, symbol: asset.symbol, asset_type: asset.type,
            kind: m[3] === 'S (partial)' ? 'SP' : m[3], traded_on: ymd(m[4]), notified_on: ymd(m[5]),
            amount_low: amount.low, amount_high: amount.high, amount_text: amount.text,
        });
    }
    // A scanned paper report has no text layer: pdftotext gives back next to nothing.
    const readable = rows.length > 0 || /Transaction|Periodic|Clerk/i.test(text || '') || words.length > 400;
    return { readable, rows };
}

/** A Senate report's rows, from its table of transactions. { readable, rows }; readable is false without that table. */
function parseSenatePtr(page) {
    const tables = String(page || '').match(/<table[\s\S]*?<\/table>/gi) || [];
    const table = tables.find((t) => /Transaction\s+Date/i.test(t));
    if (!table) return { readable: false, rows: [] };
    const heads = [...(table.match(/<thead[\s\S]*?<\/thead>/i) || [''])[0].matchAll(/<th[^>]*>([\s\S]*?)<\/th>/gi)].map((m) => textOf(m[1]).toLowerCase());
    const col = (name) => heads.indexOf(name);
    const at = { no: col('#'), date: col('transaction date'), owner: col('owner'), ticker: col('ticker'), asset: col('asset name'), type: col('asset type'), kind: col('type'), amount: col('amount') };
    const body = (table.match(/<tbody[\s\S]*?<\/tbody>/i) || [''])[0];
    const rows = [];
    for (const tr of body.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
        const cells = [...tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1]);
        if (cells.length < 6) continue;
        const cell = (k) => (at[k] >= 0 ? textOf(cells[at[k]]) : '');
        const kind = SENATE_KINDS[cell('kind').toLowerCase()];
        if (!kind) continue;
        const typeText = cell('type');
        const type = SENATE_TYPES[typeText.toLowerCase()] || (typeText ? (typeText[0].toUpperCase() + typeText.slice(1).toLowerCase()).slice(0, 40) : null);
        // The asset's name, then eFD's details beneath it (a bond's rate and maturity, an option's strike, a private company).
        const assetHtml = at.asset >= 0 ? cells[at.asset] : '';
        const split = assetHtml.search(/<div/i);
        const name = textOf(split < 0 ? assetHtml : assetHtml.slice(0, split));
        const details = split < 0 ? [] : [...assetHtml.slice(split).matchAll(/<div[^>]*>([\s\S]*?)<\/div>/gi)].map((m) => textOf(m[1])).filter((d) => d && !/^Description:/i.test(d));
        const tick = cell('ticker').toUpperCase();
        const amount = amountOf(cell('amount'));
        rows.push({
            row_no: Number(cell('no')) || rows.length + 1, owner: SENATE_OWNERS[cell('owner').toLowerCase()] ?? '', asset: [name, ...details].join(' · ') || cell('asset'),
            symbol: /^[A-Z][A-Z0-9.-]{0,9}$/.test(tick) ? tick : null, asset_type: type, kind, traded_on: ymd(cell('date')), notified_on: null,
            amount_low: amount.low, amount_high: amount.high, amount_text: amount.text,
        });
    }
    return { readable: true, rows: rows.sort((a, b) => a.row_no - b.row_no) };
}

/** A senator's name for reading, from eFD's "Last, First (Senator)"; the list's own columns when it says only "Senator". */
function senateName({ office, first, last }) {
    const m = String(office || '').match(/^(.+?),\s*(.+?)\s*\((?:Former\s+)?Senator\)$/i);
    if (m) {
        const given = m[2].split(/\s+/);
        const suffixes = given.filter((w) => SUFFIX.test(w));
        return { name: [...given.filter((w) => !SUFFIX.test(w)), m[1].trim(), ...suffixes].join(' ').replace(/\s+/g, ' ').trim(), fromOffice: true };
    }
    const plain = `${first || ''} ${last || ''}`.replace(/\s+/g, ' ').trim();
    return { name: plain === plain.toUpperCase() ? titleCase(plain) : plain, fromOffice: false };
}
const plainName = (s) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t === t.toUpperCase() ? titleCase(t) : t; };
const nameKey = (last, first) => `${plainName(last).toLowerCase()}|${plainName(first).toLowerCase()}`;

// ── A page's cursor: the last row's sort keys (both dates, the report, the row) and the sort they belong to ──
const cursorOf = (sort, x) => Buffer.from(JSON.stringify([sort === 'filed' ? 'f' : 't', x.traded_on, x.filed, x.doc_id, Number(x.row_no)])).toString('base64url');
/** The row a cursor names, or null when it is not one this sort gave out. */
function readCursor(text, sort = 'traded') {
    const s = String(text || '');
    if (!/^[A-Za-z0-9_-]{1,400}$/.test(s)) return null;
    let a;
    try { a = JSON.parse(Buffer.from(s, 'base64url').toString('utf8')); } catch { return null; }
    const str = (v) => typeof v === 'string' && v.length > 0 && v.length <= 64;
    if (!Array.isArray(a) || a.length !== 5 || a[0] !== (sort === 'filed' ? 'f' : 't') || !str(a[1]) || !str(a[2]) || !str(a[3]) || !Number.isInteger(a[4]) || a[4] < 0) return null;
    const out = { traded_on: a[1], filed: a[2], doc_id: a[3], row_no: a[4] };
    return cursorOf(sort, out) === s ? out : null;
}

function createCongress({ store, house = null, senate = null, log = console, years = 2 }) {
    const { db } = store;
    const q = {
        member: db.prepare(`INSERT INTO trade_congress_members (chamber, first_name, last_name, suffix, state_dst, name, slug, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (chamber, last_name, first_name, state_dst) DO UPDATE SET suffix = EXCLUDED.suffix, name = EXCLUDED.name, slug = EXCLUDED.slug, updated_at = EXCLUDED.updated_at RETURNING id`),
        filing: db.prepare(`INSERT INTO trade_congress_filings (doc_id, chamber, member_id, year, filed, url, status) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (doc_id) DO NOTHING RETURNING doc_id`),
        // A senator: the name from eFD's office column wins over the list's own columns (a paper report's).
        senator: db.prepare(`INSERT INTO trade_congress_members (chamber, first_name, last_name, suffix, state_dst, name, slug, updated_at) VALUES ('senate', ?, ?, '', ?, ?, ?, ?)
            ON CONFLICT (chamber, last_name, first_name, state_dst) DO UPDATE SET name = CASE WHEN ?::boolean THEN EXCLUDED.name ELSE trade_congress_members.name END,
                slug = CASE WHEN ?::boolean THEN EXCLUDED.slug ELSE trade_congress_members.slug END, updated_at = EXCLUDED.updated_at RETURNING id`),
        senatorsWithout: db.prepare(`SELECT last_name, first_name FROM trade_congress_members WHERE chamber = 'senate' AND state_dst = ''`),
        senatorState: db.prepare(`UPDATE trade_congress_members m SET state_dst = ? WHERE m.chamber = 'senate' AND m.last_name = ? AND m.first_name = ? AND m.state_dst = ''
            AND NOT EXISTS (SELECT 1 FROM trade_congress_members x WHERE x.chamber = 'senate' AND x.last_name = ? AND x.first_name = ? AND x.state_dst = ?)`),
        row: db.prepare(`INSERT INTO trade_congress_trades (doc_id, row_no, member_id, held_by, asset, symbol, asset_type, kind, traded_on, notified_on, amount_low, amount_high, amount_text)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (doc_id, row_no) DO NOTHING`),
        done: db.prepare('UPDATE trade_congress_filings SET status = ?, row_count = ?, read_at = ?, tries = tries + 1 WHERE doc_id = ?'),
    };
    let indexedAt = 0;
    let sweptAt = -Infinity;
    const senateStates = new Map();   // "last|first" → MT, from searching each state

    /** One year's index: every transaction report's member and filing recorded (new ones are due). */
    async function readIndex(year) {
        const all = await house.index(year);
        let added = 0;
        for (const r of all) {
            if (r.type !== 'P' || !r.filed || !r.last) continue;
            const plain = nameOf(r);
            const name = plain === plain.toUpperCase() ? titleCase(plain) : plain;
            const m = await q.member.get('house', r.first, r.last, r.suffix || '', r.state_dst || '', name, slugOf(name), store.now());
            if (await q.filing.get(`house:${r.doc_id}`, 'house', m.id, year, r.filed, house.reportUrl(year, r.doc_id), 'due')) added++;
        }
        return added;
    }

    /** Every page of eFD's list since a day (100 a page). */
    async function senateList({ since, state = '' }) {
        const out = [];
        for (let start = 0; start < 5000; start += 100) {
            const page = await senate.list({ since, start, state });
            out.push(...page.rows);
            if (page.rows.length < 100 || out.length >= page.total) break;
        }
        return out;
    }

    /** Each state's senators, by searching each state (once a day, only while a senator has no state). */
    async function sweepStates(since) {
        sweptAt = store.now();
        for (const st of senate.STATES) {
            try {
                for (const r of await senateList({ since, state: st })) senateStates.set(nameKey(r.last, r.first), st);
            } catch (err) { log.warn(`[Trade] Senate states (${st}): ${err.message}`); }
        }
    }

    /** The Senate's transaction reports since January of the first year: senators and filings recorded (a paper one as scanned). */
    async function readSenateIndex() {
        const y = new Date(store.now()).getUTCFullYear();
        const since = `${y - years + 1}-01-01`;
        const all = (await senateList({ since })).filter((r) => r.filed && r.last);
        const without = new Set((await q.senatorsWithout.all()).map((m) => nameKey(m.last_name, m.first_name)));
        const unknown = all.some((r) => !senateStates.has(nameKey(r.last, r.first))) || [...without].some((k) => !senateStates.has(k));
        if (unknown && store.now() - sweptAt >= STATE_SWEEP_MS) await sweepStates(since);
        let added = 0;
        for (const r of all) {
            const first = plainName(r.first);
            const lastName = plainName(r.last);
            const st = senateStates.get(nameKey(r.last, r.first)) || '';
            if (st) await q.senatorState.run(st, lastName, first, lastName, first, st);
            const nm = senateName(r);
            const m = await q.senator.get(first, lastName, st, nm.name, slugOf(nm.name), store.now(), nm.fromOffice, nm.fromOffice);
            const year = Number(r.filed.slice(0, 4));
            if (await q.filing.get(`senate:${r.id}`, 'senate', m.id, year, r.filed, senate.reportUrl(r.id, r.kind), r.kind === 'paper' ? 'scanned' : 'due')) added++;
        }
        return added;
    }

    /** One report read and its rows written together; a scanned one is marked scanned. */
    async function readReport(f) {
        const id = f.doc_id.split(':')[1];
        let parsed;
        if (f.chamber === 'senate') {
            parsed = parseSenatePtr(await senate.report(id));
            if (!parsed.readable) throw new Error('the report has no table of transactions');
        } else {
            parsed = parsePtr(await house.report(f.year, id));
            if (!parsed.readable) { await q.done.run('scanned', 0, store.now(), f.doc_id); return { scanned: 1 }; }
        }
        await store.tx(async () => {
            for (const r of parsed.rows) {
                await q.row.run(f.doc_id, r.row_no, f.member_id, r.owner, r.asset.slice(0, 300), r.symbol, r.asset_type, r.kind, r.traded_on, r.notified_on, r.amount_low, r.amount_high, r.amount_text.slice(0, 80));
            }
            await q.done.run('read', parsed.rows.length, store.now(), f.doc_id);
        });
        return { read: 1, rows: parsed.rows.length };
    }

    async function tick({ perTick = 8 } = {}) {
        const out = { indexed: 0, read: 0, rows: 0, scanned: 0, failed: 0 };
        if (!house && !senate) return out;
        if (store.now() - indexedAt >= INDEX_EVERY_MS) {
            const y = new Date(store.now()).getUTCFullYear();
            for (let k = 0; house && k < years; k++) {
                try { out.indexed += await readIndex(y - k); } catch (err) { log.warn(`[Trade] House index ${y - k}: ${err.message}`); }
            }
            if (senate) {
                try { out.indexed += await readSenateIndex(); } catch (err) { log.warn(`[Trade] Senate index: ${err.message}`); }
            }
            indexedAt = store.now();
        }
        const chambers = [house && 'house', senate && 'senate'].filter(Boolean);
        const due = await db.prepare(`SELECT * FROM trade_congress_filings WHERE chamber = ANY(?::text[]) AND (status = 'due' OR (status = 'failed' AND tries < 3 AND read_at < ?))
            ORDER BY filed DESC, doc_id DESC LIMIT ?`).all(chambers, store.now() - RETRY_MS, perTick);
        for (const f of due) {
            try {
                const r = await readReport(f);
                out.read += r.read || 0; out.rows += r.rows || 0; out.scanned += r.scanned || 0;
            } catch (err) {
                out.failed++;
                log.warn(`[Trade] ${f.chamber === 'senate' ? 'Senate' : 'House'} report ${f.doc_id}: ${err.message}`);
                await q.done.run('failed', 0, store.now(), f.doc_id);
            }
        }
        return out;
    }

    // ── Reads ──
    const memberOf = (x) => ({ id: Number(x.member_id || x.id), name: x.name, slug: x.slug, chamber: x.chamber, state_dst: x.state_dst });
    const tradeOf = (x, today = dayOf(store.now())) => ({
        member: memberOf(x), owner: x.held_by, owner_label: OWNERS[x.held_by] || x.held_by, asset: x.asset, symbol: x.symbol || null, asset_type: x.asset_type || null,
        asset_type_label: ASSET_TYPES[x.asset_type] || x.asset_type || null, kind: x.kind, kind_label: KINDS[x.kind] || x.kind, traded_on: x.traded_on, notified_on: x.notified_on,
        filed: x.filed, amount_low: x.amount_low == null ? null : Number(x.amount_low), amount_high: x.amount_high == null ? null : Number(x.amount_high), amount_text: x.amount_text,
        ...dateFields(x, today), report_url: x.url,
    });
    const SELECT = `SELECT t.*, f.filed, f.url, m.name, m.slug, m.chamber, m.state_dst FROM trade_congress_trades t
        JOIN trade_congress_filings f ON f.doc_id = t.doc_id JOIN trade_congress_members m ON m.id = t.member_id`;
    const CHAMBERS = new Set(['house', 'senate']);
    const sideWhere = (side, where) => { if (side === 'P') where.push(`t.kind = 'P'`); else if (side === 'S') where.push(`t.kind IN ('S', 'SP')`); };

    // The order of each sort, every key of it: the first two dates, then the report and its row, so a row has one place.
    // asOf ({ at, kept }, http/as-of.js): only the trades of reports read by then, each as it read then. A trade is
    // written once and never rewritten so far, so nothing before the kept versions can have changed.
    async function select({ limit, offset = 0, side = '', symbol = '', member = null, sort = 'traded', chamber = '', before = null, after = null, asOf = null } = {}) {
        const today = dayOf(asOf ? asOf.at : store.now());
        const effective = orderSql(today);
        const [k1, k2] = sort === 'filed' ? ['f.filed', effective] : [effective, 'f.filed'];
        const where = ["t.traded_on IS NOT NULL AND t.traded_on <> ''"];
        const args = [];
        if (asOf) { where.push(`f.status = 'read' AND f.read_at <= ?`); args.push(asOf.at); }
        sideWhere(side, where);
        if (CHAMBERS.has(chamber)) { where.push('m.chamber = ?'); args.push(chamber); }
        if (symbol) { where.push('t.symbol = ?'); args.push(String(symbol).toUpperCase()); }
        if (member) { where.push('t.member_id = ?'); args.push(Number(member)); }
        if (before) { where.push(`${k1} < ?`); args.push(before); }
        if (after) {   // the rows after the cursor's row, in this order
            const ordered = dateFields(after, today).trade_date_order;
            // If the report date itself is malformed, preserve its existing filed key without guessing a day.
            const [a1, a2] = sort === 'filed' ? [after.filed, ordered || after.filed] : [ordered || after.filed, after.filed];
            where.push(`(${k1} < ? OR (${k1} = ? AND (${k2} < ? OR (${k2} = ? AND (t.doc_id < ? OR (t.doc_id = ? AND t.row_no > ?))))))`);
            args.push(a1, a1, a2, a2, after.doc_id, after.doc_id, after.row_no);
        }
        const rows = await db.prepare(`${asOf ? SELECT.replace(' FROM ', ', f.read_at, ver.as_of_old FROM ') : SELECT}
            ${asOf ? versionJoin('congress', "t.doc_id || ':' || t.row_no") : ''} WHERE ${where.join(' AND ')}
            ORDER BY ${k1} DESC, ${k2} DESC, t.doc_id DESC, t.row_no LIMIT ? OFFSET ?`).all(...(asOf ? [asOf.at] : []), ...args, limit, Math.max(Number(offset) || 0, 0));
        return asOf ? rows.map((x) => ({ ...x, as_of: true })) : rows;
    }
    const clamp = (limit) => Math.min(Math.max(Number(limit) || 50, 1), 200);

    async function recent({ limit = 50, ...rest } = {}) {
        return (await select({ ...rest, limit: clamp(limit) })).map(x => tradeOf(x));
    }

    /** A page of trades and `next`, the cursor for the page after it (null at the end); `cursor` is one readCursor() took back. */
    async function page({ limit = 50, cursor = null, ...rest } = {}) {
        const n = clamp(limit);
        const sort = rest.sort === 'filed' ? 'filed' : 'traded';
        const rows = await select({ ...rest, sort, after: cursor, limit: n + 1 });
        const kept = rows.slice(0, n);
        const last = kept[kept.length - 1];
        const view = (x) => (x.as_of ? { ...tradeOf(restored(x), dayOf(rest.asOf.at)), first_seen_at: iso(x.read_at), changed_since: false } : tradeOf(x));
        return { data: kept.map(view), next: rows.length > n ? cursorOf(sort, last) : null };
    }

    /** The members who traded the most in the last `days`, by count, with their purchases and sales. */
    async function members({ days = 90, limit = 50, chamber = '' } = {}) {
        const today = dayOf(store.now());
        const since = new Date(store.now() - days * 86_400_000).toISOString().slice(0, 10);
        const only = CHAMBERS.has(chamber) ? chamber : null;
        const rows = await db.prepare(`SELECT m.id, m.name, m.slug, m.chamber, m.state_dst, count(*)::int AS trades,
                count(*) FILTER (WHERE t.kind = 'P')::int AS purchases, count(*) FILTER (WHERE t.kind IN ('S', 'SP'))::int AS sales,
                sum(t.amount_low)::bigint AS low, sum(COALESCE(t.amount_high, t.amount_low))::bigint AS high, max(${orderSql(today)}) AS last
              FROM trade_congress_trades t JOIN trade_congress_filings f ON f.doc_id=t.doc_id JOIN trade_congress_members m ON m.id = t.member_id
             WHERE ${orderSql(today)} >= ? AND (?::text IS NULL OR m.chamber = ?) GROUP BY m.id ORDER BY trades DESC, last DESC LIMIT ?`).all(since, only, only, Math.min(Math.max(Number(limit) || 50, 1), 200));
        return rows.map((x) => ({ member: memberOf(x), trades: x.trades, purchases: x.purchases, sales: x.sales, amount_low: Number(x.low || 0), amount_high: Number(x.high || 0), last: x.last }));
    }

    /**
     * The members who reported the most trades late: disclosed more than 45 days after the trade (the STOCK Act's
     * limit), among the trades made in the last `days`; with the latest a trade came and their trades in all.
     */
    async function late({ days = 365, limit = 15 } = {}) {
        const today = dayOf(store.now());
        const since = new Date(store.now() - days * 86_400_000).toISOString().slice(0, 10);
        const elapsed = `(CASE WHEN ${validSql('t.traded_on')} AND ${validSql('f.filed')} AND t.traded_on <= f.filed AND t.traded_on <= '${today}' THEN f.filed::date - t.traded_on::date END)`;
        const rows = await db.prepare(`SELECT m.id, m.name, m.slug, m.chamber, m.state_dst, count(*)::int AS trades,
                count(*) FILTER (WHERE ${elapsed} > 45)::int AS late, max(${elapsed})::int AS worst
              FROM trade_congress_trades t JOIN trade_congress_filings f ON f.doc_id = t.doc_id JOIN trade_congress_members m ON m.id = t.member_id
             WHERE t.traded_on IS NOT NULL AND t.traded_on >= ? AND ${elapsed} IS NOT NULL
             GROUP BY m.id HAVING count(*) FILTER (WHERE ${elapsed} > 45) > 0
             ORDER BY late DESC, worst DESC, m.name LIMIT ?`).all(since, Math.min(Math.max(Number(limit) || 15, 1), 100));
        return rows.map((x) => ({ member: memberOf({ ...x, member_id: x.id }), late: x.late, trades: x.trades, worst_days: x.worst }));
    }

    /** The companies Congress traded the most in the last `days`. */
    async function popular({ days = 30, limit = 20 } = {}) {
        const today = dayOf(store.now());
        const since = new Date(store.now() - days * 86_400_000).toISOString().slice(0, 10);
        const rows = await db.prepare(`SELECT t.symbol, max(t.asset) AS asset, count(*)::int AS trades, count(DISTINCT t.member_id)::int AS members,
                count(*) FILTER (WHERE t.kind = 'P')::int AS purchases, count(*) FILTER (WHERE t.kind IN ('S', 'SP'))::int AS sales
              FROM trade_congress_trades t JOIN trade_congress_filings f ON f.doc_id=t.doc_id WHERE t.symbol IS NOT NULL AND ${orderSql(today)} >= ? GROUP BY t.symbol ORDER BY members DESC, trades DESC, t.symbol LIMIT ?`).all(since, limit);
        return rows;
    }

    async function member(ref) {
        const id = Number((String(ref || '').match(/^(\d{1,12})(?:-|$)/) || [])[1]);
        if (!id) return null;
        const m = await db.prepare('SELECT * FROM trade_congress_members WHERE id = ?').get(id);
        if (!m) return null;
        const trades = await recent({ member: id, limit: 200 });
        const byTicker = await db.prepare(`SELECT t.symbol, max(t.asset) AS asset, count(*)::int AS trades, count(*) FILTER (WHERE t.kind = 'P')::int AS purchases,
                count(*) FILTER (WHERE t.kind IN ('S', 'SP'))::int AS sales, sum(t.amount_low) FILTER (WHERE t.kind = 'P')::bigint AS in_low,
                sum(COALESCE(t.amount_high, t.amount_low)) FILTER (WHERE t.kind = 'P')::bigint AS in_high, sum(t.amount_low) FILTER (WHERE t.kind IN ('S', 'SP'))::bigint AS out_low,
                sum(COALESCE(t.amount_high, t.amount_low)) FILTER (WHERE t.kind IN ('S', 'SP'))::bigint AS out_high, max(${orderSql(dayOf(store.now()))}) AS last
              FROM trade_congress_trades t JOIN trade_congress_filings f ON f.doc_id=t.doc_id WHERE t.member_id = ? AND t.symbol IS NOT NULL GROUP BY t.symbol ORDER BY trades DESC, last DESC LIMIT 100`).all(id);
        const filings = await db.prepare(`SELECT doc_id, filed, url, status, row_count FROM trade_congress_filings WHERE member_id = ? ORDER BY filed DESC LIMIT 100`).all(id);
        const n = (v) => (v == null ? 0 : Number(v));
        return {
            member: memberOf({ ...m, member_id: m.id }), trades,
            by_ticker: byTicker.map((x) => ({ symbol: x.symbol, asset: x.asset, trades: x.trades, purchases: x.purchases, sales: x.sales,
                purchased: { low: n(x.in_low), high: n(x.in_high) }, sold: { low: n(x.out_low), high: n(x.out_high) }, last: x.last })),
            filings: filings.map((f) => ({ doc_id: f.doc_id, filed: f.filed, url: f.url, status: f.status, rows: f.row_count })),
        };
    }

    const symbol = (ticker, { limit = 20 } = {}) => recent({ symbol: ticker, limit });

    async function stats() {
        const s = await db.prepare(`SELECT (SELECT count(*) FROM trade_congress_trades)::int AS trades, (SELECT count(DISTINCT member_id) FROM trade_congress_trades)::int AS members,
            (SELECT count(*) FROM trade_congress_filings WHERE status = 'read')::int AS read, (SELECT count(*) FROM trade_congress_filings WHERE status = 'due')::int AS due,
            (SELECT count(*) FROM trade_congress_filings WHERE status = 'scanned')::int AS scanned, (SELECT max(filed) FROM trade_congress_filings WHERE status = 'read') AS last_filed,
            (SELECT count(DISTINCT t.member_id) FROM trade_congress_trades t JOIN trade_congress_members m ON m.id = t.member_id WHERE m.chamber = 'senate')::int AS senators`).get();
        return s;
    }

    return { tick, readIndex, readSenateIndex, readReport, recent, page, members, popular, late, member, symbol, stats };
}

module.exports = { createCongress, readCursor, parsePtr, parseSenatePtr, senateName, amountOf, assetOf, KINDS, OWNERS, ASSET_TYPES };
