'use strict';
/**
 * Stock prices (12-04; the owner: "stock tracking … full metrics"): the provider's one-call day for every US stock, read
 * the newest finished trading day first (a day in New York, never a weekend), a day not there yet asked again an hour
 * later, a holiday recorded as closed, older days filling the history; each stock Trade knows priced at its close (the
 * provider's BRK.B is BRK-B), the quote moving only forward, the day's and 7-day changes from the points; /stocks,
 * /markets, a company's price section and the API. The provider's client keeps its key out of the URL. A fake provider;
 * no request leaves the machine.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { createStocks } = require('../server/clients/stocks');
const { nyDay } = require('../server/domain/stocks');

const quiet = { log() {}, warn() {}, error() {} };

(async () => {
    await check('the provider\'s client: off without a key, the key in a header, the day parsed, a 429 stops the run', async () => {
        assert.strictEqual(createStocks({ config: { stocks: { provider: 'massive', key: '' } } }), null);
        assert.strictEqual(createStocks({ config: { stocks: { provider: 'nobody', key: 'k' } } }), null);
        const asked = [];
        let t = 0;
        const fetchImpl = async (url, opts) => {
            asked.push([url, opts.headers.Authorization]);
            if (url.includes('2026-12-05')) return new Response('{"status":"ERROR"}', { status: 429 });
            return new Response(JSON.stringify({ status: 'OK', resultsCount: 3, results: [{ T: 'AAPL', o: 230, h: 233.5, l: 229.1, c: 232.4, v: 41_000_000, vw: 231.8, n: 510_000, t: 1765141200000 }, { T: 'BAD', c: 0 }, { T: 'BRK.B', c: 470.2, v: 3_000_000 }] }));
        };
        const s = createStocks({ config: { stocks: { provider: 'massive', key: 'test-key-not-real' } }, fetchImpl, now: () => (t += 20_000) });
        assert.deepStrictEqual([s.provider, s.name, s.recency], ['massive', 'Massive', 'end of day']);
        const day = await s.day('2026-12-04');
        assert.deepStrictEqual(day.rows.map((r) => [r.symbol, r.close, r.vwap]), [['AAPL', 232.4, 231.8], ['BRK.B', 470.2, null]], 'a row without a price is dropped');
        assert.strictEqual(day.rows[1].at, Date.parse('2026-12-04T21:00:00Z'), 'no time from the provider: the close in New York');
        assert.deepStrictEqual(asked[0], ['https://api.massive.com/v2/aggs/grouped/locale/us/market/stocks/2026-12-04?adjusted=true', 'Bearer test-key-not-real']);
        await assert.rejects(s.day('2026-12-05'), (err) => err.status === 429 && err.stop === true);
        await assert.rejects(s.day('../x'), /YYYY-MM-DD/);
    });

    // A fake provider: three stocks Trade knows (BRK.B as the provider writes it), one it does not; Thanksgiving closed;
    // the newest day not there until an hour later.
    const asked = [];
    let ready = false;
    const base = { '2026-11-24': 100, '2026-11-25': 101, '2026-11-27': 102, '2026-11-30': 104, '2026-12-01': 103, '2026-12-02': 105, '2026-12-03': 106, '2026-12-04': 108, '2026-12-07': 110 };
    const provider = {
        provider: 'massive', name: 'Massive', recency: 'end of day',
        async day(date) {
            asked.push(date);
            if (date === '2026-12-07' && !ready) return { date, rows: [] };
            if (!base[date]) return { date, rows: [] };
            const at = Date.parse(`${date}T21:00:00Z`);
            const b = base[date];
            return { date, rows: [
                { symbol: 'AAPL', open: b * 2 - 1, high: b * 2 + 2, low: b * 2 - 2, close: b * 2, volume: 50_000_000, vwap: b * 2, trades: 400_000, at },
                { symbol: 'BRK.B', open: 470, high: 480, low: 465, close: 470 + (b - 100), volume: 4_000_000, vwap: 471, trades: 60_000, at },
                { symbol: 'TINY', open: 1, high: 2, low: 1, close: b === 110 ? 2 : 1, volume: 1000, vwap: 1.5, trades: 12, at },
                { symbol: 'ZZZZ', open: 5, high: 5, low: 5, close: 5, volume: 1, vwap: 5, trades: 1, at },
            ] };
        },
    };
    // as if its owner had agreed: these tests are about the engine (the real terms: test/data-rights.test.js)
    const t = await boot({ log: quiet, stocks: provider, rights: require('./helpers/rights').agreedWith('massive') });
    t.clock.advance(Date.parse('2026-12-08T12:00:00Z') - t.T0);   // 07:00 in New York, a Tuesday
    const apple = await t.instrument({ symbol: 'AAPL', name: 'Apple Inc.', cik: '320193' });
    await t.instrument({ symbol: 'BRK-B', name: 'Berkshire Hathaway Inc.', cik: '1067983' });
    await t.instrument({ symbol: 'TINY', name: 'Tiny Corp.', cik: '9999991' });
    const stocks = t.ctx.stocks;
    const db = t.ctx.store.db;

    await check('the newest finished day first, never a weekend; a day not there yet is asked again an hour later', async () => {
        assert.strictEqual(nyDay(Date.parse('2026-12-08T03:00:00Z')), '2026-12-07', 'New York\'s day, not UTC\'s');
        assert.deepStrictEqual(await stocks.due(4), ['2026-12-07', '2026-12-04', '2026-12-03', '2026-12-02']);
        assert.deepStrictEqual(await stocks.tick({ perTick: 3 }), { read: 2, closed: 0, priced: 6, failed: 0 });
        assert.deepStrictEqual(asked, ['2026-12-07', '2026-12-04', '2026-12-03']);
        assert.strictEqual((await db.prepare(`SELECT status FROM trade_stock_days WHERE day = '2026-12-07'`).get()).status, 'failed', 'too new to call it closed');
        assert.strictEqual((await db.prepare(`SELECT count(*)::int AS n FROM trade_instruments WHERE symbol = 'ZZZZ'`).get()).n, 0, 'a stock Trade does not know is not added');
        const q = await t.ctx.markets.quote(apple.id);
        assert.deepStrictEqual([q.price, q.change_24h_pct, q.source, q.extra.day], [216, 1.8868, 'massive', '2026-12-04'], 'Friday\'s close, up on Thursday\'s');
        asked.length = 0;
        assert.deepStrictEqual((await stocks.tick({ perTick: 3 })).read, 3, 'within the hour 12-07 waits');
        assert.deepStrictEqual(asked, ['2026-12-02', '2026-12-01', '2026-11-30']);
        assert.strictEqual((await t.ctx.markets.quote(apple.id)).price, 216, 'an older day never replaces a newer quote');
        ready = true;
        t.clock.advance(3_600_000 + 1000);
        asked.length = 0;
        await stocks.tick({ perTick: 3 });
        assert.deepStrictEqual(asked, ['2026-12-07', '2026-11-27', '2026-11-26']);
        const days = await db.prepare(`SELECT day, status, symbols, priced FROM trade_stock_days ORDER BY day DESC`).all();
        assert.deepStrictEqual(days.slice(0, 2).map((d) => [d.day, d.status, d.symbols, d.priced]), [['2026-12-07', 'read', 4, 3], ['2026-12-04', 'read', 4, 3]]);
        assert.deepStrictEqual(days.find((d) => d.day === '2026-11-26').status, 'closed', 'Thanksgiving');
    });

    await check('the quote: Monday\'s close, the day\'s change on Friday, the 7-day change on the Monday before', async () => {
        const q = await t.ctx.markets.quote(apple.id);
        assert.deepStrictEqual([q.price, q.change_24h_pct, q.change_7d_pct, q.high_24h, q.low_24h, q.volume_24h], [220, 1.8519, 5.7692, 222, 218, 11_000_000_000]);
        assert.deepStrictEqual([q.extra.open, q.extra.shares_volume, q.as_of], [219, 50_000_000, '2026-12-07T21:00:00.000Z']);
        const brk = await t.ctx.markets.quote((await t.ctx.instruments.bySymbol('BRK-B')).id);
        assert.strictEqual(brk.price, 480, 'BRK.B is BRK-B');
        assert.deepStrictEqual(await t.ctx.markets.quoteByCik('0000320193'), { price: 220, on: '2026-12-07', source: 'massive' }, 'people\'s holdings are valued at it');
        const s = await stocks.stats();
        assert.deepStrictEqual(s, { on: true, source: 'Massive', days: 7, newest: '2026-12-07', stocks: 3 });
    });

    await check('the pages and the API: /stocks, /markets, a company\'s price, quotes by kind and sort', async () => {
        const page = await t.get('/stocks');
        assert.strictEqual(page.status, 200);
        assert.match(page.text, /Stock prices are each trading day's close from Massive, read after the market shuts; the newest is <time datetime="2026-12-07">2026-12-07<\/time>\./);
        assert.match(page.text, /<h2 id="st-up">Up the most<\/h2>/);
        assert.ok(!/<h2 id="st-up">[\s\S]*Tiny Corp\.[\s\S]*<h2 id="st-down">/.test(page.text), 'a thin stock\'s jump is not a mover');
        // The name, symbol and the row's view-count place sit together (the row names its instrument; #686).
        assert.match(page.text, /<tr data-ov-view="[^"]+"><td data-label="Company"><span class="mk-name"><a href="\/i\/AAPL">Apple Inc\.<\/a> <small>AAPL<\/small><span class="mk-views" data-ov-view-count><\/span><\/span><\/td>\n<td class="num" data-label="Close">\$220\.00<\/td>/);
        const markets = await t.get('/markets');
        assert.match(markets.text, /<h2 id="mk-stocks">Stocks, the most traded<\/h2>/);
        const co = await t.get('/i/AAPL');
        assert.match(co.text, /read from Massive, the day&#39;s close/);
        assert.match(co.text, /<dt>Day&#39;s range<\/dt><dd>\$218\.00 – \$222\.00<\/dd><dt>Open<\/dt><dd>\$219\.00<\/dd>/);
        const gainers = (await t.get('/api/v1/quotes?kind=equity&sort=gainers')).json();
        assert.deepStrictEqual([gainers.sort, gainers.data.map((x) => x.symbol)], ['gainers', ['AAPL', 'BRK-B']]);
        const all = (await t.get('/api/v1/quotes?kind=equity')).json();
        assert.deepStrictEqual(all.data.map((x) => x.symbol), ['AAPL', 'BRK-B', 'TINY'], 'the most dollars traded first');
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
