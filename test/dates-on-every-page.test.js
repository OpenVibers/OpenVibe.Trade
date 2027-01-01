'use strict';
/**
 * Every date a public page prints is a <time> a program can read (the owner, 12-27), on the panes that hold data, not
 * on empty ones: the home page's Congress and signal panes, /news, a person's page, /signals, /stocks, /releases and an
 * instrument page whose source went stale. Each pane is filled the way production fills it: two real House reports, a
 * fake news search, two Form 4s three years apart (a first sale "since" the earlier one), a fake stock provider, a
 * source past its window and the recorded release calendar. No request leaves the machine.
 *   node test/dates-on-every-page.test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { boot, check, done } = require('./helpers/boot');
const { agreedWith } = require('./helpers/rights');
const { parseIndex } = require('../server/clients/house');

const fx = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', 'house', n), 'utf8');
const quiet = { log() {}, warn() {}, error() {} };
const HOUR = 3_600_000;
const DAY_TEXT = /(?:19|20)\d{2}-\d{2}-\d{2}|\d{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/;

/** A made-up Form 4 as parseSubmission returns one (test/people.test.js). */
const filing = (acc, owner, issuer, rows) => ({
    accession: acc, form: '4', filed: rows[0].date, accepted_at: null, period: rows[0].date, issuer,
    owners: [{ cik: owner.cik, name: owner.name, director: false, officer: true, title: 'CEO', ten_percent: false, other: false, other_text: null }], plan_10b5_1: false,
    rows: rows.map((r, i) => ({ seq: i, derivative: false, holding: false, security: 'Common Stock', direct: 'D', nature: null, underlying: null, exercise_price: null, expires: null, acquired: r.code === 'S' ? 'D' : 'A', ...r })),
});

/**
 * The dates the page's main content writes as text: what is left after every <time>…</time>, every tag (so an
 * attribute's date is not counted) and the head are taken out. Stricter than the audit, which passes an element that
 * holds one <time> and a second date in plain text.
 */
function textDates(page) {
    const main = (page.match(/<main[\s\S]*?<\/main>/) || [page])[0];
    const left = main.replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ').replace(/<time\b[^>]*>[\s\S]*?<\/time>/g, ' ').replace(/<[^>]+>/g, ' ');
    return left.split(/\n/).filter((line) => DAY_TEXT.test(line)).map((line) => line.trim());
}

