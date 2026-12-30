'use strict';
/**
 * Day files (12-28; domain/archive.js, http/archive.js): two days and a correction, the order first seen, the day a row
 * was known in, a source that may not be passed on, a row Sources removed, the same bytes when written twice, a restart
 * in the middle (a renamed file not yet in the index, a half-written temporary file), the size cap and a short disk
 * (stop, say so, delete nothing), serving (ETag, immutable, ranges, 304, 404) and the switches (off by default, off in a
 * restore drill, never a relative folder).
 */
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { boot, check, done } = require('./helpers/boot');
const { createArchive } = require('../server/domain/archive');
const configLib = require('../server/config');

const D1 = '2026-12-20';
const D2 = '2026-12-21';
const at = (day, hm) => Date.parse(`${day}T${hm}:00Z`);
const NOW = at('2026-12-22', '01:00');
const FIELDS = ['cursor', 'first_seen_at', 'published_at', 'kind', 'symbol', 'cik', 'form', 'items', 'title', 'url', 'source', 'corrects', 'stored_at'];
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trade-archive-'));
const dirOf = (name) => path.join(root, name);
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const lines = (file) => zlib.gunzipSync(fs.readFileSync(file)).toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const indexOf = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
const of = (idx, kind) => idx.days.filter((e) => e.kind === kind);
const files = (dir) => fs.readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.ndjson.gz')).sort();

