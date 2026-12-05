'use strict';
/**
 * People (12-04; the owner: "keeps track of people's big CEO stocks … how many stocks they have … see when people sell
 * … automatically create a portfolio for each"): SEC ownership filings (Forms 3, 4, 5) read from EDGAR become people,
 * their roles, every reported row, what they hold after it and signals (a big sale, a big share of a stake sold, the
 * first sale in years, several insiders selling at once, a buy with their own money). Two real filings (addresses
 * removed) and made-up ones; a fake EDGAR; no request leaves the machine.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { boot, check, done } = require('./helpers/boot');
const { parseSubmission, displayName } = require('../server/domain/form4');

const fixture = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', 'sec', `form4-${n}.txt`), 'utf8');
const quiet = { log() {}, warn() {}, error() {} };
/** A made-up Form 4 as parseSubmission returns one. */
const filing = (acc, owner, issuer, rows, { title = 'CEO', filed = rows[0].date, plan = false } = {}) => ({
    accession: acc, form: '4', filed, accepted_at: null, period: rows[0].date,
    issuer: { cik: issuer.cik, name: issuer.name, symbol: issuer.symbol },
    owners: [{ cik: owner.cik, name: owner.name, director: false, officer: true, title, ten_percent: false, other: false, other_text: null }],
    plan_10b5_1: plan,
    rows: rows.map((r, i) => ({ seq: i, derivative: false, holding: false, security: 'Common Stock', direct: 'D', nature: null, underlying: null, exercise_price: null, expires: null, acquired: r.code === 'S' ? 'D' : 'A', ...r })),
});

