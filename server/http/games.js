'use strict';
/**
 * Game economies (12-04; domain/games.js, render/games.js):
 *   GET /games, /games/:game[?sort=&q=&page=], /games/:game/:id-:slug[?range=]
 *   GET /api/v1/games, /api/v1/games/:game[?sort=&q=&limit=&offset=], /api/v1/games/:game/:id[?range=]
 * Information only (ADR-025): in-game prices; nothing sells game items for money.
 */
const express = require('express');
const seo = require('openvibe-publishing/seo');
const { define } = require('./routes');
const views = require('../render/games');
const { gameItemRef } = require('../render/entity-views');
const people = require('../render/people');
const markets = require('../render/markets');
const { FEEDS, trail } = require('../render/page-meta');

const SORTS = ['traded', 'gainers', 'losers', 'price', 'name'];
const styles = () => [people.STYLES, markets.STYLES];

function createGamesPages(ctx) {
    const { gameMarkets: g, common, urls } = ctx;
    const router = express.Router();
    const decision = (path, index = true) => seo.evaluate({ state: 'published', visibility: 'public', canonicalUrl: urls.abs(path), wordCount: 200, ...(index ? {} : { noindex: true }) }, { policy: { minWords: 0 } });
    define(router, 'get', '/games', 'showGames', async (req, res) => {
        const overviews = [];
        for (const game of Object.keys(g.GAMES)) overviews.push(await g.overview(game));
        res.set('Cache-Control', 'public, max-age=300');
        const gate = decision('/games');
        common.page(req, res, {
            title: 'Game economies: in-game prices', canonical: urls.abs('/games'), decision: gate,
            description: 'What players pay for items in Old School RuneScape\'s Grand Exchange and Hypixel SkyBlock\'s bazaar: the most traded, rising and falling.',
            feeds: FEEDS, jsonLd: [trail(gate, [{ name: 'Trade', url: '/' }, { name: 'Game economies' }], urls.abs, urls.abs('/games'))].filter(Boolean),
            inlineStyles: styles(), body: views.gamesPage({ overviews }),
        });
    });
    define(router, 'get', '/games/:game', 'showGameMarket', async (req, res) => {
        const o = await g.overview(req.params.game);
        if (!o) return common.notFound(req, res);
        const sort = SORTS.includes(req.query.sort) ? req.query.sort : 'traded';
        const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 60) : '';
        const page = Math.min(50, Math.max(1, parseInt(req.query.page, 10) || 1));
        const list = await g.list(req.params.game, { sort, q, limit: 50, offset: (page - 1) * 50 });
        res.set('Cache-Control', 'public, max-age=300');
        const gate = decision(`/games/${o.game}`, sort === 'traded' && !q && page === 1);
        common.page(req, res, {
            title: `${o.name}: ${o.market} prices`, canonical: urls.abs(`/games/${o.game}`), decision: gate,
            description: `${o.name}'s ${o.market}: ${o.items} items' prices in ${o.coin}, the most traded and today's moves.`,
            feeds: FEEDS, jsonLd: [trail(gate, [{ name: 'Trade', url: '/' }, { name: 'Game economies', url: '/games' }, { name: o.name }], urls.abs, urls.abs(`/games/${o.game}`))].filter(Boolean),
            inlineStyles: styles(), body: views.gamePage({ o, list, sort, q, page }),
        });
    });
    define(router, 'get', '/games/:game/:ref', 'showGameItem', async (req, res) => {
        const id = (String(req.params.ref).match(/^([A-Za-z0-9_:.]{1,80}?)(?:-[a-z0-9-]*)?$/) || [])[1];
        const range = ['1d', '7d', '30d', '1y'].includes(req.query.range) ? req.query.range : '7d';
        const it = id ? await g.item(req.params.game, id, { range }) : null;
        if (!it) return common.notFound(req, res, 'No such item in that game\'s market.');
        const canonical = `/games/${it.game}/${encodeURIComponent(it.id)}-${it.slug}`;
        if (req.path !== canonical) return res.redirect(301, canonical + (req.query.range ? `?range=${range}` : ''));
        res.set('Cache-Control', 'public, max-age=300');
        const gate = decision(canonical, range === '7d');
        common.page(req, res, {
            title: `${it.name}: ${it.market.name} ${it.market.market} price`, canonical: urls.abs(canonical), decision: gate,
            description: `${it.name} in ${it.market.name}: the ${it.market.market} price in ${it.market.coin}, its 24-hour change, how much trades a day, and its chart.`,
            feeds: FEEDS, jsonLd: [trail(gate, [{ name: 'Trade', url: '/' }, { name: 'Game economies', url: '/games' }, { name: it.market.name, url: `/games/${it.game}` }, { name: it.name }], urls.abs, urls.abs(canonical))].filter(Boolean),
            viewOpen: gameItemRef(it), inlineStyles: styles(), body: views.itemPage({ it }),
        });
    });
    return router;
}

function createGamesApi(ctx) {
    const { gameMarkets: g } = ctx;
    const router = express.Router();
    // A game may let us show its market and still not let us give it on (Hypixel: no proxying its API to other developers): openvibe-sdk/data-rights.
    const held = (game) => (Object.hasOwn(g.GAMES, game) ? ctx.rights.why(g.GAMES[game].rights, 'pass_on') : '');
    const problem = (res, status, detail) => res.status(status).type('application/problem+json').json({ type: 'about:blank', title: status === 404 ? 'Not found' : 'Bad request', status, detail });
    define(router, 'get', '/games', 'listGames', async (req, res) => {
        const data = [];
        for (const game of Object.keys(g.GAMES).filter((x) => !held(x))) { const o = await g.overview(game); data.push({ game, name: o.name, market: o.market, coin: o.coin, items: o.items, value_24h: o.value_24h, as_of: o.as_of }); }
        res.set('Cache-Control', 'public, max-age=300');
        res.json({ data });
    });
    define(router, 'get', '/games/:game', 'listGameItems', async (req, res) => {
        if (held(req.params.game)) return problem(res, 404, held(req.params.game));
        const list = await g.list(req.params.game, { sort: SORTS.includes(req.query.sort) ? req.query.sort : 'traded', q: typeof req.query.q === 'string' ? req.query.q.slice(0, 60) : '',
            limit: Math.min(200, Number(req.query.limit) || 50), offset: Math.max(0, Number(req.query.offset) || 0) });
        if (!list) return problem(res, 404, 'No such game');
        res.set('Cache-Control', 'public, max-age=300');
        res.json({ game: req.params.game, data: list });
    });
    define(router, 'get', '/games/:game/:id', 'showGameItemApi', async (req, res) => {
        if (held(req.params.game)) return problem(res, 404, held(req.params.game));
        const it = await g.item(req.params.game, req.params.id, { range: ['1d', '7d', '30d', '1y'].includes(req.query.range) ? req.query.range : '7d' });
        if (!it) return problem(res, 404, 'No such item');
        res.set('Cache-Control', 'public, max-age=300');
        res.json(it);
    });
    return router;
}

module.exports = { createGamesPages, createGamesApi };
