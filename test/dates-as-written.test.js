'use strict';
/**
 * A date a page prints is a <time> when it is a real day, and is written as it stands when it is not: a STOCK Act row
 * whose filer typed the wrong year ("03/15/0202", stored as 0202-03-15) shows what was filed, not "–", and carries no
 * <time> that would tell a program it is a real date. "–" is only for a date that is not there.
 *   node test/dates-as-written.test.js
 */
const assert = require('assert');
const { check, done } = require('./helpers/boot');
const { day, withDate } = require('../server/render/dates');
const congress = require('../server/render/congress');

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
