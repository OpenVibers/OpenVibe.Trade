'use strict';
/**
 * GET /api/v1/changes (12-28; domain/changes.js, migrations/0023_changes.sql): one list of filings, insider rows,
 * signals and Congress trades in the order Trade stored them. Proves: the row shape (UTC seconds, null for NONE, no
 * price), a cursor that pages every row exactly once, filters, 400/410 cursors, revisions and removals, the 14-day
 * fill, retention, waiting (wakes on a new row, caps, a client that leaves, shutdown), ETag and no-store, and — on
 * PostgreSQL (npm run test:pg) — two overlapping transactions, the later-committing one first in the list.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const FIELDS = ['cursor', 'first_seen_at', 'published_at', 'kind', 'symbol', 'cik', 'form', 'items', 'title', 'url', 'source', 'corrects'];
const UTC = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;
const rowsOf = (j) => Object.values(j).find((v) => Array.isArray(v));   // how ov_check.py reads a list

(async () => {
    const t = await boot({ env: { TRADE_CHANGES_CHECK_MS: '100', TRADE_CHANGES_WAITING_PER_ADDRESS: '1' } });
    const db = t.ctx.store.db;
    const changes = t.ctx.changes;
    let n = 0;
    const T = t.T0;
    const nvda = await t.instrument({ symbol: 'NVDA', name: 'NVIDIA Corp', cik: '1045810' });
    const filing = (over = {}) => t.ctx.documents.upsert({
        source_key: 'sec-submissions', source_item_id: `itm_${++n}`, source_revision: 1, kind: 'filing', form_type: '8-K', title: 'NVIDIA CORP 8-K',
        filer_name: 'NVIDIA CORP', cik: '0001045810', accession: `0001045810-26-00000${n}`, url: `https://www.sec.gov/x/${n}`, published_at: T - 60_000,
        source_updated_at: null, retrieved_at: T, first_seen_at: T + 1_234, license_note: null, terms_note: null, ...over,
    }, nvda);
    await db.prepare(`INSERT INTO trade_people (id, cik, raw_name, name, slug, kind, first_seen, updated_at)
        VALUES ('ppl_0001234567', '0001234567', 'MUSK ELON', 'Elon Musk', 'elon-musk', 'person', ?, ?)`).run(T, T);
    const insider = (seq, symbol, price = '123.45') => db.prepare(`INSERT INTO trade_insider_rows (accession, person_id, seq, form, filed, accepted_at, issuer_cik,
        issuer_symbol, derivative, holding, security, tx_date, code, shares, price, acquired, direct, recorded_at)
        VALUES ('0001234567-26-000009', 'ppl_0001234567', ?, '4', '2026-09-22', ?, '0001318605', ?, false, false, 'Common Stock', '2026-09-21', 'P', 1000, ?, 'A', 'D', ?)`)
        .run(seq, T - 5_000, symbol, price, T);
    const signal = (id, at = T) => db.prepare(`INSERT INTO trade_insider_signals (id, kind, key, person_id, issuer_cik, issuer_symbol, value_usd, on_date, created_at)
        VALUES (?, 'own_money_buy', ?, 'ppl_0001234567', '0001318605', 'TSLA', 98765.43, '2026-09-21', ?)`).run(id, id, at);
    // On PostgreSQL the list is read below the oldest transaction still running anywhere on the server (another test
    // file's, too): before reading what was just written, wait until the horizon has passed it.
    const caughtUp = async () => {
        for (let i = 0; i < 200; i++) {
            const top = await db.prepare('SELECT tx, id FROM trade_changes ORDER BY tx DESC, id DESC LIMIT 1').get();
            const h = await changes.head();
            if (!top || (h && Number(top.tx) === h.tx && Number(top.id) === h.id)) return;
            await new Promise((r) => setTimeout(r, 50));
        }
        throw new Error('the horizon did not pass the last write in 10 s');
    };
    const until = async (ok) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 50)); assert.ok(ok()); };
    const get = async (q, o) => { await caughtUp(); return t.get(`/api/v1/changes${q}`, o); };

    try {
        await filing();
        await insider(1, 'TSLA');
        await insider(2, 'NONE');
        await signal('tsg_1');
        const member = await db.prepare(`INSERT INTO trade_congress_members (chamber, first_name, last_name, state_dst, name, slug, updated_at)
            VALUES ('house', 'Sheri', 'Biggs', 'SC03', 'Sheri Biggs', 'sheri-biggs', ?) RETURNING id`).get(T);
        await db.prepare(`INSERT INTO trade_congress_filings (doc_id, chamber, member_id, year, filed, url) VALUES ('house:1', 'house', ?, 2026, '2026-09-20', 'https://disclosures-clerk.house.gov/1.pdf')`).run(member.id);
        await db.prepare(`INSERT INTO trade_congress_trades (doc_id, row_no, member_id, asset, symbol, kind, traded_on, amount_low, amount_high, amount_text)
            VALUES ('house:1', 1, ?, 'NVIDIA Corporation', 'NVDA', 'P', '2026-09-01', 1001, 15000, '$1,001 - $15,000')`).run(member.id);
        await db.prepare(`UPDATE trade_congress_filings SET status = 'read', read_at = ?, row_count = 1 WHERE doc_id = 'house:1'`).run(T + 9_000);

        let all;
        await check('without after: the newest rows of every kind, oldest first, each with the twelve fields, and the cursor to go on from', async () => {
            const r = await get('?limit=5');
            assert.strictEqual(r.status, 200);
            const j = r.json();
            all = rowsOf(j);
            assert.strictEqual(all, j.changes, 'the rows are the first list in the answer');
            assert.deepStrictEqual(all.map((x) => x.kind), ['filing', 'insider', 'insider', 'signal', 'congress']);
            for (const x of all) assert.deepStrictEqual(Object.keys(x), FIELDS);
            assert.strictEqual(j.next, all[4].cursor);
            const [f, i1, i2, s, c] = all;
            assert.deepStrictEqual({ ...f, cursor: 0 }, { cursor: 0, first_seen_at: '2026-09-22T12:00:01Z', published_at: '2026-09-22T11:59:00Z', kind: 'filing', symbol: 'NVDA',
                cik: '0001045810', form: '8-K', items: null, title: 'NVIDIA CORP 8-K', url: 'https://www.sec.gov/x/1', source: 'sec-submissions', corrects: null });
            assert.strictEqual(i1.symbol, 'TSLA');
            assert.strictEqual(i1.url, 'https://www.sec.gov/Archives/edgar/data/1318605/000123456726000009/');
            assert.strictEqual(i1.title, 'Elon Musk: Form 4, code P, Common Stock');
            assert.strictEqual(i2.symbol, null, 'NONE is null');
            assert.strictEqual(s.url, 'https://openvibe.trade/p/1234567-elon-musk');
            assert.strictEqual(c.title, 'Sheri Biggs: bought NVIDIA Corporation (filed 2026-09-20)');
            assert.strictEqual(c.published_at, null, 'a filing day without a time is not made into one');
            assert.strictEqual(c.first_seen_at, '2026-09-22T12:00:09Z');
            for (const x of all) for (const k of ['first_seen_at', 'published_at']) assert.ok(x[k] === null || UTC.test(x[k]), `${k} ${x[k]}`);
            assert.ok(!/123\.45|98765|15000|1,001/.test(r.text), 'no price, value or amount in the list');
        });

        await check('paging by the cursor, one row at a time, gives every row once and in order; past the end, nothing', async () => {
            const seen = [];
            let cursor = (await changes.beginning()).cursor;
            for (let i = 0; i < 10; i++) {
                const j = (await get(`?after=${cursor}&limit=1`)).json();
                if (!j.changes.length) { assert.strictEqual(j.next, cursor); break; }
                seen.push(...j.changes.map((x) => x.cursor));
                cursor = j.next;
            }
            assert.deepStrictEqual(seen, all.map((x) => x.cursor));
            await insider(3, 'TSLA');
            const j = (await get(`?after=${cursor}`)).json();
            assert.deepStrictEqual(j.changes.map((x) => x.kind), ['insider']);
        });

        await check('kinds and symbols filter, and a filtered page goes on from the newest row of all', async () => {
            const j = (await get(`?after=${all[0].cursor}&kinds=insider,congress&symbols=nvda,TSLA`)).json();
            assert.deepStrictEqual(j.changes.map((x) => [x.kind, x.symbol]), [['insider', 'TSLA'], ['congress', 'NVDA'], ['insider', 'TSLA']]);
            await signal('tsg_2');
            const k = (await get(`?after=${j.next}&kinds=filing`)).json();
            assert.deepStrictEqual(k.changes, []);
            const head = await changes.head();
            assert.strictEqual(k.next, `${head.tx}.${head.id}`, 'the next cursor passes rows the filter left out');
        });

        await check('a malformed or unknown cursor, an unknown kind and a wait past 25 s answer 400', async () => {
            for (const q of ['?after=abc', '?after=1.2.3', '?after=99999999.99999999', '?kinds=price', '?wait=26', '?limit=0', '?after=1&after=2', '?symbols=$$']) {
                const r = await get(q);
                assert.strictEqual(r.status, 400, q);
                assert.match(r.headers.get('content-type'), /problem\+json/);
            }
        });

        await check('a parameter /changes does not know answers 400 by name (known-params), so a typo is not read as a filter', async () => {
            const r = await get('?symbl=NVDA&wait=1');
            assert.strictEqual(r.status, 400);
            assert.strictEqual(r.json().code, 'query.unknown_parameter');
            assert.deepStrictEqual(r.json().unknown, ['symbl']);
            assert.deepStrictEqual(r.json().known, ['after', 'kinds', 'symbols', 'limit', 'wait', 'as_of']);
            assert.strictEqual(changes.waiting(), 0, 'and it is not held');
            assert.strictEqual((await get('?after=&kinds=insider&symbols=TSLA&limit=1&wait=0&utm_source=x')).status, 200);
        });

        await check('a bad service token is refused (401), never read as anonymous; a good one, a person and no one read', async () => {
            for (const bad of [
                t.network.signService({ sub: 'svc:feed', aud: ['openvibe.events'], cap: [] }),
                `${t.network.serviceToken('feed', []).slice(0, -6)}AAAAAA`,
            ]) {
                const r = await get('?limit=1', { as: bad });
                assert.strictEqual(r.status, 401, r.text);
                assert.match(r.headers.get('content-type'), /problem\+json/);
                assert.ok(!r.text.includes('"changes"'), 'no rows');
            }
            assert.strictEqual((await get('?limit=1', { as: t.network.serviceToken('feed', []) })).status, 200);
            assert.strictEqual((await get('?limit=1', { as: t.alice })).status, 200);
            assert.strictEqual((await get('?limit=1')).status, 200);
        });

        await check('a revised filing is a new row that corrects the last; a filing Sources removed is no longer listed', async () => {
            const before = (await get('?limit=500')).json();
            await filing({ source_item_id: 'itm_1', source_revision: 2, title: 'NVIDIA CORP 8-K (amended)' });
            const j = (await get(`?after=${before.next}`)).json();
            assert.strictEqual(j.changes.length, 1);
            assert.strictEqual(j.changes[0].corrects, all[0].cursor);
            assert.strictEqual(j.changes[0].title, 'NVIDIA CORP 8-K (amended)');
            await t.ctx.documents.remove('itm_1', { at: T + 60_000 });
            const after = (await get('?limit=500')).json();
            assert.ok(!after.changes.some((x) => x.kind === 'filing'), 'both revisions are gone from the list');
            assert.strictEqual((await get(`?after=${all[0].cursor}`)).status, 200, 'their cursors still work');
        });

        await check('the one-time fill takes what was first seen in its window, oldest first, and never twice', async () => {
            const count = async () => Number((await db.prepare('SELECT count(*) AS n FROM trade_changes').get()).n);
            const had = await count();
            assert.strictEqual(Number((await db.prepare('SELECT trade_changes_fill(0) AS n').get()).n), 0, 'nothing twice');
            await db.prepare('DELETE FROM trade_changes').run();
            assert.strictEqual(Number((await db.prepare('SELECT trade_changes_fill(?) AS n').get(T)).n), had - 2, 'refilled; the removed filing\'s two rows stay out');
            const seen = (await get('?limit=500')).json().changes.map((x) => x.first_seen_at);
            assert.deepStrictEqual(seen, [...seen].sort(), 'in the order first seen');
            all = (await get('?limit=500')).json().changes;
        });

        await check('an ordinary answer carries an ETag and may be cached a few seconds; a waiting one is never stored', async () => {
            const r = await get('?limit=3');
            const etag = r.headers.get('etag');
            assert.ok(etag);
            assert.strictEqual(r.headers.get('cache-control'), 'public, max-age=5');
            // fetch adds "Cache-Control: no-cache" to a conditional request unless it has one (curl and urllib do not).
            assert.strictEqual((await get('?limit=3', { headers: { 'if-none-match': etag, 'cache-control': 'max-age=0' } })).status, 304);
            assert.strictEqual((await get('?limit=3&wait=1')).headers.get('cache-control'), 'no-store');
        });

        const head = () => changes.head().then((h) => `${h.tx}.${h.id}`);
        await check('wait: the answer comes as soon as a row arrives, not at the end of the wait', async () => {
            const cursor = await head();
            const pending = get(`?after=${cursor}&wait=20`);
            await until(() => changes.waiting() === 1);
            const t0 = Date.now();
            await signal('tsg_3');
            const r = await pending;
            assert.ok(Date.now() - t0 < 5_000, `answered after ${Date.now() - t0} ms`);
            assert.deepStrictEqual(r.json().changes.map((x) => x.kind), ['signal']);
            assert.strictEqual(changes.waiting(), 0);
        });

        await check('wait: past the cap an address gets an ordinary answer at once; a client that leaves frees its place', async () => {
            const cursor = await head();
            const ac = new AbortController();
            const first = fetch(`${t.base}/api/v1/changes?after=${cursor}&wait=20`, { signal: ac.signal }).catch((e) => e);
            await until(() => changes.waiting() === 1);
            const t0 = Date.now();
            const second = await get(`?after=${cursor}&wait=20`);
            assert.ok(Date.now() - t0 < 2_000, 'the second one from the same address is not held');
            assert.deepStrictEqual(second.json().changes, []);
            ac.abort();
            await first;
            await until(() => changes.waiting() === 0);
        });

        await check('history is kept 90 days: an older cursor answers 410 with where history begins, which still works', async () => {
            const old = all[0].cursor;
            const purged = await changes.purge(Date.now() + 91 * 86_400_000);
            assert.ok(purged > 0);
            const r = await get(`?after=${old}`);
            assert.strictEqual(r.status, 410);
            const begins = r.json().history_begins;
            assert.match(begins.cursor, /^\d+\.0$/);
            const from = await get(`?after=${begins.cursor}`);
            assert.strictEqual(from.status, 200);
            await signal('tsg_4');
            assert.deepStrictEqual((await get(`?after=${begins.cursor}`)).json().changes.map((x) => x.kind), ['signal']);
        });

        await check('two overlapping transactions: the row of the one still open is not passed by a cursor (PostgreSQL)', async () => {
            if ((process.env.TRADE_TEST_STORE || 'pglite') !== 'pg') { console.log('    skipped on PGlite (one connection): npm run test:pg runs it'); return; }
            const cursor = await head();
            let wrote; let finish;
            const written = new Promise((r) => { wrote = r; });
            const gate = new Promise((r) => { finish = r; });
            // A begins and writes first, B begins after it, writes and commits, both in the same millisecond.
            const a = db.tx(async (tx) => {
                await tx.query(`INSERT INTO trade_insider_signals (id, kind, key, issuer_cik, on_date, created_at) VALUES ('tsg_a', 'big_sale', 'tsg_a', '1', '2026-09-22', ${T})`);
                wrote();
                await gate;
            });
            let mid;
            try {
                await written;
                await db.tx(async (tx) => { await tx.query(`INSERT INTO trade_insider_signals (id, kind, key, issuer_cik, on_date, created_at) VALUES ('tsg_b', 'big_sale', 'tsg_b', '1', '2026-09-22', ${T})`); });
                mid = (await t.get(`/api/v1/changes?after=${cursor}`)).json();
            } finally { finish(); await a; }
            assert.deepStrictEqual(mid.changes, [], 'B is committed but waits behind A, still open');
            assert.strictEqual(mid.next, cursor, 'the cursor does not move past A');
            const end = (await get(`?after=${mid.next}`)).json();
            assert.deepStrictEqual(end.changes.map((x) => x.title), ['A big sale', 'A big sale']);
            assert.strictEqual(end.changes.length, 2, 'both, each once');
        });

        await check('at shutdown a waiting client is answered at once, and no one waits after', async () => {
            const cursor = await head();
            const pending = get(`?after=${cursor}&wait=20`);
            await until(() => changes.waiting() === 1);
            const t1 = Date.now();
            changes.stop();
            const r = await pending;
            assert.strictEqual(r.status, 200);
            assert.ok(Date.now() - t1 < 2_000);
            assert.deepStrictEqual(r.json().changes, []);
            assert.strictEqual(changes.hold('127.0.0.1'), null);
        });
        await check('at shutdown a client between a wake and its next wait is answered at once, not at the end of its wait', async () => {
            const other = require('../server/domain/changes').createChanges({ store: t.ctx.store });
            const place = other.hold('127.0.0.2');
            other.stop();   // while the route reads the page after a wake: no wait is pending to settle
            const t1 = Date.now();
            assert.strictEqual(await place.next(await head(), 10_000), 'stopped');
            assert.ok(Date.now() - t1 < 2_000, `answered after ${Date.now() - t1} ms`);
            place.release();
            assert.strictEqual(other.waiting(), 0);
        });
    } finally {
        await t.close();
    }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
