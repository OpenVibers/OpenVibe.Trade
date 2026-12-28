'use strict';
/**
 * Insiders and signals for a trader that works in minutes (12-27, owner-asks/trading-1227 checks 1-5): each row says
 * when SEC accepted its filing and when Trade first saw it, the lists page by a cursor over their whole sort key (no
 * row skipped or doubled when rows share a day, an acceptance time or an accession, nor when a row arrives between
 * two pages), `since=` keeps only rows first seen at or after a time, a trade dated after its own filing is kept but
 * marked and sorted by its filing day, and NONE / N/A / '-' as a ticker is null (or the instrument's, by CIK).
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { boot, check, done } = require('./helpers/boot');
const { createTestDb } = require('openvibe-sdk/testing');
const { tickerOf } = require('../server/domain/form4');
const { MIGRATIONS } = require('../server/db');

const DAY = '2026-12-20';
const ACC = (i) => `0000000${String(100 + (i % 40)).padStart(3, '0')}-26-${String(i % 40).padStart(6, '0')}`;
const T = Date.UTC(2026, 11, 20, 21, 30, 5);   // three acceptance times only: many rows share one
const ISO_S = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

(async () => {
    const t = await boot({});
    const db = t.ctx.store.db;
    const run = (sql, ...a) => db.prepare(sql).run(...a);
    await t.instrument({ symbol: 'ACME', name: 'Acme Rockets', cik: '99999' });
    for (const k of [1, 2, 3]) await run(`INSERT INTO trade_people (id, cik, raw_name, name, slug, kind, first_seen, updated_at) VALUES (?, ?, ?, ?, ?, 'person', 0, 0)`, `ppl_000000000${k}`, `000000000${k}`, `P ${k}`, `Person ${k}`, `person-${k}`);
    // 950 market rows on one day: 40 accessions, three people each, three acceptance times (and some unknown).
    await run(`INSERT INTO trade_insider_rows (accession, person_id, seq, form, filed, accepted_at, issuer_cik, issuer_symbol, derivative, holding, security, tx_date, code, shares, price, direct, recorded_at)
        SELECT '0000000' || lpad((100 + i % 40)::text, 3, '0') || '-26-' || lpad((i % 40)::text, 6, '0'), 'ppl_000000000' || (1 + i % 3), i, '4', ?,
            CASE WHEN i % 40 = 9 THEN NULL ELSE ?::bigint + (i % 40 % 3) * 1000 END, '0000088888', 'ZZZ', false, false, 'Common Stock', CASE WHEN i % 100 = 7 THEN '2062-03-01' ELSE ? END,
            CASE WHEN i % 2 = 0 THEN 'S' ELSE 'P' END, 100 + i, 10, 'D', 0
        FROM generate_series(0, 949) AS i`, DAY, T, DAY);
    for (let i = 0; i < 40; i++) if (i !== 39) await run(`INSERT INTO trade_insider_filings (accession, path_cik, form, status, seen_at) VALUES (?, '1', '4', 'read', ?)`, ACC(i), T + 60_000 + i * 1000);
    // A newer day, a stored "NONE" whose issuer Trade knows by CIK, and an "N/A" it does not.
    const row = (acc, seq, o) => run(`INSERT INTO trade_insider_rows (accession, person_id, seq, form, filed, accepted_at, issuer_cik, issuer_symbol, derivative, holding, security, tx_date, code, shares, price, direct, recorded_at)
        VALUES (?, 'ppl_0000000001', ?, '4', ?, ?, ?, ?, false, false, 'Common Stock', ?, 'P', 1, 10, 'D', 0)`, acc, seq, o.filed || o.date, o.accepted == null ? null : o.accepted, o.cik || '0000088888', o.symbol || 'ZZZ', o.date);
    await row('0000000900-26-000001', 0, { date: '2026-12-21', accepted: T + 86_400_000, cik: '0000099999', symbol: 'NONE' });
    await row('0000000900-26-000002', 0, { date: '2026-12-21', accepted: T + 86_400_000, cik: '0000077777', symbol: 'N/A' });
    /** Every row of a list, page after page by its cursor. */
    const every = async (path) => {
        const out = [];
        for (let next = null, first = true; first || next; first = false) { const j = (await t.get(`${path}${next ? `&cursor=${encodeURIComponent(next)}` : ''}`)).json(); out.push(...j.data); next = j.next; }
        return out;
    };
    const key = (r) => `${r.accession}|${r.person.id}|${r.shares}`;   // shares are unique per row here

    await check('rows carry accepted_at and first_seen_at as UTC ISO with seconds, null when not known', async () => {
        const rows = await every('/api/v1/insiders?limit=200');
        assert.ok(rows.every((r) => r.accepted_at === null || ISO_S.test(r.accepted_at)) && rows.every((r) => r.first_seen_at === null || ISO_S.test(r.first_seen_at)));
        const one = rows.find((r) => r.accession === ACC(1) && r.accepted_at);
        assert.strictEqual(one.first_seen_at, new Date(T + 61_000).toISOString().replace('.000', ''));
        assert.ok(rows.some((r) => r.accepted_at === null), 'an unknown acceptance time stays null');
        assert.ok(rows.filter((r) => r.accession === ACC(39)).every((r) => r.first_seen_at === null), 'a filing not seen by the queue has no first_seen_at');
    });

    await check('five pages of 200 give every row of the day exactly once, also when rows arrive between two pages', async () => {
        const all = new Set((await db.prepare('SELECT accession, person_id, shares FROM trade_insider_rows').all()).map((r) => `${r.accession}|${r.person_id}|${Number(r.shares)}`));
        const seen = [];
        let next = null;
        for (let page = 0; page < 5; page++) {
            const j = (await t.get(`/api/v1/insiders?limit=200${next ? `&cursor=${encodeURIComponent(next)}` : ''}`)).json();
            assert.ok(page === 4 || j.data.length === 200, `page ${page + 1} is full`);
            seen.push(...j.data.map(key));
            next = j.next;
            if (page === 1) {
                // One newer than everything read so far (it is not on a later page), one older than everything left (it is).
                await row('0000000999-26-000009', 0, { date: DAY, accepted: T + 9000 });
                await row('0000000000-26-000000', 0, { date: DAY, accepted: null });
            }
        }
        assert.strictEqual(next, null, 'null at the end');
        assert.strictEqual(seen.length, new Set(seen).size, 'no row twice');
        assert.deepStrictEqual([...all].filter((k) => !seen.includes(k)), [], 'no row skipped');
        assert.ok(seen.includes('0000000000-26-000000|ppl_0000000001|1') && !seen.includes('0000000999-26-000009|ppl_0000000001|1'));
    });

    await check('a malformed cursor answers 400; before= keeps paging by day', async () => {
        for (const c of ['nope', '', 'i' + Buffer.from('[1,2]').toString('base64url'), (await t.get('/api/v1/signals?limit=1')).json().next || 's']) {
            const r = await t.get(`/api/v1/insiders?cursor=${encodeURIComponent(c)}`);
            assert.strictEqual(r.status, 400, c);
            assert.match(r.headers.get('content-type'), /problem\+json/);
        }
        assert.strictEqual((await t.get('/api/v1/signals?cursor=x')).status, 400);
        assert.strictEqual((await t.get('/insiders.json?cursor=x')).status, 400);
        const j = (await t.get('/api/v1/insiders?limit=200&before=2026-12-21')).json();
        assert.ok(j.data.length === 200 && j.data.every((r) => r.date !== '2026-12-21') && j.next_before === DAY);
    });

    await check('a trade dated after its own filing keeps its date, is marked and sorts by the filing day', async () => {
        const rows = await every('/api/v1/insiders?limit=200');
        assert.strictEqual(rows[0].date, '2026-12-21', 'the year-2062 typo is not the newest trade');
        const odd = rows.find((r) => r.date === '2062-03-01');
        assert.ok(odd && odd.date_suspect === true && odd.filed === DAY);
        assert.ok(rows.filter((r) => r.date !== '2062-03-01').every((r) => r.date_suspect === false));
        // The page says so in words, and its "Older trades" link walks the same cursor.
        let html = '';
        for (let href = '/insiders?side=buys', n = 0; href && n < 12 && !html.includes('2062-03-01'); n++) {
            html = (await t.get(href)).text;
            href = ((html.match(/href="(\/insiders\?[^"]*cursor=[^"]+)">Older trades/) || [])[1] || '').replace(/&amp;/g, '&');
        }
        assert.match(html, /href="\/insiders\?side=buys&amp;cursor=i[A-Za-z0-9_-]+">Older trades/);
        // The filing day in the sentence is a <time> too, as every date a page prints (test/pages-say-where-they-sit.test.js).
        assert.match(html, /2062-03-01<\/time> <small>Later than its filing on <time datetime="2026-12-20">2026-12-20<\/time>: likely a typo, listed by the filing date\.<\/small>/);
    });

    await check('since= keeps rows first seen at or after it; a bad value answers 400', async () => {
        const at = new Date(T + 90_000).toISOString();
        const j = (await t.get(`/api/v1/insiders?limit=200&since=${at}`)).json();
        assert.ok(j.data.length > 0 && j.data.every((r) => r.first_seen_at >= at.replace('.000', '')), 'only rows seen since');
        assert.ok(j.data.some((r) => r.first_seen_at === at.replace('.000', '')), 'at counts');
        assert.deepStrictEqual((await t.get('/api/v1/insiders?since=2099-01-01T00:00:00Z')).json().data, []);
        for (const bad of ['yesterday', '2026-12-20T10:00', '2026-02-31', '']) assert.strictEqual((await t.get(`/api/v1/insiders?since=${encodeURIComponent(bad)}`)).status, 400, bad);
        assert.strictEqual((await t.get('/api/v1/signals?since=x')).status, 400);
    });

    await check('since= with a day or time that does not exist answers 400, whatever its form or offset', async () => {
        // Date.parse would roll these into the next days (Feb 31 → March 3): a poller would get a later window and miss rows.
        const bad = ['2026-02-31T10:00:00Z', '2026-02-29T10:00:00Z', '2026-02-29T10:00:00+02:00', '2026-04-31T00:00Z', '2026-13-01T00:00:00Z',
            '2026-00-10T00:00:00Z', '2026-02-00T00:00:00Z', '2026-02-28T24:00:00Z', '2026-02-28T10:60:00Z', '2026-02-28T10:00:60Z', '2026-02-28T10:00:00+24:00', '2026-02-30'];
        const good = ['2026-02-28T10:00:00Z', '2026-02-28T23:30:00-05:00', '2026-03-01T00:30:00+02:00', '2028-02-29T10:00:00Z', '2000-02-29T00:00:00.5Z', '2026-02-28', '2028-02-29'];
        for (const list of ['/api/v1/insiders', '/api/v1/signals']) {
            for (const v of bad) {
                const r = await t.get(`${list}?since=${encodeURIComponent(v)}`);
                assert.strictEqual(r.status, 400, `${list} ${v}`);
                assert.match(r.headers.get('content-type'), /problem\+json/);
            }
            for (const v of good) assert.strictEqual((await t.get(`${list}?since=${encodeURIComponent(v)}`)).status, 200, `${list} ${v}`);
        }
        // A valid offset still means its instant: 23:30-05:00 on Feb 28 is 04:30Z on March 1.
        const at = new Date(T + 90_000);
        const local = `${new Date(at.getTime() - 5 * 3600_000).toISOString().slice(0, 19)}-05:00`;
        assert.deepStrictEqual((await t.get(`/api/v1/insiders?limit=200&since=${encodeURIComponent(local)}`)).json().data.map(key),
            (await t.get(`/api/v1/insiders?limit=200&since=${at.toISOString()}`)).json().data.map(key));
    });

    await check('NONE, N/A, NULL and "-" are no ticker: the instrument by CIK when known, else null', async () => {
        assert.deepStrictEqual(['NONE', 'n/a', 'N/A', 'NA', '-', '--', 'NULL', 'None.', 'AAPL', 'brk.b', 'F', '', null].map(tickerOf), [null, null, null, null, null, null, null, null, 'AAPL', 'BRK.B', 'F', null, null]);
        const rows = (await t.get('/api/v1/insiders?limit=5')).json().data;
        assert.strictEqual(rows.find((r) => r.accession === '0000000900-26-000001').symbol, 'ACME');
        assert.strictEqual(rows.find((r) => r.accession === '0000000900-26-000002').symbol, null);
    });

    await check('signals page by cursor without losing ties, and carry their filing and first-made times', async () => {
        for (let i = 0; i < 7; i++) {
            await run(`INSERT INTO trade_insider_signals (id, kind, key, person_id, issuer_cik, issuer_symbol, value_usd, data, on_date, created_at) VALUES (?, 'big_sale', ?, 'ppl_0000000001', '0000088888', ?, 2000000, ?, ?, ?)`,
                `tsg_${i}`, `k${i}`, i === 0 ? '-' : 'ZZZ', JSON.stringify(i === 0 ? { accession: ACC(0) } : {}), DAY, T + 120_000);
        }
        const seen = [];
        let next = null;
        do { const j = (await t.get(`/api/v1/signals?limit=3${next ? `&cursor=${encodeURIComponent(next)}` : ''}`)).json(); seen.push(...j.data); next = j.next; } while (next);
        assert.deepStrictEqual(seen.map((s) => s.id).sort(), ['tsg_0', 'tsg_1', 'tsg_2', 'tsg_3', 'tsg_4', 'tsg_5', 'tsg_6']);
        const s0 = seen.find((s) => s.id === 'tsg_0');
        assert.deepStrictEqual([s0.accepted_at, s0.first_seen_at, s0.symbol], [new Date(T).toISOString().replace('.000', ''), new Date(T + 120_000).toISOString().replace('.000', ''), null]);
        assert.strictEqual(seen.find((s) => s.id === 'tsg_1').accepted_at, null, 'a signal that names no filing has no acceptance time');
        assert.strictEqual((await t.get(`/api/v1/signals?since=${new Date(T + 120_001).toISOString()}`)).json().data.length, 0);
    });

    await check('a page of the insiders list is read from an index, not by sorting every row', async () => {
        // Real statistics, as autovacuum keeps them in production. On PostgreSQL the app's role is DML only and ANALYZE
        // skips its table with a warning (no statistics: the planner takes it for empty and any plan looks as cheap), so
        // the owner runs it; on PGlite the handle is the owner.
        if (t.testdb.directUrl) {
            const owner = require('openvibe-sdk/db').createDb({ url: t.testdb.directUrl, service: 'trade-test-analyze', max: 1 });
            try { await owner.query('ANALYZE trade_insider_rows'); } finally { await owner.close(); }
        } else await run('ANALYZE trade_insider_rows');
        assert.ok(Number((await db.prepare(`SELECT reltuples FROM pg_class WHERE oid = 'trade_insider_rows'::regclass`).get()).reltuples) > 900, 'the table has statistics');
        const cursor = (await t.get('/api/v1/insiders?limit=200')).json().next;
        // One transaction, so the setting holds for the EXPLAIN on any pool: may an index serve the page without a sort?
        const plan = await t.ctx.store.tx(async () => { await run('SET LOCAL enable_seqscan = off'); return (await db.prepare(`EXPLAIN SELECT r.* FROM trade_insider_rows r WHERE NOT r.derivative AND NOT r.holding AND r.code IN ('P', 'S')
            AND (COALESCE(LEAST(r.tx_date, r.filed), ''), COALESCE(r.accepted_at, 0), r.accession, r.person_id, r.seq) < (?, ?, ?, ?, ?)
            ORDER BY COALESCE(LEAST(r.tx_date, r.filed), '') DESC, COALESCE(r.accepted_at, 0) DESC, r.accession DESC, r.person_id DESC, r.seq DESC LIMIT 201`)
            .all(...JSON.parse(Buffer.from(cursor.slice(1), 'base64url').toString()))).map((x) => x['QUERY PLAN']).join('\n'); });
        assert.match(plan, /Index Scan using trade_insider_rows_feed/, plan);
        assert.doesNotMatch(plan, /Sort/, plan);
    });

    await check('the cursor index migration applies on a database that already ran the acceptance-time migrations', async () => {
        // The runner refuses a migration numbered below one already applied, and 0022/0023 (SEC times in UTC, 12-28)
        // are applied wherever main runs. The database gets the files numbered below this migration and those two.
        const mine = fs.readdirSync(MIGRATIONS).find((f) => /^\d+_insiders_cursor\.sql$/.test(f));
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trade-cursor-'));
        const before = new Set(['0022_accepted_zone.sql', '0023_accepted_at_new_york.sql', ...fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql') && f < mine)]);
        for (const f of before) fs.copyFileSync(path.join(MIGRATIONS, f), path.join(dir, f));
        const tdb = await createTestDb({ migrations: dir, store: process.env.TRADE_TEST_STORE || 'pglite', service: 'trade' });
        try {
            fs.copyFileSync(path.join(MIGRATIONS, mine), path.join(dir, mine));
            const { createDb } = require('openvibe-sdk/db');
            const owner = tdb.directUrl ? createDb({ url: tdb.directUrl, service: 'trade-test-owner', max: 1, log: { log() {}, warn() {}, error() {} } }) : tdb.db;
            try { await owner.migrate({ dir, log: { log() {}, warn() {}, error() {} } }); } finally { if (owner !== tdb.db) await owner.close(); }
            assert.ok(await tdb.db.prepare(`SELECT 1 FROM pg_indexes WHERE indexname = 'trade_insider_rows_feed'`).get(), 'the feed index exists');
        } finally { await tdb.close(); fs.rmSync(dir, { recursive: true, force: true }); }
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