(async () => {
    const fed = [];
    const edgar = {
        async recent(form) { return form === '4' ? [{ accession: '0001628280-26-077419', cik: '1206686', form: '4' }, { accession: '0002167692-26-000003', cik: '1070494', form: '4' }] : []; },
        async daily() { return []; },
        async submission(cik, acc) { fed.push(acc); return acc === '0001628280-26-077419' ? fixture(0) : fixture(1); },
    };
    const t = await boot({ edgar, log: quiet });
    const people = t.ctx.people;
    const today = new Date(t.clock.now()).toISOString().slice(0, 10);
    const ago = (d) => new Date(t.clock.now() - d * 86400000).toISOString().slice(0, 10);
    const ACME = { cik: '0000099999', name: 'ACME ROCKETS INC', symbol: 'ACME' };
    const CEO = { cik: '0001111111', name: 'STARK ANTHONY E' };

    await check('a real Form 4 is read: the filing, its issuer, the insider and their roles, each row as filed', async () => {
        const f = parseSubmission(fixture(0));
        assert.deepStrictEqual([f.accession, f.form, f.filed, f.issuer.symbol, f.owners[0].name, f.owners[0].director], ['0001628280-26-077419', '4', '2026-12-04', 'PKOH', 'WERT JAMES W', true]);
        assert.deepStrictEqual([f.rows[0].code, f.rows[0].shares, f.rows[0].price, f.rows[0].after, f.rows[0].acquired], ['S', 3000, 45, 75456, 'D']);
        const g = parseSubmission(fixture(1));
        assert.deepStrictEqual([g.owners[0].title, g.rows.length, g.rows[0].derivative, g.rows[0].security, g.rows[0].exercise_price, g.rows[0].expires], ['EVP, CSO, Head of R&D', 2, true, 'Stock Option (Right to Buy)', 17.62, '2036-12-01']);
        assert.ok(!JSON.stringify(f).includes('PARKLAND'), 'no address is read');
        assert.strictEqual(parseSubmission('no XML here'), null);
        assert.deepStrictEqual(['MUSK ELON R', 'MCDONALD JOHN JR', "O'BRIEN MARY-KATE", 'Windle Anna Louise'].map(displayName), ['Elon R Musk', 'John McDonald Jr.', "Mary-Kate O'Brien", 'Anna Louise Windle']);
    });

    await check('the EDGAR client keeps only ownership filings from the feed and the daily index, once each', async () => {
        const { createEdgar } = require('../server/clients/edgar');
        const asked = [];
        const fake = async (url, init) => {
            asked.push([url, init.headers['User-Agent']]);
            if (/getcurrent/.test(url)) return new Response(fs.readFileSync(path.join(__dirname, 'fixtures', 'sec', 'feed-form4.xml'), 'utf8'));
            if (/form\.20261203\.idx$/.test(url)) return new Response(fs.readFileSync(path.join(__dirname, 'fixtures', 'sec', 'form.20261203.idx'), 'utf8'));
            if (/form\.20261206\.idx$/.test(url)) return new Response('', { status: 404 });
            if (/form\.20261126\.idx$/.test(url)) return new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 });
            if (/form\.20261127\.idx$/.test(url)) return new Response('Your Request Originates from an Undeclared Automated Tool', { status: 403 });
            return new Response(fixture(0));
        };
        const e = createEdgar({ config: { sec: { userAgent: 'test agent' }, insiders: { minIntervalMs: 110 } }, fetchImpl: fake });
        const recent = await e.recent('4');
        assert.ok(recent.length >= 1 && recent.every((x) => x.form === '4' && /^\d{10}-\d{2}-\d{6}$/.test(x.accession)), JSON.stringify(recent));
        assert.strictEqual(new Set(recent.map((x) => x.accession)).size, recent.length, 'a filing listed twice (owner and issuer) is one');
        const day = await e.daily('2026-12-03');
        assert.ok(day.length > 10 && day.every((x) => /^(3|4|5)(\/A)?$/.test(x.form)), 'only Forms 3, 4 and 5');
        assert.deepStrictEqual(day.find((x) => x.accession === '0001889614-26-000007'), { accession: '0001889614-26-000007', cik: '1889614', form: '4' });
        assert.strictEqual(await e.daily('2026-12-06'), null, 'a day without an index (a weekend)');
        assert.strictEqual(await e.daily('2026-11-26'), null, 'SEC answers 403 for a holiday with no index: a missing day, so the backfill moves on');
        await assert.rejects(e.daily('2026-11-27'), /SEC answered 403/, 'the fair-access block stays an error');
        assert.match(await e.submission('1206686', '0001628280-26-077419'), /ownershipDocument/);
        assert.throws(() => e.submission('x', '1'), /not a filing/);
        assert.ok(asked.every(([, ua]) => ua === 'test agent'), 'every request names the requester, as SEC asks');
        assert.match(asked[asked.length - 1][0], /^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/1206686\/0001628280-26-077419\.txt$/);
    });

    await check('the worker reads the live feed: filings queued once, each read and recorded', async () => {
        await t.instrument({ symbol: 'PKOH', name: 'Park-Ohio Holdings Corp.', cik: '76282' });
        const r = await t.ctx.worker.insidersTick();
        assert.deepStrictEqual([r.read, r.failed], [2, 0], JSON.stringify(r));
        const again = await t.ctx.worker.insidersTick();
        assert.strictEqual(again.read, 0, 'nothing read twice');
        assert.deepStrictEqual(fed.sort(), ['0001628280-26-077419', '0002167692-26-000003']);
        const p = await people.person('1206686');
        assert.deepStrictEqual([p.name, p.roles[0].symbol, p.roles[0].director, p.rows[0].what, p.rows[0].value_usd], ['James W Wert', 'PKOH', true, 'Sold on the market', 135000]);
        assert.deepStrictEqual(p.holdings.map((h) => [h.symbol, h.shares, h.price, h.value_usd]), [['PKOH', 75456, 45, 3395520]]);
        assert.deepStrictEqual([p.portfolio.total_usd, p.portfolio.positions[0].weight], [3395520, 1], 'the automatic portfolio');
    });

    await check('signals: a big sale, most of a stake sold, several insiders selling, a buy with their own money', async () => {
        await t.instrument({ symbol: 'ACME', name: 'Acme Rockets Inc.', cik: '99999' });
        // Two years ago the CEO sold once (so a sale now is the first in years); now they sell 60 % of their stake.
        await people.record(filing('0000000001-24-000001', CEO, ACME, [{ code: 'S', date: ago(800), shares: 1000, price: 10, after: 100000 }]));
        const big = await people.record(filing('0000000001-26-000002', CEO, ACME, [{ code: 'S', date: ago(3), shares: 60000, price: 50, after: 40000 }], { plan: true }));
        assert.ok(big.signals >= 3, JSON.stringify(big));
        let kinds = (await people.recentSignals()).filter((s) => s.symbol === 'ACME').map((s) => s.kind).sort();
        assert.deepStrictEqual(kinds, ['big_sale', 'first_sale', 'stake_sold']);
        const stake = (await people.recentSignals({ kinds: ['stake_sold'] }))[0];
        assert.deepStrictEqual([stake.data.share, stake.value_usd, stake.person.name], [0.6, 3000000, 'Anthony E Stark']);
        // Two more insiders sell within the fortnight: several selling at once.
        await people.record(filing('0000000002-26-000003', { cik: '0002222222', name: 'POTTS VIRGINIA' }, ACME, [{ code: 'S', date: ago(2), shares: 100, price: 50, after: 900 }], { title: 'CFO' }));
        const third = await people.record(filing('0000000003-26-000004', { cik: '0003333333', name: 'HOGAN HAROLD' }, ACME, [{ code: 'S', date: ago(1), shares: 100, price: 50, after: 900 }], { title: 'COO' }));
        assert.ok(third.signals >= 1);
        const cluster = (await people.recentSignals({ kinds: ['cluster_selling'] }))[0];
        assert.deepStrictEqual(cluster.data.people.map((p) => p.name), ['Anthony E Stark', 'Harold Hogan', 'Virginia Potts']);
        await people.record(filing('0000000004-26-000005', { cik: '0004444444', name: 'BANNER BRUCE' }, ACME, [{ code: 'P', date: ago(1), shares: 2000, price: 50, after: 2000 }], { title: 'Director' }));
        kinds = (await people.recentSignals()).map((s) => s.kind);
        assert.ok(kinds.includes('own_money_buy'));
        // The same filing again: no second row, no second signal.
        const repeat = await people.record(filing('0000000001-26-000002', CEO, ACME, [{ code: 'S', date: ago(3), shares: 60000, price: 50, after: 40000 }], { plan: true }));
        assert.deepStrictEqual([repeat.rows, repeat.signals], [0, 0]);
        const movers = await people.movers({ side: 'S', days: 30 });
        assert.deepStrictEqual([movers[0].person.name, movers[0].value_usd], ['Anthony E Stark', 3000000]);
        const acme = await people.issuer('99999');
        assert.deepStrictEqual([acme.last_90_days.sellers, acme.last_90_days.buyers, acme.last_90_days.sold_usd, acme.price.price], [3, 1, 3010000, 50]);
    });

    await check('the pages: people, a person (its address is its CIK and name), the insider feed, signals; a company page names its insiders', async () => {
        const list = await t.get('/people');
        assert.strictEqual(list.status, 200, list.text.slice(0, 300));
        assert.match(list.text, /Sold the most, last 30 days/);
        assert.match(list.text, /href="\/p\/1111111-anthony-e-stark">Anthony E Stark<\/a>/);
        assert.match(list.text, /Information only; not investment advice/);
        const found = await t.get('/people?q=potts');
        assert.match(found.text, /Virginia Potts/);
        assert.strictEqual((await t.get('/p/1111111')).headers.get('location'), '/p/1111111-anthony-e-stark', 'the canonical address names them');
        const page = await t.get('/p/1111111-anthony-e-stark');
        assert.strictEqual(page.status, 200);
        assert.match(page.text, /Their portfolio, from what they filed/);
        assert.match(page.text, /\$2\.00M/, 'their 40,000 ACME shares at the last reported $50');
        assert.match(page.text, /sold 60% of their <a href="\/i\/ACME">ACME<\/a> shares in 30 days/);
        assert.match(page.text, /a planned sale, 10b5-1/);
        const j = (await t.get('/p/1111111-anthony-e-stark.json')).json();
        assert.deepStrictEqual([j.cik, j.portfolio.total_usd, j.signals.length >= 3], ['0001111111', 2000000, true]);
        assert.strictEqual((await t.get('/p/9999999-nobody')).status, 404);
        const sales = await t.get('/insiders?side=sales&min=1000000');
        assert.match(sales.text, /Anthony E Stark/);
        assert.ok(!/Bruce Banner/.test(sales.text), 'a buy is not a sale');
        const feed = (await t.get('/insiders.json?side=buys')).json();
        assert.deepStrictEqual(feed.data.map((r) => r.person.name), ['Bruce Banner']);
        const sig = await t.get('/signals?kind=cluster_selling');
        assert.match(sig.text, /3 insiders sold <a href="\/i\/ACME">ACME<\/a> within 14 days/);
        const acme = await t.get('/i/ACME');
        assert.match(acme.text, /<h2 id="ins-h">Insiders<\/h2>/);
        assert.match(acme.text, /\$3\.01M<\/strong> sold by 3/);
    });

    await check('the API: find people, one person, the movers, the feed, the signals', async () => {
        const q = (await t.get('/api/v1/people?q=stark')).json();
        assert.strictEqual(q.data[0].cik, '0001111111');
        assert.strictEqual((await t.get('/api/v1/people')).status, 400);
        assert.strictEqual((await t.get('/api/v1/people/1111111')).json().name, 'Anthony E Stark');
        assert.strictEqual((await t.get('/api/v1/people/42')).status, 404);
        const movers = (await t.get('/api/v1/people/movers?side=buys&days=7')).json();
        assert.deepStrictEqual([movers.side, movers.data[0].person.name], ['buys', 'Bruce Banner']);
        assert.ok((await t.get('/api/v1/insiders?symbol=ACME&limit=2')).json().data.length === 2);
        assert.ok((await t.get('/api/v1/signals?kind=stake_sold,big_sale')).json().data.every((s) => ['stake_sold', 'big_sale'].includes(s.kind)));
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
