'use strict';
// Local only: actual public renderer + release time enhancement, two released themes, no outside requests.
const assert=require('node:assert/strict');const fs=require('node:fs');const os=require('node:os');const path=require('node:path');const http=require('node:http');
const h=require('openvibe-shared/browser-harness');const {BUILTIN_THEMES}=require('openvibe-shared/builtin-themes');
const {renderPage}=require('../server/render/layout');const views=require('../server/render/releases');const {parseSchedule,SERIES}=require('../server/domain/releases');const fixtures=require('./fixtures/release-clock-pages.json');
if(process.env.OV_SKIP_BROWSER==='1'||!h.findChrome()){console.log('releases-clock-chrome: skipped (no Chrome)');process.exit(0);}
const SHARED=path.dirname(require.resolve('openvibe-shared/package.json')), pub=path.resolve(__dirname,'../public');
const rows=parseSchedule({series:'jobs',source_url:SERIES.jobs.schedule,text:fixtures.jobs_schedule}).map(r=>({...r,credit:{text:'Source: U.S. Bureau of Labor Statistics',href:'https://www.bls.gov'}}));
const result={data:rows,withheld:[],recorded_schedule_checked:'2026-12-28',next:'fixture-cursor'};const now=Date.parse('2026-12-28T08:15:00Z');
const server=http.createServer((req,res)=>{
    const u=new URL(req.url,'http://localhost'),p=u.pathname;
    const match=/^\/(shared|css|assets)\/([A-Za-z0-9_./-]+\.(?:css|svg|woff2))$/.exec(p);
    if(match){const root=match[1]==='shared'?SHARED:path.join(pub,match[1]), file=path.resolve(root,match[2]);if(file.startsWith(root+path.sep)&&fs.existsSync(file)&&fs.statSync(file).isFile()){res.writeHead(200,{'content-type':file.endsWith('.css')?'text/css':file.endsWith('.woff2')?'font/woff2':'image/svg+xml'});return res.end(fs.readFileSync(file));}}
    if(p==='/js/releases-clock.js'){res.writeHead(200,{'content-type':'application/javascript'});return res.end(fs.readFileSync(path.join(pub,'js/releases-clock.js')));}
    if(p!=='/releases'){res.writeHead(404);return res.end();}
    const theme=BUILTIN_THEMES.find(t=>t.slug===u.searchParams.get('theme'));
    const vars=Object.entries(theme.variables).map(([k,v])=>k+':'+v).join(';');
    const decision=require('openvibe-publishing/seo').evaluate({state:'published',visibility:'public',canonicalUrl:'https://openvibe.trade/releases',wordCount:0},{policy:{minWords:0}});
    const html=renderPage({title:'US economic releases',path:p,canonical:'https://openvibe.trade/releases',viewer:{kind:'anonymous'},config:{baseUrl:'https://openvibe.trade'},decision,inlineStyles:[views.STYLES],body:views.releasesPage({result,now,query:{}})})
        .replace('<html ','<html data-theme="'+theme.slug+'" data-theme-mode="'+theme.mode+'" ').replace('</head>','<style>:root{color-scheme:'+theme.mode+';'+vars+'}</style></head>');
    res.writeHead(200,{'content-type':'text/html; charset=utf-8','content-security-policy':"default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; script-src 'self'; connect-src 'none'"});res.end(html);
});
(async()=>{
    const tmpDir=fs.mkdtempSync(path.join(os.tmpdir(),'release-clock-'));let browser;
    try{await new Promise(ok=>server.listen(0,'127.0.0.1',ok));let base='http://127.0.0.1:'+server.address().port;
        browser=await h.launch({tmpDir,args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--no-proxy-server','--disable-background-networking']});
        for(const width of [390,1280])for(const theme of ['paper','vibe'])for(const js of [true,false]){
            const context=await browser.newContext(),p=await h.openPage(browser,context,{width,height:844,js});
            await p.send('Network.enable',{});await p.send('Network.setBlockedURLs',{urls:['https://*']});
            await p.send('Emulation.setTimezoneOverride',{timezoneId:'America/Los_Angeles'});
            if(width===390)await p.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
            await p.goto(base+'/releases?theme='+theme,{maxMs:7000});
            const m=await p.evaluate(`(()=>{const cards=[...document.querySelectorAll('.release-card')];const times=[...document.querySelectorAll('.release-card time')];const body=document.documentElement;const rect=e=>{const b=e.getBoundingClientRect();return{left:b.left,right:b.right,height:b.height,width:b.width}};return{theme:body.dataset.theme,width:innerWidth,scroll:body.scrollWidth,cards:cards.map(rect),links:[...document.querySelectorAll('.release-card a,.release-next')].map(rect),dates:times.map(n=>[n.dateTime,n.textContent,n.title]),first:document.querySelector('main h2')?.textContent,unknown:document.querySelector('main').textContent.includes('Not known')}})()`);
            const label=width+' '+theme+' '+(js?'local':'UTC')+': '+JSON.stringify(m);console.log(label);
            assert.equal(m.theme,theme);assert.equal(m.width,width);assert.ok(m.scroll<=width+1,label);assert.equal(m.cards.length,4);assert.equal(m.first,'Upcoming releases');assert.equal(m.unknown,true);assert.ok(m.cards.every(r=>r.left>=0&&r.right<=width),label);assert.ok(m.links.every(r=>r.height>=44&&r.left>=0&&r.right<=width),label);
            assert.ok(m.dates.every(([at,text,title])=>js?title.includes('UTC')&&!text.includes('UTC')&&/5:30:00/.test(text):text.includes('UTC')),label);
            // Touch geometry is measured on the visible source link, not just its box. Never follow the link.
            const hit=await p.evaluate(`(()=>{const a=document.querySelector('.release-card a');a.scrollIntoView({block:'center'});const r=a.getBoundingClientRect(),x=r.left+r.width/2;return [r.top+2,r.bottom-2].every(y=>a.contains(document.elementFromPoint(x,y)));})()`);
            assert.equal(hit,true,label);
            // Begin at the owned main content, then Tab to a real link. No navigation/auth action.
            await p.evaluate(`(()=>{const m=document.querySelector('main');m.setAttribute('tabindex','-1');m.focus();return true;})()`);
            await p.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});await p.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
            assert.equal(await p.evaluate(`document.activeElement.classList.contains('release-next')`),true,label);
            await context.dispose();
        }
    }finally{if(browser)await browser.close();await new Promise(ok=>server.close(ok));fs.rmSync(tmpDir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1});
