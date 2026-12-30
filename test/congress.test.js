'use strict';
/**
 * Congress (12-04; the owner: "track … people in general trading"): the House Clerk's index of disclosures, each
 * periodic transaction report read from its PDF's text (owner, asset, ticker, type, dates, the amount range, rows that
 * wrap), a scanned paper report recorded as scanned, the reads (newest, by member, by company, the most traded), the
 * pages, a company page's "Congress trades in it" and the API. Two real reports as pdftotext -layout gives them.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { boot, check, done } = require('./helpers/boot');
const { parsePtr } = require('../server/domain/congress');
const { parseIndex } = require('../server/clients/house');

const fx = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', 'house', n), 'utf8');
const quiet = { log() {}, warn() {}, error() {} };

(async () => {
    await check('a report\'s rows as written: owner, asset, ticker, type, dates and the range, wrapped lines joined', async () => {
        const stocks = parsePtr(fx('ptr-stocks.txt'));
        assert.strictEqual(stocks.readable, true);
        assert.strictEqual(stocks.rows.length, 10);
        assert.deepStrictEqual(stocks.rows[0], { row_no: 1, owner: 'SP', asset: 'Cisco Systems, Inc. - Common Stock', symbol: 'CSCO', asset_type: 'ST', kind: 'SP',
            traded_on: '2026-11-24', notified_on: '2026-11-24', amount_low: 1001, amount_high: 15000, amount_text: '$1,001 - $15,000' });
        assert.deepStrictEqual(stocks.rows.map((r) => r.symbol), ['CSCO', 'CVS', 'CVS', 'LLY', 'LYB', 'MRVL', 'PEP', 'PEP', 'TGT', 'UNP']);
        assert.deepStrictEqual([stocks.rows[2].amount_low, stocks.rows[2].amount_high], [15001, 50000], 'an amount that wraps onto the next line');
        assert.strictEqual(stocks.rows[4].asset, 'LyondellBasell Industries NV Ordinary Shares Class A', 'an asset that wraps');
        assert.deepStrictEqual(stocks.rows.map((r) => r.kind), ['SP', 'S', 'S', 'P', 'SP', 'S', 'P', 'P', 'SP', 'SP'], 'S (partial) is a partial sale');
        const ranges = parsePtr(fx('ptr-ranges.txt'));
        assert.strictEqual(ranges.rows.length, 8);
        assert.deepStrictEqual([ranges.rows[1].asset, ranges.rows[1].amount_low, ranges.rows[1].amount_high, ranges.rows[1].amount_text], ['BARCLAYS BANK PLC', 1000001, null, 'Spouse/DC Over $1,000,000']);
        assert.deepStrictEqual(ranges.rows.map((r) => r.owner), ['SP', 'SP', 'SP', 'JT', 'SP', 'SP', 'SP', 'SP']);
        assert.ok(ranges.rows.every((r) => r.symbol === null), 'bonds and funds carry no ticker, "(ICapital)" is not one');
        assert.strictEqual(parsePtr('\f\f \n').readable, false, 'a scanned paper report has no text');
        const index = parseIndex(fx('2026FD.xml'));
        assert.deepStrictEqual(index.map((m) => [m.last, m.type, m.state_dst, m.filed]).slice(0, 2), [['Biggs', 'P', 'SC03', '2026-12-03'], ['Hageman', 'P', 'WY00', '2026-12-03']]);
        assert.strictEqual(index.length, 4);
    });

    // Biggs's report filed six days later than it was, so four of her rows come past the STOCK Act's 45 days.
    const xml = fx('2026FD.xml').replace('<FilingDate>12/3/2026</FilingDate>\n    <DocID>20036879', '<FilingDate>12/9/2026</FilingDate>\n    <DocID>20036879');
    const asked = [];
    const house = {
        reportUrl: (year, id) => `https://clerk.test/${year}/${id}.pdf`,
        async index(year) {
            asked.push(['index', year]);
            if (year !== 2026) return [];
            return [...parseIndex(xml), { doc_id: '8220001', prefix: '', first: 'PAT', last: 'PAPER', suffix: '', state_dst: 'TX07', type: 'P', filed: '2026-12-01', year: 2026 }];
        },
        async report(year, id) {
            asked.push(['report', id]);
            return { 20037952: fx('ptr-stocks.txt'), 20036879: fx('ptr-ranges.txt'), 8220001: '' }[id];
        },
    };
    const t = await boot({ log: quiet, house, senate: null });   // the Senate: congress-senate.test.js
    t.clock.advance(Date.parse('2026-12-10T12:00:00Z') - t.T0);
    const congress = t.ctx.congress;
    await t.instrument({ symbol: 'PEP', name: 'PepsiCo, Inc.', cik: '77476' });

    await check('a tick reads the indexes, then the newest reports; a scanned one is marked; nothing is read twice', async () => {
        const r = await congress.tick({ perTick: 8 });
        assert.deepStrictEqual(r, { indexed: 3, read: 2, rows: 18, scanned: 1, failed: 0 });
        assert.deepStrictEqual(asked.filter((a) => a[0] === 'index').map((a) => a[1]), [2026, 2025], 'this year and the last');
        assert.deepStrictEqual(asked.filter((a) => a[0] === 'report').map((a) => a[1]), ['20036879', '20037952', '8220001'], 'the newest filed first');
        asked.length = 0;
        assert.deepStrictEqual(await congress.tick({ perTick: 8 }), { indexed: 0, read: 0, rows: 0, scanned: 0, failed: 0 });
        assert.strictEqual(asked.length, 0, 'the index waits three hours; nothing is due');
        const s = await congress.stats();
        assert.deepStrictEqual([s.trades, s.members, s.read, s.scanned, s.due], [18, 2, 2, 1, 0]);
    });

    let hageman;
    await check('the reads: newest, by company, the most active members, the most traded, a member\'s companies', async () => {
        const pep = await congress.recent({ symbol: 'pep' });
        assert.deepStrictEqual(pep.map((x) => [x.member.name, x.member.state_dst, x.kind, x.amount_low, x.owner_label]), [['Harriet Hageman', 'WY00', 'P', 15001, 'Spouse'], ['Harriet Hageman', 'WY00', 'P', 1001, 'Spouse']]);
        const members = await congress.members({ days: 90 });
        assert.deepStrictEqual(members.map((m) => [m.member.name, m.trades, m.purchases, m.sales]), [['Harriet Hageman', 10, 3, 7], ['Sheri Biggs', 8, 5, 3]]);
        hageman = members[0].member;
        const popular = await congress.popular({ days: 31 });
        assert.deepStrictEqual(popular.slice(0, 2).map((x) => [x.symbol, x.trades, x.purchases, x.sales]), [['CVS', 2, 0, 2], ['PEP', 2, 2, 0]]);
        const sales = await congress.recent({ side: 'S' });
        assert.ok(sales.length === 10 && sales.every((x) => x.kind === 'S' || x.kind === 'SP'), 'sales include partial sales');
        const late = (await congress.recent({ limit: 200 })).filter((x) => x.days_to_file > 45);
        assert.deepStrictEqual(late.map((x) => x.days_to_file).sort(), [47, 47, 48, 49]);
        const m = await congress.member(String(hageman.id));
        assert.deepStrictEqual(m.by_ticker.find((x) => x.symbol === 'PEP'), { symbol: 'PEP', asset: 'Pepsico, Inc.', trades: 2, purchases: 2, sales: 0, purchased: { low: 16002, high: 65000 }, sold: { low: 0, high: 0 }, last: '2026-11-09' });
        assert.deepStrictEqual(m.filings.map((f) => [f.status, f.rows]), [['read', 10]]);
    });

    await check('the pages and the API: Congress, a member, a company\'s Congress trades', async () => {
        const page = await t.get('/congress');
        assert.strictEqual(page.status, 200);
        assert.match(page.text, /<strong>18<\/strong> <span>trades by 2 members, from 2 reports; the newest filed <time datetime="2026-12-09">2026-12-09<\/time>\.<\/span>/);
        assert.match(page.text, /<h2 id="cg-pop">Most traded in the last 30 days<\/h2>/);
        assert.match(page.text, /Harriet Hageman<\/a> <small>WY, at large · 10 trades: 3 purchases, 7 sales/);
        assert.match(page.text, /<td class="num" data-label="Amount">over \$1.00M<\/td>/);
        assert.match(page.text, /<small class="cg-late">49 days after<\/small>/);
        assert.match(page.text, /<h2 id="cg-late">Reported late<\/h2>/);
        assert.match(page.text, /Sheri Biggs<\/a> <small>SC-03 · 4 of 8 trades late · the latest 49 days after<\/small>/);
        const late = (await t.get('/api/v1/congress/late')).json();
        assert.deepStrictEqual(late.data.map((x) => [x.member.name, x.late, x.trades, x.worst_days]), [['Sheri Biggs', 4, 8, 49]]);
        const buys = await t.get('/congress?side=P');
        assert.match(buys.text, /<title>What Congress is buying/);
        assert.ok(!/data-label="Type">Sale</.test(buys.text), 'purchases only');
        const short = await t.get(`/congress/${hageman.id}`);
        assert.strictEqual(short.headers.get('location'), `/congress/${hageman.id}-harriet-hageman`);
        const member = await t.get(`/congress/${hageman.id}-harriet-hageman`);
        assert.match(member.text, /Member of the House for WY, at large\./);
        assert.match(member.text, /<h2 id="cg-by">By company<\/h2>/);
        const biggs = (await congress.members()).find((x) => x.member.name === 'Sheri Biggs').member;
        assert.match((await t.get(`/congress/${biggs.id}-sheri-biggs`)).text, /8<\/strong> <span>trades reported: 5 purchases, 3 sales; 4 reported more than 45 days after the trade\./);
        assert.strictEqual((await t.get(`/congress/${hageman.id}-harriet-hageman.json`)).json().trades.length, 10);
        assert.strictEqual((await t.get('/congress/999999-nobody')).status, 404);
        const pep = await t.get('/i/PEP');
        assert.match(pep.text, /<h2 id="cg-co">Congress trades in it<\/h2>/);
        assert.match(pep.text, /Harriet Hageman<\/a> <small>WY, at large · purchase \$15k–\$50k on <time datetime="2026-11-09">2026-11-09<\/time> \(spouse\)/);
        assert.strictEqual((await t.get('/api/v1/congress/trades?symbol=PEP')).json().data.length, 2);
        assert.strictEqual((await t.get(`/api/v1/congress/trades?member=${hageman.id}&side=P`)).json().data.length, 3);
        assert.strictEqual((await t.get('/api/v1/congress/members')).json().data[0].member.name, 'Harriet Hageman');
        assert.strictEqual((await t.get('/api/v1/congress/popular?days=31')).json().data[0].symbol, 'CVS');
        assert.strictEqual((await t.get('/api/v1/congress/trades?member=abc')).status, 400);
        assert.strictEqual((await t.get('/api/v1/congress/members/abc')).status, 400);
        assert.strictEqual((await t.get('/api/v1/congress/members/999999')).status, 404);
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
