'use strict';
/**
 * Unknown query parameters (12-28; server/http/known-params.js): each public /api/v1 list answers 400 for a parameter
 * it does not know, naming it and the ones it knows; each one it knows passes on to the route; what browsers and links
 * add (utm_*, fbclid, gclid, ref, a cache-busting _) passes too. Pages for people and one item's address are not checked.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { LISTS } = require('../server/http/known-params');

const quiet = { log() {}, warn() {}, error() {} };
const at = (path) => `/api/v1${path.replace(':symbol', 'ACME').replace(':game', 'osrs')}`;

(async () => {
    const t = await boot({ log: quiet, house: null, senate: null });
    await t.instrument({ symbol: 'ACME', name: 'Acme Corp', cik: '1234567' });

    await check('every public list is in the table, as the routes read them', async () => {
        for (const p of ['/instruments', '/insiders', '/signals', '/congress/trades', '/congress/members', '/quotes', '/funds', '/games/:game', '/portfolios/leaderboard', '/people/movers', '/news', '/changes']) {
            assert.ok(Object.hasOwn(LISTS, p), `${p} is listed`);
        }
        for (const p of ['/insiders', '/signals']) assert.ok(LISTS[p].includes('cursor') && LISTS[p].includes('since'), `${p} takes cursor and since`);
        assert.deepStrictEqual(LISTS['/congress/trades'].filter((k) => ['cursor', 'before', 'offset'].includes(k)).sort(), ['before', 'cursor', 'offset']);
    });

    await check('an unknown parameter on each list answers 400, names it and lists the known ones', async () => {
        for (const [path, known] of Object.entries(LISTS)) {
            const r = await t.get(`${at(path)}?${known.length ? `${known[0]}=1&` : ''}nope_x=1`);
            assert.strictEqual(r.status, 400, `${path}?nope_x=1 answers 400`);
            assert.match(r.headers.get('content-type'), /application\/problem\+json/);
            const body = r.json();
            assert.strictEqual(body.code, 'query.unknown_parameter');
            assert.deepStrictEqual(body.unknown, ['nope_x']);
            assert.deepStrictEqual(body.known, known);
            assert.ok(body.detail.includes('"nope_x"'), `${path}: the message names it: ${body.detail}`);
            for (const k of known) assert.ok(body.detail.includes(k), `${path}: the message lists ${k}`);
        }
        const two = (await t.get('/api/v1/insiders?symbl=ACME&sice=2026-01-01')).json();
        assert.deepStrictEqual(two.unknown, ['symbl', 'sice']);
        assert.match(two.detail, /the parameters "symbl", "sice"\. It knows: side, min, min_usd, symbol, before, limit, cursor, since, as_of\./);
        assert.match((await t.get('/api/v1/funds?x=1')).json().detail, /It takes no parameters\./);
    });

    await check('each known parameter passes on to its route', async () => {
        for (const [path, known] of Object.entries(LISTS)) {
            for (const k of known) {
                const r = await t.get(`${at(path)}?${k}=1`);
                const body = /json/.test(r.headers.get('content-type') || '') ? r.json() : {};
                assert.notStrictEqual(body.code, 'query.unknown_parameter', `${path}?${k}= is known`);
            }
        }
        assert.strictEqual((await t.get('/api/v1/insiders?side=buys&limit=5')).status, 200);
        assert.strictEqual((await t.get('/api/v1/congress/trades?side=P&chamber=house&sort=filed&limit=5&offset=0&before=2026-11-01')).status, 200);
    });

    await check('tracking parameters and a cache-busting _ pass without a word', async () => {
        const r = await t.get('/api/v1/instruments?limit=5&utm_source=x&utm_campaign=y&fbclid=1&gclid=2&ref=hn&_=1735000000000');
        assert.strictEqual(r.status, 200);
        assert.ok(Array.isArray(r.json().instruments));
    });

    await check('pages, one item and addresses outside the table are not checked', async () => {
        assert.notStrictEqual((await t.get('/congress?nope_x=1')).status, 400, 'a page for people');
        assert.notStrictEqual((await t.get('/insiders?nope_x=1')).status, 400, 'a page for people');
        assert.strictEqual((await t.get('/api/v1/instruments/ACME?nope_x=1')).status, 200, 'one item');
        assert.notStrictEqual((await t.get('/api/v1/instruments/resolve?q=ACME&nope_x=1')).json().code, 'query.unknown_parameter', 'not a public list');
    });

    await t.close();
    done();
})();
