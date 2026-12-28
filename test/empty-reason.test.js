'use strict';
/**
 * Every empty public list says why (12-28; http/empty-reason.js, common.empty-reason@1 and trade.public-read-result@1
 * in openvibe-contracts 0.517.0): withheld with the price source's own sentence on /quotes and /history and in the MCP
 * tools quote and quotes, none_found when what was asked matched nothing, not_collected when nothing has been read yet.
 * A list with rows carries neither. llms.txt and the MCP instructions say in one sentence why quotes are not given out.
 */
const assert = require('assert');
const contracts = require('openvibe-contracts');
const rights = require('openvibe-sdk/data-rights');
const { boot, check, done } = require('./helpers/boot');

const quiet = { log() {}, warn() {}, error() {} };
const valid = (body) => contracts.validate('trade.public-read-result@1', body).valid;
const REASONS = contracts.schema('common.empty-reason@1').properties.empty_reason.enum;

(async () => {
    const t = await boot({ log: quiet, house: null, senate: null });
    const btc = await t.instrument({ symbol: 'BTC-USD', name: 'Bitcoin', kind: 'crypto' });
    await t.ctx.markets.record(btc, { price: 54321, change_24h_pct: 1.5, as_of: t.clock.now() }, 'coingecko');
    const terms = rights.why('coingecko', 'pass_on');
    const rpc = async (name, args) => {
        const r = await fetch(`${t.base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
        const res = (await r.json()).result;
        assert.ok(res && !res.isError, `${name}: ${JSON.stringify(res)}`);
        return JSON.parse(res.content[0].text);
    };

    await check('quotes and price history held back by their terms: withheld, with the source\'s own sentence', async () => {
        assert.ok(terms && /pass on/.test(terms), terms);
        const q = (await t.get('/api/v1/quotes?kind=crypto')).json();
        assert.deepStrictEqual([q.data, q.empty_reason, q.empty_note], [[], 'withheld', terms]);
        assert.ok(valid(q), JSON.stringify(q));
        const h = (await t.get('/api/v1/history/BTC-USD?range=all')).json();
        assert.deepStrictEqual([h.points, h.empty_reason, h.empty_note, h.withheld], [[], 'withheld', terms, [terms]]);
        assert.ok(valid(h), JSON.stringify(h));
    });

    await check('the MCP tools quote and quotes say the same', async () => {
        const qs = await rpc('quotes', { kind: 'crypto' });
        assert.deepStrictEqual([qs.data, qs.empty_reason, qs.empty_note], [[], 'withheld', terms]);
        const one = await rpc('quote', { symbol: 'BTC-USD' });
        assert.deepStrictEqual([one.price, one.history, one.empty_reason, one.empty_note], [null, [], 'withheld', terms]);
        const people = await rpc('find_people', { q: 'nobody here' });
        assert.deepStrictEqual([people.data, people.empty_reason], [[], 'none_found']);
        const tools = (await (await fetch(`${t.base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) })).json()).result.tools;
        for (const name of ['quote', 'quotes']) assert.match(tools.find((x) => x.name === name).description, /empty_reason withheld|withheld \(with the source's own sentence\)/, `${name} says so`);
    });

    await check('nothing read yet: not_collected; a filter, page or moment that matched nothing: none_found', async () => {
        const empty = {
            '/api/v1/insiders': 'not_collected', '/api/v1/signals': 'not_collected', '/api/v1/funds': 'not_collected', '/api/v1/news': 'not_collected',
            '/api/v1/changes': 'not_collected', '/api/v1/documents': 'not_collected', '/api/v1/congress/trades': 'not_collected',
            '/api/v1/insiders?symbol=ZZZZ': 'none_found', '/api/v1/insiders?since=2099-01-01T00:00:00Z': 'none_found',
            '/api/v1/signals?limit=5&as_of=2020-01-01T00:00:00Z': 'none_found', '/api/v1/documents?form=8-K': 'none_found',
            '/api/v1/people?q=nobody': 'none_found', '/api/v1/people/movers': 'none_found', '/api/v1/portfolios/leaderboard': 'none_found',
            '/api/v1/congress/trades?symbol=ZZZZ': 'none_found', '/api/v1/instruments?limit=5&offset=2': 'none_found', '/api/v1/congress/trades?offset=0': 'not_collected', '/api/v1/holders/ZZZZ': 'none_found',
        };
        for (const [p, reason] of Object.entries(empty)) {
            const r = await t.get(p);
            assert.strictEqual(r.status, 200, `${p}: ${r.status} ${r.text}`);
            const b = r.json();
            assert.strictEqual(b.empty_reason, reason, `${p}: ${JSON.stringify(b)}`);
            assert.ok(REASONS.includes(b.empty_reason) && b.empty_note && b.empty_note.length <= 300, `${p}: one of the four words, with a sentence`);
            if (b.data) assert.ok(valid(b), `${p} is a valid trade.public-read-result@1: ${JSON.stringify(b)}`);
        }
    });

    await check('a list with rows carries neither field; an error is left as it is', async () => {
        const r = (await t.get('/api/v1/instruments')).json();
        assert.ok(r.instruments.length);
        assert.ok(!('empty_reason' in r) && !('empty_note' in r));
        assert.ok(valid(r));
        const bad = (await t.get('/api/v1/people')).json();
        assert.ok(!('empty_reason' in bad), 'a 400 is not an empty list');
        const one = (await t.get('/api/v1/instruments/BTC-USD')).json();
        assert.ok(!('empty_reason' in one), 'one record is not a list');
    });

    await check('llms.txt and the MCP instructions say why quotes are not given to programs', async () => {
        const llms = (await t.get('/llms.txt')).text;
        assert.match(llms, /Quotes and their price history are not given to programs \(the API and MCP\), because the price source's terms do not allow it\./);
        const init = await (await fetch(`${t.base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'initialize', params: { protocolVersion: '2025-06-18' } }) })).json();
        assert.match(init.result.instructions, /Quotes and their price history are not given to programs/);
        assert.match(init.result.instructions, /empty_reason/);
    });

    await t.close();
    done();
})();
