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
    '/documents': ['form', 'item', 'cursor', 'limit'],
    '/releases': ['from', 'to', 'cursor', 'limit'],
    '/archive/index.json': [],
    '/archive/:kind/:file': [],
});

/**
 * What each parameter asks, in a few plain words: /openapi.json describes every list's parameters from LISTS and these
 * words (http/openapi.js), so a parameter added above is in the document too. test/openapi-json.test.js asks for one
 * line per name.
 */
const ABOUT = Object.freeze({
    limit: 'At most this many rows.',
    offset: 'Skip this many rows first.',
    metric: 'Only this metric.',
    before: 'Only rows before this day (YYYY-MM-DD) or point.',
    q: 'A name, or part of one.',
    side: 'Which side: buys or sales (P or S on Congress trades).',
    days: 'Over the last this many days.',
    min: 'Only trades of at least 100000 or 1000000 dollars.',
    min_usd: 'Only trades of at least this many dollars.',
    symbol: 'Only this ticker.',
    cursor: 'The "next" of the page before: go on where it ended.',
    since: 'Only rows first seen at or after this ISO time (with its zone).',
    as_of: 'What Trade knew at this ISO time (at least a minute past): only rows first seen by then, as they read then.',
    // The day file's path parameter (/archive/:kind/:file, with kind above); openapi.js describes it from here.
    file: 'A finished UTC day as <YYYY-MM-DD>.ndjson.gz.',
    kind: 'Which kind (quotes: crypto, commodity or equity; signals: one or more signal kinds, comma-separated; day files: filing, insider, signal, congress, news, release or document).',
    sort: 'The order of the rows.',
    range: 'How far back: 1d, 7d, 30d, 1y or all.',
    chamber: 'house or senate.',
    member: 'Only this member (their id).',
    from: 'Only releases planned at or after this UTC day (YYYY-MM-DD) or ISO time.',
    to: 'Only releases planned before this UTC day or ISO time.',
    after: 'The "next" of the answer before: only what is newer.',
    kinds: 'Only these kinds, comma-separated: filing, insider, signal, congress.',
    symbols: 'Only these tickers, comma-separated (at most 100).',
    wait: 'When nothing is new yet, wait up to this many seconds (at most 25) for the next row.',
    form: 'Only this SEC form type, such as 8-K or 10-K.',
    item: 'Only 8-K filings with this item number, such as 2.02.',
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

module.exports = { knownParams, LISTS, ABOUT, listOf };
