'use strict';
/**
 * The companies Trade asks OpenVibe.Sources to read SEC's page of (domain/sec-watch.js), against a fake Sources:
 *   - off unless TRADE_SEC_WATCHLIST=on; on, one PUT of { ciks } only, with the narrow capability, never manage;
 *   - the order: fresh activity (7 days), Trade's public lists and watchlists of 5+ people, then the most traded; once each;
 *   - a company four people watch and nothing else is not sent, a fifth watcher brings it in; the log says how many only;
 *   - cut at 500; sent again only when the list changed or an hour passed;
 *   - Sources down, refusing or slow: the tick returns, a page still answers, and the pauses grow.
 */
const assert = require('assert');
const http = require('http');
const jwt = require('jsonwebtoken');
const { boot, check, done } = require('./helpers/boot');
const configLib = require('../server/config');
const { createSecWatch } = require('../server/domain/sec-watch');

/** A fake OpenVibe.Sources: records each PUT; mode 'ok' | a status number | 'slow' (never answers in time). */
async function fakeSources() {
    const f = { puts: [], mode: 'ok' };
    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
            const token = String(req.headers.authorization || '').replace(/^Bearer /, '');
            f.puts.push({ method: req.method, url: req.url, cap: (jwt.decode(token) || {}).cap || [], body: JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null') });
            if (f.mode === 'slow') return setTimeout(() => { if (!res.writableEnded) res.end('{}'); }, 3000).unref();
            res.writeHead(f.mode === 'ok' ? 200 : f.mode, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ watchlist: { origin: 'service' } }));
        });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    f.url = `http://127.0.0.1:${server.address().port}`;
    f.close = () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); };
    return f;
}

