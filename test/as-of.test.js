'use strict';
/**
 * as_of=<ISO time> (12-28; http/as-of.js, migrations/0026_as_of.sql): /api/v1/insiders, /signals, /congress/trades and
 * /changes as Trade knew them at a moment. Proves: only rows first seen and stored by then (a row of a filing seen
 * earlier but read later is not in it); a row rewritten later reads as it did then and keeps its place; a row that may
 * have been rewritten before earlier values were kept says changed_since: true; the same question gives the same
 * answer after later rows and corrections; bad and too recent moments are refused; ov_check.py's check 13; llms.txt
 * and the lists' pages name it.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const MIN = 60_000;
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const rowsOf = (j) => Object.values(j).find((v) => Array.isArray(v));   // how ov_check.py reads a list

(async () => {
    const t = await boot();
    const db = t.ctx.store.db;
    // Real time: the database stamps versions and the list of changes with its own clock.
    const R = Date.now();
    const t1 = R - 90 * MIN;
    const A1 = R - 60 * MIN;
    const A2 = R + 30 * MIN;
    t.clock.set(R + 60 * MIN);
    const kept = (ms) => db.prepare(`UPDATE trade_sync_state SET cursor = ? WHERE name = 'versions.since'`).run(ms);

    const person = (cik, name) => db.prepare(`INSERT INTO trade_people (id, cik, raw_name, name, slug, kind, first_seen, updated_at)
        VALUES (?, ?, ?, ?, ?, 'person', ?, ?)`).run(`ppl_${cik}`, cik, name, name, name.toLowerCase().replace(/ /g, '-'), t1, t1);
    const filing = (accession, seen) => db.prepare(`INSERT INTO trade_insider_filings (accession, path_cik, form, status, seen_at, read_at)
        VALUES (?, '1318605', '4', 'read', ?, ?)`).run(accession, seen, seen);
    const insider = (accession, seq, recorded, accepted = t1 - MIN) => db.prepare(`INSERT INTO trade_insider_rows (accession, person_id, seq, form, filed, accepted_at,
        issuer_cik, issuer_symbol, derivative, holding, security, tx_date, code, shares, price, acquired, direct, recorded_at)
        VALUES (?, 'ppl_0001234567', ?, '4', '2026-12-01', ?, '0001318605', 'TSLA', false, false, 'Common Stock', '2026-11-30', 'P', 1000, 250, 'A', 'D', ?)`)
        .run(accession, seq, accepted, recorded);
    const signal = (id, kind, on, at, value = 2_000_000) => db.prepare(`INSERT INTO trade_insider_signals (id, kind, key, person_id, issuer_cik, issuer_symbol, value_usd, data, on_date, created_at)
        VALUES (?, ?, ?, 'ppl_0001234567', '0001318605', 'TSLA', ?, '{"sold":100}', ?, ?)`).run(id, kind, id, value, on, at);
    let member;
    const report = async (doc, readAt, rows) => {
        await db.prepare(`INSERT INTO trade_congress_filings (doc_id, chamber, member_id, year, filed, url) VALUES (?, 'house', ?, 2026, '2026-12-01', 'https://disclosures-clerk.house.gov/x.pdf')`).run(doc, member);
        for (const [no, asset, symbol] of rows) {
            await db.prepare(`INSERT INTO trade_congress_trades (doc_id, row_no, member_id, asset, symbol, kind, traded_on, amount_low, amount_high, amount_text)
                VALUES (?, ?, ?, ?, ?, 'P', '2026-11-20', 1001, 15000, '$1,001 - $15,000')`).run(doc, no, member, asset, symbol);
        }
        await db.prepare(`UPDATE trade_congress_filings SET status = 'read', read_at = ?, row_count = ? WHERE doc_id = ?`).run(readAt, rows.length, doc);
    };
    const get = async (p) => { const r = await t.get(p); return { status: r.status, j: r.json() }; };
    const ask = async (at) => {
        const q = `as_of=${encodeURIComponent(iso(at))}`;
        return {
            insiders: (await get(`/api/v1/insiders?${q}`)).j,
            signals: (await get(`/api/v1/signals?${q}`)).j,
            congress: (await get(`/api/v1/congress/trades?${q}`)).j,
        };
    };

    try {
        await person('0001234567', 'Elon Musk');
        member = (await db.prepare(`INSERT INTO trade_congress_members (chamber, first_name, last_name, state_dst, name, slug, updated_at)
            VALUES ('house', 'Sheri', 'Biggs', 'SC03', 'Sheri Biggs', 'sheri-biggs', ?) RETURNING id`).get(t1)).id;
        // Known by A1: one insider row, a big sale and a run of sales, one Congress report.
        await filing('0001234567-26-000001', t1);
        await insider('0001234567-26-000001', 1, t1);
        await signal('tsg_big', 'big_sale', '2026-11-20', t1);
        await signal('tsg_run', 'stake_sold', '2026-11-10', t1 + 1000, 500_000);
        await report('house:1', t1, [[1, 'Tesla Inc', 'TSLA']]);
        await kept(t1 - MIN);   // earlier values kept from before anything here

        let first;
        await check('ov_check.py check 13: signals as of 2020 answer 200 with no rows', async () => {
            const r = await get('/api/v1/signals?limit=5&as_of=2020-01-01T00:00:00Z');
            assert.strictEqual(r.status, 200);
            assert.deepStrictEqual(rowsOf(r.j), []);
        });

        await check('as of A1: only what was first seen by then, each row with first_seen_at and changed_since', async () => {
            first = await ask(A1);
            assert.deepStrictEqual(first.insiders.data.map((x) => [x.accession, x.first_seen_at, x.changed_since]), [['0001234567-26-000001', iso(t1), false]]);
            assert.deepStrictEqual(first.signals.data.map((x) => [x.id, x.value_usd, x.changed_since]), [['tsg_big', 2_000_000, false], ['tsg_run', 500_000, false]]);
            assert.deepStrictEqual(first.congress.data.map((x) => [x.asset, x.first_seen_at, x.changed_since]), [['Tesla Inc', iso(t1), false]]);
            const before = await ask(t1 - MIN);
            assert.deepStrictEqual([before.insiders.data, before.signals.data, before.congress.data], [[], [], []], 'nothing was known before t1');
        });

        // Later: a row of a filing seen before A1 but read after it, a new signal, a new report, and the run of
        // sales rewritten in place (a bigger sum, a later day that would sort it first).
        await filing('0001234567-26-000002', t1 + 5000);
        await insider('0001234567-26-000002', 1, R - 30 * MIN);
        await signal('tsg_new', 'own_money_buy', '2026-11-25', R - 30 * MIN, 80_000);
        await report('house:2', R - 30 * MIN, [[1, 'NVIDIA Corp', 'NVDA']]);
        await db.prepare(`UPDATE trade_insider_signals SET value_usd = 900000, data = '{"sold":300}', on_date = '2026-11-28' WHERE id = 'tsg_run'`).run();

        await check('the same question gives the same answer after later rows and a correction', async () => {
            assert.deepStrictEqual(await ask(A1), first);
        });

        await check('as of A2 the later rows are in, and the corrected signal reads its new value', async () => {
            const now = await ask(A2);
            assert.deepStrictEqual(now.insiders.data.map((x) => x.accession).sort(), ['0001234567-26-000001', '0001234567-26-000002']);
            assert.deepStrictEqual(now.signals.data.map((x) => [x.id, x.value_usd, x.on]), [['tsg_run', 900_000, '2026-11-28'], ['tsg_new', 80_000, '2026-11-25'], ['tsg_big', 2_000_000, '2026-11-20']]);
            assert.deepStrictEqual(now.signals.data[0].data, { sold: 300 });
            assert.strictEqual(now.congress.data.length, 2);
            const plain = (await get('/api/v1/signals')).j.data[0];
            assert.ok(!('changed_since' in plain), 'without as_of the list is as before');
        });

        await check('pages of an as_of answer go on by cursor at the day each row had then', async () => {
            const p1 = (await get(`/api/v1/signals?limit=1&as_of=${iso(A1)}`)).j;
            assert.deepStrictEqual(p1.data.map((x) => x.id), ['tsg_big']);
            const p2 = (await get(`/api/v1/signals?limit=1&as_of=${iso(A1)}&cursor=${encodeURIComponent(p1.next)}`)).j;
            assert.deepStrictEqual(p2.data.map((x) => [x.id, x.on, x.value_usd]), [['tsg_run', '2026-11-10', 500_000]]);
        });

        await check('before earlier values were kept: a rewritten kind and a corrected acceptance time say changed_since, a one-filing signal does not', async () => {
            await kept(R);
            const a = await ask(A1);
            assert.deepStrictEqual(a.signals.data.map((x) => [x.id, x.changed_since]), [['tsg_big', false], ['tsg_run', true]]);
            assert.deepStrictEqual(a.insiders.data.map((x) => x.changed_since), [true]);
            assert.deepStrictEqual(a.congress.data.map((x) => x.changed_since), [false]);
            await kept(t1 - MIN);
        });

        await check('/changes as_of: only rows first seen and stored by then, the same answer again, with changed_since', async () => {
            const q = `/api/v1/changes?limit=50&as_of=${iso(A2)}`;
            let a;
            for (let i = 0; i < 100; i++) { a = (await get(q)).j; if (a.changes.length >= 7) break; await new Promise((r) => setTimeout(r, 50)); }
            assert.deepStrictEqual(a.changes.map((x) => x.kind).sort(), ['congress', 'congress', 'insider', 'insider', 'signal', 'signal', 'signal']);
            assert.ok(a.changes.every((x) => x.changed_since === false && Date.parse(x.first_seen_at) <= A2));
            // First seen after A2 (a filing seen in the future of the question): not in the answer, then or later.
            await filing('0001234567-26-000003', R + 45 * MIN);
            await insider('0001234567-26-000003', 1, R + 45 * MIN);
            await new Promise((r) => setTimeout(r, 200));
            assert.deepStrictEqual((await get(q)).j.changes, a.changes);
            assert.deepStrictEqual((await get(`/api/v1/changes?as_of=${iso(A1)}`)).j.changes, [], 'nothing was stored in the list by A1');
            const w = await get(`/api/v1/changes?as_of=${iso(A1)}&wait=5`);
            assert.strictEqual(w.status, 400);
            assert.strictEqual(w.j.code, 'changes.as_of_wait');
            const old = await get('/api/v1/changes?as_of=2020-01-01T00:00:00Z');
            assert.strictEqual(old.status, 410);
            assert.strictEqual(old.j.code, 'changes.as_of_expired');
        });

        await check('a malformed or too recent as_of is refused, on every list', async () => {
            for (const p of ['/api/v1/insiders', '/api/v1/signals', '/api/v1/congress/trades', '/api/v1/changes']) {
                const bad = await get(`${p}?as_of=2026-02-31T10:00:00Z`);
                assert.strictEqual(bad.status, 400, p);
                assert.match(bad.j.detail, /as_of is an ISO time/);
                const soon = await get(`${p}?as_of=${encodeURIComponent(iso(t.clock.now() - 10_000))}`);
                assert.strictEqual(soon.status, 400, p);
                assert.match(soon.j.detail, /at least a minute past/);
            }
        });

        await check('no price of a market in an as_of answer, and no instrument symbol added after the fact', async () => {
            await t.instrument({ symbol: 'ACME', name: 'Acme Corp', cik: '1318605' });
            const a = await ask(A1);
            assert.strictEqual(a.insiders.data[0].symbol, 'TSLA');
            assert.ok(!JSON.stringify(a).includes('"price_source"'));
        });

        await check('llms.txt and the insiders and signals pages name as_of', async () => {
            assert.match((await t.get('/llms.txt')).text, /as_of=<ISO time> on \/api\/v1\/insiders, \/signals, \/congress\/trades and \/changes/);
            for (const p of ['/insiders', '/signals']) assert.match((await t.get(p)).text, /href="\/api\/v1\/insiders\?as_of=2026-12-01T00:00:00Z"/);
        });
    } finally {
        await t.close();
    }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
