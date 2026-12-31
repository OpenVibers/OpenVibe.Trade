'use strict';
/**
 * A rate card on the home prints its rate day through the shared day (server/render/dates.js), so a rate row whose
 * observed_at is not a usable moment (not there, or not a moment) still draws its card and says what it has, instead
 * of throwing out of the home's rates block. A rate's observed_at is epoch milliseconds (trade_market_observations.
 * observed_at), which the card turns into a moment first, so a real rate day stays a <time> a program can read.
 * Synthetic display rows only. No database, market reads, analytics client or server is started.
 *   node test/home-rate-card-survives-an-unusable-rate-date.test.js
 */
const assert = require('node:assert/strict');
const { createUrls } = require('../server/domain/urls');
const home = require('../server/render/home');

const urls = createUrls({ baseUrl: 'https://example.invalid' });
const LATEST = Date.parse('2026-09-21T12:00:00Z');
const PREVIOUS = Date.parse('2026-09-20T12:00:00Z');
const row = (observed_at, previous = null) => ({
    symbol: 'USD', name: 'US Dollar',
    latest: { instrument_id: 'ins_fixture_1', value: '1.0925', observed_at, source_key: 'ecb-euro-reference-rates' },
    previous: previous && { instrument_id: 'ins_fixture_1', value: '1.0900', observed_at: previous, source_key: 'ecb-euro-reference-rates' },
});
const homeBody = (r) => String(home.homePage({
    stats: {}, v2: {}, briefs: [], rates: [r], reports: [], forms: [], recent: [],
    movers: { instruments: [], latest: new Map(), latestDocs: new Map() }, faq: [],
}, urls));
const card = (body) => {
    const m = /<li class="tr-rate"[^>]*>([\s\S]*?)<\/li>/.exec(body);
    assert.ok(m, 'the rate card is in the home');
    return m[1];
};

let failures = 0;
function check(name, fn) {
    try { fn(); console.log('  ✓', name); } catch (e) { failures += 1; console.log('  ✗', name, '\n     ', (e.stack || String(e)).split('\n').slice(0, 6).join('\n      ')); }
}

check('a rate row with no observed_at draws its card and states no day', () => {
    const body = homeBody(row(undefined));
    assert.match(card(body), /Rate of – · European Central Bank/, card(body));
    assert.doesNotMatch(body, /1970-01-01/, 'a day that was never stated is not shown as the epoch');
});

check('a rate row whose observed_at is not a moment draws its card and writes what it has', () => {
    for (const v of ['not a moment', NaN, Infinity]) {
        const text = card(homeBody(row(v)));
        assert.match(text, /Rate of /, String(v));
        assert.doesNotMatch(text, /<time/, 'no <time> tells a program a day that is not one: ' + String(v));
    }
    assert.match(card(homeBody(row('not a moment'))), /Rate of not a moment/, 'what the row holds is written as it stands');
    assert.match(card(homeBody(row(null))), /Rate of –/, 'nothing there is –');
});

check('a real rate day is still a <time>, for the newest rate and for the one the change is measured from', () => {
    const text = card(homeBody(row(LATEST, PREVIOUS)));
    assert.match(text, /Rate of <time datetime="2026-09-21">2026-09-21<\/time>/, text);
    assert.match(text, /since <time datetime="2026-09-20">2026-09-20<\/time>/, text);
});

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
