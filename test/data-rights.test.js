'use strict';
/**
 * What the sources' terms let Trade do (openvibe-sdk/data-rights). From 2026-12-04 to 12-07 Trade showed the closes of 6,100 stocks from a plan for
 * personal use only and gave them, and CoinGecko's prices, out in its API. What this proves, with the real terms:
 *   - a source that may not be shown is on no page, in no API answer and in no tool, even with its rows still in the database, and is not read;
 *   - stocks are TradingView's own frames with its name beside them, and the page may load them;
 *   - what may not be kept is deleted;
 *   - CoinGecko is shown with the credit it asks for, kept for a day, and not passed on; the answer says why;
 *   - Hypixel's market is shown and not passed on; the RuneScape Wiki's is both;
 *   - a new client for a source nobody has read fails here.
 */
const assert = require('assert');
const path = require('path');
const rights = require('openvibe-sdk/data-rights');
const { boot, check, done } = require('./helpers/boot');

const DAY = 86_400_000;

(async () => {
    const said = [];
    const log = { log() {}, error() {}, warn: (...a) => said.push(a.join(' ')) };
    let asked = 0;
    const t = await boot({ log, stocks: { provider: 'massive', name: 'Massive', recency: 'end of day', async day() { asked++; return { rows: [] }; } } });
    const db = t.ctx.store.db;
    const apple = await t.instrument({ symbol: 'AAPL', name: 'Apple Inc.', cik: '320193' });
    const btc = await t.instrument({ symbol: 'BTC-USD', name: 'Bitcoin', kind: 'crypto' });
    const put = (inst, price, source, ago = 0) => t.ctx.markets.record(inst, { price, volume_24h: 9e9, change_24h_pct: 1.5, as_of: t.clock.now() - ago }, source);
    await put(apple, 987.65, 'massive');
    await put(btc, 43210, 'coingecko', 3 * DAY);
    await put(btc, 54321, 'coingecko');

    await check('a source for personal use only is not read, with its own words in the log', async () => {
        assert.strictEqual(t.ctx.stockSource, null);
        assert.ok(said.some((x) => /stock prices are off.*personal, non-business/i.test(x)), said.join('\n'));
        await t.ctx.stocks.tick();
        assert.strictEqual(asked, 0);
        assert.strictEqual((await t.ctx.stocks.stats()).on, false);
    });

    await check('its prices are on no page, in no answer and in no tool, though the rows are there', async () => {
        assert.strictEqual((await db.prepare('SELECT count(*)::int AS n FROM trade_quotes WHERE source = ?').get('massive')).n, 1);
        for (const p of ['/', '/markets', '/stocks', '/i/AAPL', '/i/AAPL.json', '/stocks.md', '/i/AAPL.md', '/api/v1/quotes?kind=equity', '/api/v1/quotes?kind=equity&sort=gainers', '/api/v1/quotes/AAPL', '/api/v1/history/AAPL?range=1y']) {
            const r = await t.get(p);
            assert.ok(r.status === 200 || r.status === 404, `${p}: ${r.status}`);
            assert.ok(!r.text.includes('987.65'), `${p} shows the price`);
        }
        assert.strictEqual(await t.ctx.markets.quoteByCik('320193'), null, 'nor a person\'s holdings valued with it');
        const api = (await t.get('/api/v1/quotes?kind=equity')).json();
        assert.deepStrictEqual(api.data, []);
        assert.match(api.withheld[0], /personal, non-business.*massive\.com/);
        assert.match((await t.get('/api/v1/quotes/AAPL')).json().detail, /not allowed to pass on/);
    });

    await check('stocks are TradingView\'s own frames, with its name, and the page may load them', async () => {
        const list = await t.get('/stocks');
        assert.match(list.text, /<iframe class="tv-frame tv-tall" src="https:\/\/www\.tradingview-widget\.com\/embed-widget\/hotlists\//);
        assert.match(list.text, />Stocks<\/a> by TradingView/);
        assert.match(list.text, /\.tv-frame\{[^}]*color-scheme:light\}/, 'or the browser paints the frame white under their pale text');
        assert.match(list.headers.get('content-security-policy'), /frame-src[^;]*https:\/\/www\.tradingview-widget\.com/);
        const one = await t.get('/i/AAPL');
        assert.match(one.text, /embed-widget\/mini-symbol-overview\/[^"]*%22symbol%22%3A%22AAPL%22/);
        assert.match(one.text, />AAPL price<\/a> by TradingView/);
        const { theirName, priceOf } = require('../server/render/tradingview');
        assert.deepStrictEqual([theirName('BRK-B', 'equity'), theirName('BTC-USD', 'crypto'), theirName('XAU-USD', 'commodity'), theirName('"><x', 'equity'), theirName('EUR', 'currency')], ['BRK.B', 'CRYPTO:BTCUSD', 'TVC:GOLD', '', '']);
        assert.strictEqual(String(priceOf('not a symbol')), '');
    });

    await check('CoinGecko: shown with its credit, kept for a day, not passed on', async () => {
        for (const p of ['/crypto', '/i/BTC-USD', '/markets', '/']) {
            const r = await t.get(p);
            assert.ok(r.text.includes('$54,321'), `${p} shows the price`);
            assert.match(r.text, /<a href="https:\/\/www\.coingecko\.com" rel="noopener">Powered by CoinGecko<\/a>/, `${p} has the credit`);
            assert.ok(!r.text.includes('/api/v1/history/BTC-USD') && !r.text.includes('kind=crypto'), `${p} does not offer the data as JSON`);
        }
        assert.match((await t.get('/i/BTC-USD')).text, /CRYPTO%3ABTCUSD/, 'the month is TradingView\'s chart');
        const api = (await t.get('/api/v1/quotes?kind=crypto')).json();
        assert.deepStrictEqual(api.data, []);
        assert.match(api.withheld[0], /redistributing/);
        assert.strictEqual((await t.get('/api/v1/quotes/BTC-USD')).status, 404);
        assert.deepStrictEqual((await t.get('/api/v1/history/BTC-USD?range=all')).json().points, []);
        assert.strictEqual((await db.prepare('SELECT count(*)::int AS n FROM trade_price_points WHERE instrument_id = ?').get(btc.id)).n, 2);
        await t.ctx.markets.compact();
        assert.strictEqual((await db.prepare('SELECT count(*)::int AS n FROM trade_price_points WHERE instrument_id = ?').get(btc.id)).n, 1, 'the price of three days ago is deleted');
        assert.strictEqual((await t.ctx.markets.quote(btc.id)).price, 54321);
    });

    await check('what we may not keep is deleted, a batch at a time; a source nobody has read is only hidden', async () => {
        await put(apple, 11, 'massive', 2 * DAY);
        await put(apple, 12, 'massive', DAY);
        const other = await t.instrument({ symbol: 'OTHR', name: 'Other Corp.', cik: '77' });
        await put(other, 5, 'never-read');
        const left = async (source) => Number((await db.prepare('SELECT (SELECT count(*) FROM trade_price_points WHERE source = ?) + (SELECT count(*) FROM trade_quotes WHERE source = ?) AS n').get(source, source)).n);
        assert.ok(await left('massive') >= 3);
        await t.ctx.markets.compact();
        assert.deepStrictEqual([await left('massive'), await left('never-read')], [0, 2]);
        assert.ok(said.some((x) => /deleted \d+ rows from massive.*personal, non-business/.test(x)), 'with the reason in the log');
        assert.ok(!(await t.get('/i/OTHR')).text.includes('$5.00'), 'hidden all the same');
        assert.strictEqual((await t.ctx.markets.quote(btc.id)).price, 54321, 'and nothing else is touched');
    });

    await check('a paper portfolio takes a coin and says why it takes no stock', async () => {
        const form = (p, fields) => t.get(p, { as: t.alice, form: { _csrf: t.csrf(t.alice), ...fields } });
        const id = (await form('/portfolios', { name: 'Mine', cash: '100000' })).headers.get('location').match(/tpf_[A-Za-z0-9]+/)[0];
        assert.match((await form('/portfolios/add', { portfolio_id: id, symbol: 'BTC-USD', quantity: '1' })).headers.get('location'), /portfolio_added/);
        assert.match(decodeURIComponent((await form('/portfolios/add', { portfolio_id: id, symbol: 'AAPL', quantity: '1' })).headers.get('location').replace(/\+/g, ' ')), /Stocks cannot go in a paper portfolio right now/);
    });

    await check('a new client for a source nobody has read fails here', async () => {
        const root = path.join(__dirname, '..');
        assert.deepStrictEqual(rights.scan({ root, dirs: ['server/clients'], ignore: [/(^|\.)openvibe\./, 'docs.coingecko.com'] }), [],
            'read its terms and add it to openvibe-sdk/data-rights (docs/data-rights.md there)');
    });

    await t.close();
    done('data rights');
})().catch((e) => { console.error(e); process.exit(1); });
