'use strict';
/**
 * The query parameters each public /api/v1 list reads (12-28). A parameter a list does not know answers 400 with its
 * name and the ones it knows, instead of being ignored: a typo (?symbl=AAPL) or a filter that is not there
 * (?asof=) no longer looks like an answer to it. Mounted once on /api/v1, before the API routers (app.js).
 *
 * Let through without a word: what browsers and links add (utm_*, fbclid, gclid, ref) and a cache-busting `_`.
 * Not checked: pages for people, one item's address (/instruments/:symbol), private lists and anything not below.
 * A route that starts to read a parameter adds it here too (test/known-params.test.js reads this table).
 */
const contracts = require('openvibe-contracts');

const LISTS = Object.freeze({
    '/instruments': ['limit', 'offset'],
    '/instruments/:symbol/observations': ['metric', 'before', 'limit'],
    '/instruments/:symbol/documents': ['limit', 'offset'],
    '/sources': [],
    '/people': ['q', 'limit'],
    '/people/movers': ['side', 'days', 'limit'],
    // cursor and since: the insiders and signals cursor (claude/insiders-cursor) reads them.
    '/insiders': ['side', 'min', 'min_usd', 'symbol', 'before', 'limit', 'cursor', 'since', 'as_of'],
    '/signals': ['kind', 'before', 'limit', 'cursor', 'since', 'as_of'],
    '/news': ['limit'],
    '/quotes': ['kind', 'sort', 'limit'],
    '/history/:symbol': ['range'],
    '/funds': [],
    '/holders/:symbol': [],
    '/games': [],
    '/games/:game': ['sort', 'q', 'limit', 'offset'],
    '/congress/trades': ['side', 'chamber', 'symbol', 'member', 'sort', 'limit', 'offset', 'before', 'cursor', 'as_of'],
    '/congress/members': ['days', 'chamber'],
    '/congress/late': ['days'],
    '/congress/popular': ['days'],
    '/portfolios/leaderboard': ['limit'],
    '/changes': ['after', 'kinds', 'symbols', 'limit', 'wait', 'as_of'],
});

const PASS = new Set(['_', 'fbclid', 'gclid', 'ref']);
const passes = (name) => PASS.has(name) || name.startsWith('utm_');
const TABLE = Object.entries(LISTS).map(([path, known]) => ({
    path, known: new Set(known),
    re: new RegExp(`^${path.replace(/:[a-z]+/g, '[^/]+')}/?$`),
}));

/** The list a path under /api/v1 is ({ path, known }), or null. */
const listOf = (path) => TABLE.find((x) => x.re.test(path)) || null;

function knownParams() {
    return function refuseUnknownParams(req, res, next) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return next();
        const at = req.url.indexOf('?');
        if (at < 0) return next();
        const list = listOf(req.path);
        if (!list) return next();
        const unknown = [...new Set([...new URLSearchParams(req.url.slice(at + 1)).keys()])].filter((k) => !list.known.has(k) && !passes(k));
        if (!unknown.length) return next();
        const known = [...list.known];
        const names = unknown.map((k) => JSON.stringify(k.slice(0, 40))).join(', ');
        const detail = `/api/v1${list.path} does not know ${unknown.length > 1 ? 'the parameters' : 'the parameter'} ${names}. `
            + (known.length ? `It knows: ${known.join(', ')}.` : 'It takes no parameters.');
        contracts.http.sendProblem(res, 400, 'query.unknown_parameter', { detail, ctx: req.ov, extra: { unknown: unknown.map((k) => k.slice(0, 40)), known } });
    };
}

module.exports = { knownParams, LISTS, listOf };
