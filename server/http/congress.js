'use strict';
/**
 * Congress (12-04; domain/congress.js, render/congress.js):
 *   GET /congress (?side=P|S, ?chamber=house|senate, ?page=), /congress/:id-:slug(.json)   the trades; one member's
 *   GET /api/v1/congress/trades (?side, ?chamber, ?symbol, ?member, ?sort=traded|filed, ?limit, ?offset, ?before=YYYY-MM-DD, ?cursor=)
 *       `next` is the cursor of the page after (null at the end): every row once, also when new ones arrive between pages.
 *       before= is the day the sort is by (trade_date_order, or filed with sort=filed): only rows before it.
 *       as_of=<ISO time>: only trades from reports read by then, as they read then (http/as-of.js), with first_seen_at
 *       and changed_since.
 *   GET /api/v1/congress/members (?days, ?chamber), /api/v1/congress/members/:id, /api/v1/congress/popular (?days)
 *   GET /api/v1/congress/late (?days)   members who reported trades more than 45 days after making them
 * Information only (ADR-025).
 */
const express = require('express');
const seo = require('openvibe-publishing/seo');
const { define } = require('./routes');
const views = require('../render/congress');
const { memberRef } = require('../render/entity-views');
const { symbolsOf } = require('../render/tickers');
const people = require('../render/people');
const { FEEDS, trail, profilePage } = require('../render/page-meta');
const { readCursor } = require('../domain/congress');
const { asOfParam } = require('./as-of');
const { asApiError } = require('./errors');
const { nothing } = require('../domain/news-rights');

const PER_PAGE = 50;
const sideOf = (v) => (v === 'P' || v === 'S' ? v : '');
const chamberOf = (v) => (v === 'house' || v === 'senate' ? v : '');
const realDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);

function createCongressPages(ctx) {
    const { congress, instruments, common, urls } = ctx;
    const router = express.Router();
    const listing = (path, words = 200) => seo.evaluate({ state: 'published', visibility: 'public', canonicalUrl: urls.abs(path), wordCount: words }, { policy: { minWords: 0 } });
    define(router, 'get', '/congress', 'showCongress', async (req, res) => {
        const side = sideOf(req.query.side);
        const chamber = chamberOf(req.query.chamber);
        const page = Math.min(Math.max(parseInt(req.query.page, 10) || 1, 1), 200);
        const [trades, popular, members, stats] = await Promise.all([
            congress.recent({ side, chamber, sort: 'filed', limit: PER_PAGE + 1, offset: (page - 1) * PER_PAGE }),
            page === 1 ? congress.popular({ days: 30, limit: 15 }) : [], page === 1 ? congress.members({ days: 90, limit: 15, chamber }) : [], congress.stats(),
        ]);
        const late = page === 1 && !side ? (await congress.late({ days: 365, limit: 10 })).filter((x) => !chamber || x.member.chamber === chamber) : [];
        res.set('Cache-Control', 'public, max-age=300');
        const path = views.listHref({ side, chamber });
        const who = chamber === 'senate' ? 'the Senate' : chamber === 'house' ? 'the House' : 'Congress';
        const decision = listing(path);
        common.page(req, res, {
            title: side === 'P' ? `What ${who} is buying` : side === 'S' ? `What ${who} is selling` : chamber === 'senate' ? 'Senators\' stock trades' : chamber === 'house' ? 'The House\'s stock trades' : 'Congress\'s stock trades',
            canonical: urls.abs(views.listHref({ side, chamber, page })), decision,
            feeds: FEEDS, jsonLd: [trail(decision, [{ name: 'Trade', url: '/' }, { name: 'Congress' }], urls.abs, urls.abs(views.listHref({ side, chamber, page })))].filter(Boolean),
            description: 'What members of the House and senators bought and sold, from their STOCK Act reports: every trade with its range, the most traded companies and the most active members.',
            inlineStyles: [people.STYLES, views.STYLES], body: views.congressPage({ trades: trades.slice(0, PER_PAGE), more: trades.length > PER_PAGE, popular, members, stats, late, side, chamber, page,
                known: await instruments.existing(symbolsOf(trades, popular)) }),
        });
    });
    define(router, 'get', '/congress/:ref', 'showCongressMember', async (req, res) => {
        const ref = String(req.params.ref || '');
        const json = ref.endsWith('.json');
        const key = json ? ref.slice(0, -5) : ref;
        if (!/^\d{1,12}(-[a-z0-9-]*)?$/.test(key)) return common.notFound(req, res);
        const d = await congress.member(key);
        if (!d) return json ? res.status(404).json({ type: 'about:blank', title: 'Not found', status: 404, detail: 'No such member here' }) : common.notFound(req, res, 'No member by that number has reported a trade here.');
        const canonical = views.memberHref(d.member);
        const news = async (use) => (ctx.news ? ctx.news.forMember(d.member.id, 8, use).catch(() => nothing()) : nothing());
        const dossier = ctx.dossiers ? await ctx.dossiers.latest('congress', d.member.id).catch(() => null) : null;
        res.set('Cache-Control', 'public, max-age=300');
        if (json) { const n = await news('pass_on'); return res.json({ ...d, news: n.data, news_left_out: n.left_out, dossier }); }
        if (key !== canonical.slice('/congress/'.length)) return res.redirect(301, canonical);
        const decision = listing(canonical, 300);
        const here = urls.abs(canonical);
        common.page(req, res, {
            title: `${d.member.name}: stock trades`, canonical: here, decision,
            description: `${d.member.name} (${views.seat(d.member)}): every stock trade reported under the STOCK Act, by company, with each range and report.`,
            feeds: FEEDS,
            jsonLd: [profilePage({ name: d.member.name, url: here }), trail(decision, [{ name: 'Trade', url: '/' }, { name: 'Congress', url: '/congress' }, { name: d.member.name }], urls.abs, here)].filter(Boolean),
            viewOpen: memberRef(d.member), inlineStyles: [people.STYLES, views.STYLES], body: views.memberPage({ d, news: await news('show'), dossier, known: await instruments.existing(symbolsOf(d.trades, d.by_ticker)) }),
        });
    });
    return router;
}

