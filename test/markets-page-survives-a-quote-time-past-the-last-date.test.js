'use strict';
/**
 * A quote whose as_of/retrieved_at is a finite number past the last date JavaScript can name
 * (8640000000000001, one past the maximum) must not fail the markets or instrument page: the
 * price still shows, and the time is said to be not stated, with no <time> for that value.
 * The value is stored directly, as a source row already held would be read. No network: the
 * app boots on PGlite with mock neighbours (test/helpers/boot.js).
 *   node test/markets-page-survives-a-quote-time-past-the-last-date.test.js
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const views = require('../server/render/views');

const OVERFLOW = 8640000000000001;   // one past the last instant a Date can name

(async () => {
    const t = await boot({ rights: require('./helpers/rights').agreedWith('test-feed') });

    const coin = await t.instrument({ symbol: 'OVER-USD', name: 'Overflow Coin', kind: 'crypto' });
    await t.ctx.store.db.prepare(`INSERT INTO trade_quotes (instrument_id, source, price, currency, rank, extra, as_of, retrieved_at)
        VALUES (?, 'test-feed', 42, 'USD', 1, '{}'::jsonb, ?, ?)`).run(coin.id, OVERFLOW, OVERFLOW);

    await check('the markets page still renders, with the price and no <time> for the unusable newest time', async () => {
        const m = await t.get('/markets');
        assert.strictEqual(m.status, 200, m.text.slice(0, 300));
        assert.match(m.text, /Overflow Coin/);
        assert.doesNotMatch(m.text, /<time datetime="[^"]*" data-ov-time[^>]*>8640/);
        assert.doesNotMatch(m.text, /Invalid time value/);
    });

    await check('the instrument page still renders its price, saying the time was not stated and with no <time> for it', async () => {
        const i = await t.get('/i/OVER-USD');
        assert.strictEqual(i.status, 200, i.text.slice(0, 300));
        assert.match(i.text, /<h2 id="price-h">Price<\/h2>/);
        assert.match(i.text, /\$42\.00/);
        assert.match(i.text, /As of <span class="muted">not stated by the source<\/span>/, 'the unusable time reads as not stated, not as a date');
        assert.doesNotMatch(i.text, /datetime="8640/);
    });

    await check('the shared views time words fall back instead of throwing on the overflow number', async () => {
        assert.doesNotMatch(String(views.when(OVERFLOW)), /<time/, 'when() gives the fallback words, no <time>');
        assert.match(String(views.when(OVERFLOW)), /not stated by the source/);
        assert.strictEqual(String(views.timeTag(OVERFLOW, 'some words')), 'some words', 'timeTag() keeps just the words');
        assert.match(String(views.when(1750000000000)), /<time datetime="2025-06-15T/, 'a usable number is still a <time>');
    });

    await check('the quote and stats the pages read carry no time for the overflow value, and a real time still converts', async () => {
        const q = await t.ctx.markets.quote(coin.id);
        assert.deepStrictEqual([q.as_of, q.retrieved_at], [null, null]);
        assert.deepStrictEqual(await t.ctx.markets.stats(), { quotes: 1, newest: null });
        const real = await t.instrument({ symbol: 'REAL-USD', name: 'Real Coin', kind: 'crypto' });
        await t.ctx.store.db.prepare(`INSERT INTO trade_quotes (instrument_id, source, price, currency, rank, extra, as_of, retrieved_at)
            VALUES (?, 'test-feed', 7, 'USD', 2, '{}'::jsonb, ?, ?)`).run(real.id, 1750000000000, 1750000060000);
        const rq = await t.ctx.markets.quote(real.id);
        assert.deepStrictEqual([rq.as_of, rq.retrieved_at], ['2025-06-15T15:06:40.000Z', '2025-06-15T15:07:40.000Z']);
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
