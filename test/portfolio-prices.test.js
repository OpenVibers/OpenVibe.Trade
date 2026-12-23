'use strict';
/**
 * A paper portfolio's worth needs a price Trade may show today (plan 105, trade-v2.md:61/68). When a held position has
 * none (its source's terms withdrawn, or its copy deleted), its worth, the portfolio's worth and its return are "not
 * known", never the price it last moved at; the leaderboard (page, API and MCP) leaves it out rather than rank it on a
 * guess. Private by default and shown only by its owner (test/portfolios.test.js) still hold.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { agreedWith } = require('./helpers/rights');

const quiet = { log() {}, warn() {}, error() {} };

(async () => {
    // the terms with the stock source can be withdrawn mid-test, as a source's can
    const agreed = agreedWith('massive');
    let withdrawn = false;
    const rights = { ...agreed, allowed: (use) => agreed.allowed(use).filter((id) => !(withdrawn && id === 'massive')) };
    const t = await boot({ log: quiet, rights });
    const { alice, bob } = t;
    const P = t.ctx.portfolios;
    const apple = await t.instrument({ symbol: 'AAPL', name: 'Apple Inc.', cik: '320193' });
    const btc = await t.instrument({ symbol: 'BTC-USD', name: 'Bitcoin', kind: 'crypto' });
    const price = (inst, p, source) => t.ctx.markets.record(inst, { price: p, as_of: t.clock.now() }, source);
    const form = (who, path, fields) => t.get(path, { as: who, form: { _csrf: t.csrf(who), ...fields } });
    const mcpBoard = async () => {
        const r = await fetch(`${t.base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'portfolio_leaderboard', arguments: {} } }) });
        return JSON.parse((await r.json()).result.content[0].text).data;
    };
    const board = async () => (await t.get('/api/v1/portfolios/leaderboard')).json().data.map((r) => [r.name, r.return_pct]);

    await price(apple, 200, 'massive');
    await price(btc, 50_000, 'coingecko');
    const start = async (who, name) => (await form(who, '/portfolios', { name, cash: '10000' })).headers.get('location').match(/tpf_[A-Za-z0-9]+/)[0];
    const a = await start(alice, 'Stocks');
    const b = await start(bob, 'Coins');
    await form(alice, '/portfolios/add', { portfolio_id: a, symbol: 'AAPL', amount: '5000' });
    await form(bob, '/portfolios/add', { portfolio_id: b, symbol: 'BTC', amount: '5000' });
    await form(alice, '/portfolios/show', { portfolio_id: a, on: '1', as: 'alice' });
    await form(bob, '/portfolios/show', { portfolio_id: b, on: '1', as: 'bob' });
    t.clock.advance(24 * 3_600_000 + 1000);
    await price(apple, 240, 'massive');
    await price(btc, 55_000, 'coingecko');

    await check('priced by a source it may show: worth, return and rank', async () => {
        const s = await P.summary(await P.mustOwn(alice.subject, a));
        assert.deepStrictEqual([s.value, s.return_pct, s.unpriced], [11000, 10, []]);
        assert.deepStrictEqual(await board(), [['Stocks', 10], ['Coins', 5]]);
    });

    await check('its source withdrawn: the stock\'s worth and the portfolio\'s return are not known, and it leaves the board', async () => {
        withdrawn = true;
        const s = await P.summary(await P.mustOwn(alice.subject, a));
        const [pos] = s.positions;
        assert.deepStrictEqual([pos.symbol, pos.quantity, pos.average_cost, pos.price, pos.value, pos.gain, pos.gain_pct, pos.source], ['AAPL', 25, 200, null, null, null, null, null], 'never the price it moved at');
        assert.deepStrictEqual([s.cash, s.held, s.value, s.return_pct, s.unpriced], [5000, null, null, null, ['AAPL']], 'the cash is still known');
        assert.deepStrictEqual(await board(), [['Coins', 5]], 'not ranked on a guess');
        assert.deepStrictEqual((await mcpBoard()).map((r) => r.name), ['Coins'], 'the MCP tool reads the same board');
        const api = (await t.get(`/api/v1/portfolios/${a}`)).json();
        assert.deepStrictEqual([api.value, api.return_pct, api.unpriced], [null, null, ['AAPL']]);
        const page = await t.get(`/portfolios/${a}`, { as: alice });
        assert.match(page.text, /Worth not known: Trade has no price it may show for AAPL right now\./);
        assert.match(page.text, /<p class="pf-total"><span class="mk-big">–<\/span> <span class="mk-flat">–<\/span>/, 'no worth from the old price');
        assert.match(page.text, /<td class="num" data-label="Worth">–<\/td>/);
        assert.match(page.text, /<dt>Cash<\/dt><dd>\$5,000\.00<\/dd><dt>In positions<\/dt><dd>–<\/dd>/);
        const list = await t.get('/portfolios', { as: alice });
        assert.ok(!/<strong>Stocks<\/strong><span class="mk-big">\$/.test(list.text), 'the card shows no worth either');
        assert.match(list.text, /<a href="\/portfolios\/tpf_[A-Za-z0-9]+">Coins<\/a>/);
    });

    await check('its copy deleted (the source\'s terms let us keep none): the same', async () => {
        withdrawn = false;
        await t.ctx.store.db.prepare('DELETE FROM trade_quotes WHERE instrument_id = ?').run(apple.id);
        assert.deepStrictEqual((await P.summary(await P.mustOwn(alice.subject, a))).unpriced, ['AAPL']);
        assert.deepStrictEqual(await board(), [['Coins', 5]]);
    });

    await check('priced again: back on the board; taken all out, nothing is left unpriced', async () => {
        await price(apple, 220, 'massive');
        const tie = [[a, 'Stocks'], [b, 'Coins']].sort((x, y) => (x[0] < y[0] ? -1 : 1)).map(([, name]) => [name, 5]);
        for (let k = 0; k < 3; k += 1) assert.deepStrictEqual(await board(), tie, 'a tie (same return, same start) keeps one order');
        await form(alice, '/portfolios/take', { portfolio_id: a, symbol: 'AAPL', all: '1' });
        await t.ctx.store.db.prepare('DELETE FROM trade_quotes WHERE instrument_id = ?').run(apple.id);
        const s = await P.summary(await P.mustOwn(alice.subject, a));
        assert.deepStrictEqual([s.value, s.return_pct, s.unpriced], [10500, 5, []]);
        assert.deepStrictEqual(await board(), tie);
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
