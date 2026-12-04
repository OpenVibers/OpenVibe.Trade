'use strict';
/**
 * Congress (12-04; migration 0016): members of the House and their trades from the periodic transaction reports they
 * file with the Clerk (clients/house.js). The STOCK Act gives a member 45 days from a trade; amounts are ranges.
 *
 *   tick({ perTick })      the indexes (every few hours), then up to perTick reports read, the newest first
 *   parsePtr(text)         a report's rows from pdftotext -layout: owner, asset, ticker, type, dates, amount range
 *   recent(), members(), member(ref), symbol(ticker), popular(), stats()
 *
 * Rows are read as written. A report with no text is a scanned paper report: recorded as scanned, linked, not guessed.
 */
const { ymd } = require('../clients/house');

const INDEX_EVERY_MS = 3 * 3_600_000;
const RETRY_MS = 6 * 3_600_000;
const KINDS = Object.freeze({ P: 'Purchase', S: 'Sale', SP: 'Partial sale', E: 'Exchange' });
const OWNERS = Object.freeze({ '': 'Self', SP: 'Spouse', JT: 'Joint', DC: 'Dependent child' });
// The Clerk's asset type codes (fd.house.gov/reference/asset-type-codes.aspx), the ones these reports use most.
const ASSET_TYPES = Object.freeze({ ST: 'Stock', OP: 'Options', EF: 'Exchange-traded fund', MF: 'Mutual fund', GS: 'Government security', CS: 'Corporate bond or note',
    CT: 'Cryptocurrency', PS: 'Private stock', OT: 'Other', RP: 'Real estate', OL: 'Partnership', HN: 'Hedge fund', PE: 'Private equity', DB: 'Defined benefit plan',
    BA: 'Bank account', MA: 'Managed account', AB: 'Asset-backed security', FN: 'Fixed annuity', VA: 'Variable annuity', IH: 'Investment fund', '5P': '529 plan', DO: 'Debt owed' });
const TICKER_TYPES = new Set(['ST', 'OP', 'EF', 'MF', 'CT']);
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

