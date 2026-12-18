'use strict';
/**
 * Ticker links that answer (12-17). The crawl baseline of 12-16 (seven days of production nginx logs) found
 * /i/<SYMBOL> answering 404 for tickers Trade has no page for: fund holdings, Congress trades and insider rows carry
 * them, and the pages linked them anyway. A page now links a ticker only when /i/<SYMBOL> answers and writes any
 * other ticker as plain text.
 *   node test/ticker-links.test.js
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { hasPage, symbolsOf } = require('../server/render/tickers');

const quiet = { log() {}, warn() {}, error() {} };
const LINK = new RegExp('href="(/i/[^"#?]*)"', 'g');
const linked = (page) => [...page.matchAll(LINK)].map((m) => m[1]);

/** A made-up Form 4 as parseSubmission returns one. */
const filing = (acc, owner, issuer, rows, { title = 'CEO' } = {}) => ({
    accession: acc, form: '4', filed: rows[0].date, accepted_at: null, period: rows[0].date,
    issuer: { cik: issuer.cik, name: issuer.name, symbol: issuer.symbol },
    owners: [{ cik: owner.cik, name: owner.name, director: false, officer: true, title, ten_percent: false, other: false, other_text: null }],
    plan_10b5_1: false,
    rows: rows.map((r, i) => ({ seq: i, derivative: false, holding: false, security: 'Common Stock', direct: 'D', nature: null, underlying: null, exercise_price: null, expires: null, acquired: r.code === 'S' ? 'D' : 'A', ...r })),
});

