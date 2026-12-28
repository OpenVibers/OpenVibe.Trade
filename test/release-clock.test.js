'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const p = require('./fixtures/release-clock-pages.json');
const { parseSchedule, parseReleased, SERIES, bounds, utcEastern } = require('../server/domain/releases');

const page = (series, date, text, retrieved_at = '2026-12-28T08:00:00Z') => ({ series, text, retrieved_at,
    source_url: series === 'claims' ? `https://oui.doleta.gov/press/${date.slice(0,4)}/${date.slice(5,7)}${date.slice(8,10)}${date.slice(2,4)}.pdf` : `https://www.bls.gov/news.release/archives/${SERIES[series].code}_${date.slice(5,7)}${date.slice(8,10)}${date.slice(0,4)}.htm` });

test('recorded BLS calendar rows keep 08:30 Eastern across DST, not fixed EST', () => {
    const rows = parseSchedule({ series: 'jobs', source_url: SERIES.jobs.schedule, text: p.jobs_schedule });
    assert.deepEqual(rows.map(r => r.scheduled_at), ['2026-12-04T13:30:00Z','2027-01-08T13:30:00Z','2027-03-05T13:30:00Z','2027-04-02T12:30:00Z']);
    assert.ok(rows.every(r => r.published_at === null && r.first_seen_at === null && r.value === null && r.previous === null && r.revised === null));
    assert.equal(utcEastern('2027-03-14', '08:30 AM'), '2027-03-14T12:30:00Z');
    assert.equal(utcEastern('2027-11-07', '08:30 AM'), '2027-11-07T13:30:00Z');
    assert.throws(() => utcEastern('2027-02-30', '08:30 AM'));
});
test('recorded DOL schedule honors listed exceptions and Eastern clock', () => {
    const rows = parseSchedule({ series: 'claims', source_url: SERIES.claims.schedule, text: p.claims_schedule, from: '2026-11-01', to: '2027-12-31' });
    const dates = rows.map(r => r.scheduled_at);
    for (const date of ['2026-11-25T13:30:00Z','2026-12-23T13:30:00Z','2027-07-01T12:30:00Z','2027-11-10T13:30:00Z','2027-11-24T13:30:00Z']) assert.ok(dates.includes(date), date);
    for (const date of ['2026-11-26','2026-12-24','2027-11-11','2027-11-25']) assert.ok(!dates.some(x => x.startsWith(date)), date);
    assert.throws(() => parseSchedule({ series: 'claims', source_url: SERIES.claims.schedule, text: p.claims_schedule, from: '2026-11-01', to: '2028-12-31' }), /coverage/);
});
test('recorded published release pages preserve both clocks, signed values, exact prior revision and null uncertainty', () => {
    const winter = parseReleased(page('jobs','2026-12-04',p.jobs_winter));
    const summer = parseReleased(page('jobs','2026-07-02',p.jobs_summer));
    assert.deepEqual([winter.scheduled_at,winter.published_at,winter.first_seen_at,winter.value,winter.previous,winter.revised,winter.unit], ['2026-12-04T13:30:00Z',null,'2026-12-28T08:00:00Z',-6000,165000,144000,'jobs']);
    assert.deepEqual([summer.scheduled_at,summer.value,summer.previous,summer.revised], ['2026-07-02T12:30:00Z',57000,null,null]);
    const cpi = parseReleased(page('cpi','2026-12-10',p.cpi_winter));
    const cpi2 = parseReleased(page('cpi','2026-07-14',p.cpi_summer));
    assert.deepEqual([cpi.value,cpi.previous,cpi.revised,cpi.unit], [-0.1,0.4,null,'percent m/m SA']);
    assert.deepEqual([cpi2.scheduled_at,cpi2.value,cpi2.previous], ['2026-07-14T12:30:00Z',-0.4,0.5]);
    const jolts = parseReleased(page('jolts','2026-12-01',p.jolts_winter));
    assert.deepEqual([jolts.scheduled_at,jolts.value,jolts.previous,jolts.revised,jolts.unit], ['2026-12-01T15:00:00Z',7739,null,7525,'thousand openings']);
    const claims = parseReleased(page('claims','2026-12-23',p.claims_winter));
    const claims2 = parseReleased(page('claims','2026-09-03',p.claims_summer));
    assert.deepEqual([claims.reference_period,claims.scheduled_at,claims.value,claims.previous,claims.revised], ['2026-12-19','2026-12-23T13:30:00Z',181000,181000,null]);
    assert.deepEqual([claims2.scheduled_at,claims2.value,claims2.previous,claims2.revised], ['2026-09-03T12:30:00Z',206000,203000,204000]);
    assert.throws(() => parseReleased(page('jobs','2026-12-04',p.jobs_winter,'2026-12-04T13:29:59Z')), /before/);
    assert.throws(() => parseReleased({...page('jobs','2026-12-04',p.jobs_winter),source_url:'https://example.invalid/'}), /source/);
    assert.throws(() => parseReleased(page('jobs','2026-12-05',p.jobs_winter)), /date/);
    assert.throws(() => parseReleased(page('jobs','2026-12-04','unknown layout')), /header/);
    assert.equal(parseReleased(page('jobs','2026-12-04',p.jobs_winter.replace('(-6,000)','(0)'))).value,0);
});
test('UTC inclusive-from exclusive-to and bounded limit reject ambiguous inputs', () => {
    assert.deepEqual(bounds({ from:'2027-01-01', to:'2027-02-01T00:00:00Z', limit:'2'}), { from: '2027-01-01T00:00:00Z', to:'2027-02-01T00:00:00Z', limit:2 });
    for(const q of [{from:'2027-02-30'}, {to:'2027-01-01T08:30:00'}, {from:'2027-01-02',to:'2027-01-01'}, {limit:'0'}, {limit:'5000'}, {limit:['1','2']}]) assert.throws(()=>bounds(q));
});
