'use strict';
/**
 * Congress, the Senate (12-04): eFD's terms of use agreed to before a search (and again when eFD sends the visitor back
 * to them), its list read page by page, each electronic report's table read (owner, ticker, type, the range, a bond's or
 * a private company's details), a paper report recorded as scanned, each senator's state from searching each state once,
 * and the Senate beside the House on the pages and in the API. Three real reports as eFD serves them.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { boot, check, done } = require('./helpers/boot');
const { parseSenatePtr, senateName } = require('../server/domain/congress');
const { createSenate, parseListRow, STATES } = require('../server/clients/senate');

const fx = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', 'senate', n), 'utf8');
const quiet = { log() {}, warn() {}, error() {} };
const LIST = JSON.parse(fx('list.json'));

(async () => {
    await check('a report\'s rows as eFD writes them: owner, ticker, type, the range, the details under a name', async () => {
        const stocks = parseSenatePtr(fx('ptr-stocks.html'));
        assert.strictEqual(stocks.readable, true);
        assert.deepStrictEqual(stocks.rows[0], { row_no: 1, owner: 'SP', asset: 'SiriusXM Holdings Inc. - Common Stock', symbol: 'SIRI', asset_type: 'ST', kind: 'S',
            traded_on: '2026-10-29', notified_on: null, amount_low: 100001, amount_high: 250000, amount_text: '$100,001 - $250,000' });
        assert.deepStrictEqual(stocks.rows.map((r) => [r.symbol, r.kind]), [['SIRI', 'S'], ['SIRI', 'SP'], ['FWONK', 'SP']], 'Sale (Full) and Sale (Partial)');
        const bonds = parseSenatePtr(fx('ptr-bonds.html'));
        assert.strictEqual(bonds.rows.length, 9);
        assert.deepStrictEqual([bonds.rows[0].asset, bonds.rows[0].asset_type, bonds.rows[0].symbol], ['ALVIN TEX INDPT SCH DIST GO · Rate/Coupon: 5% Matures: 2035-02-15', 'Municipal security', null]);
        assert.ok(bonds.rows.some((r) => r.asset === 'GS Managed Structured Note Strategy S&P 500 Linked Note'), 'entities read');
        const priv = parseSenatePtr(fx('ptr-private.html'));
        assert.deepStrictEqual(priv.rows.map((r) => [r.row_no, r.owner, r.asset_type, r.kind, r.traded_on]), [[1, '', 'PS', 'S', '2026-10-20'], [2, '', 'PS', 'P', '2026-06-30']]);
        assert.match(priv.rows[1].asset, /Select Medical · Company: Select Medical \(Mechanicsburg, PA\)$/, 'the company under the name; not its description');
        assert.strictEqual(parseSenatePtr('<html><body>Please agree first</body></html>').readable, false, 'a page without the table is not a report');
        assert.deepStrictEqual([senateName({ office: 'Sheehy, Tim (Senator)' }).name, senateName({ office: 'McConnell, A. Mitchell Jr. (Senator)' }).name,
            senateName({ office: 'Justice II,  James Conley (Senator)' }).name, senateName({ office: 'Senator', first: 'RICHARD ', last: 'BLUMENTHAL' })],
        ['Tim Sheehy', 'A. Mitchell McConnell Jr.', 'James Conley Justice II', { name: 'Richard Blumenthal', fromOffice: false }]);
        const rows = LIST.data.map(parseListRow);
        assert.deepStrictEqual(rows.map((r) => [r.last, r.kind, r.filed]), [['Sheehy', 'ptr', '2026-12-04'], ['McCormick', 'ptr', '2026-12-02'], ['Hickenlooper', 'ptr', '2026-11-29'], ['BLUMENTHAL', 'paper', '2026-08-31']]);
    });

    await check('the client agrees to the terms first, keeps the session, and agrees again when eFD sends it back', async () => {
        let t = 0;
        const calls = [];
        let expired = false;
        const res = (body, status = 200, cookies = []) => new Response(body, { status, headers: [['content-type', 'text/html'], ...cookies.map((c) => ['set-cookie', c])] });
        const fetchImpl = async (url, opts) => {
            const u = new URL(url);
            calls.push([opts.method, u.pathname, opts.headers.Cookie || '', opts.headers['X-CSRFToken'] || '']);
            assert.strictEqual(opts.headers['User-Agent'], 'Trade test');
            if (u.pathname === '/search/home/' && opts.method === 'GET') return res('<form><input type="hidden" name="csrfmiddlewaretoken" value="form-tok"></form>', 200, ['csrftoken=ck1; Path=/']);
            if (u.pathname === '/search/home/') {
                assert.match(opts.body, /prohibition_agreement=1&csrfmiddlewaretoken=form-tok/);
                return res('', 302, ['sessionid=s1; Path=/; HttpOnly']);
            }
            if (u.pathname === '/search/report/data/') {
                if (expired) { expired = false; return res('', 302); }
                const form = new URLSearchParams(opts.body);
                assert.deepStrictEqual([form.get('report_types'), form.get('submitted_start_date'), form.get('senator_state'), form.get('csrfmiddlewaretoken')], ['[11]', '01/01/2025 00:00:00', 'MT', 'ck1']);
                return new Response(JSON.stringify(LIST), { status: 200, headers: { 'content-type': 'application/json' } });
            }
            return res('<table><thead><tr><th>Transaction Date</th></tr></thead></table>');
        };
        const senate = createSenate({ config: { sec: { userAgent: 'Trade test' } }, fetchImpl, now: () => (t += 2000) });
        const page = await senate.list({ since: '2025-01-01', state: 'MT' });
        assert.deepStrictEqual([page.total, page.rows.length, page.rows[3].kind], [4, 4, 'paper']);
        assert.deepStrictEqual(calls.map((c) => c[1]), ['/search/home/', '/search/home/', '/search/report/data/']);
        assert.deepStrictEqual(calls[2].slice(2), ['csrftoken=ck1; sessionid=s1', 'ck1'], 'the session\'s cookies and its CSRF token');
        await senate.report('2c6aa6e3-1d8d-4ac5-a68a-f9b181eec9f1');
        assert.strictEqual(calls.length, 4, 'one session for both');
        expired = true;
        calls.length = 0;
        await senate.list({ since: '2025-01-01', state: 'MT' });
        assert.deepStrictEqual(calls.map((c) => c[1]), ['/search/report/data/', '/search/home/', '/search/home/', '/search/report/data/'], 'sent back to the terms: agreed again, asked again');
        await assert.rejects(senate.report('../etc'), /a report is its id/);
        assert.strictEqual(senate.reportUrl('2c6aa6e3-1d8d-4ac5-a68a-f9b181eec9f1', 'paper'), 'https://efdsearch.senate.gov/search/view/paper/2c6aa6e3-1d8d-4ac5-a68a-f9b181eec9f1/');
    });

    // A fake eFD: the list (narrowed to a state when asked) and the three reports.
    const STATE = { Sheehy: 'MT', McCormick: 'PA', Hickenlooper: 'CO', BLUMENTHAL: 'CT' };
    const REPORTS = { '79f071aa-f042-4d52-b525-8ebc5808d09c': 'ptr-private.html', '2c6aa6e3-1d8d-4ac5-a68a-f9b181eec9f1': 'ptr-bonds.html', '1d75cb4e-2c07-44bc-b985-ef13e1142388': 'ptr-stocks.html' };
    const asked = [];
    const senate = {
        STATES,
        reportUrl: (id, kind) => `https://efd.test/${kind}/${id}/`,
        async list({ since, start, state }) {
            asked.push(['list', state || '', start, since]);
            const rows = LIST.data.map(parseListRow).filter((r) => !state || STATE[r.last] === state);
            return { total: rows.length, rows: start ? [] : rows };
        },
        async report(id) { asked.push(['report', id]); return fx(REPORTS[id]); },
    };
    const house = { reportUrl: () => '', async index() { return []; }, async report() { return ''; } };
    const t = await boot({ log: quiet, house, senate });
    t.clock.advance(Date.parse('2026-12-10T12:00:00Z') - t.T0);
    const congress = t.ctx.congress;

    await check('a tick: the list, each state searched once for the senators, the reports read; a paper one is scanned', async () => {
        const r = await congress.tick({ perTick: 8 });
        assert.deepStrictEqual(r, { indexed: 4, read: 3, rows: 14, scanned: 0, failed: 0 });
        assert.strictEqual(asked.filter((a) => a[0] === 'list' && a[1]).length, 50, 'each state once');
        assert.deepStrictEqual(asked.find((a) => a[0] === 'list'), ['list', '', 0, '2025-01-01'], 'this year and the last');
        assert.deepStrictEqual(asked.filter((a) => a[0] === 'report').map((a) => REPORTS[a[1]]), ['ptr-private.html', 'ptr-bonds.html', 'ptr-stocks.html'], 'the newest filed first; never the paper one');
        const s = await congress.stats();
        assert.deepStrictEqual([s.trades, s.members, s.senators, s.read, s.scanned, s.due], [14, 3, 3, 3, 1, 0]);
        asked.length = 0;
        t.clock.advance(3 * 3_600_000);
        assert.deepStrictEqual(await congress.tick({ perTick: 8 }), { indexed: 0, read: 0, rows: 0, scanned: 0, failed: 0 });
        assert.deepStrictEqual(asked.map((a) => a[0] + a[1]), ['list'], 'every senator has a state: no search by state');
    });

    await check('the Senate beside the House: chamber filters, a senator\'s page, the API', async () => {
        const members = await congress.members({ days: 365, chamber: 'senate' });
        assert.deepStrictEqual(members.map((m) => [m.member.name, m.member.state_dst, m.trades]), [['David H. McCormick', 'PA', 9], ['John Hickenlooper', 'CO', 3], ['Tim Sheehy', 'MT', 2]]);
        assert.deepStrictEqual(await congress.members({ days: 365, chamber: 'house' }), []);
        const page = await t.get('/congress?chamber=senate');
        assert.strictEqual(page.status, 200);
        assert.match(page.text, /<title>Senators&#39; stock trades/);
        assert.match(page.text, /John Hickenlooper<\/a> <small>Senate, CO · spouse<\/small>/);
        assert.match(page.text, /<a class="cg-chip" href="\/congress\?side=P&amp;chamber=senate" aria-current="false">Purchases<\/a>/);
        assert.match(page.text, /<small class="cg-late">157 days after<\/small>/, 'a trade in June reported in December');
        assert.ok(!/Senate, /.test((await t.get('/congress?chamber=house')).text), 'the House alone');
        const mc = members[0].member;
        const one = await t.get(`/congress/${mc.id}-david-h-mccormick`);
        assert.match(one.text, /Senator for PA\./);
        assert.match(one.text, /<td data-label="Asset">ALVIN TEX INDPT SCH DIST GO · Rate\/Coupon: 5% Matures: 2035-02-15 <small>Municipal security<\/small><\/td>/);
        const blumenthal = await t.ctx.store.db.prepare(`SELECT id, name, state_dst FROM trade_congress_members WHERE chamber = 'senate' AND last_name = 'Blumenthal'`).get();
        assert.deepStrictEqual([blumenthal.name, blumenthal.state_dst], ['Richard Blumenthal', 'CT']);
        assert.match((await t.get(`/congress/${blumenthal.id}-richard-blumenthal`)).text, /a scanned paper report: read it at the Senate(&#39;|')s eFD/);
        assert.strictEqual((await t.get('/api/v1/congress/trades?chamber=senate&symbol=SIRI')).json().data.length, 2);
        assert.strictEqual((await t.get('/api/v1/congress/trades?chamber=house')).json().data.length, 0);
        assert.strictEqual((await t.get('/api/v1/congress/members?chamber=senate&days=365')).json().data[0].member.chamber, 'senate');
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
