'use strict';
/**
 * Funds (12-04; domain/funds.js, render/funds.js):
 *   GET /funds, /f/:cik-:slug(.json)            the funds; one fund's holdings and changes
 *   GET /api/v1/funds, /api/v1/funds/:cik, /api/v1/holders/:symbol
 * Information only (ADR-025).
 */
const express = require('express');
const seo = require('openvibe-publishing/seo');
const { define } = require('./routes');
const views = require('../render/funds');
const { fundRef } = require('../render/entity-views');
const { symbolsOf } = require('../render/tickers');
const people = require('../render/people');
const { FEEDS, trail } = require('../render/page-meta');

function createFundsPages(ctx) {
    const { funds, instruments, common, urls } = ctx;
    const router = express.Router();
    const listing = (path, words = 200) => seo.evaluate({ state: 'published', visibility: 'public', canonicalUrl: urls.abs(path), wordCount: words }, { policy: { minWords: 0 } });
    define(router, 'get', '/funds', 'showFunds', async (req, res) => {
        res.set('Cache-Control', 'public, max-age=300');
        const decision = listing('/funds');
        common.page(req, res, {
            title: 'What the famous funds own', canonical: urls.abs('/funds'), decision,
            description: 'Berkshire Hathaway, Bridgewater, ARK, Pershing Square and more: their portfolios from SEC Form 13F and what changed since the quarter before.',
            feeds: FEEDS, jsonLd: [trail(decision, [{ name: 'Trade', url: '/' }, { name: 'Funds' }], urls.abs, urls.abs('/funds'))].filter(Boolean),
            inlineStyles: [people.STYLES, views.STYLES], body: views.fundsPage({ list: await funds.list() }),
        });
    });
    define(router, 'get', '/f/:ref', 'showFund', async (req, res) => {
        const ref = String(req.params.ref || '');
        const json = ref.endsWith('.json');
        const key = json ? ref.slice(0, -5) : ref;
        if (!/^\d{1,10}(-[a-z0-9-]*)?$/.test(key)) return common.notFound(req, res);
        const f = await funds.fund(key);
        if (!f) return json ? res.status(404).json({ type: 'about:blank', title: 'Not found', status: 404, detail: 'No such fund here' }) : common.notFound(req, res, 'That fund is not one Trade follows.');
        const canonical = `/f/${Number(f.cik)}-${f.slug}`;
        res.set('Cache-Control', 'public, max-age=300');
        if (json) return res.json(f);
        if (key !== canonical.slice(3)) return res.redirect(301, canonical);
        const decision = listing(canonical, 300);
        common.page(req, res, {
            title: `${f.label}${f.manager ? ` (${f.manager})` : ''}: holdings`, canonical: urls.abs(canonical), decision,
            description: `${f.label}'s portfolio from SEC Form 13F${f.report ? ` for the quarter to ${f.report.period}` : ''}: every holding, its weight, and what was bought and sold.`,
            feeds: FEEDS, jsonLd: [trail(decision, [{ name: 'Trade', url: '/' }, { name: 'Funds', url: '/funds' }, { name: f.label }], urls.abs, urls.abs(canonical))].filter(Boolean),
            viewOpen: fundRef(f), inlineStyles: [people.STYLES, views.STYLES], body: views.fundPage({ f, known: await instruments.existing(symbolsOf(f.positions, f.sold_out)) }),
        });
    });
    return router;
}

function createFundsApi(ctx) {
    const { funds } = ctx;
    const router = express.Router();
    const problem = (res, status, detail) => res.status(status).type('application/problem+json').json({ type: 'about:blank', title: status === 404 ? 'Not found' : 'Bad request', status, detail });
    define(router, 'get', '/funds', 'listFunds', async (req, res) => { res.set('Cache-Control', 'public, max-age=300'); res.json({ data: await funds.list() }); });
    define(router, 'get', '/funds/:cik', 'showFundApi', async (req, res) => {
        if (!/^\d{1,10}$/.test(String(req.params.cik))) return problem(res, 400, 'a fund is its SEC CIK');
        const f = await funds.fund(req.params.cik);
        return f ? res.json(f) : problem(res, 404, 'No such fund here');
    });
    define(router, 'get', '/holders/:symbol', 'listHolders', async (req, res) => {
        if (!/^[A-Za-z0-9.-]{1,16}$/.test(String(req.params.symbol))) return problem(res, 400, 'a ticker');
        res.json({ symbol: String(req.params.symbol).toUpperCase(), data: await funds.holders(req.params.symbol) });
    });
    return router;
}

module.exports = { createFundsPages, createFundsApi };
