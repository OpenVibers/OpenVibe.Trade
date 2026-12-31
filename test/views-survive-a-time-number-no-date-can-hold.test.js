'use strict';
/**
 * A time a page prints is a number Date can hold, or the page says the time is not stated. A row whose time is a
 * number no Date can hold (NaN, or beyond ±8.64e15 ms: a document's published_at is whatever epoch milliseconds its
 * source item stated, and nothing bounds it) must not throw out of every page that prints a time.
 * Synthetic display rows only. No database, market reads, analytics client or server is started.
 *   node test/views-survive-a-time-number-no-date-can-hold.test.js
 */
const assert = require('node:assert/strict');
const { createUrls } = require('../server/domain/urls');
const views = require('../server/render/views');

const urls = createUrls({ baseUrl: 'https://example.invalid' });
const s = (v) => String(v);
const UNUSABLE = [NaN, 8.7e15, -8.7e15, 1e17, Infinity, -Infinity];
const USABLE = 1790000000000;   // 2026-09-21T14:13:20Z

const instrument = { id: 'ins_fixture_1', symbol: 'TEST', name: 'Test Co', kind: 'equity', exchange: null, cik: '0000000001', currency: 'USD', status: 'active' };
const observation = (over) => ({
    id: 'obs_fixture_1', metric: 'revenue', value: '1000', unit: 'USD', currency: 'USD', period: null,
    observed_at: USABLE, retrieved_at: USABLE, max_age_sec: null,
    source: { key: 'test-feed', url: null, ref: 'ref-1' },
    freshness: { stale: false, stale_since: null, reason: null },
    ...over,
});
const source = (over) => ({ key: 'test-feed', name: 'Test feed', status: 'fresh', stale: false, stale_since: null, last_success_at: USABLE, stale_after_sec: 3600, upstream_status: null, ...over });

const companyPage = (over) => views.instrumentPage({
    instrument, aliases: [], observations: [], sources: [], documents: [], context: null, urls,
    viewer: null, watchlists: [], csrf: '', loginHref: '/auth/login', limits: {}, brief: null, briefs: { canAsk: false },
    pager: null, notice: null, ...over,
});
const editorPage = (over) => views.editorInstrument({
    instrument, aliases: [], revisions: [], documents: [], observations: [], csrf: '', notice: null, kinds: ['equity'], head: 0, ...over,
});

let failures = 0;
async function check(name, fn) {
    try { await fn(); console.log('  ✓', name); } catch (e) { failures++; console.log('  ✗', name, '\n     ', (e.stack || String(e)).split('\n').slice(0, 8).join('\n      ')); }
}

(async () => {
    await check('a number no Date can hold is not a time: when(), timeTag() and staleBadge() say so instead of throwing', async () => {
        for (const v of UNUSABLE) {
            assert.equal(s(views.when(v)), '<span class="muted">not stated by the source</span>', String(v));
            assert.equal(s(views.when(v, 'never')), '<span class="muted">never</span>', String(v));
            assert.equal(s(views.timeTag(v, 'the words')), 'the words', String(v));
            // NaN is not there at all (the badge says the source never fetched); a number beyond Date's range is there but is no time.
            assert.equal(s(views.staleBadge({ stale: true, stale_since: v })), Number.isNaN(v)
                ? '<span class="badge stale">stale</span> <span class="muted">(never fetched successfully)</span>'
                : '<span class="badge stale">stale</span> since <span class="muted">not stated by the source</span>', String(v));
        }
    });

    await check('a company page whose rows carry such numbers still renders, with no invented time', async () => {
        const page = s(companyPage({
            observations: [
                observation({ observed_at: NaN, retrieved_at: 8.7e15 }),
                observation({ id: 'obs_fixture_2', freshness: { stale: true, stale_since: 1e17, reason: 'source_stale' } }),
            ],
            sources: [source({ last_success_at: 8.7e15, stale_since: NaN, status: 'stale', stale: true })],
        }));
        assert.match(page, /<h1>TEST/);
        assert.match(page, /time not stated/, 'the observation row says its time is not stated');
        assert.ok(page.includes('<span class="muted">never</span>'), 'the source row says its last successful fetch is never, not a made-up time');
        assert.doesNotMatch(page, /datetime="(NaN|Invalid|undefined)/, 'no <time> a program would read as a real one');
        assert.doesNotMatch(page, /Invalid time value/);
    });

    await check('the editor page of an instrument with such a document row still renders', async () => {
        const page = s(await editorPage({
            documents: [{ id: 'doc_fixture_1', kind: 'filing', form_type: '10-K', title: 'A filing', filer_name: 'Test Co', published_at: 8.7e15, retrieved_at: NaN }],
            observations: [{ id: 'obs_fixture_1', metric: 'revenue', value: '1000', unit: 'USD', observed_at: 1e17 }],
        }));
        assert.match(page, /A filing/);
        assert.match(page, /not stated by the source/);
        assert.doesNotMatch(page, /datetime="(NaN|Invalid|undefined)/);
    });

    await check('a time a Date can hold prints exactly as it did', async () => {
        assert.equal(s(views.when(USABLE)), '<time datetime="2026-09-21T14:13:20.000Z" data-ov-time="datetime">2026-09-21 14:13 UTC</time>');
        assert.equal(s(views.timeTag(USABLE, 'the words')), '<time datetime="2026-09-21T14:13:20.000Z" data-ov-time="datetime">the words</time>');
        assert.equal(s(views.when('2026-09-21T14:13:20.000Z')), '<time datetime="2026-09-21T14:13:20.000Z" data-ov-time="datetime">2026-09-21 14:13 UTC</time>');
        assert.equal(s(views.when(null)), '<span class="muted">not stated by the source</span>');
        assert.equal(s(views.when('not a time')), '<span class="muted">not stated by the source</span>');
        const page = s(companyPage({ observations: [observation()], sources: [source()] }));
        assert.ok(page.includes('Observed <time datetime="2026-09-21T14:13:20.000Z" data-ov-time="datetime">21 Sep 14:13 UTC</time>'), page);
        assert.ok(page.includes('Retrieved</dt><dd><time datetime="2026-09-21T14:13:20.000Z" data-ov-time="datetime">21 Sep 2026 14:13 UTC</time>'), page);
    });

    console.log(failures ? `\n${failures} failed` : '\nall passed');
    process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
