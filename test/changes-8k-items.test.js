'use strict';
/**
 * An 8-K's item numbers in /api/v1/changes (12-28; migrations/0030_changes_8k_items.sql). Proves: numbers there at once
 * are in the filing's row and make no other; numbers read from SEC later (documents.enrich8k) make one correction row,
 * not one per item, first seen when they were read and naming the row it corrects; the same numbers again, numbers not
 * found, and a form that is not an 8-K make none; a later Sources revision corrects the correction and keeps the
 * numbers; as_of before the numbers were read does not have them, after it does; the day file of that day has the
 * correction.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { boot, check, done } = require('./helpers/boot');
const { createArchive } = require('../server/domain/archive');

const MIN = 60_000;
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const acc = (n) => `0001045810-26-00000${n}`;

(async () => {
    const found = { [acc(1)]: '5.02,9.01' };
    const edgar = {
        async filings() { return { recent: Object.entries(found).map(([accession, items]) => ({ accession, form: '8-K', items })) }; },
        async filingHeader() { return ''; },
    };
    const t = await boot({ edgar });
    const db = t.ctx.store.db;
    const changes = t.ctx.changes;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trade-8k-changes-'));
    // Real time: the database stamps the list with its own clock (stored_at), as as_of and the day files read it.
    const R = Date.now();
    const SEEN = R - 30 * MIN;
    const READ = R + 10 * MIN;
    t.clock.set(SEEN);
    const nvda = await t.instrument({ symbol: 'NVDA', name: 'NVIDIA Corp', cik: '1045810' });
    const doc = (n, over = {}) => ({
        source_key: 'sec-submissions', source_item_id: `itm_${n}`, source_revision: 1, kind: 'filing', form_type: '8-K', title: `NVIDIA CORP 8-K ${n}`,
        filer_name: 'NVIDIA CORP', cik: '0001045810', accession: acc(n), url: `https://www.sec.gov/x/${n}`, published_at: SEEN - MIN,
        source_updated_at: null, retrieved_at: SEEN, first_seen_at: SEEN, license_note: null, terms_note: null, item_codes: null, ...over,
    });
    // On PostgreSQL the list is read below the oldest transaction still running on the server: wait until it passed the last write.
    const caughtUp = async () => {
        for (let i = 0; i < 200; i++) {
            const top = await db.prepare('SELECT tx, id FROM trade_changes ORDER BY tx DESC, id DESC LIMIT 1').get();
            const h = await changes.head();
            if (!top || (h && Number(top.tx) === h.tx && Number(top.id) === h.id)) return;
            await new Promise((r) => setTimeout(r, 50));
        }
        throw new Error('the horizon did not pass the last write in 10 s');
    };
    const list = async (q = '') => { await caughtUp(); const r = await t.get(`/api/v1/changes?kinds=filing&limit=50${q}`); assert.strictEqual(r.status, 200, r.text); return r.json().changes; };
    const of = (rows, n) => rows.filter((x) => x.title === `NVIDIA CORP 8-K ${n}` || x.title === `NVIDIA CORP 8-K/A ${n}`);

    try {
        await t.ctx.documents.upsert(doc(1), nvda);                                      // numbers read later
        await t.ctx.documents.upsert(doc(2, { item_codes: ['2.02', '9.01'] }), nvda);    // numbers there at once
        await t.ctx.documents.upsert(doc(3), nvda);                                      // numbers never found
        await t.ctx.documents.upsert(doc(4, { form_type: '10-Q', title: 'NVIDIA CORP 8-K 4' }), nvda);

        let original;
        await check('numbers there at once are in the row; one still unknown is null', async () => {
            const rows = await list();
            assert.strictEqual(rows.length, 4);
            assert.deepStrictEqual(of(rows, 2).map((x) => x.items), [['2.02', '9.01']]);
            [original] = of(rows, 1);
            assert.strictEqual(original.items, null);
            assert.strictEqual(of(rows, 4)[0].items, null, 'a 10-Q has no item numbers');
        });

        let correction;
        await check('numbers read later: one correction for the filing, first seen when read, naming the row it corrects', async () => {
            t.clock.set(READ);
            assert.deepStrictEqual(await t.ctx.documents.enrich8k({ limit: 10 }), { checked: 2, known: 1 });
            const rows = await list();
            assert.strictEqual(rows.length, 5, 'one new row, not one per item; none for the 8-K whose numbers were not found');
            const one = of(rows, 1);
            assert.deepStrictEqual(one.map((x) => x.cursor), [original.cursor, one[1].cursor]);
            correction = one[1];
            assert.deepStrictEqual({ ...correction, cursor: 0 }, { ...original, cursor: 0, first_seen_at: iso(READ), items: ['5.02', '9.01'], corrects: original.cursor });
            assert.strictEqual(of(rows, 2).length, 1, 'numbers there at once make no correction');
            assert.strictEqual(of(rows, 3).length, 1);
        });

        await check('the same numbers again make nothing; a Sources revision later corrects the correction and keeps them', async () => {
            const id = (await t.ctx.documents.byItem('itm_1')).id;
            await db.prepare('UPDATE trade_source_documents SET item_codes = ?::text[], updated_at = ? WHERE id = ?').run(['5.02', '9.01'], READ + MIN, id);
            const id2 = (await t.ctx.documents.byItem('itm_2')).id;
            await db.prepare('UPDATE trade_source_documents SET item_codes = ?::text[], updated_at = ? WHERE id = ?').run(['9.01', '2.02'].sort(), READ + MIN, id2);
            assert.strictEqual((await list()).length, 5);
            t.clock.set(READ + 2 * MIN);
            await t.ctx.documents.upsert(doc(1, { source_revision: 2, title: 'NVIDIA CORP 8-K/A 1' }), nvda);
            const one = of(await list(), 1);
            assert.strictEqual(one.length, 3);
            assert.deepStrictEqual([one[2].items, one[2].corrects, one[2].first_seen_at], [['5.02', '9.01'], correction.cursor, iso(READ + 2 * MIN)]);
        });

        await check('as_of before the numbers were read does not have them; after, the correction is there', async () => {
            t.clock.set(READ + 60 * MIN);
            const before = of(await list(`&as_of=${iso(READ - MIN)}`), 1);
            assert.deepStrictEqual(before.map((x) => [x.cursor, x.items]), [[original.cursor, null]]);
            const after = of(await list(`&as_of=${iso(READ + MIN)}`), 1);
            assert.deepStrictEqual(after.map((x) => [x.cursor, x.items, x.corrects]), [[original.cursor, null, null], [correction.cursor, ['5.02', '9.01'], original.cursor]]);
        });

        await check('the day file of the day the numbers were read has the correction', async () => {
            const archive = createArchive({ store: t.ctx.store, changes, rights: t.ctx.rights, config: { dir: root }, log: { warn() {} } });
            let r;
            for (let i = 0; i < 200; i++) { r = await archive.tick({ now: R + 3 * 86_400_000 }); if (r.written) break; await new Promise((ok) => setTimeout(ok, 50)); }
            assert.ok(r.written, JSON.stringify(r));
            const day = dayOf(Math.max(READ, Date.parse(correction.first_seen_at)));
            const rows = zlib.gunzipSync(fs.readFileSync(path.join(root, 'filing', `${day}.ndjson.gz`))).toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
            const line = rows.find((x) => x.cursor === correction.cursor);
            assert.ok(line, `the correction is in ${day}`);
            assert.deepStrictEqual([line.items, line.corrects, line.first_seen_at], [['5.02', '9.01'], original.cursor, iso(READ)]);
        });
    } finally {
        await t.close();
        fs.rmSync(root, { recursive: true, force: true });
    }
    done('8-K item numbers in /changes');
})().catch((e) => { console.error(e); process.exit(1); });