(async () => {
    const t = await boot({ log: quiet });
    const db = t.ctx.store.db;
    const { instruments, people } = t.ctx;
    const ago = (d) => new Date(t.T0 - d * 86400000).toISOString().slice(0, 10);

    // Tickers the filings and reports below name. ACME.A is filed under ACME's CIK before ACME is added, and keeps it.
    const ACME = { cik: '0000099999', name: 'ACME ROCKETS INC', symbol: 'ACME' };
    const CLASS = { cik: '0000099999', name: 'ACME ROCKETS INC', symbol: 'ACME.A' };
    const ZZZZ = { cik: '0000077777', name: 'ZED CORP', symbol: 'ZZZZ' };
    const CEO = { cik: '0001111111', name: 'STARK ANTHONY E' };
    const CFO = { cik: '0002222222', name: 'POTTS VIRGINIA' };
    await people.record(filing('0000000003-26-000003', CEO, CLASS, [{ code: 'P', date: ago(1), shares: 1000, price: 20, after: 1000 }]));

    // Companies Trade has a page for: ACME, NOVA (NOVB is a former ticker that redirects to it) and OLD (archived, still served).
    await t.instrument({ symbol: 'ACME', name: 'Acme Rockets Inc.', cik: '99999' });
    const nova = await t.instrument({ symbol: 'NOVA', name: 'Nova Grid Corp', cik: '88888' });
    await instruments.addAlias(nova, 'ticker', 'NOVB', t.editor.subject);
    await instruments.update(await t.instrument({ symbol: 'OLD', name: 'Old Co', cik: '55555' }), { status: 'archived' });
    // OLD's own ticker alias row goes missing: the route looks a symbol up before its aliases, so its page still answers.
    await db.prepare("DELETE FROM trade_instrument_aliases WHERE kind = 'ticker' AND normalized = 'OLD'").run();
    await people.record(filing('0000000001-26-000001', CEO, ACME, [{ code: 'S', date: ago(3), shares: 40000, price: 50, after: 10000 }]));
    await people.record(filing('0000000002-26-000002', CFO, ZZZZ, [{ code: 'S', date: ago(2), shares: 15000, price: 100, after: 5000 }], { title: 'CFO' }));

    // Congress: one member's report with a known ticker, an unknown one and an asset with no ticker.
    const member = (await db.prepare(`INSERT INTO trade_congress_members (chamber, first_name, last_name, suffix, state_dst, name, slug, updated_at)
        VALUES ('house', 'Tess', 'Tester', '', 'SC03', 'Tess Tester', 'tess-tester', ?) RETURNING id`).get(t.T0)).id;
    await db.prepare(`INSERT INTO trade_congress_filings (doc_id, chamber, member_id, year, filed, url, status, tries, row_count, read_at)
        VALUES ('house:1', 'house', ?, 2026, ?, 'https://example.test/report.pdf', 'read', 1, 3, ?)`).run(member, ago(2), t.T0);
    const trade = (no, symbol, asset, kind) => db.prepare(`INSERT INTO trade_congress_trades (doc_id, row_no, member_id, held_by, asset, symbol, asset_type, kind, traded_on, notified_on, amount_low, amount_high, amount_text)
        VALUES ('house:1', ?, ?, '', ?, ?, 'ST', ?, ?, NULL, 1001, 15000, '$1,001 - $15,000')`).run(no, member, asset, symbol, kind, ago(10));
    await trade(1, 'ACME', 'Acme Rockets Inc.', 'P');
    await trade(2, 'ZZZZ', 'Zed Corp', 'S');
    await trade(3, null, 'Some Private Fund LP', 'P');

    // A fund's 13F: a known ticker, an unknown one and a holding with no ticker at all.
    await db.prepare(`INSERT INTO trade_funds (cik, name, label, manager, slug, checked_at, updated_at) VALUES ('0000000042', 'TEST CAPITAL LLC', 'Test Capital', 'Tess Investor', 'test-capital', ?, ?)`).run(t.T0, t.T0);
    await db.prepare(`INSERT INTO trade_fund_reports (accession, cik, form, period, filed, value_total, positions, read_at) VALUES ('0000000001-26-000002', '0000000042', '13F-HR', '2026-06-30', '2026-08-14', 3500, 3, ?)`).run(t.T0);
    const holding = (cusip, name, value) => db.prepare(`INSERT INTO trade_fund_positions (accession, cusip, title_class, put_call, issuer_name, shares, share_type, value)
        VALUES ('0000000001-26-000002', ?, 'COM', '', ?, 100, 'SH', ?)`).run(cusip, name, value);
    await holding('00000A101', 'ACME ROCKETS INC', 1200);
    await holding('00000B102', 'ZED CORP', 2000);
    await holding('00000D104', 'NEW CO', 300);
    await db.prepare(`INSERT INTO trade_cusip_map (cusip, ticker, name, source, looked_up_at) VALUES ('00000A101', 'ACME', 'ACME ROCKETS', 'openfigi', ?), ('00000B102', 'ZZZZ', 'ZED', 'openfigi', ?)`).run(t.T0, t.T0);

    // News about ACME, a company with a page (the query is shaped as the news search writes it).
    await db.prepare(`INSERT INTO trade_news (id, subject_kind, subject_key, url, title, source_host, snippet, published, query, found_at)
        VALUES ('tnw_1', 'issuer', '0000099999', 'https://example.test/acme-news', 'Acme Rockets launches a rocket', 'example.test', 'A snippet about Acme Rockets.', ?, 'Acme Rockets (ACME) stock insiders', ?)`).run(ago(1), t.T0);

    const pages = {
        home: '/', fund: '/f/42-test-capital', congress: '/congress', member: `/congress/${Number(member)}-tess-tester`,
        people: '/people', person: '/p/1111111-anthony-e-stark', other: '/p/2222222-virginia-potts',
        insiders: '/insiders', signals: '/signals', news: '/news', company: '/i/ACME',
    };
    const body = {};
    for (const [name, path] of Object.entries(pages)) {
        const r = await t.get(path);
        assert.strictEqual(r.status, 200, `${name} ${path}: ${r.text.slice(0, 300)}`);
        body[name] = r.text;
    }

    await check('the premise: /i/<SYMBOL> answers 404 for tickers Trade has no page for', async () => {
        assert.strictEqual((await t.get('/i/ZZZZ')).status, 404);
        assert.strictEqual((await t.get('/i/ACME.A')).status, 404);
        assert.strictEqual((await t.get('/i/ACME')).status, 200);
        assert.strictEqual((await t.get('/i/NOVB')).status, 301, 'a former ticker redirects to its company');
        assert.strictEqual((await t.get('/i/OLD')).status, 200, 'an archived company keeps its page');
    });

    await check('no page links a ticker without a page, and every ticker link on them answers', async () => {
        for (const [name, page] of Object.entries(body)) {
            assert.ok(!page.includes('/i/ZZZZ') && !page.includes('/i/ACME.A'), `${name} links a ticker that has no page`);
            const hrefs = linked(page);
            assert.ok(hrefs.length > 0 || name === 'other', `${name} has ticker links to check`);
            for (const href of hrefs) {
                const r = await t.get(href);
                assert.ok(r.status === 200 || r.status === 301, `${name} links ${href}, which answers ${r.status}`);
            }
        }
    });

    await check('a ticker with a page is still a link; one without is still named, as plain text', async () => {
        for (const [name, page] of Object.entries(body)) {
            if (name !== 'other') assert.ok(page.includes('<a href="/i/ACME">ACME</a>'), `${name} links ACME`);
            if (!['person', 'news', 'company'].includes(name)) assert.ok(page.includes('ZZZZ'), `${name} names ZZZZ`);
            if (['home', 'people', 'person', 'insiders', 'company'].includes(name)) assert.ok(page.includes('ACME.A'), `${name} names ACME.A`);
        }
        assert.ok(body.fund.includes('<a href="/i/ACME">ACME</a> <small>ACME ROCKETS INC</small>') && body.fund.includes('ZZZZ <small>ZED CORP</small>'), 'the fund page: one linked, one named');
        assert.ok(body.congress.includes('<td data-label="Asset"><a href="/i/ACME">ACME</a> <small>Acme Rockets Inc.</small></td>') && body.congress.includes('<td data-label="Asset">ZZZZ <small>Zed Corp</small></td>'), 'the Congress table');
        assert.ok(body.person.includes('<p class="lede">CEO of ACME ROCKETS INC</p>') && body.person.includes('<td data-label="Company">ACME.A</td>'), 'the person page: the role and the row name it without a link');
        assert.ok(body.signals.includes('of <a href="/i/ACME">ACME</a> in one trade') && body.signals.includes('of ZZZZ in one trade'), 'the signals');
        assert.ok(body.news.includes('about <a href="/i/ACME">ACME</a>'), 'the news page');
        assert.ok((await t.get('/insiders?symbol=ZZZZ')).text.includes('<p>Only ZZZZ · '), 'a filter on a ticker without a page names it without a link');
        assert.ok((await t.get('/insiders?symbol=ACME')).text.includes('<p>Only <a href="/i/ACME">ACME</a> · '), 'a filter on a ticker with a page links it');
    });

    await check('instruments.existing() says exactly what /i/:symbol answers', async () => {
        const probe = ['ACME', 'acme', ' ACME ', 'NOVA', 'NOVB', 'novb', 'OLD', 'ZZZZ', 'ACME.A', '12345', 'BRK/B', 'not a ticker', '', null, undefined];
        const known = await instruments.existing(probe);
        assert.deepStrictEqual([...known].sort(), ['ACME', 'NOVA', 'NOVB', 'OLD']);
        for (const s of probe.filter((x) => typeof x === 'string' && x.trim())) {
            const r = await t.get(`/i/${encodeURIComponent(s)}`);
            assert.strictEqual(hasPage(known, s), r.status === 200 || r.status === 301, `${JSON.stringify(s)}: existing() says ${hasPage(known, s)}, /i/ answers ${r.status}`);
        }
        assert.strictEqual((await instruments.existing([])).size, 0);
        assert.strictEqual((await instruments.existing()).size, 0);
        assert.deepStrictEqual(symbolsOf([{ symbol: 'A' }, { ticker: 'B' }], null, [{ symbol: 'C' }, null, { symbol: null }]), ['A', 'B', 'C']);
    });

    await check('a page told nothing about which tickers exist links none', async () => {
        const views = require('../server/render/people');
        const p = await people.person('1111111');
        assert.deepStrictEqual(linked(String(views.personPage({ p }))), [], 'no known set: no ticker link');
        const known = await instruments.existing(symbolsOf(p.roles, p.portfolio.positions, p.signals, p.holdings, p.rows));
        const told = String(views.personPage({ p, known }));
        assert.deepStrictEqual([...new Set(linked(told))], ['/i/ACME'], 'told: only the ticker with a page');
        assert.ok(told.includes('ACME.A'), 'the other ticker is written as it stands');
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
