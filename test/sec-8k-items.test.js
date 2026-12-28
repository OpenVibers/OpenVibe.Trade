'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { boot, check, done } = require('./helpers/boot');

const recorded = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/sec/submissions-8k-apple.json'), 'utf8'));
const realAcc = recorded.filings.recent.accessionNumber[0];
const second = '0000320193-26-000101';
const third = '0000320193-26-000102';
const old = '0000320193-26-000103';
const gone = '0000320193-26-000104';
const otherForm = '0000320193-26-000105';
const stamp = '2026-11-10T00:00:00.000Z';
const earlier = '2026-11-09T23:59:59.000Z';
const filed = '2026-11-09T21:30:40.000Z';
const url = (a) => 'https://www.sec.gov/Archives/edgar/data/320193/' + a.replace(/-/g, '') + '/' + a + '-index.htm';
const header = '<SEC-HEADER>\nACCESSION NUMBER: '+second+'\nCONFORMED SUBMISSION TYPE: 8-K\nITEM INFORMATION: Results of Operations and Financial Condition\nITEM INFORMATION: Financial Statements and Exhibits\n</SEC-HEADER>\n<DOCUMENT>Item 1.03 should not be parsed from the body.</DOCUMENT>';

(async () => {
    const asked = [];
    let fail = false;
    const edgar = {
        async filings(cik) {
            asked.push(['filings', cik]);
            if (fail) throw new Error('fixture unavailable');
            const { parseItemCodes } = require('../server/domain/sec-items');
            const r = recorded.filings.recent;
            return { name: recorded.name, recent: [{ accession: realAcc, form: '8-K', items: parseItemCodes(r.items[0]) }] };
        },
        async filingHeader(cik, a) { asked.push(['header', cik, a]); return a === second ? header : ''; },
    };
    const t = await boot({ edgar });
    try {
        await t.instrument({ symbol: 'AAPL', name: 'Apple Inc.', cik: '320193' });
        const put = (accession, ret, published, fields = {}, form = '8-K') => t.sources.putItem({
            canonical_url: url(accession), title: 'Apple Inc.', summary: form, published_at: published, retrieved_at: ret, fields,
        });
        put(realAcc, stamp, filed);
        put(second, stamp, '2026-11-02T00:00:00Z');
        put(third, stamp, '2026-11-01T00:00:00Z', { items: '1.03,3.01,4.01,5.02,2.02' });
        put(old, earlier, '2026-11-10T12:00:00Z', { items: '2.02' });
        const hidden = put(gone, stamp, filed, { items: '2.02' });
        put(otherForm, stamp, filed, { items: '2.02' }, '10-Q');
        assert.strictEqual((await t.ctx.sync.run()).ok, true);
        await t.ctx.documents.remove(hidden.id, { at: t.clock.now(), reason: 'test source removal' });
        await check('public 8-K documents page is ordered by first seen, not filing date; tied keys make a complete cursor', async () => {
            const first = await t.get('/api/v1/documents?form=8-K&limit=1');
            assert.strictEqual(first.status, 200, first.text);
            let next = first.json(), seen = [...next.documents];
            while (next.next) {
                const r = await t.get('/api/v1/documents?form=8-K&limit=1&cursor=' + encodeURIComponent(next.next));
                assert.strictEqual(r.status, 200, r.text);
                next = r.json(); seen.push(...next.documents);
                assert.ok(seen.length <= 4, 'no cursor loop or duplicate');
            }
            assert.deepStrictEqual([...new Set(seen.map(d => d.accession))].sort(), [realAcc, second, third, old].sort());
            assert.strictEqual(seen.length, 4);
            assert.strictEqual(seen.at(-1).accession, old, 'later publication does not outrank later discovery');
            assert.ok(seen.slice(0, 3).every(d => d.first_seen_at === stamp));
            assert.ok(seen.every(d => d.symbol === 'AAPL' && d.cik === '0000320193' && d.url === url(d.accession)));
            assert.strictEqual((await t.get('/api/v1/documents?form=8-K&cursor=broken')).status, 422);
            assert.strictEqual(asked.length, 0, 'the public read never fetches SEC');
        });
        await check('recorded submissions column and header names give deterministic item codes, not the contents of a document', async () => {
            const { parseItemCodes, parseHeaderItems, itemDtos } = require('../server/domain/sec-items');
            assert.deepStrictEqual(parseItemCodes(recorded.filings.recent.items[0]), ['8.01', '9.01']);
            assert.deepStrictEqual(parseItemCodes('2.02, 1.03,2.02'), ['1.03', '2.02']);
            assert.strictEqual(parseItemCodes('garbage 2.02'), null);
            assert.strictEqual(parseItemCodes(''), null);
            assert.deepStrictEqual(parseHeaderItems(header), ['2.02', '9.01']);
            const recordedHeader = fs.readFileSync(path.join(__dirname, 'fixtures/sec/8k-apple-header.txt'), 'utf8');
            assert.deepStrictEqual(parseHeaderItems(recordedHeader, realAcc), ['8.01','9.01']);
            assert.strictEqual(parseHeaderItems(recordedHeader, second), null);
            // The real existing client parses the recorded columns and bounded header, over only local dummy Response objects.
            const { createEdgar } = require('../server/clients/edgar');
            const calls = [];
            const client = createEdgar({ config: { sec: { userAgent: 'Fixture contact' }, insiders: { minIntervalMs: 250 } },
                fetchImpl: async (address, options) => { calls.push([address, options.headers['User-Agent']]);
                    return address.includes('/submissions/') ? new Response(JSON.stringify(recorded)) :
                        new Response(recordedHeader + '<DOCUMENT>ignored body</DOCUMENT>'); } });
            assert.deepStrictEqual((await client.filings('320193')).recent[0].items, ['8.01','9.01']);
            assert.deepStrictEqual(parseHeaderItems(await client.filingHeader('0000320193', realAcc), realAcc), ['8.01','9.01']);
            assert.deepStrictEqual(calls, [
                ['https://data.sec.gov/submissions/CIK0000320193.json','Fixture contact'],
                ['https://www.sec.gov/Archives/edgar/data/320193/000114036126042798/0001140361-26-042798.txt','Fixture contact'],
            ]);
            assert.strictEqual(parseHeaderItems('<DOCUMENT>ITEM INFORMATION: Bankruptcy or Receivership</DOCUMENT>'), null);
            assert.strictEqual(itemDtos(null), null);
            assert.deepStrictEqual(itemDtos(['1.03','2.02','3.01','4.01','5.02']).map(i => i.number), ['1.03','2.02','3.01','4.01','5.02']);
            assert.ok(itemDtos(['1.03','2.02','3.01','4.01','5.02']).every(i => i.name));
        });
        await check('bounded enrichment uses submissions before header; filtering and unknown data are honest', async () => {
            const unknown = (await t.get('/api/v1/documents?form=8-K')).json().documents.find(d => d.accession === realAcc);
            assert.strictEqual(unknown.items, null);
            fail = true;
            await t.ctx.documents.enrich8k({ limit: 10 });
            assert.strictEqual((await t.get('/api/v1/documents?form=8-K')).json().documents.find(d => d.accession === realAcc).items, null);
            assert.strictEqual((await t.get('/api/v1/documents?form=8-K&item=2.02')).json().documents.length, 2);
            t.clock.advance(60 * 60_000 + 1);
            fail = false; asked.length = 0;
            assert.strictEqual((await t.ctx.worker.syncTick()).ok, true);
            const all = (await t.get('/api/v1/documents?form=8-K')).json().documents;
            assert.deepStrictEqual(all.find(d => d.accession === realAcc).items, ['8.01','9.01']);
            assert.deepStrictEqual(all.find(d => d.accession === second).items, ['2.02','9.01']);
            assert.deepStrictEqual(all.find(d => d.accession === third).item_names, ['Bankruptcy or receivership','Results','Delisting notice','Auditor change','Officer or director leaves or joins']);
            assert.ok(all.every(d => typeof d.title === 'string'));
            const company = await t.get('/i/AAPL');
            assert.strictEqual(company.status, 200);
            for (const label of ['Bankruptcy or receivership','Results','Delisting notice','Auditor change','Officer or director leaves or joins']) assert.ok(company.text.includes(label), label);
            assert.match(company.text, /class="doc-item-notes"/);
            assert.deepStrictEqual(asked, [['filings','0000320193'], ['header','0000320193',second]]);
            const filtered = (await t.get('/api/v1/documents?form=8-K&item=2.02&limit=200')).json().documents;
            assert.deepStrictEqual(filtered.map(d => d.accession).sort(), [second,third,old].sort());
            const first = (await t.get('/api/v1/documents?form=8-K&item=2.02&limit=1')).json();
            const remaining = (await t.get('/api/v1/documents?form=8-K&item=2.02&limit=200&cursor='+encodeURIComponent(first.next))).json();
            assert.deepStrictEqual([...first.documents,...remaining.documents].map(d=>d.accession).sort(), [second,third,old].sort());
            assert.strictEqual((await t.get('/api/v1/documents?form=8-K&item=2.0')).status, 422);
        });
        const h = require('openvibe-shared/browser-harness');
        if (process.env.OV_SKIP_BROWSER !== '1' && h.findChrome()) await check('company filing names wrap on phone and desktop, with readable themes and native link focus', async () => {
            const http = require('http'), os = require('os');
            const { BUILTIN_THEMES } = require('openvibe-shared/builtin-themes');
            const rendered = (await t.get('/i/AAPL')).text;
            const section = rendered.match(/<section aria-labelledby="docs-h">[\s\S]*?<\/section>/)?.[0];
            assert.ok(section, 'real rendered company filing section');
            const css = fs.readFileSync(path.join(__dirname, '../public/css/trade.css'), 'utf8');
            const server = http.createServer((req, res) => {
                const theme = BUILTIN_THEMES.find(x => x.slug === new URL(req.url, 'http://fixture').searchParams.get('theme'));
                const vars = Object.entries(theme.variables).map(([k,v]) => k+':'+v).join(';');
                res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'none'" });
                res.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>:root{'+vars+';color-scheme:'+theme.mode+'}body{margin:0;padding:16px;font:15px system-ui;background:var(--bg-primary);color:var(--text-primary)}'+css+'</style>'+section);
            });
            const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'trade-8k-'));
            let browser;
            try {
                await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
                browser = await h.launch({ tmpDir: temp, args: ['--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
                for (const width of [390,1280]) for (const theme of ['paper','vibe']) {
                    const context = await browser.newContext();
                    const p = await h.openPage(browser, context, { width, height: 844, block: ['https://*'] });
                    if (width === 390) await p.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
                    await p.goto('http://127.0.0.1:'+server.address().port+'/?theme='+theme, { maxMs: 5000 });
                    const m = JSON.parse(await p.evaluate(`(() => { const notes=[...document.querySelectorAll('.doc-item-notes')], n=notes.find(n=>n.textContent.includes('Delisting notice')), a=n.parentElement.querySelector('a'); a.focus(); const r=a.getBoundingClientRect(); return JSON.stringify({ notes:notes.length,text:n.textContent, fits:notes.every(x=>x.scrollWidth<=x.clientWidth+1 && x.getBoundingClientRect().right<=innerWidth+1), overflow:document.documentElement.scrollWidth-innerWidth, focus:document.activeElement===a, h:r.height,w:r.width,coarse:matchMedia('(pointer:coarse)').matches,color:getComputedStyle(n).color }); })()`));
                    assert.ok(m.notes>=4 && m.fits && m.overflow<=1 && m.focus && m.text.includes('Officer or director leaves or joins') && !m.text.includes('Â'), JSON.stringify(m));
                    if (width === 390) { assert.ok(m.coarse, JSON.stringify(m)); assert.ok(m.h>=44 && m.w>=44, JSON.stringify(m)); }
                    console.log('8-K names geometry',width,theme,JSON.stringify(m));
                    await context.dispose();
                }
            } finally { if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); fs.rmSync(temp,{recursive:true,force:true}); }
        });
    } finally { await t.close(); }
    done('SEC 8-K items');
})().catch(e=>{ console.error(e); process.exit(1); });