function createCongress({ store, house = null, log = console, years = 2 }) {
    const { db } = store;
    const q = {
        member: db.prepare(`INSERT INTO trade_congress_members (chamber, first_name, last_name, suffix, state_dst, name, slug, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (chamber, last_name, first_name, state_dst) DO UPDATE SET suffix = EXCLUDED.suffix, name = EXCLUDED.name, slug = EXCLUDED.slug, updated_at = EXCLUDED.updated_at RETURNING id`),
        filing: db.prepare(`INSERT INTO trade_congress_filings (doc_id, chamber, member_id, year, filed, url) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (doc_id) DO NOTHING RETURNING doc_id`),
        row: db.prepare(`INSERT INTO trade_congress_trades (doc_id, row_no, member_id, held_by, asset, symbol, asset_type, kind, traded_on, notified_on, amount_low, amount_high, amount_text)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (doc_id, row_no) DO NOTHING`),
        done: db.prepare('UPDATE trade_congress_filings SET status = ?, row_count = ?, read_at = ?, tries = tries + 1 WHERE doc_id = ?'),
    };
    let indexedAt = 0;

    /** One year's index: every transaction report's member and filing recorded (new ones are due). */
    async function readIndex(year) {
        const all = await house.index(year);
        let added = 0;
        for (const r of all) {
            if (r.type !== 'P' || !r.filed || !r.last) continue;
            const plain = nameOf(r);
            const name = plain === plain.toUpperCase() ? titleCase(plain) : plain;
            const m = await q.member.get('house', r.first, r.last, r.suffix || '', r.state_dst || '', name, slugOf(name), store.now());
            if (await q.filing.get(`house:${r.doc_id}`, 'house', m.id, year, r.filed, house.reportUrl(year, r.doc_id))) added++;
        }
        return added;
    }

    /** One report read and its rows written together; a scanned one is marked scanned. */
    async function readReport(f) {
        const id = f.doc_id.split(':')[1];
        const text = await house.report(f.year, id);
        const parsed = parsePtr(text);
        if (!parsed.readable) { await q.done.run('scanned', 0, store.now(), f.doc_id); return { scanned: 1 }; }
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
        if (!house) return out;
        if (store.now() - indexedAt >= INDEX_EVERY_MS) {
            const y = new Date(store.now()).getUTCFullYear();
            for (let k = 0; k < years; k++) {
                try { out.indexed += await readIndex(y - k); } catch (err) { log.warn(`[Trade] House index ${y - k}: ${err.message}`); }
            }
            indexedAt = store.now();
        }
        const due = await db.prepare(`SELECT * FROM trade_congress_filings WHERE status = 'due' OR (status = 'failed' AND tries < 3 AND read_at < ?)
            ORDER BY filed DESC, doc_id DESC LIMIT ?`).all(store.now() - RETRY_MS, perTick);
        for (const f of due) {
            try {
                const r = await readReport(f);
                out.read += r.read || 0; out.rows += r.rows || 0; out.scanned += r.scanned || 0;
            } catch (err) {
                out.failed++;
                log.warn(`[Trade] House report ${f.doc_id}: ${err.message}`);
                await q.done.run('failed', 0, store.now(), f.doc_id);
            }
        }
        return out;
    }

    // ── Reads ──
    const memberOf = (x) => ({ id: Number(x.member_id || x.id), name: x.name, slug: x.slug, chamber: x.chamber, state_dst: x.state_dst });
    const tradeOf = (x) => ({
        member: memberOf(x), owner: x.held_by, owner_label: OWNERS[x.held_by] || x.held_by, asset: x.asset, symbol: x.symbol || null, asset_type: x.asset_type || null,
        asset_type_label: ASSET_TYPES[x.asset_type] || x.asset_type || null, kind: x.kind, kind_label: KINDS[x.kind] || x.kind, traded_on: x.traded_on, notified_on: x.notified_on,
        filed: x.filed, amount_low: x.amount_low == null ? null : Number(x.amount_low), amount_high: x.amount_high == null ? null : Number(x.amount_high), amount_text: x.amount_text,
        days_to_file: x.traded_on && x.filed ? Math.round((Date.parse(x.filed) - Date.parse(x.traded_on)) / 86_400_000) : null, report_url: x.url,
    });
    const SELECT = `SELECT t.*, f.filed, f.url, m.name, m.slug, m.chamber, m.state_dst FROM trade_congress_trades t
        JOIN trade_congress_filings f ON f.doc_id = t.doc_id JOIN trade_congress_members m ON m.id = t.member_id`;
    const sideWhere = (side, where) => { if (side === 'P') where.push(`t.kind = 'P'`); else if (side === 'S') where.push(`t.kind IN ('S', 'SP')`); };

    async function recent({ limit = 50, offset = 0, side = '', symbol = '', member = null, sort = 'traded' } = {}) {
        const where = ['t.traded_on IS NOT NULL'];
        const args = [];
        sideWhere(side, where);
        if (symbol) { where.push('t.symbol = ?'); args.push(String(symbol).toUpperCase()); }
        if (member) { where.push('t.member_id = ?'); args.push(Number(member)); }
        const rows = await db.prepare(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY ${sort === 'filed' ? 'f.filed DESC, t.traded_on DESC' : 't.traded_on DESC, f.filed DESC'}, t.doc_id DESC, t.row_no LIMIT ? OFFSET ?`)
            .all(...args, Math.min(Math.max(Number(limit) || 50, 1), 200), Math.max(Number(offset) || 0, 0));
        return rows.map(tradeOf);
    }

    /** The members who traded the most in the last `days`, by count, with their purchases and sales. */
    async function members({ days = 90, limit = 50 } = {}) {
        const since = new Date(store.now() - days * 86_400_000).toISOString().slice(0, 10);
        const rows = await db.prepare(`SELECT m.id, m.name, m.slug, m.chamber, m.state_dst, count(*)::int AS trades,
                count(*) FILTER (WHERE t.kind = 'P')::int AS purchases, count(*) FILTER (WHERE t.kind IN ('S', 'SP'))::int AS sales,
                sum(t.amount_low)::bigint AS low, sum(COALESCE(t.amount_high, t.amount_low))::bigint AS high, max(t.traded_on) AS last
              FROM trade_congress_trades t JOIN trade_congress_members m ON m.id = t.member_id
             WHERE t.traded_on >= ? GROUP BY m.id ORDER BY trades DESC, last DESC LIMIT ?`).all(since, Math.min(Math.max(Number(limit) || 50, 1), 200));
        return rows.map((x) => ({ member: memberOf(x), trades: x.trades, purchases: x.purchases, sales: x.sales, amount_low: Number(x.low || 0), amount_high: Number(x.high || 0), last: x.last }));
    }

    /** The companies Congress traded the most in the last `days`. */
    async function popular({ days = 30, limit = 20 } = {}) {
        const since = new Date(store.now() - days * 86_400_000).toISOString().slice(0, 10);
        const rows = await db.prepare(`SELECT t.symbol, max(t.asset) AS asset, count(*)::int AS trades, count(DISTINCT t.member_id)::int AS members,
                count(*) FILTER (WHERE t.kind = 'P')::int AS purchases, count(*) FILTER (WHERE t.kind IN ('S', 'SP'))::int AS sales
              FROM trade_congress_trades t WHERE t.symbol IS NOT NULL AND t.traded_on >= ? GROUP BY t.symbol ORDER BY members DESC, trades DESC, t.symbol LIMIT ?`).all(since, limit);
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
                sum(COALESCE(t.amount_high, t.amount_low)) FILTER (WHERE t.kind IN ('S', 'SP'))::bigint AS out_high, max(t.traded_on) AS last
              FROM trade_congress_trades t WHERE t.member_id = ? AND t.symbol IS NOT NULL GROUP BY t.symbol ORDER BY trades DESC, last DESC LIMIT 100`).all(id);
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
            (SELECT count(*) FROM trade_congress_filings WHERE status = 'scanned')::int AS scanned, (SELECT max(filed) FROM trade_congress_filings WHERE status = 'read') AS last_filed`).get();
        return s;
    }

    return { tick, readIndex, readReport, recent, members, popular, member, symbol, stats };
}

module.exports = { createCongress, parsePtr, amountOf, assetOf, KINDS, OWNERS, ASSET_TYPES };
