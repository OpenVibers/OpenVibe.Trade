'use strict';
/**
 * Paper portfolios (12-05; domain/portfolios.js, render/portfolios.js). Paper money only (ADR-025: nothing here buys,
 * sells or holds anything). Pages are personal (private, no-store, noindex); someone else's portfolio answers "not
 * found" unless its owner shows it on the leaderboard.
 *
 *   GET  /portfolios                 yours (signed in) and the leaderboard
 *   GET  /portfolios/:id             one: its owner's, or a shown one (read only)
 *   POST /portfolios                 start one { name, cash? }
 *   POST /portfolios/add             { portfolio_id, symbol, amount | quantity }   at the latest quote
 *   POST /portfolios/take            { portfolio_id, symbol, quantity | amount | all }   at the latest quote
 *   POST /portfolios/show            { portfolio_id, on, as }                       on or off the leaderboard
 *   POST /portfolios/rename          { portfolio_id, name }
 *   POST /portfolios/delete          { portfolio_id }
 *   GET  /api/v1/portfolios/leaderboard (?limit), /api/v1/portfolios/:id (a shown one)
 */
const express = require('express');
const seo = require('openvibe-publishing/seo');
const { define } = require('./routes');
const { asApiError } = require('./errors');
const views = require('../render/portfolios');
const markets = require('../render/markets');
const people = require('../render/people');

function createPortfoliosPages(ctx) {
    const { portfolios, instruments, common } = ctx;
    const router = express.Router();
    const B = (name) => ctx.limits.budget(name);
    const privateDecision = seo.evaluate({ state: 'published', visibility: 'private', canonicalUrl: null }, { policy: { minWords: 0 } });
    const styles = [people.STYLES, markets.STYLES, views.STYLES];
    const signedIn = (req) => Boolean(req.viewer && req.viewer.kind === 'user' && req.viewer.subject);

    /** An instrument by what a person typed: the ticker, or a coin's short name (BTC is BTC-USD). */
    async function instrumentOf(text) {
        const s = String(text || '').trim().toUpperCase().slice(0, 20);
        if (!s) return null;
        return (await instruments.bySymbol(s)) || (/^[A-Z0-9]{2,10}$/.test(s) ? await instruments.bySymbol(`${s}-USD`) : null);
    }
    /** A form's result: back to the page with the notice, or with the error in words. */
    async function form(req, res, fallback, fn) {
        try {
            const out = await fn();
            return common.after(res, out.to || fallback, { n: out.n });
        } catch (err) {
            const e = asApiError(err);
            if (!e) throw err;
            return common.after(res, fallback, { e: e.message });
        }
    }
    const mine = (req) => portfolios.mustOwn(req.viewer.subject, req.body.portfolio_id);
    const back = (req) => `/portfolios/${encodeURIComponent(String(req.body.portfolio_id || ''))}`;

    define(router, 'get', '/portfolios', 'showPortfolios', async (req, res) => {
        const own = signedIn(req) ? await Promise.all((await portfolios.forOwner(req.viewer.subject)).map((p) => portfolios.summary(p))) : [];
        common.page(req, res, {
            title: 'Paper portfolios', decision: privateDecision, personal: true, inlineStyles: styles,
            body: views.portfoliosPage({ signedIn: signedIn(req), mine: own, board: await portfolios.leaderboard({ limit: 50 }), csrf: common.csrf(req), loginHref: common.loginHref(req),
                notice: common.noticeOf(req), cashStart: portfolios.CASH.start.toLocaleString('en-US') }),
        });
    });
    define(router, 'get', '/portfolios/:id', 'showPortfolio', async (req, res) => {
        const out = await portfolios.view(req.viewer, req.params.id);
        if (!out) return common.notFound(req, res, 'No portfolio here: it may be private or deleted.');
        const s = await portfolios.summary(out.portfolio);
        common.page(req, res, {
            title: `${s.name}: a paper portfolio`, decision: privateDecision, personal: true, inlineStyles: styles,
            body: views.portfolioPage({ s, mine: out.mine, csrf: common.csrf(req), notice: common.noticeOf(req), shownAsDefault: (req.viewer.user && req.viewer.user.username) || '' }),
        });
    });

    define(router, 'post', '/portfolios', 'startPortfolioForm', ...common.signedInForm, B('trade.portfolio.create'), (req, res) => form(req, res, '/portfolios', async () => {
        const p = await portfolios.create(req.viewer.subject, { name: req.body.name, cash: req.body.cash });
        return { to: `/portfolios/${encodeURIComponent(p.id)}`, n: 'portfolio_started' };
    }));
    define(router, 'post', '/portfolios/add', 'addToPortfolioForm', ...common.signedInForm, B('trade.portfolio.update'), (req, res) => form(req, res, back(req), async () => {
        const p = await mine(req);
        await portfolios.add(p, await instrumentOf(req.body.symbol), { quantity: req.body.quantity, amount: req.body.amount });
        return { n: 'portfolio_added' };
    }));
    define(router, 'post', '/portfolios/take', 'takeFromPortfolioForm', ...common.signedInForm, B('trade.portfolio.update'), (req, res) => form(req, res, back(req), async () => {
        const p = await mine(req);
        await portfolios.take(p, await instrumentOf(req.body.symbol), { quantity: req.body.quantity, amount: req.body.amount, all: String(req.body.all || '') === '1' });
        return { n: 'portfolio_taken' };
    }));
    define(router, 'post', '/portfolios/show', 'showPortfolioOnBoardForm', ...common.signedInForm, B('trade.portfolio.update'), (req, res) => form(req, res, back(req), async () => {
        const on = String(req.body.on || '') === '1';
        await portfolios.show(await mine(req), { on, as: req.body.as });
        return { n: on ? 'portfolio_shown' : 'portfolio_hidden' };
    }));
    define(router, 'post', '/portfolios/rename', 'renamePortfolioForm', ...common.signedInForm, B('trade.portfolio.update'), (req, res) => form(req, res, back(req), async () => {
        await portfolios.rename(await mine(req), req.body.name);
        return { n: 'portfolio_renamed' };
    }));
    define(router, 'post', '/portfolios/delete', 'deletePortfolioForm', ...common.signedInForm, B('trade.portfolio.update'), (req, res) => form(req, res, back(req), async () => {
        await portfolios.remove(await mine(req));
        return { to: '/portfolios', n: 'portfolio_deleted' };
    }));
    return router;
}

function createPortfoliosApi(ctx) {
    const { portfolios } = ctx;
    const router = express.Router();
    define(router, 'get', '/portfolios/leaderboard', 'listPortfolioLeaderboard', async (req, res) => {
        res.set('Cache-Control', 'public, max-age=300');
        res.json({ paper_money: true, data: await portfolios.leaderboard({ limit: Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200) }) });
    });
    define(router, 'get', '/portfolios/:id', 'showPortfolioApi', async (req, res) => {
        const out = await portfolios.view(req.viewer, req.params.id);
        if (!out) return res.status(404).type('application/problem+json').json({ type: 'about:blank', title: 'Not found', status: 404, detail: 'No such portfolio, or it is private' });
        res.set('Cache-Control', 'private, no-store');
        res.json({ paper_money: true, mine: out.mine, ...(await portfolios.summary(out.portfolio)) });
    });
    return router;
}

module.exports = { createPortfoliosPages, createPortfoliosApi };