(async () => {
    const t = await boot();
    const fake = await fakeSources();
    const db = t.ctx.store.db;
    const lines = [];
    const log = { log: (...a) => lines.push(a.join(' ')), warn: (...a) => lines.push(a.join(' ')), error: (...a) => lines.push(a.join(' ')) };
    const env = { OV_NETWORK_INTERNAL_URL: t.network.url, OV_OAUTH_CLIENT_ID: 'trade', OV_OAUTH_CLIENT_SECRET: 'shh', OV_SOURCES_INTERNAL_URL: fake.url, TRADE_SEC_WATCHLIST_TIMEOUT_MS: '300' };
    const watch = createSecWatch({ store: t.ctx.store, config: configLib.load({ ...env, TRADE_SEC_WATCHLIST: 'on' }), log });
    const cik = (n) => String(n).padStart(10, '0');
    const day = (ms) => new Date(ms).toISOString().slice(0, 10);
    const company = async (symbol, n, dollars = null) => {
        const i = await t.instrument({ symbol, name: `${symbol} Inc.`, cik: cik(n) });
        if (dollars != null) {
            await db.prepare(`INSERT INTO trade_quotes (instrument_id, source, price, volume_24h, as_of, retrieved_at) VALUES (?, 'massive', 10, ?, ?, ?)`).run(i.id, dollars, t.T0, t.T0);
        }
        return i;
    };
    const watchedBy = async (instrument, people) => {
        for (let k = 0; k < people; k++) {
            const { subject } = t.network.addUser(`watch-${instrument.symbol}-${k}`);
            const w = await t.ctx.watchlists.create(subject, { name: 'Mine' });
            await t.ctx.watchlists.add(w, instrument);
        }
    };

    // Most traded (the largest): BIG then MID. Fresh: SIG (insider signal), INS (insider trade), CON (Congress trade);
    // an insider trade 8 days old (OLD) is not fresh. Lists: PUB (a public paper portfolio), FIVE (5 people watch it).
    // FOUR: 4 people watch it, nothing else. PRIV: one private portfolio holds it.
    const big = await company('BIG', 1001, 9e9);
    await company('MID', 1002, 5e9);
    await company('SIG', 2001);
    await company('INS', 2002);
    await company('CON', 2003);
    await company('OLD', 2004);
    const pub = await company('PUB', 3001, 1e6);
    const five = await company('FIVE', 3002);
    const four = await company('FOUR', 4001);
    const priv = await company('PRIV', 4002);
    await db.prepare(`INSERT INTO trade_insider_signals (id, kind, key, issuer_cik, on_date, created_at) VALUES ('tsg_1', 'big_sale', 'k1', ?, ?, ?)`).run(cik(2001), day(t.T0 - 3 * 86_400_000), t.T0);
    await db.prepare(`INSERT INTO trade_people (id, cik, raw_name, name, slug, kind, first_seen, updated_at) VALUES ('tpp_1', '0000999001', 'PERSON A', 'A Person', 'a-person', 'person', ?, ?)`).run(t.T0, t.T0);
    const row = db.prepare(`INSERT INTO trade_insider_rows (accession, person_id, seq, form, filed, issuer_cik, derivative, holding, direct, recorded_at) VALUES (?, 'tpp_1', 1, '4', ?, ?, false, false, 'D', ?)`);
    await row.run('0000999001-26-000001', day(t.T0 - 86_400_000), cik(2002), t.T0);
    await row.run('0000999001-26-000002', day(t.T0 - 8 * 86_400_000), cik(2004), t.T0);
    const member = await db.prepare(`INSERT INTO trade_congress_members (chamber, first_name, last_name, name, slug, updated_at) VALUES ('house', 'A', 'Member', 'A Member', 'a-member', ?) RETURNING id`).get(t.T0);
    await db.prepare(`INSERT INTO trade_congress_filings (doc_id, chamber, member_id, year, filed, url, status) VALUES ('house:1', 'house', ?, 2026, ?, 'https://example.test/1.pdf', 'read')`).run(member.id, day(t.T0 - 2 * 86_400_000));
    await db.prepare(`INSERT INTO trade_congress_trades (doc_id, row_no, member_id, asset, symbol, kind, traded_on) VALUES ('house:1', 1, ?, 'CON Inc.', 'CON', 'P', ?)`).run(member.id, day(t.T0 - 30 * 86_400_000));
    const portfolio = db.prepare(`INSERT INTO trade_portfolios (id, owner_subject, name, cash_start, public, created_at, updated_at) VALUES (?, ?, 'P', 100000, ?, ?, ?)`);
    const move = db.prepare(`INSERT INTO trade_portfolio_moves (id, portfolio_id, instrument_id, quantity, price, price_as_of, source, created_at) VALUES (?, ?, ?, 10, 10, ?, 'massive', ?)`);
    await portfolio.run('tpf_pub', 'usr_p1', true, t.T0, t.T0);
    await move.run('tpm_1', 'tpf_pub', pub.id, t.T0, t.T0);
    await portfolio.run('tpf_priv', 'usr_p2', false, t.T0, t.T0);
    await move.run('tpm_2', 'tpf_priv', priv.id, t.T0, t.T0);
    await watchedBy(five, 5);
    await watchedBy(four, 4);
    await watchedBy(big, 5);   // a company already in by another rule stays where that rule puts it, once

    await check('off by default: no setting, no request', async () => {
        const off = createSecWatch({ store: t.ctx.store, config: configLib.load(env), log });
        assert.strictEqual(off.enabled, false);
        assert.deepStrictEqual(await off.tick(), { skipped: 'off' });
        assert.strictEqual(fake.puts.length, 0);
    });

    await check('one PUT of { ciks } in the rule\'s order, with sources.watchlist.write and never sources.source.manage', async () => {
        const r = await watch.tick();
        assert.deepStrictEqual(r, { sent: true, count: 7 });
        assert.strictEqual(fake.puts.length, 1);
        const put = fake.puts[0];
        assert.deepStrictEqual([put.method, put.url], ['PUT', '/api/v1/sources/sec-submissions/watchlist']);
        assert.deepStrictEqual(put.cap, ['sources.watchlist.write']);
        assert.deepStrictEqual(Object.keys(put.body), ['ciks'], 'nothing but the companies');
        // Fresh newest first (INS 1 day, CON filed 2 days ago, SIG 3 days), then the lists by dollars traded (BIG, PUB,
        // FIVE without a quote), then the most traded not yet in (MID).
        assert.deepStrictEqual(put.body.ciks, [2002, 2003, 2001, 1001, 3001, 3002, 1002].map(cik));
    });

    await check('a company four people watch and nothing else is not sent; neither is a private portfolio\'s or a stale trade\'s', async () => {
        const ciks = fake.puts[0].body.ciks;
        assert.ok(!ciks.includes(cik(4001)), 'four watchers');
        assert.ok(!ciks.includes(cik(4002)), 'a private portfolio');
        assert.ok(!ciks.includes(cik(2004)), 'an insider trade 8 days old');
    });

    await check('the log says how many companies were sent, not which or why', async () => {
        assert.deepStrictEqual(lines, ['[Trade] SEC watch list sent to OpenVibe.Sources: 7 companies']);
    });

    await check('unchanged: not sent again within the hour; a fifth watcher changes the list and it goes at the next check', async () => {
        t.clock.advance(5 * 60_000);
        assert.deepStrictEqual(await watch.tick(), { skipped: 'unchanged' });
        await watchedBy(four, 1);
        const r = await watch.tick();
        assert.deepStrictEqual(r, { sent: true, count: 8 });
        assert.ok(fake.puts[1].body.ciks.includes(cik(4001)), 'five people now watch it');
        t.clock.advance(59 * 60_000);
        assert.deepStrictEqual(await watch.tick(), { skipped: 'unchanged' });
        t.clock.advance(60_000);
        assert.deepStrictEqual(await watch.tick(), { sent: true, count: 8 }, 'an hour after the last send');
    });

    await check('Sources refused, down or slow: the tick returns, a page answers, the pauses grow', async () => {
        lines.length = 0;
        t.clock.advance(60 * 60_000);
        fake.mode = 503;
        assert.deepStrictEqual(await watch.tick(), { sent: false, failures: 1, pauseMs: 5 * 60_000 });
        t.clock.advance(4 * 60_000);
        assert.deepStrictEqual(await watch.tick(), { skipped: 'pause' });
        t.clock.advance(60_000);
        fake.mode = 'slow';
        const started = Date.now();
        const [r, page] = await Promise.all([watch.tick(), t.get('/')]);
        assert.ok(Date.now() - started < 2500, 'nothing waits for Sources past its timeout');
        assert.deepStrictEqual(r, { sent: false, failures: 2, pauseMs: 10 * 60_000 });
        assert.strictEqual(page.status, 200);
        t.clock.advance(10 * 60_000);
        fake.mode = 403;
        assert.deepStrictEqual(await watch.tick(), { sent: false, failures: 3, pauseMs: 20 * 60_000 });
        assert.deepStrictEqual(lines, [
            '[Trade] SEC watch list not sent: OpenVibe.Sources answered 503; next try in 5 min',
            '[Trade] SEC watch list not sent: OpenVibe.Sources timed out; next try in 10 min',
            '[Trade] SEC watch list not sent: OpenVibe.Sources answered 403; next try in 20 min',
        ]);
        t.clock.advance(20 * 60_000);
        fake.mode = 'ok';
        assert.deepStrictEqual(await watch.tick(), { sent: true, count: 8 }, 'back: sent, and the pauses start over');
        assert.strictEqual(watch.status().failures, 0);
    });

    await check('cut at 500, no company twice', async () => {
        await db.prepare(`INSERT INTO trade_instruments (id, symbol, name, kind, cik, created_at, updated_at)
            SELECT 'ins_bulk' || g, 'BULK' || g, 'Bulk ' || g, 'equity', lpad((500000 + g)::text, 10, '0'), 0, 0 FROM generate_series(1, 510) g`).run();
        await db.prepare(`INSERT INTO trade_quotes (instrument_id, source, price, volume_24h, as_of, retrieved_at)
            SELECT 'ins_bulk' || g, 'massive', 1, 1000 + g, 0, 0 FROM generate_series(1, 510) g`).run();
        const ciks = await watch.candidates();
        assert.strictEqual(ciks.length, 500);
        assert.strictEqual(new Set(ciks).size, 500);
        assert.deepStrictEqual(ciks.slice(0, 4), [2002, 2003, 2001, 1001].map(cik), 'the fresh and the lists first');
    });

    await fake.close();
    await t.close();
    done();
})();
