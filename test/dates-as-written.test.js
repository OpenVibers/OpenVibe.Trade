'use strict';
/**
 * A date a page prints is a <time> when it is a real day, and is written as it stands when it is not: a STOCK Act row
 * whose filer typed the wrong year ("03/15/0202", stored as 0202-03-15) shows what was filed, not "–", and carries no
 * <time> that would tell a program it is a real date. "–" is only for a date that is not there.
 *   node test/dates-as-written.test.js
 */
const assert = require('assert');
const { check, done } = require('./helpers/boot');
const { day, stamp, withDate } = require('../server/render/dates');
const congress = require('../server/render/congress');
const people = require('../server/render/people');
const { ymd } = require('../server/clients/house');

const s = (v) => String(v);

(async () => {
    await check('a real day is a <time>; a moment gives its day', async () => {
        assert.strictEqual(s(day('2026-12-16')), '<time datetime="2026-12-16">2026-12-16</time>');
        assert.strictEqual(s(day('2026-12-16T10:00:00Z')), '<time datetime="2026-12-16">2026-12-16</time>');
        assert.strictEqual(s(day(new Date('2026-12-16T10:00:00Z'))), '<time datetime="2026-12-16">2026-12-16</time>');
    });

    await check('a day with a year a filer mistyped is written as it stands, with no <time>', async () => {
        assert.strictEqual(s(day('0202-03-15')), '0202-03-15');
        assert.strictEqual(s(day('not given')), 'not given');
        assert.strictEqual(s(day('<b>x</b>')), '&lt;b&gt;x&lt;/b&gt;', 'what is written is escaped');
        assert.strictEqual(s(withDate('quarter to 0202-03-31')), 'quarter to 0202-03-31');
    });

    await check('a day the calendar does not have is written as it stands, with no <time> (12-29 review)', async () => {
        for (const v of ['2026-13-45', '2026-02-30', '2026-00-10', '2027-02-29']) {
            assert.strictEqual(s(day(v)), v, v);
            assert.strictEqual(s(withDate(`to ${v}`)), `to ${v}`, v);
        }
        assert.strictEqual(s(day('2028-02-29')), '<time datetime="2028-02-29">2028-02-29</time>', 'a leap day is a day');
        // The House Clerk's "MM/DD/YYYY" is read as it was typed (clients/house.js ymd): a month 13 stays text on the page.
        assert.strictEqual(ymd('13/45/2026'), '2026-13-45');
        const out = s(congress.companySection([{
            member: { id: 7, slug: 'jane-doe', name: 'Jane Doe', chamber: 'house', state_dst: 'CA12' },
            kind: 'P', kind_label: 'Purchase', amount_low: 1001, amount_high: 15000, traded_on: ymd('13/45/2026'), owner: null,
        }]));
        // Main's rule since #675 (domain/congress-date.js): a trade day that is not a calendar date says so, as filed.
        assert.ok(out.includes('· <span class="cg-date-note">trade date filed as 2026-13-45, not a calendar date</span>') && !out.includes('datetime="2026-13'), out);
    });

    await check('a Congress trade: its days are <time>s, and a trade day #675 marks as impossible keeps its note and no <time>', async () => {
        const home = require('../server/render/home');
        const member = { id: 7, slug: 'jane-doe', name: 'Jane Doe', chamber: 'house', state_dst: 'CA12' };
        const t = (traded_on, filed, id) => ({ member, kind: 'S', kind_label: 'Sale', owner: null, owner_label: 'Self', asset: 'Example', symbol: 'AA',
            amount_low: 1001, amount_high: 15000, traded_on, filed, report_url: `https://fixture.invalid/report-${id}`,
            ...require('../server/domain/congress-date').dateFields({ traded_on, filed }, '2026-12-29') });
        const ok = t('2026-12-01', '2026-12-22', 1), after = t('2028-02-23', '2026-12-22', 2);
        const pane = s(home.homePanes({ stats: {}, v2: { congress: [ok, after] }, briefs: [], rates: [], reports: [], forms: [], recent: [],
            movers: { instruments: [], latest: new Map(), latestDocs: new Map() } }, null).find((p) => p.id === 'congress').html);
        assert.ok(pane.includes('· traded <time datetime="2026-12-01">2026-12-01</time>, reported <time datetime="2026-12-22">2026-12-22</time>'), pane);
        assert.ok(pane.includes('<a class="cg-date-note" href="https://fixture.invalid/report-2" rel="noopener nofollow">trade date filed as 2028-02-23, after the report</a>, reported <time datetime="2026-12-22">'), pane);
        const table = s(congress.memberPage({ d: { member, trades: [ok, after], by_ticker: [], filings: [] } }));
        assert.ok(table.includes('<td data-label="Traded"><time datetime="2026-12-01">2026-12-01</time></td>'), table);
        assert.ok(table.includes('<td data-label="Traded"><span class="cg-date-note">trade date filed as 2028-02-23, after the report</span></td>'), table);
        assert.ok(table.includes('<a href="https://fixture.invalid/report-1" rel="noopener nofollow"><time datetime="2026-12-22">2026-12-22</time></a>'), table);
        const company = s(congress.companySection([ok, after]));
        assert.ok(company.includes('on <time datetime="2026-12-01">2026-12-01</time>'), company);
        assert.ok(company.includes('· <a class="cg-date-note" href="https://fixture.invalid/report-2"'), company);
        for (const out of [pane, table, company]) assert.ok(!out.includes('datetime="2028-02-23"'), 'an impossible trade day is no <time>');
    });

    await check('an insider row or signal with a day that is not real carries no <time> for it', async () => {
        const issuer = (rows, signals = []) => s(people.issuerSection({ insiders: [], rows, signals, last_90_days: { sold_usd: 0, bought_usd: 0, sellers: 0, buyers: 0 }, price: null }));
        const row = issuer([{ date: '0202-03-15', code: 'S', what: 'Sale', symbol: 'ACME', shares: 1, price: 1, value_usd: 1, after: 0, accession: 'a' }]);
        assert.ok(row.includes('<td data-label="Date">0202-03-15'), row);
        assert.ok(!row.includes('datetime="0202'), 'no <time> for 0202-03-15');
        assert.ok(issuer([{ date: null, code: 'S', accession: 'a' }]).includes('<td data-label="Date">–'), 'no day: "–", not an empty <time>');
        const sig = issuer([{ date: '2026-12-01', code: 'S', accession: 'b' }], [{ kind: 'first_sale', on: '2026-02-30', person: { cik: '1', slug: 'x', name: 'X' }, symbol: 'ACME', data: { previous_sale: '2026-13-01' } }]);
        assert.ok(!/datetime="2026-(02-30|13-01)"/.test(sig), sig);
        assert.ok(sig.includes('2026-02-30') && sig.includes('since 2026-13-01'), sig);
    });

    await check('a moment is said in the UTC it is, and a moment with no real day is "–"', async () => {
        assert.strictEqual(s(stamp('2026-12-16T10:00:00Z')), '<time datetime="2026-12-16T10:00:00.000Z">2026-12-16 10:00 UTC</time>');
        assert.strictEqual(s(stamp('2026-12-16T10:00:00+02:00')), '<time datetime="2026-12-16T08:00:00.000Z">2026-12-16 08:00 UTC</time>', 'not 10:00 UTC');
        assert.strictEqual(s(stamp(new Date('2026-12-16T10:00:00Z'))), '<time datetime="2026-12-16T10:00:00.000Z">2026-12-16 10:00 UTC</time>');
        for (const v of ['2026-02-30T10:00:00Z', '2026-13-45T00:00:00Z', 'garbage', '', null, new Date(NaN)]) assert.strictEqual(s(stamp(v)), '–', String(v));
    });

    await check('"–" only when there is no date at all', async () => {
        for (const v of [null, undefined, '', '  ', new Date(NaN)]) assert.strictEqual(s(day(v)), '–', String(v));
        assert.strictEqual(s(day(null, 'not known')), 'not known');
    });

    await check("a Congress row with a mistyped year shows the year that was filed", async () => {
        const out = s(congress.companySection([{
            member: { id: 7, slug: 'jane-doe', name: 'Jane Doe', chamber: 'house', state_dst: 'CA12' },
            kind: 'P', kind_label: 'Purchase', amount_low: 1001, amount_high: 15000, traded_on: '0202-03-15', owner: null,
        }]));
        assert.ok(out.includes('on 0202-03-15'), out);
        assert.ok(!out.includes('datetime="0202'), 'no <time> for a day that is not real');
    });

    done();
})().catch((e) => { console.error(e); process.exit(1); });
