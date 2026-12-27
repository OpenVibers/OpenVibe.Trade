'use strict';
// Actual Trade SSR and shipped Shared/Trade styles, synthetic source figures only.
// CHROME_BIN=... TRADE_PHONE_SHOTS_DIR=/tmp/shots node test/company-phone-chrome.test.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const h = require('openvibe-shared/browser-harness');
const shared = require('openvibe-shared/files');
const { BUILTIN_THEMES } = require('openvibe-shared/builtin-themes');
const views = require('../server/render/views');
const { renderPage } = require('../server/render/layout');

if (process.env.OV_SKIP_BROWSER === '1' || !h.findChrome()) { console.log('company-phone-chrome: skipped (no Chrome)'); process.exit(0); }

const T = '2026-12-25T12:00:00.000Z';
const names = {
    long: 'Synthetic International Foods Distribution and Extraordinary Long CompanyNameWithoutSpaces Incorporated',
    missing: 'Synthetic Foods, missing figures',
    loss: 'Synthetic Foods, a loss',
    nobrief: 'Synthetic Foods, no brief yet',
};
const symbols = { long: 'SYYX', missing: 'MISS', loss: 'LOSS', nobrief: 'WAIT' };
const metrics = ['revenue.q','revenue.fy','net_income.q','net_income.fy','eps_diluted.q','eps_diluted.fy','operating_cash_flow.q','operating_cash_flow.fy','assets','liabilities','equity','shares_outstanding'];
function fixture(kind) {
    const instrument = { id: 'fixture-'+kind, symbol: symbols[kind], name: names[kind], kind: 'equity', exchange: 'NYSE', cik: '0000001234', currency: 'USD', status: 'active' };
    const observations = kind === 'missing' ? [] : metrics.map((metric,i) => ({
        id: 'obs-'+i, metric, period: i%2 ? 'FY 2025' : 'Q3 2026', value: metric.startsWith('eps') ? (kind==='loss'?'-12.3400':'12.3400') : (kind==='loss' && i>=2 && i<=3?'-987654321012':'39544000000'),
        unit: metric.startsWith('eps') ? 'USD/shares' : metric==='shares_outstanding' ? 'shares' : 'USD',
        currency: 'USD', observed_at: T, retrieved_at: T, max_age_sec: 604800,
        source: { key: 'sec-fixture', ref: 'fixture:source:long-reference-that-must-wrap-'+i, url: 'https://source.fixture.invalid/long/company/financial/statement/reference-'+i },
        freshness: { stale: false },
    }));
    const sources = [
        { key: 'sec-fixture', name: 'SEC EDGAR: company financial facts (synthetic)', status:'fresh', last_success_at:T, stale_after_sec:86400, upstream_status:'current' },
        { key: 'filings-fixture', name: 'Source of filings (synthetic)', status:'unknown', last_success_at:null, stale_after_sec: null, upstream_status:null },
    ];
    const documents = [{ id:'doc-1', kind:'filing', form_type:'10-K', title:'Synthetic annual report, full title', url:'https://source.fixture.invalid/report', published_at:T, retrieved_at:T, source:{ key:'filings-fixture' } }];
    const brief = kind==='nobrief' ? null : { summary:'Synthetic company facts and filings, shown as their source stated them.',
        points:[{text:kind==='missing'?'The filing is available; no figures have been recorded.':'Revenue has a cited observation.', cites:kind==='missing'?[{kind:'document',id:'doc-1'}]:[{kind:'observation',id:'obs-0'},{kind:'document',id:'doc-1'}]}],
        gaps:['An unsupported figure is not invented.'], disclaimer:'Information only.', created_at:T, as_of:T, model:'fixture-model' };
    const price = kind==='missing' ? { quote:null,symbol:instrument.symbol, kind:'equity' } : {
        symbol:instrument.symbol, kind:'equity', range:'7d', keepMs:Infinity,
        quote:{ price:95.12, change_24h_pct:-2.5, change_7d_pct:1.7, as_of:T, source:'massive', market_cap:39544000000, volume_24h:12345, high_24h:99.22, low_24h:94.11, extra:{day:true,open:98.22,shares_volume:1234567}},
        points:[{at:1,price:99.4},{at:2,price:95.12},{at:3,price:96.05}],
    };
    const urls={ path:{ instrumentJson:i=>'/i/'+i.symbol+'.json', instrument:i=>'/i/'+i.symbol, documentsFeed:(i,type)=>'/i/'+i.symbol+'/docs.'+type } };
    return { instrument, observations, documents, sources, aliases:[], context:null, urls, pager:{page:1,pages:1,total:1}, brief, briefs:{canAsk:true}, hasDocuments:true, price,
        viewer:{kind:'anonymous'},loginHref:'/auth/login',watchlists:[],pending:[] };
}
const sharedStyles = ['kit.css','kit-data.css'];
const inlineStyles = [views.observationStyles, require('../server/render/people').STYLES, require('../server/render/markets').STYLES, require('../server/render/funds').STYLES, require('../server/render/congress').STYLES, views.companyPhoneStyles];
const themes = BUILTIN_THEMES.filter(t=>['paper','vibe'].includes(t.id));
assert.equal(themes.length,2);
const cases = Object.keys(names);
const app=express();
app.use(express.static(path.join(__dirname,'../public')));
app.get('/shared/:file',(req,res)=>shared.isBrowserFile(req.params.file)?res.sendFile(shared.path(req.params.file)):res.sendStatus(404));
app.get('/i/:symbol/brief',(req,res)=>{
    const kind=cases.find(k=>symbols[k]===req.params.symbol);
    if(!kind) return res.sendStatus(404);
    const d=fixture(kind); res.type('html').send(String(views.briefSection(d.instrument,d,{hasDocuments:true})));
});
app.get('/i/:symbol',(req,res)=>{
    const kind=cases.find(k=>symbols[k]===req.params.symbol), theme=themes.find(t=>t.id===req.query.theme);
    if(!kind||!theme)return res.sendStatus(404);
    const d=fixture(kind), page=String(renderPage({ title:d.instrument.name, body:views.instrumentPage(d), bodyClass:'tr-company', path:'/i/'+d.instrument.symbol,
        viewer:d.viewer, config:{baseUrl:'http://127.0.0.1:'+server.address().port}, decision:{indexable:false,index:false}, canonical:'http://127.0.0.1:'+server.address().port+'/i/'+d.instrument.symbol,
        styles:sharedStyles, inlineStyles, viewOpen:views.viewRef(d.instrument) }));
    // Apply the exact shipped theme's variables in the fixture, without the
    // Network/theme bootstrap or any external frame/session request.
    const vars=Object.entries(theme.variables).map(([k,v])=>k+':'+v+' !important').join(';');
    res.type('html').send(page.replace('</head>','<style id="fixture-theme">:root{'+vars+';color-scheme:'+theme.mode+'}</style></head>').replace('<html ','<html data-theme-mode="'+theme.mode+'" data-theme="'+theme.id+'" '));
});
const server=app.listen(0,'127.0.0.1');
const PROBE=`(() => {
  const main=document.querySelector('#main'), de=document.documentElement, rect=e=>e.getBoundingClientRect();
  const visible=e=>{const r=rect(e),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden'&&(!e.closest('details:not([open])')||e.matches('summary,summary *'))};
  const targets=[...main.querySelectorAll('a[href],button:not([disabled]),summary,input:not([type=hidden]):not([disabled]),select:not([disabled]),textarea:not([disabled])')].filter(visible);
  const name=e=>e.tagName+' '+(e.textContent||e.getAttribute('aria-label')||e.getAttribute('name')||'').trim().slice(0,65);
  const boxes=targets.map(e=>({name:name(e),...Object.fromEntries(['left','right','top','bottom','width','height'].map(k=>[k,rect(e)[k]]))}));
  const overlaps=[];for(let i=0;i<boxes.length;i++)for(let j=i+1;j<boxes.length;j++){
    const a=boxes[i],b=boxes[j];if(Math.min(a.right,b.right)-Math.max(a.left,b.left)>1&&Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1)overlaps.push([a.name,b.name]);
  }
  const units=[...main.querySelectorAll('.obs-value small')].filter(visible).map(e=>({text:e.textContent,font:parseFloat(getComputedStyle(e).fontSize)}));
  const figures=[...main.querySelectorAll('.obs-value data')].filter(visible).map(e=>{const r=document.createRange();r.selectNodeContents(e);return {text:e.textContent,value:e.getAttribute('value'),lines:r.getClientRects().length,width:rect(e).width,left:rect(e).left,right:rect(e).right}});
  const sourceIcons=[...main.querySelectorAll('.obs-line a svg')].filter(visible).map(e=>({width:rect(e).width,height:rect(e).height,font:parseFloat(getComputedStyle(e.closest('a')).fontSize)}));
  const card=main.querySelector('#sources'), table=card?.querySelector('table');
  const inset=card&&table?{left:rect(table).left-rect(card).left,right:rect(card).right-rect(table).right,top:rect(table).top-rect(card).top}:null;
  const tiny=[];const walk=document.createTreeWalker(main,NodeFilter.SHOW_TEXT);let n;
  while(n=walk.nextNode())if(n.textContent.trim()&&visible(n.parentElement)&&!n.parentElement.closest('svg,.cite,script,style,.sr-only')&&!n.parentElement.matches('th[scope=col]')){
    const font=parseFloat(getComputedStyle(n.parentElement).fontSize);if(font<11.99)tiny.push({text:n.textContent.trim().slice(0,50),font});
  }
  const missing=main.querySelector('#no-observations')?.textContent||'',noPrice=main.querySelector('[data-price=none]')?.textContent||'',brief=main.querySelector('#ai-brief')?.textContent||'';
  return {width:de.clientWidth,documentWidth:de.scrollWidth,bodyWidth:document.body.scrollWidth,mainWidth:rect(main).width,
    title:main.querySelector('h1').textContent,units,figures,sourceIcons,boxes,overlaps,inset,tiny,missing,noPrice,brief,
    bodyClass:document.body.className,theme:getComputedStyle(de).getPropertyValue('--bg-primary').trim(),
    chartLinks:[...main.querySelectorAll('.mk-price .tr-chips a')].map(a=>a.textContent.trim()),text:main.innerText};
})()`;
const failures=[];
function check(x,msg){if(!x)failures.push(msg);}
async function shot(page,kind,width,theme) {
    const dir=process.env.TRADE_PHONE_SHOTS_DIR;if(!dir||width===1280)return;
    fs.mkdirSync(dir,{recursive:true});
    const selectors={long:'h1',missing:'.mk-price',loss:'#obs-2',nobrief:'#ai-brief'};
    await page.evaluate(`document.querySelector(${JSON.stringify(selectors[kind])})?.scrollIntoView({block:'start'});true`);
    await page.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
    const {data}=await page.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
    fs.writeFileSync(path.join(dir,`${width}-${theme}-${kind}.png`),Buffer.from(data,'base64'));
    if(kind==='loss'){
        await page.evaluate("document.querySelector('#src-h').scrollIntoView({block:'start'});true");
        await page.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
        const {data}=await page.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
        fs.writeFileSync(path.join(dir,`${width}-${theme}-sources.png`),Buffer.from(data,'base64'));
    }
}
(async()=>{
    await new Promise((ok,reject)=>server.once('listening',ok).once('error',reject));
    const tmpDir=fs.mkdtempSync(path.join(os.tmpdir(),'trade-company-phone-'));
    const chrome=await h.launch({tmpDir,args:['--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--disable-gpu','--disable-dev-shm-usage','--renderer-process-limit=2']});
    let count=0;
    try{
        const ctx=await chrome.newContext(), page=await h.openPage(chrome,ctx,{width:390,height:844,block:['*/shared/*.js*','*/js/*.js*','https://*']});
        for(const [width,height] of [[390,844],[360,640],[1280,800]]){
            await page.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<700});
            await page.send('Emulation.setTouchEmulationEnabled',{enabled:width<700,maxTouchPoints:width<700?5:1});
            for(const theme of themes)for(const kind of cases){
                const url='http://127.0.0.1:'+server.address().port+'/i/'+symbols[kind]+'?theme='+theme.id;
                await page.goto(url,{maxMs:5000,quietMs:100});
                await h.eventually(async()=>assert.ok(await page.evaluate("document.querySelector('#main h1')&&!document.querySelector('.ai-brief.is-coming')")));
                // The long source links and extra controls are reachable when folds are opened.
                await page.evaluate("document.querySelectorAll('#main details').forEach(d=>d.open=true);true");
                const v=await page.evaluate(PROBE), label=`${width} ${theme.id} ${kind}`;
                check(v.title.includes(names[kind]),label+' full name');
                check(v.theme===theme.variables['--bg-primary'],label+' expected shipped theme '+v.theme);
                check(v.documentWidth<=v.width+1&&v.bodyWidth<=v.width+1,label+' no sideways page scroll '+v.documentWidth+'/'+v.width);
                if(kind==='missing'){
                    check(v.missing.includes('No sourced figures')&&v.noPrice.includes('Trade has no price of its own'),label+' truthful missing words');
                    check(v.figures.length===0,label+' no made-up numbers');
                }else{
                    check(v.figures.length===12,label+' all 12 figures remain');
                    check(v.figures.every(f=>f.text===views.grouped(f.value)&&f.lines===1&&f.left>=0&&f.right<=v.width+1),label+' exact unwrapped, unclipped figures '+JSON.stringify(v.figures));
                    if(kind==='loss')check(v.figures.filter(f=>f.value.startsWith('-')).length>=2,label+' loss signs preserved');
                    check(v.chartLinks.join(',')==='1d,30d,1y',label+' actual chart controls');
                }
                if(kind==='nobrief')check(v.brief.includes('Write an AI brief')&&v.brief.includes('OpenVibe.AI can write'),label+' plain no brief words');
                else check(v.brief.includes('Check for a newer brief'),label+' loaded actual brief button');
                if(width<700){
                    check(v.units.every(u=>u.font>=12),label+' units ≥12px '+JSON.stringify(v.units.filter(u=>u.font<12)));
                    check(v.tiny.length===0,label+' visible text ≥12px '+JSON.stringify(v.tiny.slice(0,6)));
                    check(v.boxes.every(b=>b.width>=43.99&&b.height>=43.99),label+' 44px actual targets '+JSON.stringify(v.boxes.filter(b=>b.width<43.99||b.height<43.99).map(b=>[b.name,b.width,b.height])));
                    check(v.overlaps.length===0,label+' non-overlapping targets '+JSON.stringify(v.overlaps.slice(0,12)));
                    check(v.sourceIcons.every(x=>x.width+0.1>=x.font&&x.height+0.1>=x.font),label+' source icons fit text '+JSON.stringify(v.sourceIcons.filter(x=>x.width+0.1<x.font||x.height+0.1<x.font)));
                    check(v.inset&&v.inset.left>=8&&v.inset.right>=8,label+' source card inset '+JSON.stringify(v.inset));
                }else{
                    check(kind==='missing'||v.units.every(u=>Math.abs(u.font-11.52)<.1),label+' desktop unit size unchanged');
                    check(v.inset&&v.inset.left<3&&v.inset.right<3,label+' desktop table layout unchanged '+JSON.stringify(v.inset));
                }
                await shot(page,kind,width,theme.id);
                count++; console.log(label, 'units',v.units.length?Math.min(...v.units.map(x=>x.font)):'none','targets',v.boxes.length,'under44',v.boxes.filter(b=>b.width<43.99||b.height<43.99).length,'overlap',v.overlaps.length,'page',v.documentWidth+'/'+v.width,'inset',v.inset?.left);
            }
        }
        assert.equal(count,24);
        assert.equal(failures.length,0,failures.join('\n'));
        console.log('company-phone-chrome: 24 mounted cases, mobile geometry and desktop controls');
    }finally{await chrome.close();server.close();fs.rmSync(tmpDir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exit(1)});
