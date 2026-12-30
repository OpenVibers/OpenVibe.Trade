'use strict';
// The home's list links on a phone, measured in real Chrome with touch (UI note #818: the Bright and Abyss sweeps of
// 12-14 to 12-18 still counted 5 to 12 small targets on the home at 390 px). The insider, Congress and game rows, the
// sell-off signals, the newest filings' tickers and the feed links were 22 px tall, and KO and C 22 and 10 px wide.
// The page is the real home renderer with trade.css and the home's own inline styles after it, as on the site:
// - on a touch screen every one of those links is at least 44 x 44 px, a tap at its centre reaches it, and nothing
//   scrolls sideways;
// - on a computer the rule does not apply: the rows keep their size.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
let h;
try { h = require('openvibe-shared/browser-harness'); } catch { h = null; }
if (process.env.OV_SKIP_BROWSER === '1' || !h || !h.findChrome()) { console.log('home-list-taps: skipped (no Chrome)'); process.exit(0); }

const home = require('../server/render/home');
const people = require('../server/render/people');
const markets = require('../server/render/markets');
const { createUrls } = require('../server/domain/urls');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'trade.css'), 'utf8');
const urls = createUrls({ baseUrl: 'https://openvibe.trade' });
const person = (cik, name) => ({ cik, slug: name.toLowerCase().replace(/[^a-z]+/g, '-'), name });
const data = {
    stats: { people: 3, insiderRows: 4, coins: 0, congressTrades: 1, companies: 2, filingsDay: 1, filings: 1, figureCompanies: 0, briefs: 0, currencies: 0, instruments: 2 },
    v2: {
        sellers: [
            { person: person(1, 'Kevin Hern'), symbol: 'KO', value_usd: 1000, trades: 2, last: '2026-12-20' },
            { person: person(2, 'Arcline Double Eagle Master Fund LP'), symbol: 'C', value_usd: 5000, trades: 1, last: '2026-12-19' },
        ],
        buyers: [{ person: person(4, 'Felix Baker'), symbol: 'KO', value_usd: 9000, trades: 1, last: '2026-12-18' }],
        signals: [{ on: '2026-12-20', kind: 'big_sale', person: person(3, 'Jay Sugarman'), symbol: 'KO', value_usd: 200000, data: {} }],
        crypto: [], metals: [], hypixel: [],
        osrs: [{ id: 20997, name: 'Twisted bow', price: 1200000000 }],
        congress: [{ member: { id: 7, slug: 'kevin-hern', name: 'Kevin Hern' }, symbol: 'C', kind_label: 'Sale', amount_low: 1001, amount_high: 15000, traded_on: '2026-12-01', filed: '2026-12-10' }],
    },
    briefs: [], rates: [], reports: [], forms: [],
    recent: [{ instrument: { symbol: 'C' }, document: { id: 'doc_1', form_type: '8-K', title: 'Citigroup Inc', published_at: '2026-12-20T10:00:00Z', retrieved_at: '2026-12-20T10:05:00Z' } }],
    movers: { instruments: [], latest: new Map(), latestDocs: new Map() }, sync: null, faq: home.faqItems(),
};
const body = String(home.homePage(data, urls, new Set(['KO', 'C'])));
const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/trade.css"><style>${people.STYLES}</style><style>${markets.STYLES}</style></head>
<body class="home"><main id="main" class="page">${body}</main></body></html>`;
const server = http.createServer((req, res) => {
    if (req.url === '/trade.css') { res.writeHead(200, { 'content-type': 'text/css' }); return res.end(css); }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(page);
});
const LISTS = '.pp-movers a, .pp-signals a, .docs a, p.feeds a';
const measure = `(() => [...document.querySelectorAll(${JSON.stringify(LISTS)})].map((a) => {
    a.scrollIntoView({ block: 'center' });
    const r = a.getBoundingClientRect();
    const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { filing: a.matches('.filing-symbol,.filing-main'), text: a.textContent.trim().slice(0, 30), w: Math.round(r.width), h: Math.round(r.height), hit: at === a || a.contains(at) };
}))()`;

(async () => {
    await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
    const base = `http://127.0.0.1:${server.address().port}/`;
    const browser = await h.launch({ tmpDir: fs.mkdtempSync(path.join(os.tmpdir(), 'trade-home-taps-')) });
    try {
        const p = await h.openPage(browser, await browser.newContext(), { width: 390, height: 844, block: ['https://*'] });
        await p.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
        await p.goto(base, { maxMs: 6000 });
        await h.eventually(async () => assert.ok(await p.evaluate("matchMedia('(pointer: coarse)').matches"), 'a touch screen'));
        const links = await p.evaluate(measure);
        // Every kind of list the home shows is in the page: names, tickers, a game item, a filing and the feeds.
        for (const t of ['Kevin Hern', 'KO', 'C', 'Jay Sugarman', 'Twisted bow', 'RSS', 'sources']) assert.ok(links.some((l) => l.text === t), `${t} is measured: ${JSON.stringify(links.map((l) => l.text))}`);
        for (const l of links) {
            assert.ok(l.h >= 44 && l.w >= 44, `${l.text} is at least 44 x 44 px on a touch screen: ${l.w} x ${l.h}`);
            assert.strictEqual(l.hit, true, `a tap at the centre of ${l.text} reaches it`);
        }
        const wide = await p.evaluate('document.documentElement.scrollWidth');
        assert.ok(wide <= 390, `nothing scrolls sideways at 390 px: ${wide}`);

        const d = await h.openPage(browser, await browser.newContext(), { width: 1280, height: 800, block: ['https://*'] });
        await d.goto(base, { maxMs: 6000 });
        assert.strictEqual(await d.evaluate("matchMedia('(pointer: coarse)').matches"), false, 'a mouse');
        const rows = await d.evaluate(measure);
        assert.ok(rows.length >= 7 && rows.every((l) => l.filing ? l.h >= 44 : l.h < 44), `on a computer the rows keep their size: ${JSON.stringify(rows.map((l) => l.h))}`);
        console.log(`home-list-taps: ${links.length} home list links are 44 x 44 px on a touch screen, unchanged ordinary desktop rows, filing rows remain 44px: passed`);
    } finally {
        await browser.close();
        server.close();
    }
})().catch((e) => { console.error(e); process.exit(1); });
