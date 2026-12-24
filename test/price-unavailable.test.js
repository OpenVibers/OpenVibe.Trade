'use strict';
/**
 * An instrument with no price of Trade's own says so in words, and why (plan 104; reports #2148–2159: a ticker TradingView
 * could not chart read as a delayed quote). TradingView's chart follows that line as theirs; an archived instrument gets no
 * ticker chart, with or without an old quote; a price read that failed is said as such, not shown as "no price".
 *   node test/price-unavailable.test.js
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { priceSection } = require('../server/render/markets');

const quiet = { log() {}, warn() {}, error() {} };
const line = (out) => (String(out).match(/<p class="muted" data-price="(\w+)">([^<]*)<\/p>/) || []).slice(1).map((x) => x.replace(/&#39;/g, "'"));
const frames = (out) => (String(out).match(/<iframe /g) || []).length;

(async () => {
    await check('no quote: the line comes first, then TradingView\'s chart as theirs', () => {
        const out = String(priceSection({ quote: null, kind: 'equity', symbol: 'AAPL' }));
        assert.deepStrictEqual(line(out), ['none', 'Trade has no price of its own for AAPL. The chart below is TradingView\'s, delayed, and not checked by Trade.']);
        assert.ok(out.indexOf('data-price=') < out.indexOf('<iframe '), 'the words come before the frame');
        assert.strictEqual(frames(out), 1);
    });

    await check('a symbol TradingView cannot name: the line alone, not an empty Price heading', () => {
        const out = String(priceSection({ quote: null, kind: 'equity', symbol: 'ABCDEF1' }));
        assert.deepStrictEqual(line(out), ['none', 'Trade has no price of its own for ABCDEF1.']);
        assert.strictEqual(frames(out), 0);
    });

    await check('archived, with an old quote: its own figures stay, no ticker chart', () => {
        const quote = { price: 12.5, source: 'test-feed', as_of: '2026-09-01T00:00:00.000Z', kind: 'equity', extra: {} };
        const out = String(priceSection({ quote, points: [], range: '1d', keepMs: 86_400_000, symbol: 'OLDCO', archived: true }));
        assert.match(out, /\$12\.50/);
        assert.strictEqual(frames(out), 0);
        assert.strictEqual(frames(priceSection({ quote, points: [], range: '1d', keepMs: 86_400_000, symbol: 'OLDCO' })), 1, 'listed, the chart is there');
    });

    const t = await boot({ log: quiet, coingecko: null, rights: require('./helpers/rights').agreedWith('test', 'test-feed') });
    const markets = require('../server/domain/markets').createMarkets({ store: t.ctx.store, ctx: t.ctx, coingecko: { markets: async () => [], prices: async () => ({}) }, config: { top: 100 }, log: quiet });
    t.ctx.markets = markets;
    await t.instrument({ symbol: 'LIVE', name: 'Live Co' });
    const old = await t.instrument({ symbol: 'GONE', name: 'Gone Co' });
    await t.ctx.instruments.update(old, { status: 'archived' });
    const coin = await t.instrument({ symbol: 'OWN-USD', name: 'Own Coin', kind: 'crypto' });
    await markets.record(coin, { price: 8, as_of: t.clock.now() }, 'test-feed');

    await check('the page: a listed stock with no price says so above the chart', async () => {
        const r = await t.get('/i/LIVE');
        assert.strictEqual(r.status, 200);
        assert.strictEqual(line(r.text)[0], 'none');
        assert.match(r.text, /<iframe [^>]*title="LIVE price over a month, by TradingView"/);
    });

    await check('the page: an archived stock says why and shows no chart for its ticker', async () => {
        const r = await t.get('/i/GONE');
        assert.deepStrictEqual(line(r.text), ['none', 'No price: GONE is archived here, so Trade shows no chart for its ticker.']);
        assert.ok(!/tradingview-widget\.com/.test(r.text), 'no TradingView frame');
    });

    await check('the page: a failed read is said as such, for a stock and a coin, and only on the request that failed', async () => {
        const real = markets.quote;
        let fail = 0;
        markets.quote = async (...a) => { if (fail > 0) { fail--; throw new Error('database unavailable'); } return real(...a); };
        fail = 1;
        const [a, b] = await Promise.all([t.get('/i/LIVE'), t.get('/i/LIVE')]);
        assert.deepStrictEqual([line(a.text)[0], line(b.text)[0]].sort(), ['failed', 'none'], 'two at once: one failed read, one plain');
        assert.match([a, b].find((x) => line(x.text)[0] === 'failed').text, /Trade could not read its price for LIVE just now\./);
        fail = 1;
        const c = await t.get('/i/OWN-USD');
        assert.strictEqual(line(c.text)[0], 'failed');
        assert.match(c.text, /Trade could not read its price for OWN-USD just now\./, 'a coin whose read failed does not drop its Price section');
        assert.ok(!/\$8\.00/.test(c.text));
        markets.quote = real;
        const d = await t.get('/i/OWN-USD');
        assert.match(d.text, /\$8\.00/, 'read again, its price is back');
        assert.strictEqual(line(d.text).length, 0);
    });

    await check('the page: a failed read is kept by no cache, so the price shows again as soon as reads work', async () => {
        const plain = await t.get('/i/LIVE');
        assert.match(plain.headers.get('cache-control'), /^public, max-age=60/, 'a plain page stays cacheable');
        const real = markets.quote;
        markets.quote = async () => { throw new Error('database unavailable'); };
        try {
            const r = await t.get('/i/LIVE');
            assert.strictEqual(line(r.text)[0], 'failed');
            assert.match(r.headers.get('cache-control'), /no-store/, '"just now" is not kept for a minute, or stale for an hour');
            assert.ok(!/public/.test(r.headers.get('cache-control')));
        } finally { markets.quote = real; }
    });

    await check('the page: a quote whose history read fails says so in the Price section; the page is not a 500', async () => {
        const real = markets.history;
        markets.history = async () => { throw new Error('database unavailable'); };
        try {
            const r = await t.get('/i/OWN-USD');
            assert.strictEqual(r.status, 200);
            assert.strictEqual(line(r.text)[0], 'failed');
            assert.match(r.text, /Trade could not read its price for OWN-USD just now\./);
            assert.match(r.headers.get('cache-control'), /no-store/);
        } finally { markets.history = real; }
        const d = await t.get('/i/OWN-USD');
        assert.match(d.text, /\$8\.00/, 'read again, its price is back');
    });

    await t.close();
    done();
})();
