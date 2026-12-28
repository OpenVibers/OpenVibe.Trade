'use strict';
/**
 * The time SEC accepted a filing (12-28). The submission header's <ACCEPTANCE-DATETIME> is New York time without a
 * zone; it was stored in trade_insider_rows.accepted_at as if it were UTC, 5 hours early in January and 4 in July.
 * The proof is SEC's own: data.sec.gov's submissions record (recorded answers in test/fixtures/sec/submissions-*.json,
 * trimmed to these filings) gives each filing's acceptance time in UTC, and it equals the header read as New York time.
 * Two real filings (addresses removed): Tesla's 0001972928-26-000001 (January, accepted after 7 pm, so the next day in
 * UTC) and Park-Ohio's 0001628280-26-048184 (July). Migration 0023 corrects the stored rows once, and running it again
 * moves nothing. No request leaves the machine.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { boot, check, done } = require('./helpers/boot');
const { createTestDb } = require('openvibe-sdk/testing');
const { createDb } = require('openvibe-sdk/db');
const { parseSubmission } = require('../server/domain/form4');
const { MIGRATIONS } = require('../server/db');

const SEC = path.join(__dirname, 'fixtures', 'sec');
const filingText = (name) => fs.readFileSync(path.join(SEC, `form4-${name}.txt`), 'utf8');
/** SEC's recorded submissions answer for a CIK → { accession: acceptanceDateTime }. */
const recorded = (cik) => {
    const r = JSON.parse(fs.readFileSync(path.join(SEC, `submissions-CIK${cik}.json`), 'utf8')).filings.recent;
    return Object.fromEntries(r.accessionNumber.map((a, i) => [a, r.acceptanceDateTime[i]]));
};
const header = (text) => text.match(/<ACCEPTANCE-DATETIME>(\d{14})/)[1];
/** What the old reader stored: the header's 14 digits read as UTC. */
const readAsUtc = (s) => Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12), +s.slice(12, 14));
const iso = (ms) => new Date(ms).toISOString();
const quiet = { log() {}, warn() {}, error() {} };