(async () => {
    const main = dirOf('main');
    const t = await boot({ env: { TRADE_ARCHIVE: 'on', TRADE_ARCHIVE_DIR: main } });
    const db = t.ctx.store.db;
    const add = async (o) => {
        const r = await db.prepare(`INSERT INTO trade_changes (kind, ref, rev, first_seen_at, published_at, symbol, title, url, source, corrects, retracted_at, stored_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING tx, id`).get(o.kind || 'filing', o.ref, o.rev || 0, o.seen, o.published || null, o.symbol || 'NVDA',
            o.title, o.url || 'https://www.sec.gov/x', o.source || 'sec-submissions', o.corrects || null, o.removed || null, o.stored || o.seen + 1000);
        return `${r.tx}.${r.id}`;
    };
    // On PostgreSQL another file's transaction may still run on the server: the job waits for it, so ask again.
    const write = async (a, o = {}) => {
        for (let i = 0; i < 200; i++) { const r = await a.tick({ now: NOW, ...o }); if (r.written || r.stopped) return r; await new Promise((ok) => setTimeout(ok, 50)); }
        throw new Error('the day files were not written in 10 s');
    };
    const another = (dir, o = {}) => createArchive({ store: t.ctx.store, changes: t.ctx.changes, rights: o.rights || t.ctx.rights, config: { dir, ...o }, log: { warn() {} } });

    let first;
    try {
        first = await add({ ref: 'doc_a', rev: 1, seen: at(D1, '10:00'), published: at(D1, '09:59'), title: 'A 8-K' });
        await add({ ref: 'doc_b', rev: 1, seen: at(D1, '09:00'), stored: at(D1, '11:00'), title: 'B 10-Q' });
        await add({ ref: 'doc_c', rev: 1, seen: at(D1, '12:00'), title: 'Closes from a personal plan', source: 'massive' });
        await add({ ref: 'doc_d', rev: 1, seen: at(D1, '13:00'), title: 'Taken back', removed: at(D2, '01:00') });
        await add({ kind: 'insider', ref: '0001-26-1:ppl_1:1', seen: at(D1, '14:00'), title: 'Elon Musk: Form 4, code S', source: 'sec-ownership' });
        await add({ ref: 'doc_late', rev: 1, seen: at(D1, '23:59'), stored: at(D2, '00:30'), title: 'Seen late, stored after midnight' });
        await add({ ref: 'doc_a', rev: 2, seen: at(D2, '08:00'), title: 'A 8-K/A', corrects: first });
        await add({ kind: 'congress', ref: 'house:1:1', seen: at(D2, '09:00'), title: 'Sheri Biggs: bought NVIDIA Corporation', source: 'house-clerk', url: 'https://disclosures-clerk.house.gov/1.pdf' });

        await check('two finished days are written, every kind, and the day not over yet is not', async () => {
            assert.deepStrictEqual(await write(t.ctx.archive), { written: 2 });
            assert.deepStrictEqual(files(main), ['congress/2026-12-20.ndjson.gz', 'congress/2026-12-21.ndjson.gz', 'filing/2026-12-20.ndjson.gz', 'filing/2026-12-21.ndjson.gz',
                'insider/2026-12-20.ndjson.gz', 'insider/2026-12-21.ndjson.gz', 'signal/2026-12-20.ndjson.gz', 'signal/2026-12-21.ndjson.gz']);
            const idx = indexOf(main);
            assert.strictEqual(idx.begins, D1, 'days before the first row kept are not listed');
            assert.strictEqual(idx.through, D2);
            assert.strictEqual(idx.stopped, null);
            assert.deepStrictEqual(idx.days.map((e) => `${e.day} ${e.kind}`), [D1, D2].flatMap((d) => ['filing', 'insider', 'signal', 'congress'].map((k) => `${d} ${k}`)), 'by day, then kind');
            assert.deepStrictEqual(of(idx, 'signal').map((e) => [e.day, e.rows, e.first]), [[D1, 0, null], [D2, 0, null]], 'a quiet day is listed with 0 rows');
            assert.deepStrictEqual(of(idx, 'insider').map((e) => e.rows), [1, 0]);
            assert.deepStrictEqual(of(idx, 'congress').map((e) => e.rows), [0, 1]);
            for (const e of idx.days) {
                assert.strictEqual(e.sha256, sha(path.join(main, e.kind, `${e.day}.ndjson.gz`)), `${e.kind} ${e.day}: sha256`);
                assert.strictEqual(e.bytes, fs.statSync(path.join(main, e.kind, `${e.day}.ndjson.gz`)).size);
            }
            assert.ok(!fs.readdirSync(main, { recursive: true }).some((f) => f.endsWith('.tmp')), 'no temporary file is left');
        });

        await check('a day file: in the order first seen, the /changes fields and stored_at; what may not be passed on, or was removed, is left out and counted', async () => {
            const d1 = lines(path.join(main, 'filing', `${D1}.ndjson.gz`));
            assert.deepStrictEqual(d1.map((x) => x.title), ['B 10-Q', 'A 8-K']);
            for (const x of d1) assert.deepStrictEqual(Object.keys(x), FIELDS);
            assert.deepStrictEqual({ ...d1[1], cursor: 0 }, { cursor: 0, first_seen_at: '2026-12-20T10:00:00Z', published_at: '2026-12-20T09:59:00Z', kind: 'filing', symbol: 'NVDA',
                cik: null, form: null, items: null, title: 'A 8-K', url: 'https://www.sec.gov/x', source: 'sec-submissions', corrects: null, stored_at: '2026-12-20T10:00:01Z' });
            const e = of(indexOf(main), 'filing')[0];
            assert.deepStrictEqual([e.rows, e.withheld, e.removed, e.first, e.last], [2, 1, 1, '2026-12-20T09:00:00Z', '2026-12-20T10:00:00Z']);
            assert.ok(!zlib.gunzipSync(fs.readFileSync(path.join(main, 'filing', `${D1}.ndjson.gz`))).toString().includes('personal plan'), 'the withheld row is not in the file');
        });

        await check('a correction stands in its own day and names the row it corrects; a row is in the day Trade knew it', async () => {
            const d2 = lines(path.join(main, 'filing', `${D2}.ndjson.gz`));
            assert.deepStrictEqual(d2.map((x) => x.title), ['Seen late, stored after midnight', 'A 8-K/A']);
            assert.strictEqual(d2[1].corrects, first);
            assert.strictEqual(lines(path.join(main, 'filing', `${D1}.ndjson.gz`))[1].cursor, first, 'the corrected row is in the earlier file');
            assert.strictEqual(d2[0].first_seen_at, '2026-12-20T23:59:00Z');
            assert.strictEqual(d2[0].stored_at, '2026-12-21T00:30:00Z');
            assert.strictEqual(lines(path.join(main, 'congress', `${D2}.ndjson.gz`))[0].source, 'house-clerk');
        });

        await check('written twice, the same bytes', async () => {
            const again = dirOf('again');
            assert.deepStrictEqual(await write(another(again)), { written: 2 });
            assert.deepStrictEqual(files(again), files(main));
            for (const f of files(main)) assert.strictEqual(sha(path.join(again, f)), sha(path.join(main, f)), f);
            assert.deepStrictEqual(indexOf(again).days, indexOf(main).days);
        });

        await check('a restart in the middle: the next run finishes the day, keeps what was renamed and writes the same bytes', async () => {
            const mid = dirOf('mid');
            const broken = { may: (id, use) => { if (id === 'congress-disclosures') throw new Error('the process died here'); return t.ctx.rights.may(id, use); } };
            await assert.rejects(another(mid, { rights: broken }).tick({ now: NOW }), /died here/);
            // As if it died after renaming signal's file and before its index line, and mid-way through congress's temporary file.
            const idx = indexOf(mid);
            assert.strictEqual(idx.through, D1);
            const quiet = of(idx, 'signal')[0];
            assert.deepStrictEqual(idx.days.pop(), { kind: 'signal', day: D2, rows: 0, bytes: quiet.bytes, sha256: quiet.sha256, first: null, last: null, withheld: 0, removed: 0 });
            fs.writeFileSync(path.join(mid, 'index.json'), JSON.stringify(idx));
            fs.writeFileSync(path.join(mid, 'congress', `${D2}.ndjson.gz.tmp`), 'half a file');
            assert.deepStrictEqual(await write(another(mid)), { written: 1 });
            assert.deepStrictEqual(files(mid), files(main));
            for (const f of files(main)) assert.strictEqual(sha(path.join(mid, f)), sha(path.join(main, f)), f);
            assert.deepStrictEqual(indexOf(mid).days, indexOf(main).days);
            assert.ok(!fs.existsSync(path.join(mid, 'congress', `${D2}.ndjson.gz.tmp`)));
        });

        await check('a written file never changes: a row added to a written day later does not rewrite it', async () => {
            const before = files(main).map((f) => sha(path.join(main, f)));
            await add({ ref: 'doc_after', rev: 1, seen: at(D1, '15:00'), title: 'Stored into a written day' });
            assert.deepStrictEqual(await t.ctx.archive.tick({ now: NOW }), { written: 0 });
            assert.deepStrictEqual(files(main).map((f) => sha(path.join(main, f))), before);
        });

        await check('at the size cap, and with the disk short, it stops, says so in the index and deletes nothing', async () => {
            const capped = dirOf('capped');
            const r = await write(another(capped, { maxBytes: 1 }));
            assert.strictEqual(r.written, 1);
            assert.match(r.stopped, /size cap of 1 bytes/);
            const idx = indexOf(capped);
            assert.strictEqual(idx.through, D1);
            assert.strictEqual(idx.stopped.day, D2);
            assert.match(idx.stopped.reason, /Nothing is deleted/);
            assert.strictEqual(files(capped).length, 4, 'the first day stays');
            const short = dirOf('short');
            const s = await write(another(short, { minFreeBytes: Number.MAX_SAFE_INTEGER }));
            assert.strictEqual(s.written, 0);
            assert.match(indexOf(short).stopped.reason, /The disk is short/);
            assert.deepStrictEqual(files(short), []);
        });

        await check('served: gzip, its sha256 as ETag, cached immutable, ranges, 304, and 404 for a day not written', async () => {
            const e = of(indexOf(main), 'filing')[1];
            const url = `/api/v1/archive/filing/${D2}.ndjson.gz`;
            const res = await fetch(t.base + url);
            const body = Buffer.from(await res.arrayBuffer());
            assert.strictEqual(res.status, 200);
            assert.strictEqual(res.headers.get('content-type'), 'application/gzip');
            assert.strictEqual(res.headers.get('etag'), `"${e.sha256}"`);
            assert.strictEqual(res.headers.get('cache-control'), 'public, max-age=31536000, immutable');
            assert.strictEqual(res.headers.get('accept-ranges'), 'bytes');
            assert.strictEqual(crypto.createHash('sha256').update(body).digest('hex'), e.sha256);
            const part = await fetch(t.base + url, { headers: { range: 'bytes=0-9' } });
            assert.strictEqual(part.status, 206);
            assert.deepStrictEqual(Buffer.from(await part.arrayBuffer()), body.subarray(0, 10));
            // fetch() adds Cache-Control: no-cache to a conditional request (which always answers 200): ask as a cache would.
            const status = await new Promise((ok, no) => http.get(t.base + url, { headers: { 'if-none-match': `"${e.sha256}"` } }, (r) => { r.resume(); ok(r.statusCode); }).on('error', no));
            assert.strictEqual(status, 304);
            const index = await t.get('/api/v1/archive/index.json');
            assert.strictEqual(index.status, 200);
            assert.deepStrictEqual(index.json().days, indexOf(main).days);
            assert.strictEqual(index.headers.get('cache-control'), 'public, max-age=300');
            for (const p of ['/api/v1/archive/filing/2026-12-22.ndjson.gz', '/api/v1/archive/prices/2026-12-20.ndjson.gz', '/api/v1/archive/filing/2026-12-20.json', '/api/v1/archive/filing/..%2Findex.json']) {
                const r = await t.get(p);
                assert.strictEqual(r.status, 404, p);
                assert.strictEqual(r.json().code, 'archive.no_day');
            }
            assert.strictEqual((await t.get(`${url}?x=1`)).status, 400, 'an unknown parameter is named');
        });

        await check('off by default, off in a restore drill, and never in a relative folder', async () => {
            const env = { STATE_DIRECTORY: '/var/lib/openvibe-trade' };
            assert.deepStrictEqual([configLib.load(env).archive.enabled, configLib.load(env).archive.dir], [false, '/var/lib/openvibe-trade/archive']);
            assert.strictEqual(configLib.load({ ...env, TRADE_ARCHIVE: 'on' }).archive.enabled, true);
            assert.strictEqual(configLib.load({ ...env, TRADE_ARCHIVE: 'on', OV_DRILL: '1' }).archive.enabled, false);
            assert.strictEqual(configLib.load({ ...env, TRADE_ARCHIVE: 'on', TRADE_DRILL: '1' }).archive.enabled, false);
            assert.strictEqual(configLib.load({ TRADE_ARCHIVE: 'on', TRADE_ARCHIVE_DIR: './data' }).archive.dir, '');
            assert.strictEqual(createArchive({ store: t.ctx.store, changes: t.ctx.changes, rights: t.ctx.rights, config: { enabled: true, dir: '' } }).enabled, false);
        });

        await check('llms.txt and the insiders page point at the day files', async () => {
            assert.match((await t.get('/llms.txt')).text, /\/api\/v1\/archive\/<kind>\/<YYYY-MM-DD>\.ndjson\.gz.*curl -s https:\/\/openvibe\.trade\/api\/v1\/archive\/filing\/2026-12-28\.ndjson\.gz \| gunzip/);
            assert.match((await t.get('/insiders')).text, /href="\/api\/v1\/archive\/index\.json"/);
        });
    } finally {
        await t.close();
        fs.rmSync(root, { recursive: true, force: true });
    }
    done();
})();
