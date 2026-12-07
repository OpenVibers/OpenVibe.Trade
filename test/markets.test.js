'use strict';
/**
 * Markets (12-04; the owner: "stock tracking … full metrics … gold … crypto"): CoinGecko's top coins and gold and
 * silver (by tokens backed one to one by a troy ounce) become instruments with a latest quote and a price history that
 * thins as it ages; the pages and the API say where and when each price came from; a person's holdings are valued at a
 * fresh market quote when there is one. A fake CoinGecko; no request leaves the machine.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { createCoinGecko } = require('../server/clients/coingecko');

const quiet = { log() {}, warn() {}, error() {} };
const coin = (id, symbol, name, price, rank, extra = {}) => ({ id, symbol, name, current_price: price, market_cap: price * 1e7, total_volume: price * 1e5, market_cap_rank: rank,
    price_change_percentage_24h_in_currency: -2.5, price_change_percentage_7d_in_currency: 4.25, high_24h: price * 1.02, low_24h: price * 0.97, ath: price * 1.5, ath_date: '2025-10-06T00:00:00.000Z',
    circulating_supply: 19_900_000, max_supply: 21_000_000, last_updated: new Date(updated).toISOString(), ...extra });
let updated = Date.parse('2026-09-22T12:00:00.000Z');   // when the fake source says its prices were true

(async () => {
    let btc = 48174;
    const calls = [];
    const fake = async (url) => {
        calls.push(url);
        if (/\/coins\/markets/.test(url)) return new Response(JSON.stringify([coin('bitcoin', 'btc', 'Bitcoin', btc, 1), coin('ethereum', 'eth', 'Ethereum', 1508.14, 2), coin('fake-btc', 'btc', 'Fake Bitcoin', 3, 90)]));
        if (/\/simple\/price/.test(url)) return new Response(JSON.stringify({ 'pax-gold': { usd: 3764.29, usd_24h_change: 1.26, usd_market_cap: 1.68e9, last_updated_at: 1758542400 }, 'kinesis-silver': { usd: 45.14, usd_24h_change: -3.4, last_updated_at: 1758542400 } }));
        return new Response('{}', { status: 404 });
    };
    // CoinGecko with its real terms; the two made-up feeds of this file as if they were ours
    const t = await boot({ log: quiet, coingecko: null, rights: require('./helpers/rights').agreedWith('test', 'test-feed') });
    const coingecko = createCoinGecko({ config: { markets: { minIntervalMs: 1000 } }, fetchImpl: fake, now: () => Date.now() });
    // The app's markets read this client (the boot made its own with the real fetch; swap it before anything runs).
    const markets = require('../server/domain/markets').createMarkets({ store: t.ctx.store, ctx: t.ctx, coingecko, config: { top: 100 }, log: quiet });
    t.ctx.markets = markets;

    await check('the client reads the top coins and the named tokens, and refuses a slow-down', async () => {
        const list = await coingecko.markets(3);
        assert.deepStrictEqual(list.map((c) => [c.id, c.symbol, c.rank]), [['bitcoin', 'BTC', 1], ['ethereum', 'ETH', 2], ['fake-btc', 'BTC', 90]]);
        assert.deepStrictEqual([list[0].change_7d_pct, list[0].max_supply], [4.25, 21000000]);
        const p = await coingecko.prices(['pax-gold', 'kinesis-silver', 'not a/real id']);
        assert.deepStrictEqual(Object.keys(p), ['pax-gold', 'kinesis-silver']);
        assert.ok(calls.every((u) => u.startsWith('https://api.coingecko.com/api/v3/')));
        const slow = createCoinGecko({ config: { markets: { minIntervalMs: 1000 } }, fetchImpl: async () => new Response('', { status: 429 }) });
        await assert.rejects(() => slow.markets(5), /slow down/);
    });

    await check('a tick: each coin and gold and silver become instruments with a quote; a ticker two coins share stays the first one\'s', async () => {
        const r = await markets.tick();
        assert.strictEqual(r.priced, 4, JSON.stringify(r));
        const b = await t.ctx.instruments.bySymbol('BTC-USD');
        assert.deepStrictEqual([b.kind, b.name], ['crypto', 'Bitcoin']);
        const q = await markets.quote(b.id);
        assert.deepStrictEqual([q.price, q.rank, q.source, q.extra.coingecko_id], [48174, 1, 'coingecko', 'bitcoin']);
        const gold = await t.ctx.instruments.bySymbol('XAU-USD');
        const gq = await markets.quote(gold.id);
        assert.deepStrictEqual([gold.kind, gq.price, gq.source], ['commodity', 3764.29, 'coingecko:pax-gold']);
        assert.match(gq.extra.note, /backed one to one by a troy ounce/);
        assert.deepStrictEqual((await markets.list({ kind: 'crypto' })).map((x) => x.symbol), ['BTC-USD', 'ETH-USD'], 'Fake Bitcoin does not take BTC-USD');
        btc = 49000;
        t.clock.advance(5 * 60_000);
        updated += 5 * 60_000;
        await markets.tick();
        assert.strictEqual((await markets.quote(b.id)).price, 49000);
    });

    await check('the history thins as it ages: every five minutes for a day, hourly for a month, daily after', async () => {
        const b = await t.ctx.instruments.bySymbol('ETH-USD');
        const db = t.ctx.store.db;
        await db.prepare('DELETE FROM trade_price_points WHERE instrument_id = ?').run(b.id);
        const now = t.clock.now();
        const H = 3_600_000, D = 86_400_000;
        const at = (ms) => Math.floor(ms / 300_000) * 300_000;
        const stamps = [at(now - 3 * H), at(now - 3 * H) + 300_000, // recent: both kept
            Math.floor((now - 2 * D) / H) * H, Math.floor((now - 2 * D) / H) * H + 300_000, // two days ago: the hour's first kept
            Math.floor((now - 40 * D) / D) * D, Math.floor((now - 40 * D) / D) * D + H]; // forty days ago: the day's first kept
        for (const s of stamps) await db.prepare('INSERT INTO trade_price_points (instrument_id, at, price, source) VALUES (?, ?, ?, ?)').run(b.id, s, 1500, 'test');
        const r = await markets.compact();
        const left = (await db.prepare('SELECT at FROM trade_price_points WHERE instrument_id = ? ORDER BY at').all(b.id)).map((x) => Number(x.at));
        assert.deepStrictEqual(left, [stamps[4], stamps[2], stamps[0], stamps[1]], JSON.stringify(r));
    });

    await check('the pages: markets, crypto, and an instrument\'s price with its source, time and chart', async () => {
        const m = await t.get('/markets');
        assert.strictEqual(m.status, 200, m.text.slice(0, 200));
        assert.match(m.text, /Gold, one troy ounce/);
        assert.match(m.text, /priced by PAX Gold, a token backed one to one/);
        assert.match(m.text, /<a href="\/i\/BTC-USD">Bitcoin<\/a>/);
        const c = await t.get('/crypto');
        assert.match(c.text, /\$49,000/);
        assert.match(c.text, /<span class="mk-down">-2\.50%<\/span>/);
        const i = await t.get('/i/BTC-USD?range=1d');
        assert.strictEqual(i.status, 200);
        assert.match(i.text, /<h2 id="price-h">Price<\/h2>/);
        assert.match(i.text, /Powered by CoinGecko<\/a>/);
        assert.match(i.text, /<svg viewBox="0 0 640 160"[^>]*role="img" aria-label="BTC-USD price, the last day: from \$48,174 to \$49,000/);
        assert.match(i.text, /All-time high/);
        const g = await t.get('/i/XAU-USD');
        assert.match(g.text, /Powered by CoinGecko<\/a>, priced by PAX Gold/);
    });

    await check('the API: quotes of a kind, one quote, a history, from a source that may be passed on; CoinGecko\'s are held back with the reason', async () => {
        const list = (await t.get('/api/v1/quotes?kind=commodity')).json();
        assert.deepStrictEqual([list.data, list.withheld.length], [[], 1]);
        assert.strictEqual((await t.get('/api/v1/quotes/BTC-USD')).status, 404);
        assert.strictEqual((await t.get('/api/v1/quotes/NOPE')).status, 404);
        const own = await t.instrument({ symbol: 'OWN-USD', name: 'Own Coin', kind: 'crypto' });
        await markets.record(own, { price: 7, as_of: t.clock.now() - 600_000 }, 'test-feed');
        await markets.record(own, { price: 8, as_of: t.clock.now() }, 'test-feed');
        assert.deepStrictEqual((await t.get('/api/v1/quotes?kind=crypto')).json().data.map((x) => [x.symbol, x.price]), [['OWN-USD', 8]]);
        assert.strictEqual((await t.get('/api/v1/quotes/OWN-USD')).json().price, 8);
        const h = (await t.get('/api/v1/history/OWN-USD?range=1d')).json();
        assert.deepStrictEqual([h.range, h.points.map((p) => p.price)], ['1d', [7, 8]]);
    });

    await check('a person\'s holdings are valued at a fresh market quote when there is one', async () => {
        const acme = await t.instrument({ symbol: 'ACME', name: 'Acme Rockets Inc.', cik: '99999' });
        const P = t.ctx.people;
        // The people module was built with the boot's markets: give it this test's quotes.
        const people = require('../server/domain/people').createPeople({ store: t.ctx.store, log: quiet, quotes: (cik) => markets.quoteByCik(cik) });
        await people.record({ accession: '0000000001-26-000002', form: '4', filed: '2026-09-20', accepted_at: null, period: '2026-09-20', issuer: { cik: '0000099999', name: 'ACME ROCKETS INC', symbol: 'ACME' },
            owners: [{ cik: '0001111111', name: 'STARK ANTHONY E', director: false, officer: true, title: 'CEO', ten_percent: false, other: false, other_text: null }], plan_10b5_1: false,
            rows: [{ seq: 0, derivative: false, holding: false, security: 'Common Stock', date: '2026-09-20', code: 'S', shares: 100, price: 50, acquired: 'D', after: 1000, direct: 'D', nature: null, underlying: null, exercise_price: null, expires: null }] });
        assert.strictEqual((await people.person('1111111')).holdings[0].price_source, 'insider_report', 'no quote yet: the last reported price');
        await markets.record(acme, { price: 62.5, as_of: t.clock.now() }, 'test-feed');
        t.clock.advance(61_000);   // past the minute a looked-up price is kept
        const p = await people.person('1111111');
        assert.deepStrictEqual([p.holdings[0].price, p.holdings[0].price_source, p.portfolio.total_usd], [62.5, 'market', 62500]);
        assert.ok(P);
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
