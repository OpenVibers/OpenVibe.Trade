'use strict';
/**
 * Funds (12-04; the owner: "a portfolio for each rich person … people trading"): well-known managers' 13F reports are
 * read from EDGAR (the cover's quarter and total, the information table with one security's rows added together), what
 * changed from the quarter before (new, added, cut, sold out), each CUSIP's ticker from OpenFIGI, the funds page, a
 * fund's page and a company's "Funds that hold it". A real Berkshire report and made-up ones; a fake EDGAR and OpenFIGI.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { boot, check, done } = require('./helpers/boot');
const { parseInfoTable, parseCover } = require('../server/domain/funds');

const fx = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', 'sec', n), 'utf8');
const quiet = { log() {}, warn() {}, error() {} };
const row = (name, cusip, shares, value, putCall = '') => `<infoTable><nameOfIssuer>${name}</nameOfIssuer><titleOfClass>COM</titleOfClass><cusip>${cusip}</cusip><value>${value}</value><shrsOrPrnAmt><sshPrnamt>${shares}</sshPrnamt><sshPrnamtType>SH</sshPrnamtType></shrsOrPrnAmt>${putCall ? `<putCall>${putCall}</putCall>` : ''}<investmentDiscretion>SOLE</investmentDiscretion><votingAuthority><Sole>${shares}</Sole><Shared>0</Shared><None>0</None></votingAuthority></infoTable>`;
const table = (rows) => `<?xml version="1.0"?><ns1:informationTable xmlns:ns1="http://www.sec.gov/edgar/document/thirteenf/informationtable">${rows.join('').replace(/<(\/?)(\w)/g, '<$1ns1:$2')}</ns1:informationTable>`;
const cover = (period, total, n) => `<edgarSubmission><formData><coverPage><reportCalendarOrQuarter>${period}</reportCalendarOrQuarter></coverPage><summaryPage><tableEntryTotal>${n}</tableEntryTotal><tableValueTotal>${total}</tableValueTotal></summaryPage></formData><periodOfReport>${period}</periodOfReport></edgarSubmission>`;

(async () => {
    await check('a real 13F: the rows of one security added together, the total as the cover states it', async () => {
        const rows = parseInfoTable(fx('13f-berkshire-infotable.xml'));
        assert.strictEqual(rows.length, 30, 'Berkshire\'s 89 rows are 30 securities');
        assert.deepStrictEqual([rows[0].issuer_name, rows[0].cusip, rows[0].shares, rows[0].value], ['APPLE INC', '037833100', 227917808, 75901188420]);
        const c = parseCover(fx('13f-berkshire-primary.xml'));
        assert.deepStrictEqual(c, { period: '2026-09-30', value_total: 304196581325, entries: 89 });
        assert.strictEqual(rows.reduce((a, r) => a + r.value, 0), c.value_total, 'the rows add up to the cover\'s total');
        const scion = parseInfoTable(fx('13f-scion-infotable.xml'));
        assert.deepStrictEqual(scion.slice(0, 2).map((r) => [r.issuer_name, r.put_call]), [['PALANTIR TECHNOLOGIES INC', 'PUT'], ['NVIDIA CORPORATION', 'PUT']], 'options are their own rows');
        assert.strictEqual(parseInfoTable(table([row('ACME', '000000AAA', 10, 5)]), { thousands: true })[0].value, 5000, 'a report filed before 2023 states thousands');
    });

    const reports = {
        '0000000001-26-000002': { files: ['primary_doc.xml', 'table.xml'], cover: cover('09-30-2026', 3500, 3), table: table([row('ACME ROCKETS INC', '00000A101', 120, 1200), row('NOVA GRID CORP', '00000B102', 50, 2000), row('NEW CO', '00000D104', 30, 300)]) },
        '0000000001-26-000001': { files: ['primary_doc.xml', 'table.xml'], cover: cover('06-30-2026', 3100, 3), table: table([row('ACME ROCKETS INC', '00000A101', 100, 1000), row('NOVA GRID CORP', '00000B102', 80, 1600), row('GONE INC', '00000C103', 40, 500)]) },
    };
    const asked = [];
    const edgar = {
        async filings(cik) { asked.push(['filings', cik]); return { name: 'TEST CAPITAL LLC', recent: [
            { accession: '0000000001-26-000003', form: '8-K', filed: '2026-11-20', period: null },
            { accession: '0000000001-26-000002', form: '13F-HR', filed: '2026-11-14', period: '2026-09-30' },
            { accession: '0000000001-26-000001', form: '13F-HR', filed: '2026-08-14', period: '2026-06-30' },
            { accession: '0000000001-26-000000', form: '13F-HR', filed: '2026-05-15', period: '2026-03-31' }] }; },
        async files(cik, acc) { return reports[acc].files; },
        async file(cik, acc, name) { asked.push(['file', acc, name]); return name === 'primary_doc.xml' ? reports[acc].cover : reports[acc].table; },
    };
    const figiAsked = [];
    const openfigi = { async map(cusips) { figiAsked.push(...cusips); return { '00000A101': { ticker: 'ACME', name: 'ACME ROCKETS' }, '00000B102': { ticker: 'NOVA', name: 'NOVA GRID' }, '00000D104': null, '00000C103': null }; } };
    const t = await boot({ log: quiet, edgar, openfigi });
    const funds = require('../server/domain/funds').createFunds({ store: t.ctx.store, edgar, figi: openfigi, log: quiet, funds: [{ cik: '0000000042', label: 'Test Capital', manager: 'Tess Investor' }] });
    t.ctx.funds = funds;
    await t.instrument({ symbol: 'ACME', name: 'Acme Rockets Inc.', cik: '99999' });

    await check('a tick reads a fund\'s two newest 13F reports once; CUSIPs are mapped once', async () => {
        const r = await funds.tick(5);
        assert.deepStrictEqual([r.checked, r.read, r.failed], [1, 2, 0], JSON.stringify(r));
        assert.ok(!asked.some((a) => a[1] === '0000000001-26-000000'), 'only the two newest');
        assert.deepStrictEqual([...new Set(figiAsked)].sort(), ['00000A101', '00000B102', '00000C103', '00000D104']);
        const again = await funds.tick(5);
        assert.strictEqual(again.checked, 0, 'not again within 12 hours');
        t.clock.advance(13 * 3_600_000);
        figiAsked.length = 0;
        assert.strictEqual((await funds.tick(5)).read, 0, 'nothing read twice');
        assert.strictEqual(figiAsked.length, 0, 'a mapped CUSIP is not asked again');
    });

    await check('a fund: its holdings with weights, what changed since the quarter before, what it sold out of', async () => {
        const f = await funds.fund('42');
        assert.deepStrictEqual([f.label, f.name, f.report.period, f.report.value_usd, f.previous.period], ['Test Capital', 'TEST CAPITAL LLC', '2026-09-30', 3500, '2026-06-30']);
        assert.deepStrictEqual(f.positions.map((p) => [p.ticker, p.change, p.shares_change_pct, p.weight]), [['NOVA', 'reduced', -37.5, 0.5714], ['ACME', 'added', 20, 0.3429], [null, 'new', null, 0.0857]]);
        assert.deepStrictEqual(f.sold_out.map((s) => [s.name, s.shares_before]), [['GONE INC', 40]]);
        const holders = await funds.holders('ACME');
        assert.deepStrictEqual(holders.map((h) => [h.fund.label, h.shares, h.value_usd]), [['Test Capital', 120, 1200]], 'only the newest report counts');
    });

    await check('the pages and the API: funds, a fund, a company\'s funds', async () => {
        const list = await t.get('/funds');
        assert.strictEqual(list.status, 200);
        assert.match(list.text, /<a href="\/f\/42-test-capital"><strong>Test Capital<\/strong><\/a> <span class="muted">Tess Investor<\/span>/);
        assert.strictEqual((await t.get('/f/42')).headers.get('location'), '/f/42-test-capital');
        const page = await t.get('/f/42-test-capital');
        assert.match(page.text, /\$3,500<\/strong> <span>in 3 holdings at the end of the quarter to <time datetime="2026-09-30">2026-09-30<\/time>, from \$3,100 the quarter before/);
        assert.match(page.text, /Cut \(-37\.5%\)/);
        assert.match(page.text, /Sold out since the quarter before/);
        assert.strictEqual((await t.get('/f/42-test-capital.json')).json().positions.length, 3);
        const acme = await t.get('/i/ACME');
        assert.match(acme.text, /<h2 id="fd-h">Funds that hold it<\/h2>/);
        assert.strictEqual((await t.get('/api/v1/funds')).json().data[0].label, 'Test Capital');
        assert.strictEqual((await t.get('/api/v1/holders/ACME')).json().data[0].fund.cik, '0000000042');
        assert.strictEqual((await t.get('/f/7-nobody')).status, 404);
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
