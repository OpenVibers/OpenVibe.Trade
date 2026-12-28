'use strict';
/**
 * Every empty public list says why (12-28; common.empty-reason@1 and trade.public-read-result@1, openvibe-contracts
 * 0.517.0): next to an empty list, empty_reason is one of
 *   withheld       Trade has it, but its source's terms keep it from programs (quotes, price history): the source's own
 *                  sentence from openvibe-sdk/data-rights is the note;
 *   none_found     Trade looked and nothing matches the question (a filter, a later page, a moment, a window of days);
 *   not_collected  Trade has not read anything of this kind from its source yet;
 * and empty_note one sentence a person can read. A list with rows carries neither.
 *
 * explainEmpty() is mounted once on /api/v1 (app.js) and answers for the public lists of http/known-params.js; a
 * route that knows better says so first with explain(res, reason, note). server/mcp.js uses explained() the same way.
 */
const { listOf } = require('./known-params');

const ROWS = ['data', 'instruments', 'points', 'observations', 'documents', 'sources', 'changes'];
const NOTES = Object.freeze({
    none_found: 'Trade looked, and nothing matches what was asked.',
    not_collected: 'Trade has not read any of this from its source yet.',
});
// Parameters that shape a list without narrowing what is asked for.
const SHAPES = new Set(['limit', 'offset', 'sort', 'range', 'wait']);
// Lists whose plain address is already a question (a window of days, one company, who chose to show): empty is none_found.
const ASKS = new Set(['/people/movers', '/congress/members', '/congress/late', '/congress/popular', '/holders/:symbol', '/portfolios/leaderboard']);

/** body with empty_reason and empty_note when its list is empty and it does not say why yet; else body itself. */
function explained(body, { asked = false, reason = null, note = null } = {}) {
    if (!body || typeof body !== 'object' || Array.isArray(body) || body.empty_reason) return body;
    const rows = ROWS.find((k) => Array.isArray(body[k]));
    if (!rows || body[rows].length) return body;
    const why = reason || (asked ? 'none_found' : 'not_collected');
    return { ...body, empty_reason: why, empty_note: String(note || NOTES[why] || NOTES.none_found).slice(0, 300) };
}

/** A route's own reason for an empty answer (withheld with the source's sentence), read when it answers. */
function explain(res, reason, note = null) {
    res.locals.emptyReason = { reason, note };
}

function explainEmpty() {
    return function explainEmptyLists(req, res, next) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return next();
        const list = listOf(req.path);
        if (!list) return next();
        const json = res.json.bind(res);
        res.json = (body) => {
            if (res.statusCode >= 300) return json(body);
            // A later page that is empty was looked for and not found, whatever the first one holds.
            const asked = ASKS.has(list.path) || Number(req.query.offset) > 0 || Object.entries(req.query).some(([k, v]) => !SHAPES.has(k) && list.known.has(k) && v !== '');
            return json(explained(body, { asked, ...(res.locals.emptyReason || {}) }));
        };
        next();
    };
}

module.exports = { explainEmpty, explain, explained, NOTES, SHAPES };