function createCongressApi(ctx) {
    const { congress } = ctx;
    const router = express.Router();
    const problem = (res, status, detail) => res.status(status).type('application/problem+json').json({ type: 'about:blank', title: status === 404 ? 'Not found' : 'Bad request', status, detail });
    const days = (v, d) => Math.min(Math.max(parseInt(v, 10) || d, 1), 730);
    define(router, 'get', '/congress/trades', 'listCongressTrades', async (req, res) => {
        const symbol = String(req.query.symbol || '');
        if (symbol && !/^[A-Za-z0-9.-]{1,16}$/.test(symbol)) return problem(res, 400, 'symbol is a ticker');
        const member = req.query.member == null ? null : Number(req.query.member);
        if (member != null && !(Number.isInteger(member) && member > 0)) return problem(res, 400, 'member is a member id');
        const sort = req.query.sort === 'filed' ? 'filed' : 'traded';
        const before = req.query.before == null ? null : String(req.query.before);
        if (before != null && !realDay(before)) return problem(res, 400, 'before is a day, like 2026-11-01');
        const cursor = req.query.cursor == null ? null : readCursor(String(req.query.cursor), sort);
        if (req.query.cursor != null && !cursor) return problem(res, 400, `cursor is not one this list gave out for sort=${sort}: start again without it, or pass the "next" of the page before`);
        let asOf;
        try { asOf = await asOfParam(req.query, ctx.store); } catch (err) { const e = asApiError(err); if (!e || e.status !== 400) throw err; return problem(res, 400, e.message); }
        res.set('Cache-Control', 'public, max-age=300');
        const page = await congress.page({ side: sideOf(req.query.side), chamber: chamberOf(req.query.chamber), symbol, member, sort, before, cursor, asOf,
            limit: Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200), offset: Math.max(parseInt(req.query.offset, 10) || 0, 0) });
        res.json({ data: page.data, next: page.next });
    });
    define(router, 'get', '/congress/members', 'listCongressMembers', async (req, res) => {
        res.set('Cache-Control', 'public, max-age=300');
        res.json({ days: days(req.query.days, 90), data: await congress.members({ days: days(req.query.days, 90), limit: 100, chamber: chamberOf(req.query.chamber) }) });
    });
    define(router, 'get', '/congress/members/:id', 'showCongressMemberApi', async (req, res) => {
        if (!/^\d{1,12}$/.test(String(req.params.id))) return problem(res, 400, 'a member is its id');
        const d = await congress.member(req.params.id);
        return d ? res.json(d) : problem(res, 404, 'No such member here');
    });
    define(router, 'get', '/congress/late', 'listCongressLate', async (req, res) => {
        res.set('Cache-Control', 'public, max-age=300');
        res.json({ days: days(req.query.days, 365), limit_days: 45, data: await congress.late({ days: days(req.query.days, 365), limit: 100 }) });
    });
    define(router, 'get', '/congress/popular', 'listCongressPopular', async (req, res) => {
        res.set('Cache-Control', 'public, max-age=300');
        res.json({ days: days(req.query.days, 30), data: await congress.popular({ days: days(req.query.days, 30), limit: 50 }) });
    });
    return router;
}

module.exports = { createCongressPages, createCongressApi };
