'use strict';
/**
 * Times in a query (12-28): since= on the insiders and signals lists, and as_of= on /api/v1/insiders, /signals,
 * /congress/trades and /changes: what Trade knew at a moment (migrations/0026_as_of.sql).
 *
 * as_of answers only with rows Trade had first seen and stored at or before that moment, each as it read then: a row
 * rewritten later shows the value it had (trade_row_versions), and a row that may have been rewritten before Trade kept
 * earlier values says `changed_since: true` instead of guessing. The moment must be at least a minute past, so a row
 * written in a transaction still open at that moment cannot arrive in the answer later: the same question gives the
 * same answer today and next month.
 */
const { ApiError } = require('./errors');

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?(?:Z|[+-](\d{2}):(\d{2})))?$/;
const daysIn = (y, m) => (m === 2 ? ((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28) : [4, 6, 9, 11].includes(m) ? 30 : 31);
const SETTLE_MS = 60_000;
const KEPT = 'versions.since';

/**
 * query[name] as an ISO time → ms; absent → null; anything else is refused (400 `<name>.invalid`). A time needs its
 * zone (Z or an offset); a bare day is its UTC midnight. Every field is checked as written before Date.parse, which
 * rolls a day or hour that does not exist into the next (2026-02-31T10:00:00Z would be March 3, 24:00 the next day):
 * the calendar day, leap years included, is the one in the text whatever the offset; hours 00-23, minutes and seconds
 * 00-59, an offset up to 23:59.
 */
function timeParam(query, name) {
    if (query[name] === undefined) return null;
    const v = String(query[name]);
    const m = ISO_RE.exec(v);
    const [y, mo, d, h = 0, mi = 0, s = 0, oh = 0, om = 0] = m ? m.slice(1).map((x) => (x === undefined ? undefined : Number(x))) : [];
    const real = m && mo >= 1 && mo <= 12 && d >= 1 && d <= daysIn(y, mo) && h <= 23 && mi <= 59 && s <= 59 && oh <= 23 && om <= 59;
    const ms = real ? Date.parse(m[4] === undefined ? `${v}T00:00:00Z` : v) : NaN;
    if (!Number.isFinite(ms)) throw new ApiError(400, `${name}.invalid`, `${name} is an ISO time with its zone, such as 2026-12-27T14:30:00Z`);
    return ms;
}

/**
 * as_of= → { at, kept } or null. kept: since when Trade keeps a row's earlier values (the migration's moment; a row
 * known before it may have been rewritten without a trace). Throws 400 as_of.invalid or as_of.too_recent.
 */
async function asOfParam(query, store) {
    const at = timeParam(query, 'as_of');
    if (at == null) return null;
    if (at > store.now() - SETTLE_MS) {
        throw new ApiError(400, 'as_of.too_recent', 'as_of is a moment at least a minute past: what is still being written could change the answer');
    }
    const r = await store.db.prepare('SELECT cursor FROM trade_sync_state WHERE name = ?').get(KEPT);
    return { at, kept: r ? Number(r.cursor) : Infinity };
}

/**
 * SQL for the row's value as it stood at the moment (the first value kept after it), as column as_of_old; its one
 * parameter is the moment. kind and ref as in trade_row_versions.
 */
const versionJoin = (kind, ref) => `LEFT JOIN LATERAL (SELECT v.old AS as_of_old FROM trade_row_versions v
    WHERE v.kind = '${kind}' AND v.ref = ${ref} AND v.until > ? ORDER BY v.until, v.id LIMIT 1) ver ON true`;
/** A row read with versionJoin, with its own columns as they stood then. */
const restored = (r) => {
    const { as_of_old: old, ...row } = r;
    return old ? { ...row, ...(typeof old === 'string' ? JSON.parse(old) : old) } : row;
};

module.exports = { timeParam, asOfParam, versionJoin, restored, SETTLE_MS };