(async () => {
    const ai = {
        enabled: true, WORKFLOW: 'trade.summarize_market_context', DONE: new Set(['succeeded']), FAILED: new Set(['failed']),
        async run() { throw new Error('not in this test'); }, async start() { throw new Error('no'); }, async get() { return null; },
        async search(body) {
            const who = (body.q.match(/^"([^"]+)"/) || [])[1] || 'someone';
            return { status: 200, ok: true, body: { results: [{ title: `${who} sells shares as Acme rockets rally`, url: `https://news.example.com/${encodeURIComponent(who)}`, published: '2026-12-08T10:00:00Z', excerpt: 'Filings show the sale.' }] } };
        },
    };
    const house = {
        reportUrl: (year, id) => `https://clerk.test/${year}/${id}.pdf`,
        async index(year) { return year === 2026 ? parseIndex(fx('2026FD.xml')) : []; },
        async report(year, id) { return { 20037952: fx('ptr-stocks.txt'), 20036879: fx('ptr-ranges.txt') }[id] || ''; },
    };
    const stocks = {
        provider: 'massive', name: 'Massive', recency: 'end of day',
        async day(date) { const at = Date.parse(`${date}T21:00:00Z`); return { date, rows: [{ symbol: 'ACME', open: 49, high: 51, low: 48, close: 50, volume: 1_000_000, vwap: 50, trades: 9000, at }] }; },
    };
    const t = await boot({ log: quiet, house, senate: null, ai, stocks, rights: agreedWith('massive', 'bls-economic-releases', 'dol-weekly-claims') });
    t.clock.advance(Date.parse('2026-12-10T12:00:00Z') - t.T0);
    const now = t.clock.now();

    const ACME = { cik: '0000099999', name: 'ACME ROCKETS INC', symbol: 'ACME' };
    const CEO = { cik: '0001111111', name: 'STARK ANTHONY E' };
    const acme = await t.instrument({ symbol: 'ACME', name: 'ACME ROCKETS INC', cik: '99999', exchange: 'NYSE' });
    await t.ctx.people.record(filing('0000000001-23-000001', CEO, ACME, [{ code: 'S', date: '2023-03-01', shares: 1000, price: 20, after: 99000 }]));
    await t.ctx.people.record(filing('0000000001-26-000001', CEO, ACME, [{ code: 'S', date: '2026-12-09', shares: 60000, price: 50, after: 39000 }]));
    await t.ctx.congress.tick({ perTick: 8 });
    await t.ctx.worker.newsTick();
    await t.ctx.stocks.tick({ perTick: 2 });
    await t.ctx.freshness.report('test-feed', { name: 'Test feed', status: 'healthy', lastSuccessAt: now - 2 * HOUR, staleAfterSec: 3600 });
    await t.observe(acme, { metric: 'price.close', value: '50.00', source_ref: 'stale-close', observed_at: t.iso(now - 3 * HOUR), retrieved_at: t.iso(now - 2 * HOUR) });

    const page = async (p) => { const r = await t.get(p); assert.strictEqual(r.status, 200, p + ': ' + r.text.slice(0, 300)); return r.text; };

    await check("the home page's Congress pane holds trades, and each traded and reported day is a <time>", async () => {
        const home = await page('/');
        const pane = (home.match(/id="congress"[\s\S]*?<\/ol>/) || [''])[0];
        assert.match(pane, /<li data-ov-view="trade:congress_member:\d+"><span class="tr-entity-label"><a href="\/congress\//, 'the pane is filled, each card with its member\'s view ref');
        assert.match(pane, /· traded <time datetime="\d{4}-\d{2}-\d{2}">\d{4}-\d{2}-\d{2}<\/time>, reported <time datetime="\d{4}-\d{2}-\d{2}">\d{4}-\d{2}-\d{2}<\/time><\/small>/);
        const signals = (home.match(/id="signals"[\s\S]*?<\/ul>/) || [''])[0];
        assert.match(signals, /<li><time datetime="2026-12-09">2026-12-09<\/time> <span>/, 'the signal pane is filled, its day a <time>');
        assert.match(signals, /for the first time since <time datetime="2023-03-01">2023-03-01<\/time>/, 'the earlier sale is a <time>');
        assert.deepStrictEqual(textDates(home), [], 'no date on the home page is plain text');
    });

    await check('/news: each story\'s day is a <time>', async () => {
        const news = await page('/news');
        assert.match(news, /<a href="https:\/\/news\.example\.com\/[^"]+" rel="noopener nofollow ugc">[^<]+<\/a> <small>news\.example\.com · <time datetime="2026-12-08">2026-12-08<\/time>/);
        assert.deepStrictEqual(textDates(news), []);
    });

    await check("a person's page: the news, the first sale's earlier sale and every row are <time>s", async () => {
        const person = await page('/p/1111111-anthony-e-stark');
        assert.match(person, /<h2 id="pp-news">In the news<\/h2>[\s\S]*?· <time datetime="2026-12-08">2026-12-08<\/time>/);
        assert.match(person, /for the first time since <time datetime="2023-03-01">2023-03-01<\/time>/);
        assert.match(person, /<td data-label="Date"><time datetime="2023-03-01">2023-03-01<\/time><\/td>/);
        assert.deepStrictEqual(textDates(person), []);
    });

    await check('/signals: the earlier sale of a first sale is a <time>', async () => {
        const signals = await page('/signals');
        assert.match(signals, /for the first time since <time datetime="2023-03-01">2023-03-01<\/time>/);
        assert.deepStrictEqual(textDates(signals), []);
    });

    await check("/stocks and /markets: the newest close's day is a <time>", async () => {
        const list = await page('/stocks');
        assert.match(list, /read after the market shuts; the newest is <time datetime="2026-12-09">2026-12-09<\/time>\./);
        assert.deepStrictEqual(textDates(list), []);
        assert.match(await page('/markets'), /the newest is <time datetime="2026-12-09">2026-12-09<\/time>\./);
    });

    await check('/releases: the day the recorded calendar was checked is a <time>', async () => {
        const releases = await page('/releases');
        assert.match(releases, /Initial official calendar checked <time datetime="2026-12-28">2026-12-28<\/time>\./);
    });

    await check('an instrument whose source went stale says since when as a <time>, in the pill and in its fold', async () => {
        const since = new Date(now - HOUR).toISOString();
        const inst = await page('/i/ACME');
        assert.ok(inst.includes(`stale since <time datetime="${since}" data-ov-time="datetime">10 Dec 11:00 UTC</time></span>`), 'the pill');
        assert.ok(inst.includes(`Stale since <time datetime="${since}" data-ov-time="datetime">10 Dec 2026 11:00 UTC</time>: the source is behind its own freshness window.`), 'the fold');
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
