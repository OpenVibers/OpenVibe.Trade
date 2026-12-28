'use strict';
const assert = require('node:assert/strict');
const { boot, check, done, makeClock } = require('./helpers/boot');
const { agreedWith } = require('./helpers/rights');
const p = require('./fixtures/release-clock-pages.json');
const ids = ['bls-economic-releases','dol-weekly-claims'];
const clock = makeClock(Date.parse('2026-12-28T08:15:00Z'));
const source = (revision, text=p.jobs_winter, retrieved_at='2026-12-28T08:00:00Z') => ({ id:'fixture-bls-jobs',source_key:ids[0],revision,canonical_url:'https://www.bls.gov/news.release/archives/empsit_12042026.htm',fields:{release_clock:{series:'jobs',text}},provenance:{retrieved_at} });
(async()=>{
    const real=require('openvibe-sdk/data-rights');
    const refused={...real,may:(id,use)=>ids.includes(id)?false:real.may(id,use),why:(id,use)=>ids.includes(id)?`${id}: not reviewed for test`:real.why(id,use)};
    const denied=await boot({clock,rights:refused});
    try { await check('unreviewed SDK rights deny records and show no source data',async()=>{
        const r=await denied.get('/api/v1/releases');assert.equal(r.status,200);assert.deepEqual(r.json().data,[]);assert.equal(r.json().withheld.length,2);
        assert.equal(await denied.ctx.sync.applyItem(source(1)),'skipped_release_rights');
        assert.equal(Number((await denied.ctx.store.db.prepare('SELECT count(*) AS n FROM trade_release_clock_items').get()).n),0);
        const html=await denied.get('/releases');assert.equal(html.status,200);assert.ok(html.text.includes('not available'));
    }); } finally {await denied.close();}
    // Explicit test-only permission seam. The actual SDK remains fail closed until the independently reviewed rights release.
    const rights=agreedWith(...ids); const t=await boot({clock,rights:{...rights,credit:id=>({text:id===ids[0]?'Source: U.S. Bureau of Labor Statistics':'Source: U.S. Department of Labor',href:id===ids[0]?'https://www.bls.gov':'https://www.dol.gov'})}});
    try {
        await check('actual page + API display next releases, date range, UTC seconds and an explicit null',async()=>{
            const r=await t.get('/api/v1/releases?from=2026-12-28&to=2027-01-15&limit=2');assert.equal(r.status,200);const j=r.json();assert.equal(j.data.length,2);assert.deepEqual(j.data.map(x=>[x.series,x.scheduled_at]),[['claims','2026-12-31T13:30:00Z'],['jolts','2027-01-05T15:00:00Z']]);assert.ok(j.data.every(x=>x.published_at===null&&x.first_seen_at===null&&x.value===null&&x.previous===null&&x.revised===null));
            assert.ok(j.next); const before=clock.now();clock.set(Date.parse('2027-01-08T13:31:00Z'));const after=(await t.get('/api/v1/releases?from=2026-12-28&to=2027-01-15&limit=2&cursor='+encodeURIComponent(j.next))).json();clock.set(before);assert.deepEqual(after.data.map(x=>[x.series,x.scheduled_at]),[['claims','2027-01-07T13:30:00Z'],['jobs','2027-01-08T13:30:00Z']]);
            const html=await t.get('/releases?from=2026-12-28&to=2027-01-15&limit=2');assert.equal(html.status,200);assert.match(html.text,/datetime="2026-12-31T13:30:00Z"/);assert.ok(html.text.indexOf('2026-12-31T13:30:00Z')<html.text.indexOf('2027-01-05T15:00:00Z'));assert.match(html.text,/Not known/);assert.match(html.text,/releases-clock\.js/);assert.match(html.text,/Source: U\.S\. Department of Labor/);
            assert.equal((await t.get('/api/v1/releases?from=2026-02-30')).status,400);assert.equal((await t.get('/api/v1/releases?limit=0')).status,400);assert.equal((await t.get('/api/v1/releases?cursor=not-a-cursor')).status,400);assert.equal((await t.get('/api/v1/releases?from=2027-01-01&cursor='+encodeURIComponent(j.next))).status,400);
        });
        await check('complete schedule update wins, partial and stale snapshots do not erase it',async()=>{
            const schedule=(revision,complete,text)=>({id:'fixture-schedule',source_key:ids[0],revision,canonical_url:'https://www.bls.gov/schedule/news_release/empsit.htm',fields:{release_clock:{series:'jobs',text,complete}},provenance:{retrieved_at:'2026-12-28T08:11:00Z'}});
            const next=p.jobs_schedule.replace('Jan. 08, 2027','Jan. 09, 2027');
            assert.equal(await t.ctx.sync.applyItem(schedule(1,true,next)),'release_applied');
            assert.equal(await t.ctx.sync.applyItem(schedule(2,false,p.jobs_schedule)),'skipped_release_invalid');
            assert.equal(await t.ctx.sync.applyItem(schedule(1,true,p.jobs_schedule)),'release_unchanged');
            const j=(await t.get('/api/v1/releases?from=2027-01-08&to=2027-01-10')).json().data.filter(x=>x.series==='jobs');
            assert.deepEqual(j.map(x=>x.scheduled_at),['2027-01-09T13:30:00Z']);
            assert.equal(await t.ctx.sync.applyItem({...schedule(3,true,next),source_key:'unknown-release-fixture'}),'skipped_release_rights');
        });
        await check('recorded public source item is durable, older revision is ignored, removal has no stale value',async()=>{
            let r=(await t.get('/api/v1/releases?from=2026-12-04&to=2026-12-05')).json().data.find(x=>x.series==='jobs');assert.equal(r.value,-6000);assert.equal(r.first_seen_at,null);
            assert.equal(await t.ctx.sync.applyItem(source(1)),'release_applied');
            const changed=p.jobs_winter.replace('(-6,000)','(0)');assert.equal(await t.ctx.sync.applyItem(source(2,changed,'2026-12-28T08:10:00Z')),'release_applied');assert.equal(await t.ctx.sync.applyItem(source(1)),'release_unchanged');
            await t.restart();r=(await t.get('/api/v1/releases?from=2026-12-04&to=2026-12-05')).json().data.find(x=>x.series==='jobs');assert.equal(r.value,0);assert.equal(r.first_seen_at,'2026-12-28T08:00:00Z');assert.equal(r.published_at,null);assert.equal(r.previous,165000);assert.equal(r.revised,144000);
            assert.equal(await t.ctx.sync.applyItem({...source(3),removed:{at:'2026-12-28T08:12:00Z'}}),'release_removed');
            r=(await t.get('/api/v1/releases?from=2026-12-04&to=2026-12-05')).json().data.find(x=>x.series==='jobs');assert.equal(r.value,null);assert.equal(r.first_seen_at,null);
            assert.equal(await t.ctx.sync.applyItem(source(2)),'release_unchanged');
        });
    } finally {await t.close();}
    done();
})().catch(e=>{console.error(e);process.exit(1)});
