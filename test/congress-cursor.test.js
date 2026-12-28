'use strict';
/**
 * Congress trades by a cursor (12-28; domain/congress.js page(), http/congress.js): `next` names the last row by every
 * key of the chosen sort (both dates, the report, its row), `cursor=` takes it back, so pages give every row once,
 * also when rows share their days and when a new report arrives between two pages. A cursor that is not ours, or one of
 * the other sort, answers 400; offset= keeps working; before=<day> is real (traded_on, or filed with sort=filed).
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const quiet = { log() {}, warn() {}, error() {} };
const keyOf = (x) => `${x.report_url}#${x.asset}`;

(async () => {
    const t = await boot({ log: quiet, house: null, senate: null });
    const db = t.ctx.store.db;
    const [m] = await db.prepare(`INSERT INTO trade_congress_members (chamber, first_name, last_name, suffix, state_dst, name, slug, updated_at)
        VALUES ('house', 'Pat', 'Example', '', 'TX07', 'Pat Example', 'pat-example', 0) RETURNING id`).all();
    let n = 0;
    async function report(docId, filed, days) {   // one report, a row for each day given (days may repeat)
        await db.prepare(`INSERT INTO trade_congress_filings (doc_id, chamber, member_id, year, filed, url, status) VALUES (?, 'house', ?, 2026, ?, ?, 'read')`)
            .run(docId, m.id, filed, `https://clerk.test/${docId}.pdf`);
        for (const [i, day] of days.entries()) {
            await db.prepare(`INSERT INTO trade_congress_trades (doc_id, row_no, member_id, asset, symbol, kind, traded_on, amount_text) VALUES (?, ?, ?, ?, 'ACME', 'P', ?, '$1,001 - $15,000')`)
                .run(docId, i + 1, m.id, `row ${++n}`, day);
        }
    }
    // 30 rows on few days: equal trade days across reports, equal filing days, several rows in one report.
    await report('house:3', '2026-12-01', ['2026-11-20', '2026-11-20', '2026-11-20', '2026-11-18', '2026-11-18']);
    await report('house:2', '2026-12-01', ['2026-11-20', '2026-11-20', '2026-11-19', '2026-11-18', '2026-11-18']);
    await report('house:1', '2026-11-25', ['2026-11-20', '2026-11-20', '2026-11-19', '2026-11-19', '2026-11-01']);
    await report('house:5', '2026-11-25', ['2026-11-20', '2026-11-18', '2026-11-18', '2026-11-18', '2026-10-30']);
    await report('house:4', '2026-11-10', ['2026-11-01', '2026-11-01', '2026-11-01', '2026-10-30', '2026-10-30']);
    await report('house:6', '2026-11-10', ['2026-11-01', '2026-10-30', '2026-10-30', '2026-10-30', '2026-10-29']);

    async function walk(sort, limit, between) {   // every page by its cursor; between(pageNo) runs after a page
        const seen = [];
        let next = null;
        for (let i = 0; i < 50; i++) {
            const r = await t.get(`/api/v1/congress/trades?limit=${limit}${sort ? `&sort=${sort}` : ''}${next ? `&cursor=${encodeURIComponent(next)}` : ''}`);
            assert.strictEqual(r.status, 200, r.text);
            const body = r.json();
            seen.push(...body.data);
            next = body.next;
            if (!next) return seen;
            if (between) await between(i);
        }
        throw new Error('the cursor never ended');
    }

    await check('pages by the cursor give every row once, in the order of one long page, for both sorts', async () => {
        for (const sort of ['', 'filed']) {
            const all = (await t.get(`/api/v1/congress/trades?limit=200${sort ? `&sort=${sort}` : ''}`)).json();
            assert.strictEqual(all.data.length, 30);
            assert.strictEqual(all.next, null, 'the last page says so');
            for (const limit of [1, 4, 7]) {
                const seen = await walk(sort, limit);
                assert.deepStrictEqual(seen.map(keyOf), all.data.map(keyOf), `sort=${sort || 'traded'} by ${limit}`);
            }
        }
    });

    await check('a report that arrives between two pages doubles nothing and skips nothing', async () => {
        const before = (await t.get('/api/v1/congress/trades?limit=200')).json().data.map(keyOf);
        // A new report after the first page, with a row newer than every other and one older: an offset would show the
        // first page's last rows again; the cursor shows the older row once, where it sorts, and the newer one not at all.
        const seen = await walk('', 5, async (page) => { if (page === 0) await report('house:9', '2026-12-20', ['2026-12-10', '2026-10-01']); });
        const keys = seen.map(keyOf);
        assert.strictEqual(new Set(keys).size, keys.length, 'no row twice');
        for (const k of before) assert.ok(keys.includes(k), `${k} is not skipped`);
        assert.ok(keys.includes('https://clerk.test/house:9.pdf#row 32'), 'the new older row is on a later page');
        assert.ok(!keys.includes('https://clerk.test/house:9.pdf#row 31'), 'the new newest row belongs before the first page');
        assert.strictEqual(keys.length, 31);
    });

    await check('a cursor that is not ours, or of the other sort, answers 400; offset and before work', async () => {
        const first = (await t.get('/api/v1/congress/trades?limit=3')).json();
        for (const bad of ['x', 'eyJh', Buffer.from('[1,2,3]').toString('base64url'), `${first.next}A`, Buffer.from(JSON.stringify(['t', '2026-11-20', '2026-12-01', 'house:3', -1])).toString('base64url')]) {
            const r = await t.get(`/api/v1/congress/trades?cursor=${encodeURIComponent(bad)}`);
            assert.strictEqual(r.status, 400, `cursor ${bad}`);
            assert.match(r.json().detail, /cursor/);
        }
        assert.strictEqual((await t.get(`/api/v1/congress/trades?sort=filed&cursor=${encodeURIComponent(first.next)}`)).status, 400, 'a sort=traded cursor is not one for sort=filed');
        const all = (await t.get('/api/v1/congress/trades?limit=200')).json().data;
        assert.deepStrictEqual((await t.get('/api/v1/congress/trades?limit=4&offset=6')).json().data.map(keyOf), all.slice(6, 10).map(keyOf), 'offset= as before');
        const old = (await t.get('/api/v1/congress/trades?limit=200&before=2026-11-01')).json().data;
        assert.ok(old.length > 0 && old.every((x) => x.traded_on < '2026-11-01'), 'before= is the trade day');
        assert.strictEqual(old.length, all.filter((x) => x.traded_on < '2026-11-01').length);
        const filed = (await t.get('/api/v1/congress/trades?limit=200&sort=filed&before=2026-11-26')).json().data;
        assert.ok(filed.length > 0 && filed.every((x) => x.filed < '2026-11-26'), 'with sort=filed, the filing day');
        assert.strictEqual(filed.length, all.filter((x) => x.filed < '2026-11-26').length);
        for (const bad of ['2026-13-01', 'yesterday', '2026-11-1']) assert.strictEqual((await t.get(`/api/v1/congress/trades?before=${bad}`)).status, 400, `before=${bad}`);
        const page2 = (await t.get(`/api/v1/congress/trades?limit=3&before=2026-11-19&cursor=${encodeURIComponent((await t.get('/api/v1/congress/trades?limit=3&before=2026-11-19')).json().next)}`)).json().data;
        assert.deepStrictEqual(page2.map(keyOf), all.filter((x) => x.traded_on < '2026-11-19').slice(3, 6).map(keyOf), 'before= and the cursor together');
    });

    await t.close();
    done();
})();
