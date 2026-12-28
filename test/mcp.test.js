'use strict';
/**
 * Trade's MCP server (12-04; the owner: "SDK and API enabled, so we can interconnect that with our agents"): an agent
 * lists the tools (all read only) and calls each one without signing in (everything is public information); a bad
 * argument is refused in words; other methods on /mcp answer 405.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const quiet = { log() {}, warn() {}, error() {} };
const filing = (acc, owner, issuer, rows) => ({
    accession: acc, form: '4', filed: rows[0].date, accepted_at: null, period: rows[0].date, issuer,
    owners: [{ cik: owner.cik, name: owner.name, director: false, officer: true, title: 'CEO', ten_percent: false, other: false, other_text: null }], plan_10b5_1: false,
    rows: rows.map((r, i) => ({ seq: i, derivative: false, holding: false, security: 'Common Stock', direct: 'D', nature: null, underlying: null, exercise_price: null, expires: null, acquired: r.code === 'S' ? 'D' : 'A', ...r })),
});

(async () => {
    const t = await boot({ log: quiet, rights: require('./helpers/rights').agreedWith('test-feed') });
    const rpc = async (method, params = {}, id = 1) => {
        const r = await fetch(`${t.base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
        return { status: r.status, body: await r.json() };
    };
    const call = async (name, args) => {
        const r = await rpc('tools/call', { name, arguments: args });
        const res = r.body.result;
        return { error: res && res.isError ? res.content[0].text : null, data: res && !res.isError ? JSON.parse(res.content[0].text) : null };
    };
    const ago = (d) => new Date(t.clock.now() - d * 86400000).toISOString().slice(0, 10);
    const ACME = { cik: '0000099999', name: 'ACME ROCKETS INC', symbol: 'ACME' };
    const acme = await t.instrument({ symbol: 'ACME', name: 'Acme Rockets Inc.', cik: '99999' });
    await t.ctx.people.record(filing('0000000001-26-000002', { cik: '0001111111', name: 'STARK ANTHONY E' }, ACME, [{ code: 'S', date: ago(3), shares: 60000, price: 50, after: 40000 }]));
    const btc = await t.instrument({ symbol: 'BTC-USD', name: 'Bitcoin', kind: 'crypto' });
    await t.ctx.markets.record(btc, { price: 49000, change_24h_pct: -1.5, rank: 1, as_of: t.clock.now() }, 'test-feed');
    const eth = await t.instrument({ symbol: 'ETH-USD', name: 'Ethereum', kind: 'crypto' });
    await t.ctx.markets.record(eth, { price: 3000, rank: 2, as_of: t.clock.now() }, 'coingecko');

    await check('an agent sees the server and its tools, every one read only', async () => {
        const init = await rpc('initialize', { protocolVersion: '2025-06-18' });
        assert.strictEqual(init.body.result.serverInfo.name, 'openvibe-trade');
        assert.match(init.body.result.instructions, /Information only/);
        const list = await rpc('tools/list');
        const names = list.body.result.tools.map((x) => x.name);
        assert.deepStrictEqual(names, ['find_people', 'person', 'insider_trades', 'signals', 'movers', 'company_insiders', 'quotes', 'quote', 'funds', 'fund', 'fund_holders', 'game_market', 'game_item', 'congress_trades', 'congress_members', 'congress_member', 'portfolio_leaderboard', 'news']);
        assert.ok(list.body.result.tools.every((x) => x.annotations.readOnlyHint === true && x.annotations.destructiveHint === false));
    });

    await check('each tool answers without a sign-in, from what Trade recorded', async () => {
        assert.strictEqual((await call('find_people', { q: 'stark' })).data.data[0].cik, '0001111111');
        const p = (await call('person', { cik: '1111111', trades: 5 })).data;
        assert.deepStrictEqual([p.name, p.rows.length, p.portfolio.total_usd], ['Anthony E Stark', 1, 2000000]);
        assert.strictEqual((await call('insider_trades', { side: 'sales', min_usd: 1000000 })).data.data[0].value_usd, 3000000);
        assert.ok((await call('signals', { kind: 'stake_sold' })).data.data.length === 1);
        assert.strictEqual((await call('movers', { side: 'sales', days: 30 })).data.data[0].person.name, 'Anthony E Stark');
        assert.strictEqual((await call('company_insiders', { symbol: 'ACME' })).data.insiders[0].person.name, 'Anthony E Stark');
        // what may be passed on, and why the rest is not there (openvibe-sdk/data-rights): a tool for agents is an API
        const quotes = (await call('quotes', { kind: 'crypto' })).data;
        assert.deepStrictEqual(quotes.data.map((x) => x.symbol), ['BTC-USD']); assert.match(quotes.withheld[0], /CoinGecko/);
        const held = (await call('quote', { symbol: 'ETH-USD' })).data;   // its source's terms keep it from programs: said so, with their words
        assert.deepStrictEqual([held.price, held.empty_reason], [null, 'withheld']); assert.match(held.empty_note, /CoinGecko/);
        assert.deepStrictEqual((await call('game_market', { game: 'hypixel' })).data.data, []); assert.match((await call('game_market', { game: 'hypixel' })).data.withheld[0], /Hypixel/);
        const q = (await call('quote', { symbol: 'BTC-USD', range: '1d' })).data;
        assert.deepStrictEqual([q.price, q.history.length], [49000, 1]);
        assert.deepStrictEqual((await call('news', {})).data, { data: [], left_out: { rows: 0, text: 0, sources: [] }, empty_reason: 'not_collected', empty_note: 'Trade has not read any of this from its source yet.' });
        assert.ok(Array.isArray((await call('funds', {})).data.data));
        assert.match((await call('fund', { cik: '42' })).error, /Nothing found/);
        assert.deepStrictEqual((await call('fund_holders', { symbol: 'acme' })).data, { symbol: 'ACME', data: [], empty_reason: 'none_found', empty_note: 'Trade looked, and nothing matches what was asked.' });
        assert.deepStrictEqual((await call('game_market', { game: 'osrs' })).data, { game: 'osrs', data: [], empty_reason: 'not_collected', empty_note: 'Trade has not read any of this from its source yet.' });
        assert.match((await call('game_market', { game: 'wow' })).error, /game must be one of osrs, hypixel/);
        assert.match((await call('game_item', { game: 'osrs', id: '20997' })).error, /Nothing found/);
        assert.deepStrictEqual((await call('congress_trades', { symbol: 'ACME' })).data, { data: [], empty_reason: 'none_found', empty_note: 'Trade looked, and nothing matches what was asked.' });
        assert.deepStrictEqual((await call('congress_members', {})).data, { days: 90, data: [], empty_reason: 'none_found', empty_note: 'Trade looked, and nothing matches what was asked.' });
        assert.match((await call('congress_member', { id: 7 })).error, /Nothing found/);
        assert.ok(acme);
    });

    await check('a bad argument is refused in words; an unknown tool and other methods are errors', async () => {
        assert.match((await call('person', {})).error, /person needs cik/);
        assert.match((await call('insider_trades', { side: 'everything' })).error, /side must be one of all, sales, buys/);
        assert.match((await call('quote', { symbol: 'NOPE' })).error, /Nothing found/);
        assert.match((await call('person', { cik: '1', nope: 1 })).error, /takes no "nope"/);
        const unknown = await rpc('tools/call', { name: 'place_order', arguments: {} });
        assert.match(unknown.body.error.message, /No tool named place_order/);
        assert.strictEqual((await fetch(`${t.base}/mcp`)).status, 405);
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
