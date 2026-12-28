'use strict';
/**
 * People (12-04; domain/people.js, render/people.js): pages and the API.
 *
 *   GET /people[?q=]                      who sold and bought the most, signals, the newest trades; a name search
 *   GET /p/:cik-:slug, /p/:cik-:slug.json a person: roles, their automatic portfolio, signals, holdings, every row
 *   GET /insiders[.json]?side=&min=&symbol=&before=&cursor=   insider buys and sells on the market, newest first
 *   GET /signals[.json]?kind=&before=&cursor=     signals from the filings
 *   GET /api/v1/people?q=  /api/v1/people/:cik  /api/v1/people/movers?side=&days=  /api/v1/insiders  /api/v1/signals
 *   Lists page by `cursor=` (each answer's `next`, null at the end; a malformed one is a 400); the API also takes
 *   `since=<ISO time>`: only rows first seen at or after it.
 *
 * Information only (ADR-025): nothing here places or takes an order. Handler names say what is shown.
 */
const express = require('express');
const seo = require('openvibe-publishing/seo');
const { define } = require('./routes');
const { ApiError, asApiError } = require('./errors');
const views = require('../render/people');
const { symbolsOf } = require('../render/tickers');
const { STYLES } = views;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const KINDS = ['big_sale', 'stake_sold', 'first_sale', 'cluster_selling', 'own_money_buy'];

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?(?:Z|[+-](\d{2}):(\d{2})))?$/;
const daysIn = (y, m) => (m === 2 ? ((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28) : [4, 6, 9, 11].includes(m) ? 30 : 31);
/**
 * since=<ISO time> → ms; absent → null; anything else is refused. A time needs its zone (Z or an offset).
 * Every field is checked as written before Date.parse, which rolls a day or hour that does not exist into the next
 * (2026-02-31T10:00:00Z would be March 3, 24:00 the next day): the calendar day, leap years included, is the one in
 * the text whatever the offset; hours 00-23, minutes and seconds 00-59, an offset up to 23:59.
 */
function sinceOf(query) {
    if (query.since === undefined) return null;
    const v = String(query.since);
    const m = ISO_RE.exec(v);
    const [y, mo, d, h = 0, mi = 0, s = 0, oh = 0, om = 0] = m ? m.slice(1).map((x) => (x === undefined ? undefined : Number(x))) : [];
    const real = m && mo >= 1 && mo <= 12 && d >= 1 && d <= daysIn(y, mo) && h <= 23 && mi <= 59 && s <= 59 && oh <= 23 && om <= 59;
    const ms = real ? Date.parse(m[4] === undefined ? `${v}T00:00:00Z` : v) : NaN;
    if (!Number.isFinite(ms)) throw new ApiError(400, 'since.invalid', 'since is an ISO time with its zone, such as 2026-12-27T14:30:00Z');
    return ms;
}
const cursorParam = (query) => (query.cursor === undefined ? null : String(query.cursor));
// The day a row sorts by (a trade dated after its own filing sorts by the filing): what before= compares.
const sortDay = (r) => (r.date_suspect ? r.filed : r.date);

function filterOf(query) {
    const side = query.side === 'sales' ? 'sales' : query.side === 'buys' ? 'buys' : 'all';
    const min = [100000, 1000000].includes(Number(query.min)) ? Number(query.min) : 0;
    const symbol = typeof query.symbol === 'string' && /^[A-Za-z0-9.\-]{1,12}$/.test(query.symbol) ? query.symbol.toUpperCase() : null;
    const before = typeof query.before === 'string' && DAY_RE.test(query.before) ? query.before : null;
    return { side, min, symbol, before, codes: side === 'sales' ? ['S'] : side === 'buys' ? ['P'] : ['P', 'S'] };
}

function createPeoplePages(ctx) {
    const { people, instruments, common, urls } = ctx;
    const router = express.Router();
    const listing = (path, words = 200) => seo.evaluate({ state: 'published', visibility: 'public', canonicalUrl: urls.abs(path), wordCount: words }, { policy: { minWords: 0 } });
    const pub = (res, s = 120) => res.set('Cache-Control', `public, max-age=${s}`);

    define(router, 'get', '/people', 'showPeople', async (req, res) => {
        const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
        const [stats, sellers, buyers, signals, newest, found] = await Promise.all([
            people.stats(), people.movers({ side: 'S', limit: 10 }), people.movers({ side: 'P', limit: 10 }), people.recentSignals({ limit: 10 }), people.feed({ limit: 15 }),
            q ? people.search(q) : null,
        ]);
        if (!q) pub(res);
        common.page(req, res, {
            title: q ? `People named ${q}` : 'People and their stocks', canonical: urls.abs('/people'),
            decision: q ? seo.evaluate({ state: 'published', visibility: 'public', canonicalUrl: urls.abs('/people'), wordCount: 0, noindex: true }, { policy: { minWords: 0 } }) : listing('/people'),
            description: 'Chief executives, directors and big owners from SEC filings: what they hold, what they buy and sell, and when they sell off.',
            inlineStyles: [STYLES], body: views.peoplePage({ stats, sellers, buyers, signals, newest, q, found, known: await instruments.existing(symbolsOf(sellers, buyers, signals, newest)) }),
        });
    });

    define(router, 'get', '/p/:ref', 'showPerson', async (req, res) => {
        const ref = String(req.params.ref || '');
        const json = ref.endsWith('.json');
        const key = json ? ref.slice(0, -5) : ref;
        const cik = (key.match(/^(\d{1,10})(?:-[a-z0-9-]*)?$/) || [])[1];
        if (!cik) return common.notFound(req, res);
        const p = await people.person(cik);
        if (!p) return json ? res.status(404).json({ type: 'about:blank', title: 'Not found', status: 404, detail: 'No such person in the filings read so far' }) : common.notFound(req, res, 'Nobody with that SEC number has filed yet.');
        const canonical = `/p/${Number(p.cik)}-${p.slug}`;
        if (ctx.dossiers) p.dossier = await ctx.dossiers.latest('person', p.id).catch(() => null);
        if (json) { pub(res); return res.json(p); }
        if (key !== canonical.slice(3)) return res.redirect(301, canonical);
        if (ctx.news) p.news = await ctx.news.forPerson(p.id).catch(() => []);
        pub(res);
        common.page(req, res, {
            title: `${p.name}: stocks, trades and holdings`, canonical: urls.abs(canonical), decision: listing(canonical, 300),
            description: `${p.name}${p.roles[0] ? `, ${p.roles[0].title || (p.roles[0].director ? 'director' : 'insider')} of ${p.roles[0].issuer}` : ''}: holdings, every trade reported to the SEC, and their portfolio from the filings.`,
            inlineStyles: [STYLES], body: views.personPage({ p, known: await instruments.existing(symbolsOf(p.roles, p.portfolio.positions, p.signals, p.holdings, p.rows)) }),
        });
    });

    const refuse = (res, err) => { const e = asApiError(err); if (!e || e.status !== 400) throw err; res.status(400).type('application/problem+json').json({ type: 'about:blank', title: 'Bad request', status: 400, detail: e.message }); };
    const insiders = async (req) => {
        const f = filterOf(req.query);
        const { rows, next: cursor } = await people.feedPage({ codes: f.codes, symbol: f.symbol, minUsd: f.min, before: f.before, cursor: cursorParam(req.query), limit: 50 });
        return { f, rows, next: cursor ? sortDay(rows[rows.length - 1]) : null, cursor };
    };
    define(router, 'get', '/insiders', 'showInsiderTrades', async (req, res) => {
        let got;
        try { got = await insiders(req); } catch (err) { return common.failure(req, res, err); }
        const { f, rows, cursor } = got;
        pub(res, 60);
        const plain = f.side === 'all' && !f.min && !f.symbol && !f.before;
        common.page(req, res, {
            title: 'Insider trades as they are filed', canonical: urls.abs('/insiders'),
            decision: plain ? listing('/insiders') : seo.evaluate({ state: 'published', visibility: 'public', canonicalUrl: urls.abs('/insiders'), wordCount: 0, noindex: true }, { policy: { minWords: 0 } }),
            description: 'Insider buys and sells on the market from SEC Form 4 filings, newest first: who, which company, how many shares, at what price.',
            inlineStyles: [STYLES], body: views.insidersPage({ rows, filter: f, next: cursor, known: await instruments.existing(symbolsOf(rows, [f])) }),
        });
    });
    define(router, 'get', '/insiders.json', 'showInsiderTradesJson', async (req, res) => {
        let got;
        try { got = await insiders(req); } catch (err) { return refuse(res, err); }
        pub(res, 60);
        res.json({ data: got.rows, next: got.cursor, next_before: got.next });
    });

    const signalsOf = async (req) => {
        const kinds = KINDS.includes(req.query.kind) ? [req.query.kind] : [];
        const before = typeof req.query.before === 'string' && DAY_RE.test(req.query.before) ? req.query.before : null;
        const { list, next: cursor } = await people.signalPage({ kinds, before, cursor: cursorParam(req.query), limit: 50 });
        return { kinds, list, next: cursor ? list[list.length - 1].on : null, cursor };
    };
    define(router, 'get', '/signals', 'showSignals', async (req, res) => {
        let got;
        try { got = await signalsOf(req); } catch (err) { return common.failure(req, res, err); }
        const { kinds, list, cursor: next } = got;
        pub(res, 60);
        common.page(req, res, {
            title: 'Signals from insider filings', canonical: urls.abs('/signals'), decision: kinds.length ? seo.evaluate({ state: 'published', visibility: 'public', canonicalUrl: urls.abs('/signals'), wordCount: 0, noindex: true }, { policy: { minWords: 0 } }) : listing('/signals'),
            description: 'When insiders sell a big share of their stake, sell for the first time in years, sell together, or buy with their own money.',
            inlineStyles: [STYLES], body: views.signalsPage({ list, kinds, next, known: await instruments.existing(symbolsOf(list)) }),
        });
    });
    define(router, 'get', '/news', 'showNews', async (req, res) => {
        const list = ctx.news ? await ctx.news.recent({ limit: 60 }) : [];
        pub(res, 120);
        common.page(req, res, {
            title: 'News about the people and companies moving', canonical: urls.abs('/news'), decision: listing('/news'),
            description: 'News about insiders and companies with fresh signals from SEC filings, as OpenVibe.Exchange search finds it.',
            inlineStyles: [STYLES], body: views.newsPage({ list, known: await instruments.existing(symbolsOf(list.map((n) => n.subject))) }),
        });
    });
    define(router, 'get', '/signals.json', 'showSignalsJson', async (req, res) => {
        let got;
        try { got = await signalsOf(req); } catch (err) { return refuse(res, err); }
        pub(res, 60);
        res.json({ data: got.list, next: got.cursor, next_before: got.next });
    });
    return router;
}

/** The JSON API, under /api/v1 (problem+json errors as the rest of it). */
function createPeopleApi(ctx) {
    const { people } = ctx;
    const router = express.Router();
    const problem = (res, status, detail) => res.status(status).type('application/problem+json').json({ type: 'about:blank', title: status === 404 ? 'Not found' : 'Bad request', status, detail });
    define(router, 'get', '/people', 'listPeople', async (req, res) => {
        const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
        if (!q) return problem(res, 400, 'q names who to find');
        res.json({ data: await people.search(q, Number(req.query.limit) || 20) });
    });
    define(router, 'get', '/people/movers', 'listPeopleMovers', async (req, res) => {
        const side = req.query.side === 'buys' ? 'P' : 'S';
        const days = Math.min(365, Math.max(1, Number(req.query.days) || 30));
        res.json({ side: side === 'P' ? 'buys' : 'sales', days, data: await people.movers({ side, days, limit: Math.min(100, Number(req.query.limit) || 20) }) });
    });
    define(router, 'get', '/people/:cik', 'showPersonApi', async (req, res) => {
        if (!/^\d{1,10}$/.test(String(req.params.cik))) return problem(res, 400, 'a person is their SEC CIK');
        const p = await people.person(req.params.cik);
        return p ? res.json(p) : problem(res, 404, 'No such person in the filings read so far');
    });
    const refusing = (fn) => async (req, res) => {
        try { return await fn(req, res); } catch (err) { const e = asApiError(err); if (!e || e.status !== 400) throw err; return problem(res, 400, e.message); }
    };
    define(router, 'get', '/insiders', 'listInsiderTrades', refusing(async (req, res) => {
        const f = filterOf(req.query);
        const { rows, next } = await people.feedPage({ codes: f.codes, symbol: f.symbol, minUsd: Number(req.query.min_usd) > 0 ? Number(req.query.min_usd) : f.min, before: f.before,
            cursor: cursorParam(req.query), since: sinceOf(req.query), limit: Math.min(200, Number(req.query.limit) || 50) });
        res.json({ data: rows, next, next_before: rows.length ? sortDay(rows[rows.length - 1]) : null });
    }));
    define(router, 'get', '/news', 'listNews', async (req, res) => {
        res.json({ data: ctx.news ? await ctx.news.recent({ limit: Math.min(200, Number(req.query.limit) || 50) }) : [] });
    });
    define(router, 'get', '/signals', 'listSignals', refusing(async (req, res) => {
        const kinds = String(req.query.kind || '').split(',').filter((k) => KINDS.includes(k));
        const { list, next } = await people.signalPage({ kinds, before: DAY_RE.test(String(req.query.before || '')) ? req.query.before : null, cursor: cursorParam(req.query), since: sinceOf(req.query),
            limit: Math.min(200, Number(req.query.limit) || 50) });
        res.json({ data: list, next });
    }));
    return router;
}


module.exports = { createPeoplePages, createPeopleApi, filterOf };
