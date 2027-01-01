'use strict';
/**
 * The home and the markets pages print a date only through render/dates.js and render/views.js: a value that is not a
 * real day or moment never fails the page and never reaches a <time datetime="…"> as it stands, and `stamp` states a
 * day only when `day` does (a filer's "0202-03-15" for 2022 is no <time> in either). Rendered offline, row by row; no
 * database, market read, browser or server is started.
 *   node test/home-markets-dates-checked.test.js
 */
const assert = require('node:assert/strict');
const { createUrls } = require('../server/domain/urls');
const home = require('../server/render/home');
const markets = require('../server/render/markets');
const { day, stamp } = require('../server/render/dates');

const urls = createUrls({ baseUrl: 'https://example.invalid' });
const s = (v) => String(v);

// A day, or a moment in UTC to the millisecond: what a program can read from datetime="…".
const READABLE = /^(?:19|20)\d{2}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}\.\d{3}Z)?$/;
const datetimes = (html) => [...s(html).matchAll(/<time[^>]*\sdatetime="([^"]*)"/g)].map((m) => m[1]);
const noRawDatetime = (html, what) => {
    for (const v of datetimes(html)) assert.match(v, READABLE, `${what}: datetime="${v}" is not a day or a moment`);
};

const rate = (observed_at) => ({ symbol: 'USD', name: 'US dollar',
    latest: { instrument_id: 'ins_fixture_1', value: '1.25', observed_at, source_key: 'ecb-euro-reference-rates' }, previous: null });
const brief = (date) => ({ date, reviewed: true, summary: 'The market moved.', points: [], cites: [], gaps: [],
    disclaimer: 'Information only; not investment advice.' });
const homeWith = (extra) => s(home.homePage({ stats: {}, v2: {}, briefs: [], rates: [], reports: [], forms: [], recent: [],
    movers: { instruments: [], latest: new Map(), latestDocs: new Map() }, faq: [], ...extra }, urls));

function main() {
    // The home's euro rate card: observed_at is a bigint of epoch milliseconds, and one that is not a time at all must
    // not take the page down.
    const good = homeWith({ rates: [rate(Date.parse('2026-12-16T00:00:00Z'))] });
    assert.ok(good.includes('Rate of <time datetime="2026-12-16">2026-12-16</time>'), 'the rate date is the stated day');
    noRawDatetime(good, 'home, a real rate');
    let bad = null;
    assert.doesNotThrow(() => { bad = homeWith({ rates: [rate('when the source said')] }); }, 'a rate date that is no time does not fail the home');
    assert.ok(!bad.includes('datetime="when the source said"'), 'and is not printed as a datetime');
    noRawDatetime(bad, 'home, a rate date that is no time');

    // The market brief's day, on the home and on its own page.
    for (const [what, out] of [['the home', homeWith({ marketBrief: brief('0202-03-15') })], ['its own page', s(home.marketBriefPage(brief('0202-03-15')))]]) {
        assert.ok(!out.includes('datetime="0202'), `${what}: a day that is not stated is no <time>`);
        assert.ok(out.includes('0202-03-15'), `${what}: it is written as it stands`);
        noRawDatetime(out, `${what}, a mistyped brief day`);
    }
    const real = homeWith({ marketBrief: brief('2026-12-16') });
    assert.ok(real.includes('rates on OpenVibe.Trade. <time datetime="2026-12-16">2026-12-16</time>.'), 'a real brief day stays a <time>');
    assert.ok(s(home.marketBriefPage(brief('2026-12-16'))).includes('Market brief, <time datetime="2026-12-16">2026-12-16</time>'), 'and on its own page');

    // The markets page and an instrument's price section.
    const marketsPage = s(markets.marketsPage({ crypto: [], metals: [], movers: [], stats: { newest: 'not a time' }, equities: [], stocks: null }));
    assert.ok(!marketsPage.includes('datetime="not a time"'), 'the markets page prints no raw datetime');
    assert.ok(marketsPage.includes('not stated by the source'), 'and says a time that is not there');
    noRawDatetime(marketsPage, 'the markets page');
    const quote = (as_of) => ({ price: 12.5, source: 'test-feed', as_of, kind: 'equity', extra: {} });
    const section = (as_of) => s(markets.priceSection({ quote: quote(as_of), points: [], range: '1d', keepMs: 86_400_000, symbol: 'OLDCO', archived: true }));
    assert.ok(section('2026-09-01T10:00:00.000Z').includes('As of <time datetime="2026-09-01T10:00:00.000Z" data-ov-time="datetime">2026-09-01 10:00 UTC</time>'),
        'a moment stays a <time> the reader\'s zone can say');
    assert.doesNotThrow(() => section(null), 'a quote with no time does not fail the price section');
    noRawDatetime(section(null), 'a price section with no time');

    // The shared rule: `stamp` states a day only when `day` does.
    assert.strictEqual(s(day('0202-03-15')), '0202-03-15');
    assert.strictEqual(s(stamp('0202-03-15T00:00:00Z')), '–', 'a lead day day() does not state is no <time> in stamp either');
    assert.strictEqual(s(stamp('2026-12-16T10:00:00Z')), '<time datetime="2026-12-16T10:00:00.000Z">2026-12-16 10:00 UTC</time>');
    assert.strictEqual(s(day(Date.parse('2026-12-16T10:00:00Z'))), '<time datetime="2026-12-16">2026-12-16</time>', 'epoch milliseconds are that day');
    assert.strictEqual(s(day(Number.NaN)), '–');
    // A finite number past the last instant a Date can name (main's rule for quote times) is nothing here too, never a throw.
    const OVERFLOW = 8640000000000001;
    assert.strictEqual(s(day(OVERFLOW)), '–', 'an overflow number is no day and does not throw');
    let over = null;
    assert.doesNotThrow(() => { over = homeWith({ rates: [rate(OVERFLOW)] }); }, 'an overflow rate date does not fail the home');
    noRawDatetime(over, 'home, an overflow rate date');
    noRawDatetime(section(OVERFLOW), 'a price section with an overflow time');

    console.log('home-markets-dates-checked: the home, the market brief, the markets page and the price section print no raw datetime and never fail on a value that is not a date');
}
main();
