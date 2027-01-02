'use strict';
/**
 * An instrument document whose published_at/retrieved_at is a finite number past the last date
 * JavaScript can name (8640000000000001, one past the maximum) must not fail that instrument's
 * document feed: `new Date(ms).toISOString()` throws RangeError on such a value, so the feed
 * says "no date stated" and gives the item no published date, while a document with a usable
 * date keeps it. The rows are stored directly, as a source row already held would be read.
 * No network: the app boots on PGlite with mock neighbours (test/helpers/boot.js).
 *   node test/document-feed-says-no-date-stated-for-a-date-past-the-last-javascript-date.test.js
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const OVERFLOW = 8640000000000001;   // one past the last instant a Date can name

(async () => {
    const t = await boot();
    const instrument = await t.instrument({ symbol: 'OVFE', name: 'Overflow Feed Co', cik: '1234567' });
    const insert = t.ctx.store.db.prepare(`INSERT INTO trade_source_documents
        (id, instrument_id, source_key, source_item_id, source_revision, kind, form_type, title, filer_name, cik, accession, url,
         published_at, source_updated_at, retrieved_at, first_seen_at, recorded_at, updated_at)
        VALUES (?, ?, 'test-feed', ?, 1, 'filing', '8-K', ?, 'Overflow Feed Co', '0001234567', '0001234567-26-000001', 'https://example.invalid/8k',
         ?, NULL, ?, ?, ?, ?)`);
    const insertDoc = (suffix, title, published, retrieved) =>
        insert.run(`doc_ovfe${suffix}`, instrument.id, `itm_ovfe${suffix}`, title, published, retrieved, t.T0, t.T0, t.T0);
    await insertDoc('big', 'Overflow dated filing', OVERFLOW, OVERFLOW);
    await insertDoc('ok', 'Ordinary dated filing', t.T0 - 60000, t.T0);

    await check('the instrument RSS feed answers, says no date stated for the unusable row and keeps the usable date', async () => {
        const rss = await t.get('/i/OVFE/documents.xml');
        assert.strictEqual(rss.status, 200, rss.text.slice(0, 300));
        assert.strictEqual((rss.text.match(/<item>/g) || []).length, 2, 'both documents are items');
        assert.ok(rss.text.includes('Filed no date stated; retrieved no date stated'), 'the unusable dates read as no date stated');
        assert.strictEqual((rss.text.match(/<pubDate>/g) || []).length, 1, 'only the usable filing has a pubDate');
        assert.ok(rss.text.includes(new Date(t.T0 - 60000).toUTCString()), 'the usable date is still stated');
        assert.doesNotMatch(rss.text, /8640|Invalid time value/);
    });

    await check('the instrument JSON and Atom feeds answer; the unusable row has no published date in either', async () => {
        const jf = (await t.get('/i/OVFE/documents.json')).json();
        assert.strictEqual(jf.items.length, 2);
        const unusable = jf.items.find((i) => i.title.includes('Overflow dated filing'));
        assert.ok(unusable, 'the unusable-date document is in the JSON feed');
        assert.strictEqual(unusable.date_published, undefined, 'no invented date_published');
        assert.ok(unusable.summary.includes('no date stated'), 'its summary says no date stated');
        const usable = jf.items.find((i) => i.title.includes('Ordinary dated filing'));
        assert.strictEqual(usable.date_published, new Date(t.T0 - 60000).toISOString(), 'the usable date_published is unchanged');

        const atom = await t.get('/i/OVFE/documents.atom');
        assert.strictEqual(atom.status, 200, atom.text.slice(0, 300));
        assert.strictEqual((atom.text.match(/<entry>/g) || []).length, 1, 'Atom leaves out the entry with no usable date');
        assert.ok(atom.text.includes(new Date(t.T0 - 60000).toISOString()), 'Atom keeps the usable date');
    });

    await check('the site-wide feed answers too, over the same row', async () => {
        const feed = await t.get('/feed.json');
        assert.strictEqual(feed.status, 200, feed.text.slice(0, 300));
        const unusable = feed.json().items.find((i) => i.title.includes('Overflow dated filing'));
        assert.ok(unusable && unusable.date_published === undefined && unusable.summary.includes('no date stated'));
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
