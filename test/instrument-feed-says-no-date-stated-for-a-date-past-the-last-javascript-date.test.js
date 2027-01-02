'use strict';
/**
 * A stored document date no JavaScript Date can name (one millisecond past the last
 * instant a Date holds, 8640000000000001) must not take down the instrument's RSS or
 * Atom feed: `new Date(ms).toISOString()` throws RangeError on such a value, so the
 * feed says "no date stated" and gives the item no published date instead, while a
 * document with a usable date keeps it. Rows are stored directly, as a source row
 * already held would be read. No network: the app boots on PGlite with mock
 * neighbours (test/helpers/boot.js).
 *   node test/instrument-feed-says-no-date-stated-for-a-date-past-the-last-javascript-date.test.js
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const OVERFLOW = 8640000000000001;

(async () => {
    const t = await boot();
    const instrument = await t.instrument({ symbol: 'OVFE', name: 'Overflow Feed Co', cik: '1234567' });
    const insert = t.ctx.store.db.prepare(`INSERT INTO trade_source_documents
        (id, instrument_id, source_key, source_item_id, source_revision, kind, form_type, title, filer_name, cik, accession, url,
         published_at, source_updated_at, retrieved_at, first_seen_at, recorded_at, updated_at)
        VALUES (?, ?, 'test-feed', ?, 1, 'filing', '8-K', ?, 'Overflow Feed Co', '0001234567', '0001234567-26-000001', 'https://example.invalid/8k',
         ?, NULL, ?, ?, ?, ?)`);
    await insert.run('doc_ovfebig', instrument.id, 'itm_ovfebig', 'Overflow dated filing', OVERFLOW, OVERFLOW, t.T0, t.T0, t.T0);
    await insert.run('doc_ovfeok', instrument.id, 'itm_ovfeok', 'Ordinary dated filing', t.T0 - 60000, t.T0, t.T0, t.T0, t.T0);

    await check('the instrument RSS feed answers, says no date stated for the unusable row and keeps the usable date', async () => {
        const rss = await t.get('/i/OVFE/documents.xml');
        assert.strictEqual(rss.status, 200, rss.text.slice(0, 300));
        assert.strictEqual((rss.text.match(/<item>/g) || []).length, 2, 'both documents are items');
        assert.ok(rss.text.includes('Filed no date stated; retrieved no date stated'), 'the unusable dates read as no date stated');
        assert.strictEqual((rss.text.match(/<pubDate>/g) || []).length, 1, 'only the usable filing has a pubDate');
        assert.ok(rss.text.includes(new Date(t.T0 - 60000).toUTCString()), 'the usable date is still stated');
    });

    await check('the instrument Atom feed answers and leaves out the entry with no usable date', async () => {
        const atom = await t.get('/i/OVFE/documents.atom');
        assert.strictEqual(atom.status, 200, atom.text.slice(0, 300));
        assert.strictEqual((atom.text.match(/<entry>/g) || []).length, 1, 'Atom leaves out the entry with no usable date');
        assert.ok(atom.text.includes(new Date(t.T0 - 60000).toISOString()), 'Atom keeps the usable date');
        assert.ok(!atom.text.includes('Overflow dated filing'), 'the unusable-date filing is not dated by invention');
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