(async () => {
    const jan = parseSubmission(filingText('jan'));
    const jul = parseSubmission(filingText('jul'));

    await check('January: the header is New York time (EST, UTC-5), and accepted_at is the moment SEC gives in UTC', async () => {
        assert.strictEqual(header(filingText('jan')), '20260112190408');
        const sec = recorded('0001318605')['0001972928-26-000001'];
        assert.strictEqual(sec, '2026-01-13T00:04:08.000Z', 'the recorded submissions answer');
        assert.strictEqual(iso(jan.accepted_at), sec);
        assert.strictEqual(jan.accepted_at - readAsUtc(header(filingText('jan'))), 5 * 3600_000, 'the old reading was 5 hours early');
    });

    await check('July: the header is New York summer time (EDT, UTC-4), and accepted_at is the moment SEC gives in UTC', async () => {
        assert.strictEqual(header(filingText('jul')), '20260714170323');
        const sec = recorded('0000076282')['0001628280-26-048184'];
        assert.strictEqual(sec, '2026-07-14T21:03:23.000Z', 'the recorded submissions answer');
        assert.strictEqual(iso(jul.accepted_at), sec);
        assert.strictEqual(jul.accepted_at - readAsUtc(header(filingText('jul'))), 4 * 3600_000, 'the old reading was 4 hours early');
        // The December filing the other tests read agrees with SEC too.
        assert.strictEqual(iso(parseSubmission(filingText('0')).accepted_at), recorded('0000076282')['0001628280-26-077419']);
    });

    await check('New York time across the change to summer time and back, the old 2006 dates included', async () => {
        const { newYorkTime, newYorkDay } = require('../server/domain/sec-time');
        const cases = {
            20260307120000: '2026-03-07T17:00:00.000Z',  // the day before summer time: EST
            20260308015959: '2026-03-08T06:59:59.000Z',  // the last second of EST
            20260308030000: '2026-03-08T07:00:00.000Z',  // the first second of EDT (02:00-02:59 does not exist)
            20260309093000: '2026-03-09T13:30:00.000Z',
            20261031120000: '2026-10-31T16:00:00.000Z',  // still EDT
            20261101013000: '2026-11-01T05:30:00.000Z',  // the repeated hour: the first (summer) reading
            20261101020000: '2026-11-01T07:00:00.000Z',  // EST again
            20261102173000: '2026-11-02T22:30:00.000Z',
            20060402120000: '2006-04-02T16:00:00.000Z',  // before 2007 summer time began on April's first Sunday
            20060401120000: '2006-04-01T17:00:00.000Z',
            20061030120000: '2006-10-30T17:00:00.000Z',  // and ended on October's last Sunday
        };
        for (const [stamp, want] of Object.entries(cases)) assert.strictEqual(iso(newYorkTime(stamp)), want, stamp);
        for (const bad of ['20261301120000', '20260230120000', '20260101250000', '2026010112000', '', null]) assert.strictEqual(newYorkTime(bad), null, String(bad));
        assert.strictEqual(newYorkDay(jan.accepted_at), '2026-01-12', 'the evening filing is on the 12th in New York');
    });

    await check('a filing recorded now keeps the right time, says it was read in New York time, and its day is New York\'s', async () => {
        const t = await boot({ log: quiet });
        try {
            await t.ctx.people.record(jan);
            await t.ctx.people.record({ ...jul, filed: null });
            const rows = await t.ctx.store.db.prepare('SELECT accession, filed, accepted_at, accepted_zone FROM trade_insider_rows WHERE seq = 0 ORDER BY accession').all();
            assert.deepStrictEqual(rows.map((r) => [r.accession, r.filed, iso(Number(r.accepted_at)), r.accepted_zone]), [
                ['0001628280-26-048184', '2026-07-14', '2026-07-14T21:03:23.000Z', 'America/New_York'],
                ['0001972928-26-000001', '2026-01-12', '2026-01-13T00:04:08.000Z', 'America/New_York'],
            ]);
        } finally { await t.close(); }
    });

    await check('migration 0023 corrects the rows stored as UTC once; a second run moves nothing', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trade-accepted-'));
        for (const f of fs.readdirSync(MIGRATIONS)) if (f.endsWith('.sql') && f < '0023') fs.copyFileSync(path.join(MIGRATIONS, f), path.join(dir, f));
        const tdb = await createTestDb({ migrations: dir, store: process.env.TRADE_TEST_STORE || 'pglite', service: 'trade' });
        // On PGlite the handle is the owner; on PostgreSQL migrations run as the owner on the direct connection.
        const asOwner = async (fn) => { if (!tdb.directUrl) return fn(tdb.db); const o = createDb({ url: tdb.directUrl, service: 'trade-test-owner', max: 1, log: quiet }); try { return await fn(o); } finally { await o.close(); } };
        try {
            const db = tdb.db;
            await db.prepare(`INSERT INTO trade_people (id, cik, raw_name, name, slug, kind, first_seen, updated_at) VALUES ('ppl_0000000001', '0000000001', 'DOE JANE', 'Jane Doe', 'jane-doe', 'person', 1, 1)`).run();
            const put = (acc, accepted, zone) => db.prepare(`INSERT INTO trade_insider_rows (accession, person_id, seq, form, filed, accepted_at, accepted_zone, issuer_cik, derivative, holding, direct, recorded_at)
                VALUES (?, 'ppl_0000000001', 0, '4', '2026-01-12', ?, ?, '0000000002', false, false, 'D', 1)`).run(acc, accepted, zone);
            await put('0000000000-26-000001', readAsUtc('20260112190408'), null);         // January, the old way
            await put('0000000000-26-000002', readAsUtc('20260714170323'), null);         // July, the old way
            await put('0000000000-26-000003', null, null);                                // no acceptance time
            await put('0000000000-26-000004', jul.accepted_at, 'America/New_York');       // already read in New York time
            const read = async () => (await db.prepare('SELECT accession, accepted_at, accepted_zone FROM trade_insider_rows ORDER BY accession').all())
                .map((r) => [r.accession, r.accepted_at == null ? null : iso(Number(r.accepted_at)), r.accepted_zone]);
            const want = [
                ['0000000000-26-000001', '2026-01-13T00:04:08.000Z', 'America/New_York'],
                ['0000000000-26-000002', '2026-07-14T21:03:23.000Z', 'America/New_York'],
                ['0000000000-26-000003', null, null],
                ['0000000000-26-000004', '2026-07-14T21:03:23.000Z', 'America/New_York'],
            ];
            const file = fs.readdirSync(MIGRATIONS).find((f) => /^0023_.*\.sql$/.test(f));
            assert.ok(file, 'migration 0023 exists');
            assert.match(fs.readFileSync(path.join(MIGRATIONS, file), 'utf8'), /^-- phase: migrate$/m);
            fs.copyFileSync(path.join(MIGRATIONS, file), path.join(dir, file));
            await asOwner((o) => o.migrate({ dir, log: quiet }));
            assert.deepStrictEqual(await read(), want);
            // Run the same statement again (by hand, after a rollback): only rows not marked are moved, so none.
            await asOwner((o) => o.query(fs.readFileSync(path.join(MIGRATIONS, file), 'utf8')));
            assert.deepStrictEqual(await read(), want, 'a second run moves no value twice');
            // A row the previous release writes during a rollback is unmarked, and the next run corrects only it.
            await put('0000000000-26-000005', readAsUtc('20260112190408'), null);
            await asOwner((o) => o.query(fs.readFileSync(path.join(MIGRATIONS, file), 'utf8')));
            assert.deepStrictEqual(await read(), [...want, ['0000000000-26-000005', '2026-01-13T00:04:08.000Z', 'America/New_York']]);
        } finally { await tdb.close(); fs.rmSync(dir, { recursive: true, force: true }); }
    });

    done();
})().catch((e) => { console.error(e); process.exit(1); });
