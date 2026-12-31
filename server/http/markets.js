'use strict';
/**
 * Markets (12-04; domain/markets.js, render/markets.js):
 *   GET /markets                    gold and silver, the top coins, the insiders selling most
 *   GET /crypto                     every coin read, by market cap
 *   GET /stocks                     US stocks at their last close: the most traded, up and down the most
 *   GET /api/v1/quotes?kind=&sort=  the latest quotes of a kind (crypto, commodity, equity); sort=gainers|losers
 *   GET /api/v1/quotes/:symbol      one quote
 *   GET /api/v1/history/:symbol?range=1d|7d|30d|1y|all   its price points
 * The API gives out only what a source's terms let us pass on (ctx.rights, openvibe-sdk/data-rights); what it holds back it names in `withheld`,
 * and an empty list held back says so: empty_reason withheld, with the source's own sentence as empty_note (http/empty-reason.js).
 * Information only (ADR-025).
 */
const express = require('express');
const seo = require('openvibe-publishing/seo');
const { define } = require('./routes');
const { explain } = require('./empty-reason');
const views = require('../render/markets');
const people = require('../render/people');
const { FEEDS, trail } = require('../render/page-meta');

const KINDS = ['crypto', 'commodity', 'equity', 'fund', 'index', 'currency'];

function createMarketsPages(ctx) {
    const { markets, common, urls } = ctx;
    const router = express.Router();
    const listing = (path) => seo.evaluate({ state: 'published', visibility: 'public', canonicalUrl: urls.abs(path), wordCount: 200 }, { policy: { minWords: 0 } });
    define(router, 'get', '/markets', 'showMarkets', async (req, res) => {
        const [crypto, metals, movers, stats, equities, stocks] = await Promise.all([markets.list({ kind: 'crypto', limit: 100, withInstrumentId: true }), markets.list({ kind: 'commodity' }), ctx.people ? ctx.people.movers({ side: 'S', limit: 5 }) : [], markets.stats(),
            markets.list({ kind: 'equity', limit: 10, withInstrumentId: true }), ctx.stocks ? ctx.stocks.stats() : null]);
        res.set('Cache-Control', 'public, max-age=60');
        const decision = listing('/markets');
        common.page(req, res, {
            title: equities.length ? 'Markets: stocks, crypto, gold, silver' : 'Markets: crypto, gold, silver', canonical: urls.abs('/markets'), decision,
            description: 'Stocks, crypto by market cap, gold and silver, each with its source, and the insiders selling the most.',
            feeds: FEEDS, jsonLd: [trail(decision, [{ name: 'Trade', url: '/' }, { name: 'Markets' }], urls.abs, urls.abs('/markets'))].filter(Boolean),
            inlineStyles: [people.STYLES, views.STYLES], body: views.marketsPage({ crypto, metals, movers, stats, equities, stocks }),
        });
    });
    define(router, 'get', '/stocks', 'showStocks', async (req, res) => {
        const [list, gainers, losers, stocks] = await Promise.all([markets.list({ kind: 'equity', limit: 100, withInstrumentId: true }), markets.list({ kind: 'equity', sort: 'gainers', limit: 15, withInstrumentId: true }),
            markets.list({ kind: 'equity', sort: 'losers', limit: 15, withInstrumentId: true }), ctx.stocks ? ctx.stocks.stats() : null]);
        res.set('Cache-Control', 'public, max-age=300');
        const decision = listing('/stocks');
        common.page(req, res, {
            title: 'Stocks: the most traded, up and down the most', canonical: urls.abs('/stocks'), decision,
            description: 'US stocks today: the most traded, and the biggest gainers and losers.',
            feeds: FEEDS, jsonLd: [trail(decision, [{ name: 'Trade', url: '/' }, { name: 'Markets', url: '/markets' }, { name: 'Stocks' }], urls.abs, urls.abs('/stocks'))].filter(Boolean),
            inlineStyles: [people.STYLES, views.STYLES], body: views.stocksPage({ list, gainers, losers, stocks }),
        });
    });
    define(router, 'get', '/crypto', 'showCrypto', async (req, res) => {
        const list = await markets.list({ kind: 'crypto', limit: 250, withInstrumentId: true });
        res.set('Cache-Control', 'public, max-age=60');
        const decision = listing('/crypto');
        common.page(req, res, {
            title: 'Crypto by market cap', canonical: urls.abs('/crypto'), decision,
            description: 'The largest crypto coins by market cap: price, 24-hour and 7-day change, market cap and volume, every few minutes.',
            feeds: FEEDS, jsonLd: [trail(decision, [{ name: 'Trade', url: '/' }, { name: 'Markets', url: '/markets' }, { name: 'Crypto' }], urls.abs, urls.abs('/crypto'))].filter(Boolean),
            inlineStyles: [people.STYLES, views.STYLES], body: views.cryptoPage({ list }),
        });
    });
    return router;
}

function createMarketsApi(ctx) {
    const { markets, instruments } = ctx;
    const router = express.Router();
    const problem = (res, status, detail) => res.status(status).type('application/problem+json').json({ type: 'about:blank', title: status === 404 ? 'Not found' : 'Bad request', status, detail });
    define(router, 'get', '/quotes', 'listQuotes', async (req, res) => {
        const kind = KINDS.includes(req.query.kind) ? req.query.kind : 'crypto';
        res.set('Cache-Control', 'public, max-age=60');
        const sort = req.query.sort === 'gainers' || req.query.sort === 'losers' ? req.query.sort : '';
        const [data, withheld] = await Promise.all([markets.list({ kind, sort, limit: Math.min(250, Number(req.query.limit) || 100), use: 'pass_on' }), markets.withheld({ kind })]);
        if (withheld.length) explain(res, 'withheld', withheld[0]);
        res.json({ kind, ...(sort ? { sort } : {}), data, ...(withheld.length ? { withheld } : {}) });
    });
    define(router, 'get', '/quotes/:symbol', 'showQuote', async (req, res) => {
        const i = await instruments.bySymbol(req.params.symbol);
        const qd = i ? await markets.quote(i.id, { use: 'pass_on' }) : null;
        if (!qd) return problem(res, 404, (i && (await markets.withheld({ instrumentId: i.id }))[0]) || 'No quote for that symbol');
        res.set('Cache-Control', 'public, max-age=60');
        res.json(qd);
    });
    define(router, 'get', '/history/:symbol', 'showPriceHistory', async (req, res) => {
        const i = await instruments.bySymbol(req.params.symbol);
        if (!i) return problem(res, 404, 'No such symbol');
        const range = Object.keys(markets.RANGES).includes(req.query.range) ? req.query.range : '7d';
        const points = await markets.history(i.id, range, { use: 'pass_on' });
        const withheld = points.length ? [] : await markets.withheld({ instrumentId: i.id });
        if (withheld.length) explain(res, 'withheld', withheld[0]);
        res.set('Cache-Control', 'public, max-age=60');
        res.json({ symbol: i.symbol, range, points, ...(withheld.length ? { withheld } : {}) });
    });
    return router;
}

module.exports = { createMarketsPages, createMarketsApi };
