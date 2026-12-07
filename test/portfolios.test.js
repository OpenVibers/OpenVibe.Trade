'use strict';
/**
 * Paper portfolios (12-05; the owner: "a portfolio for each … people in general trading"): a person starts one with
 * paper cash, adds a stock by dollars and a coin by its short name at the latest quote, cannot spend cash it does not
 * have or move at a stale price, takes part of a position out (the gain on it kept), sees it valued at today's quotes;
 * nobody else can see or change it until its owner shows it on the leaderboard, where it ranks after a day. Paper money
 * only: every page says so.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const quiet = { log() {}, warn() {}, error() {} };

(async () => {
    // as if its owner had agreed: these tests are about the engine (the real terms: test/data-rights.test.js)
    const t = await boot({ log: quiet, rights: require('./helpers/rights').agreedWith('massive') });
    const { alice, bob } = t;
    const markets = t.ctx.markets;
    const apple = await t.instrument({ symbol: 'AAPL', name: 'Apple Inc.', cik: '320193' });
    const btc = await t.instrument({ symbol: 'BTC-USD', name: 'Bitcoin', kind: 'crypto' });
    const old = await t.instrument({ symbol: 'OLD-USD', name: 'Old Coin', kind: 'crypto' });
    const price = (inst, p, source, ago = 0) => markets.record(inst, { price: p, as_of: t.clock.now() - ago }, source);
    await price(apple, 200, 'massive', 20 * 3_600_000);    // yesterday's close: fresh for a stock
    await price(btc, 50_000, 'coingecko');
    await price(old, 1, 'coingecko', 3 * 3_600_000);       // three hours old: stale for a coin
    const form = (who, path, fields) => t.get(path, { as: who, form: { _csrf: t.csrf(who), ...fields } });
    const errorOf = (r) => new URL(r.headers.get('location'), 'http://x').searchParams.get('e');
    let id;

    await check('start one, add a stock by dollars and a coin by its short name, at the latest quotes', async () => {
        const r = await form(alice, '/portfolios', { name: 'Big tech', cash: '10,000' });
        assert.strictEqual(r.status, 303);
        id = r.headers.get('location').match(/^\/portfolios\/(tpf_[A-Za-z0-9]+)\?n=portfolio_started$/)[1];
        assert.strictEqual((await form(alice, '/portfolios/add', { portfolio_id: id, symbol: 'aapl', amount: '5,000' })).headers.get('location'), `/portfolios/${id}?n=portfolio_added`);
        await form(alice, '/portfolios/add', { portfolio_id: id, symbol: 'btc', quantity: '0.05' });
        const s = await t.ctx.portfolios.summary(await t.ctx.portfolios.mustOwn(alice.subject, id));
        assert.deepStrictEqual([s.cash, s.value, s.return_pct], [2500, 10000, 0]);
        assert.deepStrictEqual(s.positions.map((x) => [x.symbol, x.quantity, x.average_cost, x.value]), [['AAPL', 25, 200, 5000], ['BTC-USD', 0.05, 50000, 2500]]);
        assert.deepStrictEqual(s.moves.map((m) => [m.symbol, m.source]), [['BTC-USD', 'coingecko'], ['AAPL', 'massive']], 'each move keeps its quote\'s source');
    });

    await check('no spending cash it does not have, no moving at a stale price, nothing that is not priced', async () => {
        assert.match(errorOf(await form(alice, '/portfolios/add', { portfolio_id: id, symbol: 'AAPL', amount: '3000' })), /^That is \$3,000; the portfolio has \$2,500 in paper cash$/);
        assert.match(errorOf(await form(alice, '/portfolios/add', { portfolio_id: id, symbol: 'OLD-USD', amount: '10' })), /OLD-USD's price is from .* too old to move at/);
        assert.match(errorOf(await form(alice, '/portfolios/add', { portfolio_id: id, symbol: 'NOPE', amount: '10' })), /No such instrument/);
        assert.match(errorOf(await form(alice, '/portfolios/add', { portfolio_id: id, symbol: 'AAPL' })), /Say how many/);
        assert.match(errorOf(await form(alice, '/portfolios/take', { portfolio_id: id, symbol: 'AAPL', quantity: '26' })), /It holds 25 AAPL/);
        assert.match(errorOf(await form(alice, '/portfolios/take', { portfolio_id: id, symbol: 'AAPL', amount: '5200' })), /It holds 25 AAPL/, 'by dollars too: $5,200 is 26 at $200');
    });

    await check('valued at today\'s quote; part taken out, the gain on it kept', async () => {
        await price(apple, 220, 'massive');
        const pf = await t.ctx.portfolios.mustOwn(alice.subject, id);
        assert.deepStrictEqual([(await t.ctx.portfolios.summary(pf)).value, (await t.ctx.portfolios.summary(pf)).return_pct], [10500, 5]);
        await form(alice, '/portfolios/take', { portfolio_id: id, symbol: 'AAPL', quantity: '10' });
        const s = await t.ctx.portfolios.summary(pf);
        assert.deepStrictEqual([s.cash, s.realized, s.value], [4700, 200, 10500]);
        assert.deepStrictEqual(s.positions.map((x) => [x.symbol, x.quantity, x.average_cost, x.gain]), [['AAPL', 15, 200, 300], ['BTC-USD', 0.05, 50000, 0]]);
        const page = await t.get(`/portfolios/${id}`, { as: alice });
        assert.strictEqual(page.status, 200);
        assert.match(page.headers.get('cache-control'), /private/);
        assert.match(page.text, /Only you can see this portfolio\.<\/p>\n<p class="muted">Paper money: practice and track ideas\. Nothing is bought, sold or held/);
        assert.match(page.text, /<button type="submit" formaction="\/portfolios\/take">Take out<\/button>/);
        assert.match(page.text, /<span class="mk-big">\$10,500\.00<\/span> <span class="mk-up">\+5\.00%<\/span>/);
        assert.match(page.text, /action="\/portfolios\/add"/);
    });

    await check('private until shown: nobody else can see or change it; shown, it ranks after a day', async () => {
        assert.strictEqual((await t.get(`/portfolios/${id}`, { as: bob })).status, 404);
        assert.strictEqual((await t.get(`/portfolios/${id}`)).status, 404);
        assert.strictEqual((await t.get(`/api/v1/portfolios/${id}`, { as: bob })).status, 404);
        assert.strictEqual((await t.get(`/api/v1/portfolios/${id}`, { as: alice })).status, 404, 'the API shows a shown one only');
        assert.match(errorOf(await form(bob, '/portfolios/add', { portfolio_id: id, symbol: 'AAPL', amount: '10' })), /No such portfolio/);
        await form(alice, '/portfolios/show', { portfolio_id: id, on: '1', as: 'alice the bold' });
        const seen = await t.get(`/portfolios/${id}`, { as: bob });
        assert.strictEqual(seen.status, 200);
        assert.match(seen.text, /alice the bold(&#39;|')s paper portfolio, shown on the leaderboard\./);
        assert.deepStrictEqual((await t.get(`/api/v1/portfolios/${id}`)).json().positions.map((x) => x.symbol), ['AAPL', 'BTC-USD']);
        assert.ok(!/action="\/portfolios\/add"/.test(seen.text), 'read only');
        assert.deepStrictEqual((await t.get('/api/v1/portfolios/leaderboard')).json().data, [], 'a day old first');
        t.clock.advance(24 * 3_600_000 + 1000);
        await price(apple, 220, 'massive');
        await price(btc, 60_000, 'coingecko');
        const board = (await t.get('/api/v1/portfolios/leaderboard')).json();
        assert.strictEqual(board.paper_money, true);
        assert.deepStrictEqual(board.data.map((r) => [r.rank, r.name, r.shown_as, r.value, r.return_pct, r.positions]), [[1, 'Big tech', 'alice the bold', 11000, 10, 2]]);
        const page = await t.get('/portfolios', { as: bob });
        assert.match(page.text, /<a href="\/portfolios\/tpf_[A-Za-z0-9]+">Big tech<\/a> <small>by alice the bold<\/small>/);
        assert.match(page.text, /Start a portfolio/);
        await form(alice, '/portfolios/show', { portfolio_id: id, on: '0' });
        assert.strictEqual((await t.get(`/portfolios/${id}`, { as: bob })).status, 404, 'taken off: private again');
        assert.deepStrictEqual((await t.get('/api/v1/portfolios/leaderboard')).json().data, []);
    });

    await check('rename, delete; signed out, the page asks to sign in', async () => {
        await form(alice, '/portfolios/rename', { portfolio_id: id, name: 'Tech and coins' });
        assert.strictEqual((await t.ctx.portfolios.forOwner(alice.subject))[0].name, 'Tech and coins');
        assert.strictEqual((await form(alice, '/portfolios/delete', { portfolio_id: id })).headers.get('location'), '/portfolios?n=portfolio_deleted');
        assert.deepStrictEqual(await t.ctx.portfolios.forOwner(alice.subject), []);
        assert.strictEqual(Number(await t.ctx.store.db.value('SELECT count(*) FROM trade_portfolio_moves WHERE portfolio_id = $1', [id])), 0, 'its moves go with it');
        assert.match((await t.get('/portfolios')).text, /Sign in<\/a> to start a paper portfolio/);
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
