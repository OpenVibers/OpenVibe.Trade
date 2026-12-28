'use strict';
/**
 * GET /openapi.json (SEO-3; 12-28 owner ask trading-1227, check 9 of ov_check.py): every public GET under /api/v1 that
 * server/app.js and server/http/*.js serve is in the document. The contracts' document for trade
 * (openapi.document('trade'), openvibe-contracts 0.517.0) carries them; the few newer than it are described here
 * (http/openapi.js LOCAL) until the contract has them, and the contract wins from then on. Each public list's query
 * parameters stand in the document, from http/known-params.js. Internal-only operations are left out.
 */
const assert = require('assert');
const contracts = require('openvibe-contracts');
const { boot, check, done } = require('./helpers/boot');
const { served, LOCAL } = require('../server/http/openapi');
const { LISTS, ABOUT } = require('../server/http/known-params');

const quiet = { log() {}, warn() {}, error() {} };
// Under /api/v1 but not public reads: the editors' queue (signed-in editors only).
const NOT_PUBLIC = new Set(['/api/v1/review-queue']);

function mountOf(layer) {
    if (!layer.regexp || layer.regexp.fast_slash) return '';
    return layer.regexp.source.replace(/^\^/, '').replace(/\\\/\?\(\?=\\\/\|\$\)$/, '').replace(/\\\//g, '/');
}
/** Every GET route of the live app: { path, guarded } (guarded: a capability guard is in its stack). */
function getRoutes(app) {
    const out = [];
    (function walk(stack, prefix) {
        for (const layer of stack) {
            if (layer.route) {
                if (!layer.route.methods.get) continue;
                for (const p of [].concat(layer.route.path)) out.push({ path: prefix + p, guarded: layer.route.stack.some((l) => l.handle && l.handle.name === 'capabilityGuard') });
            } else if (layer.name === 'router' && layer.handle && layer.handle.stack) walk(layer.handle.stack, prefix + mountOf(layer));
        }
    })(app._router.stack, '');
    return out;
}

(async () => {
    const t = await boot({ log: quiet, house: null, senate: null });
    const contract = contracts.openapi.document('trade');
    const doc = (await t.get('/openapi.json')).json();
    const pub = [...new Set(getRoutes(t.app).filter((r) => r.path.startsWith('/api/v1/') && !r.guarded).map((r) => r.path.replace(/:([A-Za-z]+)/g, '{$1}')))]
        .filter((p) => !NOT_PUBLIC.has(p));

    await check('the walker sees the public lists', async () => {
        for (const p of ['/api/v1/insiders', '/api/v1/changes', '/api/v1/documents', '/api/v1/quotes', '/api/v1/portfolios/leaderboard']) assert.ok(pub.includes(p), `${p} in ${pub.join(' ')}`);
        assert.ok(pub.length >= 25, `only ${pub.length} public reads found`);
    });

    await check('every public /api/v1 GET is in /openapi.json, and says it needs no token', async () => {
        const missing = pub.filter((p) => !(doc.paths[p] && doc.paths[p].get));
        assert.deepStrictEqual(missing, [], `public addresses missing from /openapi.json: ${missing.join(', ')}`);
        for (const p of pub) assert.ok(doc.paths[p].get.security.some((s) => Object.keys(s).length === 0), `GET ${p} needs no token`);
        for (const p of ['/api/v1/insiders', '/api/v1/signals', '/api/v1/congress/trades', '/api/v1/funds', '/api/v1/portfolios/leaderboard']) assert.ok(doc.paths[p], `check 9 asks for ${p}`);
    });

    await check('the contract carries them all but the ones newer than it, which are described here', async () => {
        const notInContract = pub.filter((p) => !(contract.paths[p] && contract.paths[p].get));
        assert.deepStrictEqual(notInContract.sort(), Object.keys(LOCAL).sort(), 'a public route the contract lacks is described in http/openapi.js LOCAL (and one it gained leaves LOCAL)');
        for (const p of Object.keys(LOCAL)) {
            const op = doc.paths[p].get;
            assert.strictEqual(op['x-openvibe-described-by'], 'OpenVibe.Trade', `${p} is marked as Trade's own`);
            const content = op.responses[200].content;
            // A file (the day files) has no JSON answer: its body is bytes, and its example is the rows of its lines.
            const example = content['application/json'] ? content['application/json'].example : content[LOCAL[p].type]['x-openvibe-lines-example'];
            assert.ok(example && Object.values(example).some((v) => Array.isArray(v) && v.length), `${p} has an example answer with rows`);
        }
        const day = doc.paths['/api/v1/archive/{kind}/{file}'].get;
        assert.deepStrictEqual(Object.keys(day.responses[200].content), ['application/gzip'], 'a day file is gzip');
        assert.deepStrictEqual(day.parameters.filter((x) => x.in === 'path').map((x) => x.name), ['kind', 'file'], 'its path parameters are named');
        assert.match(day.description, /curl -s https:\/\/openvibe\.trade\/api\/v1\/archive\/filing\/\d{4}-\d\d-\d\d\.ndjson\.gz \| gunzip/, 'one line reads a day');
        for (const [p, item] of Object.entries(contract.paths)) if (item.get && doc.paths[p] && doc.paths[p].get) assert.strictEqual(doc.paths[p].get.operationId, item.get.operationId, `${p}: the contract's operation`);
    });

    await check('once the contract has an address, its operation is served, not the one here', async () => {
        const mine = { operationId: 'from_contract', 'x-openvibe-visibility': ['public'], security: [{}], parameters: [{ name: 'after', in: 'query', description: 'the contract says', schema: { type: 'string' } }], responses: {} };
        const input = { openapi: '3.1.0', paths: { '/api/v1/changes': { get: mine }, '/api/v1/secret': { get: { 'x-openvibe-visibility': ['internal'] } } }, components: {} };
        const before = JSON.stringify(input);
        const out = served(input);
        assert.strictEqual(out.paths['/api/v1/changes'].get.operationId, 'from_contract');
        assert.strictEqual(out.paths['/api/v1/changes'].get.parameters.filter((x) => x.name === 'after').length, 1, 'the contract\'s own parameter stays, once');
        assert.strictEqual(out.paths['/api/v1/changes'].get.parameters[0].description, 'the contract says');
        assert.ok(!out.paths['/api/v1/secret'], 'internal-only operations are left out');
        assert.ok(out.paths['/api/v1/documents'].get['x-openvibe-described-by'], 'what it still lacks is described here');
        assert.strictEqual(JSON.stringify(input), before, 'the contracts\' document is not changed');
        assert.strictEqual(served(null), null);
    });

    await check('each public list\'s query parameters are in the document, from known-params.js', async () => {
        for (const [list, names] of Object.entries(LISTS)) {
            const op = doc.paths[`/api/v1${list.replace(/:([a-z]+)/g, '{$1}')}`].get;
            const q = (op.parameters || []).filter((x) => x.in === 'query');
            for (const n of names) {
                const one = q.filter((x) => x.name === n);
                assert.strictEqual(one.length, 1, `${list} names ${n} once`);
                assert.ok(one[0].description && one[0].description !== n, `${list}: ${n} says what it asks`);
            }
        }
        for (const n of new Set(Object.values(LISTS).flat())) assert.ok(ABOUT[n], `known-params.js ABOUT has words for ${n}`);
        assert.ok(doc.paths['/api/v1/insiders'].get.parameters.some((x) => x.name === 'as_of'), 'as_of on insiders');
        assert.ok(doc.paths['/api/v1/documents'].get.parameters.some((x) => x.name === 'item'), '8-K item numbers on documents');
    });

    await check('the answers name the empty-list fields', async () => {
        assert.ok(doc.components.schemas['common.empty-reason.v1']);
        assert.match(JSON.stringify(doc.paths['/api/v1/insiders'].get.responses), /trade\.public-read-result\.v1/);
        for (const p of Object.keys(LOCAL).filter((x) => !LOCAL[x].type)) assert.match(JSON.stringify(doc.paths[p].get.responses), /common\.empty-reason\.v1/);
        const r = await t.get('/openapi.json');
        assert.strictEqual(r.headers.get('access-control-allow-origin'), '*');
    });

    await t.close();
    done();
})();
