'use strict';
/**
 * Day files for news, releases and documents (12-28; domain/archive.js, migrations/0029_day_rows.sql): each kind in the
 * order Trade first had its rows, each asking its own source's terms (a news site, an agency, a document's source), a
 * revision in its own day naming the row it corrects, a removed row left out and counted, a text in the file only under
 * 64 KB (else where it is), each kind from its own first whole day (said in the index), and a written day never changes.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { boot, check, done } = require('./helpers/boot');
const { createArchive } = require('../server/domain/archive');

const D0 = '2026-12-19';
const D1 = '2026-12-20';
const D2 = '2026-12-21';
const at = (day, hm) => Date.parse(`${day}T${hm}:00Z`);
const NOW = at('2026-12-22', '01:00');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trade-archive-kinds-'));
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const lines = (file) => zlib.gunzipSync(fs.readFileSync(file)).toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const indexOf = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
const entry = (dir, kind, day) => indexOf(dir).days.find((e) => e.kind === kind && e.day === day);
const files = (dir) => fs.readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.ndjson.gz')).sort();

(async () => {
    const main = path.join(root, 'main');
    const t = await boot({ env: { TRADE_ARCHIVE: 'on', TRADE_ARCHIVE_DIR: main } });
    const db = t.ctx.store.db;
    // Where a row stands: as if Trade had stored it then (the trigger stamps the database's clock).
    const place = (kind, ref, rev, ms) => db.prepare('UPDATE trade_day_rows SET first_seen_at = ?, stored_at = ? WHERE kind = ? AND ref = ? AND rev = ?').run(ms, ms, kind, ref, rev);
    const since = (ms) => db.prepare("UPDATE trade_sync_state SET cursor = ? WHERE name = 'day_rows.since'").run(ms);
    const cursorOf = async (kind, ref, rev) => { const r = await db.prepare('SELECT tx, id FROM trade_day_rows WHERE kind = ? AND ref = ? AND rev = ?').get(kind, ref, rev); return `${r.tx}.${r.id}`; };
    const news = async (id, host, ms, title) => {
        await db.prepare(`INSERT INTO trade_news (id, subject_kind, subject_key, url, title, source_host, snippet, published, query, found_at)
            VALUES (?, 'issuer', '0001045810', ?, ?, ?, ?, '2026-12-20', 'NVIDIA (NVDA) stock insiders', ?)`).run(id, `https://${host}/${id}`, title, host, `Snippet of ${title}`, ms);
        await place('news', id, 0, ms);
    };
    const doc = async (id, source, kind, ms, title) => {
        await db.prepare(`INSERT INTO trade_source_documents (id, instrument_id, source_key, source_item_id, source_revision, kind, form_type, title, cik, accession, url,
            published_at, retrieved_at, first_seen_at, recorded_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, '8-K', ?, '0001045810', ?, ?, ?, ?, ?, ?, ?)`)
            .run(id, nvda.id, source, `itm_${id}`, kind, title, `0001045810-26-${id}`, `https://www.sec.gov/${id}`, ms - 60_000, ms - 1000, ms - 1000, ms, ms);
        await place('document', id, 1, ms);
    };
    const release = async (id, source, series, kind, ms, payload) => {
        await db.prepare('INSERT INTO trade_release_clock_items (item_id, revision, source, series, kind, captured_at, payload) VALUES (?, 1, ?, ?, ?, ?, ?::jsonb)')
            .run(id, source, series, kind, ms - 1000, JSON.stringify(payload));
        await place('release', id, 1, ms);
    };
    const write = async (a) => {
        for (let i = 0; i < 200; i++) { const r = await a.tick({ now: NOW, max: 30 }); if (r.written || r.stopped) return r; await new Promise((ok) => setTimeout(ok, 50)); }
        throw new Error('the day files were not written in 10 s');
    };
    const another = (dir, o = {}) => createArchive({ store: t.ctx.store, changes: t.ctx.changes, rights: o.rights || t.ctx.rights, config: { dir }, log: { warn() {} } });
    const claims = (value) => ({ id: 'claims:2026-12-13', series: 'claims', value, unit: 'claims', source_url: 'https://oui.doleta.gov/press/2026/121826.pdf', source: 'dol-weekly-claims' });
    // A schedule of 400 releases: its parsed snapshot is over 64 KB.
    const schedule = Array.from({ length: 400 }, (_, i) => ({ id: `cpi:${2000 + i}-01`, series: 'cpi', name: 'Consumer Price Index — all items', reference_period: `${2000 + i}-01`,
        scheduled_at: `${2000 + i}-02-12T13:30:00Z`, unit: 'percent m/m SA', source_url: 'https://www.bls.gov/schedule/news_release/cpi.htm', source: 'bls-economic-releases' }));
    let nvda;

    try {
        nvda = await t.instrument({ symbol: 'NVDA', name: 'NVIDIA Corporation', cik: '0001045810' });
        await since(at(D0, '00:00'));
        await news('tnw_1', 'sec.gov', at(D1, '10:00'), 'NVIDIA insider sells');
        await news('tnw_2', 'reuters.com', at(D1, '11:00'), 'A site nobody read the terms of');
        await news('tnw_0', 'sec.gov', at(D1, '09:00'), 'Found first');
        await news('tnw_3', 'sec.gov', at(D2, '09:00'), 'The next day');
        await doc('doc_a', 'sec-submissions', 'filing', at(D1, '10:00'), 'A 8-K');
        await doc('doc_x', 'wire-x', 'article', at(D1, '11:00'), 'An article from a wire nobody read the terms of');
        await doc('doc_r', 'sec-submissions', 'filing', at(D1, '12:00'), 'Taken back');
        await db.prepare("UPDATE trade_source_documents SET source_revision = 2, title = 'A 8-K/A', updated_at = ? WHERE id = 'doc_a'").run(at(D2, '08:00'));
        await place('document', 'doc_a', 2, at(D2, '08:00'));
        await db.prepare("UPDATE trade_source_documents SET removed_at = ?, removed_reason = 'takedown' WHERE id = 'doc_r'").run(at(D2, '01:00'));
        await release('itm_r1', 'dol-weekly-claims', 'claims', 'release', at(D1, '10:00'), claims(220000));
        await release('itm_r2', 'bls-economic-releases', 'cpi', 'schedule', at(D1, '11:00'), schedule);
        await release('itm_r3', 'dol-weekly-claims', 'claims', 'release', at(D1, '12:00'), claims(1));
        await db.prepare("UPDATE trade_release_clock_items SET revision = 2, payload = ?::jsonb WHERE item_id = 'itm_r1'").run(JSON.stringify(claims(221000)));
        await place('release', 'itm_r1', 2, at(D2, '10:00'));
        await db.prepare("UPDATE trade_release_clock_items SET revision = 2, removed = true WHERE item_id = 'itm_r3'").run();

        await check('every new kind writes its finished days from its own first day, and the index says from when', async () => {
            assert.ok((await write(t.ctx.archive)).written >= 3);
            const kinds = ['document', 'news', 'release'];
            assert.deepStrictEqual(files(main), kinds.flatMap((k) => [D0, D1, D2].map((d) => `${k}/${d}.ndjson.gz`)));
            const idx = indexOf(main);
            for (const k of kinds) assert.deepStrictEqual(idx.kinds[k], { from: D0, through: D2 }, k);
            assert.strictEqual(entry(main, 'news', D0).rows, 0, 'a quiet day is listed with 0 rows');
            for (const e of idx.days) assert.strictEqual(e.sha256, sha(path.join(main, e.kind, `${e.day}.ndjson.gz`)), `${e.kind} ${e.day}`);
        });

        await check('news: in the order found, the snippet as text and the page as text_url; a site nobody read the terms of is withheld', async () => {
            const d1 = lines(path.join(main, 'news', `${D1}.ndjson.gz`));
            assert.deepStrictEqual(d1.map((x) => x.row.title), ['Found first', 'NVIDIA insider sells']);
            assert.deepStrictEqual(Object.keys(d1[1]), ['cursor', 'first_seen_at', 'kind', 'ref', 'rev', 'source', 'corrects', 'row', 'text_url', 'text', 'stored_at']);
            assert.deepStrictEqual([d1[1].first_seen_at, d1[1].text, d1[1].text_url, d1[1].row.found_at], ['2026-12-20T10:00:00Z', 'Snippet of NVIDIA insider sells', 'https://sec.gov/tnw_1', '2026-12-20T10:00:00Z']);
            assert.deepStrictEqual([entry(main, 'news', D1).rows, entry(main, 'news', D1).withheld], [2, 1]);
            assert.ok(!zlib.gunzipSync(fs.readFileSync(path.join(main, 'news', `${D1}.ndjson.gz`))).toString().includes('reuters'), 'the withheld row is not in the file');
        });

        await check('documents: any source, a revision in its own day naming the row it corrects, a removed one left out, a source not ours withheld', async () => {
            const d1 = lines(path.join(main, 'document', `${D1}.ndjson.gz`));
            const d2 = lines(path.join(main, 'document', `${D2}.ndjson.gz`));
            assert.deepStrictEqual(d1.map((x) => x.row.title), ['A 8-K']);
            assert.deepStrictEqual([d1[0].row.symbol, d1[0].source, d1[0].text_url, d1[0].text, d1[0].row.published_at], ['NVDA', 'sec-submissions', 'https://www.sec.gov/doc_a', null, '2026-12-20T09:59:00Z']);
            assert.deepStrictEqual(d2.map((x) => [x.row.title, x.rev, x.corrects]), [['A 8-K/A', 2, d1[0].cursor]]);
            assert.strictEqual(d1[0].cursor, await cursorOf('document', 'doc_a', 1));
            const e = entry(main, 'document', D1);
            assert.deepStrictEqual([e.rows, e.withheld, e.removed], [1, 1, 1]);
        });

        await check('releases: the snapshot is the text under 64 KB, a bigger one says where it is; a revision corrects; a removed one is left out', async () => {
            const d1 = lines(path.join(main, 'release', `${D1}.ndjson.gz`));
            assert.deepStrictEqual(d1.map((x) => x.ref), ['itm_r1', 'itm_r2']);
            assert.deepStrictEqual(d1[0].text, claims(220000));
            assert.deepStrictEqual(d1[0].row, { series: 'claims', kind: 'release', retrieved_at: '2026-12-20T09:59:59Z' });
            assert.strictEqual(d1[1].text, null);
            assert.match(d1[1].text_left_out, /^\d+ bytes, 64 KB or more: read it at text_url$/);
            assert.strictEqual(d1[1].text_url, 'https://www.bls.gov/schedule/news_release/cpi.htm');
            const d2 = lines(path.join(main, 'release', `${D2}.ndjson.gz`));
            assert.deepStrictEqual(d2.map((x) => [x.ref, x.rev, x.corrects, x.text.value]), [['itm_r1', 2, d1[0].cursor, 221000]]);
            assert.strictEqual(entry(main, 'release', D1).removed, 1);
        });

        await check("each kind asks its own source's terms: an agency that may not be passed on is withheld, the others stay", async () => {
            const dir = path.join(root, 'rights');
            const sdk = t.ctx.rights;
            const rights = { SOURCES: sdk.SOURCES, may: (id, use) => (id === 'dol-weekly-claims' ? false : sdk.may(id, use)) };
            await write(another(dir, { rights }));
            assert.deepStrictEqual([entry(dir, 'release', D1).rows, entry(dir, 'release', D1).withheld], [1, 1]);
            assert.deepStrictEqual(entry(dir, 'news', D1).rows, 2);
        });

        await check('a kind kept from mid-day starts with the next whole day; news copied from before starts with its first row', async () => {
            const dir = path.join(root, 'from');
            await since(at(D1, '09:30'));
            await write(another(dir));
            const idx = indexOf(dir);
            assert.deepStrictEqual(idx.kinds, { news: { from: D1, through: D2 }, release: { from: D2, through: D2 }, document: { from: D2, through: D2 } });
            assert.deepStrictEqual(files(dir), ['document/2026-12-21.ndjson.gz', 'news/2026-12-20.ndjson.gz', 'news/2026-12-21.ndjson.gz', 'release/2026-12-21.ndjson.gz']);
        });

        await check('served, and a written day never changes: a row stored into it later is not added', async () => {
            const before = files(main).map((f) => sha(path.join(main, f)));
            await news('tnw_4', 'sec.gov', at(D1, '15:00'), 'Stored into a written day');
            assert.deepStrictEqual(await t.ctx.archive.tick({ now: NOW }), { written: 0 });
            assert.deepStrictEqual(files(main).map((f) => sha(path.join(main, f))), before);
            const res = await fetch(`${t.base}/api/v1/archive/release/${D1}.ndjson.gz`);
            assert.strictEqual(res.status, 200);
            assert.strictEqual(res.headers.get('etag'), `"${entry(main, 'release', D1).sha256}"`);
            assert.deepStrictEqual((await t.get('/api/v1/archive/index.json')).json().kinds, indexOf(main).kinds);
            assert.strictEqual((await t.get(`/api/v1/archive/prices/${D1}.ndjson.gz`)).json().code, 'archive.no_day');
        });
    } finally {
        await t.close();
        fs.rmSync(root, { recursive: true, force: true });
    }
    done();
})();
