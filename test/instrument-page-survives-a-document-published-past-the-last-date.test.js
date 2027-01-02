'use strict';
/**
 * A document whose published_at is past the last date JavaScript can name
 * (8640000000000001, one past the maximum — stored unbounded as a bigint, e.g. from a
 * numeric source time through mapping) must not fail the instrument page: the document
 * still shows, its publication date is said to be not stated, and its retrieved date
 * still shows. The value is stored directly, as a row already held would be read.
 * No network: the app boots on PGlite with mock neighbours (test/helpers/boot.js).
 *   node test/instrument-page-survives-a-document-published-past-the-last-date.test.js
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const OVERFLOW = 8640000000000001;   // one past the last instant a Date can name
const REAL = 1750000000000;          // 2025-06-15T15:06:40.000Z

(async () => {
    const t = await boot({ rights: require('./helpers/rights').agreedWith('test-feed') });

    const inst = await t.instrument({ symbol: 'FARDATE', name: 'Far Date Corp' });
    await t.ctx.store.db.prepare(`INSERT INTO trade_source_documents
        (id, instrument_id, source_key, source_item_id, source_revision, kind, form_type, title, filer_name, url,
         published_at, source_updated_at, retrieved_at, first_seen_at, recorded_at, updated_at)
        VALUES (?, ?, 'test-feed', 'itm_far_date_overflow', 1, 'filing', '10-K', 'Far-future annual report', 'Far Date Corp',
         'https://www.sec.gov/filing_far_date', ?, ?, ?, ?, ?, ?)`).
        run('doc_far_date_overflow', inst.id, OVERFLOW, OVERFLOW, t.T0, t.T0, t.T0, t.T0);

    await check('the instrument page still renders the document, saying its publication date was not stated', async () => {
        const r = await t.get('/i/FARDATE');
        assert.strictEqual(r.status, 200, r.text.slice(0, 300));
        assert.match(r.text, /Far-future annual report/);
        assert.match(r.text, /Filed <span class="muted">not stated by the source<\/span>/, 'the unusable publication date reads as not stated, not as a date');
        assert.match(r.text, /retrieved <time datetime="2026-09-22T12:00:00\.000Z"/);
        assert.doesNotMatch(r.text, /datetime="8640/);
        assert.doesNotMatch(r.text, /Invalid time value/);
    });

    await check('the JSON twin carries no publication date for the overflow document, and keeps its retrieved date', async () => {
        const r = await t.get('/i/FARDATE.json');
        assert.strictEqual(r.status, 200, r.text.slice(0, 300));
        const doc = r.json().documents.find((d) => d.id === 'doc_far_date_overflow');
        assert.ok(doc, 'the overflow document is in the JSON twin');
        assert.deepStrictEqual([doc.published_at, doc.source_updated_at], [null, null]);
        assert.strictEqual(doc.retrieved_at, '2026-09-22T12:00:00.000Z');
        assert.strictEqual(doc.first_seen_at, '2026-09-22T12:00:00.000Z');
    });

    await check('the document DTO turns an out-of-range time into null instead of throwing, and a real time still converts', async () => {
        const dto = t.ctx.documents.dto({
            id: 'doc_far_date_overflow', kind: 'filing', form_type: '10-K', title: 'Far-future annual report', filer_name: 'Far Date Corp',
            cik: null, accession: null, url: null, published_at: OVERFLOW, source_updated_at: OVERFLOW, retrieved_at: OVERFLOW, first_seen_at: null,
            source_key: 'test-feed', source_item_id: 'itm_far_date_overflow', source_revision: 1, license_note: null, terms_note: null, item_codes: null,
        });
        assert.deepStrictEqual([dto.published_at, dto.source_updated_at, dto.retrieved_at, dto.first_seen_at], [null, null, null, null]);
        const real = t.ctx.documents.dto({
            id: 'doc_real', kind: 'filing', form_type: '10-K', title: 'Real annual report', filer_name: null,
            cik: null, accession: null, url: null, published_at: REAL, source_updated_at: null, retrieved_at: REAL, first_seen_at: REAL,
            source_key: 'test-feed', source_item_id: 'itm_real', source_revision: 1, license_note: null, terms_note: null, item_codes: null,
        });
        assert.deepStrictEqual(
            [real.published_at, real.source_updated_at, real.retrieved_at, real.first_seen_at],
            ['2025-06-15T15:06:40.000Z', null, '2025-06-15T15:06:40.000Z', '2025-06-15T15:06:40.000Z']);
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
