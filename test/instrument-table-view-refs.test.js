'use strict';
// The same published instrument has the same view place in a rate card and in each market table.
// Synthetic display rows only. No database, market reads, analytics client or server is started.
const assert = require('node:assert/strict');
const { createUrls } = require('../server/domain/urls');
const { createMarkets } = require('../server/domain/markets');
const { createMarketsPages } = require('../server/http/markets');
const home = require('../server/render/home');
const markets = require('../server/render/markets');
const { viewRef } = require('../server/render/views');
const urls = createUrls({ baseUrl: 'https://example.invalid' });
const id = (n) => `ins_fixture_${n}`;
const ref = (n) => viewRef({ id: id(n), status: 'active' });
const rate = (symbol, n) => ({ symbol, name: 'Sample currency', latest: { instrument_id: n == null ? undefined : id(n), value: '1.25', observed_at: 1798646400000, source_key: 'ecb-euro-reference-rates' } });
const quote = (symbol, n, kind) => ({ instrument_id: n == null ? undefined : id(n), symbol, kind, name: 'Sample instrument', price: 12.5, rank: 1, extra: {} });
const euro = [rate('USD', 1), rate('XYZ', 2), rate('ZZZ', null)];
const coin = [quote('DEMO-USD', 3, 'crypto'), quote('OTHER-USD', null, 'crypto')];
const stock = [quote('DEMO', 4, 'equity'), quote('OTHER', null, 'equity')];
const homeBody = () => String(home.homePage({ stats: {}, v2: {}, briefs: [], rates: euro, reports: [], forms: [], recent: [], movers: { instruments: [], latest: new Map(), latestDocs: new Map() }, faq: [] }, urls));
const rows = (body, pattern) => [...String(body).matchAll(pattern)].map(m => ({ attrs: m[1], text: m[2] }));
const refs = (items, want) => {
    assert.deepEqual(items.map(x => /data-ov-view="([^"]+)"/.exec(x.attrs)?.[1] || null), want);
    items.forEach((x, i) => assert.equal((x.text.match(/data-ov-view-count\b/g) || []).length, want[i] ? 1 : 0, 'one count place per card/row, none without a ref'));
};
async function main() {
    const rateCards = rows(homeBody(), /<li class="tr-rate"([^>]*)>([\s\S]*?)<\/li>/g);
    refs(rateCards, [ref(1), ref(2), null]);
    assert.match(rateCards[0].text, /European Central Bank/);
    assert.match(rateCards[0].text, /href="\/i\/USD"/);
    const tableRows = body => rows(body, /<tr([^>]*)>([\s\S]*?)<\/tr>/g).filter(x => x.text.includes('<td'));
    refs(tableRows(markets.marketsPage({ crypto: coin, metals: [], movers: [], stats: {}, equities: stock })), [ref(4), null, ref(3), null]);
    refs(tableRows(markets.stocksPage({ list: stock, gainers: [stock[0]], losers: [stock[0]], stocks: null })), [ref(4), ref(4), ref(4), null]);
    refs(tableRows(markets.cryptoPage({ list: coin })), [ref(3), null]);
    assert.doesNotMatch(String(markets.cryptoPage({ list: [] })), /data-ov-view/);
    // Model only the already-returned quote projection; this fake has no database or external services.
    const records = [...stock.slice(0, 1), ...coin.slice(0, 1)].map(x => ({ ...x, as_of: 0, retrieved_at: 0 }));
    const mocked = createMarkets({ store: { db: { prepare: () => ({ all: async kind => records.filter(x => x.kind === kind) }) } }, ctx: { rights: { allowed: () => [] } } });
    const regular = await mocked.list({ kind: 'equity' });
    const api = await mocked.list({ kind: 'equity', use: 'pass_on' });
    const page = await mocked.list({ kind: 'equity', withInstrumentId: true });
    assert.equal(page[0].instrument_id, id(4));
    assert.deepEqual(regular, api);
    assert.equal(Object.hasOwn(api[0], 'instrument_id'), false, 'no new JSON API field');
    const { instrument_id, ...rest } = page[0];
    assert.deepEqual(rest, regular[0]);
    // Exercise the actual three page handlers without HTTP or a database. Their renderer receives the same display rows.
    const calls = [];
    const router = createMarketsPages({ urls, markets: { list: async options => {
        calls.push(options); return options.kind === 'equity' || options.kind === 'crypto' ? await mocked.list(options) : [];
    }, stats: async () => ({}) }, common: { page: (_req, res, p) => { res.body = String(p.body); } } });
    for (const path of ['/markets', '/stocks', '/crypto']) {
        const layer = router.stack.find(x => x.route?.path === path);
        const res = { set() {} };
        await layer.route.stack.at(-1).handle({}, res);
        refs(tableRows(res.body), path === '/markets' ? [ref(4), ref(3)] : path === '/stocks' ? [ref(4), ref(4), ref(4)] : [ref(3)]);
    }
    assert.ok(calls.length && calls.every(x => x.kind === 'commodity' ? !x.withInstrumentId : x.withInstrumentId === true));
    console.log('instrument-table-view-refs: home, Markets, Stocks and Crypto use stable ids and count places; missing ids and JSON field unchanged');
    await browserCases();
}
// Mount the actual four page bodies with the shipped styles. A static dummy count is substituted for the empty
// place; the Shared analytics client is deliberately not loaded, and no external requests are made.
async function browserCases() {
    const h = require('openvibe-shared/browser-harness');
    if (process.env.OV_SKIP_BROWSER === '1' || !h.findChrome()) return console.log('instrument-table-view-refs: Chrome unavailable/skipped');
    const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
    const { BUILTIN_THEMES } = require('openvibe-shared/builtin-themes');
    const css = ['showcase.css', 'ov-views.css', 'ov-small-actions.css', 'theme-loader.css'].map(x => fs.readFileSync(require.resolve('openvibe-shared/package.json').replace('package.json', x), 'utf8')).join('\n')
        + fs.readFileSync(path.join(__dirname, '../public/css/trade.css'), 'utf8') + require('../server/render/people').STYLES + markets.STYLES;
    const bodies = [homeBody(), String(markets.marketsPage({ crypto: coin, metals: [], movers: [], stats: {}, equities: stock })), String(markets.stocksPage({ list: stock, gainers: [stock[0]], losers: [stock[0]], stocks: null })), String(markets.cryptoPage({ list: coin }))];
    const browser = await h.launch({ tmpDir: fs.mkdtempSync(path.join(os.tmpdir(), 'trade-view-refs-')), args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
    let total = 0, targets = 0;
    try {
        const page = await h.openPage(browser, await browser.newContext(), { width: 390, height: 844, block: ['https://*', 'http://*'] });
        for (const width of [390, 1280]) {
            await page.send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
            await page.send('Emulation.setTouchEmulationEnabled', { enabled: width === 390, maxTouchPoints: 1 });
            for (const theme of BUILTIN_THEMES.filter(x => ['paper', 'vibe'].includes(x.id))) for (const [index, body] of bodies.entries()) {
                const vars = Object.entries(theme.variables).map(([k,v]) => `${k}:${v}`).join(';');
                const filled = body.replace(/<span class="(tr-rate-views|mk-views)" data-ov-view-count><\/span>/g, '<span class="$1 ov-view-count" data-ov-view-count>123 views</span>');
                const html = `<!doctype html><html data-theme-mode="${theme.mode}" data-theme="${theme.id}" data-ov-motion="off"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"><style>${css}\n:root{${vars};color-scheme:${theme.mode}}</style></head><body${index === 0 ? ' class="home"' : ''}><main class="page">${filled}</main></body></html>`;
                await page.goto('data:text/html;base64,' + Buffer.from(html).toString('base64'), { maxMs: 6000, quietMs: 50 });
                const result = await page.evaluate(`(() => {
                    document.querySelectorAll('details').forEach(d => d.open = true);
                    const cards = [...document.querySelectorAll('.tr-rate[data-ov-view],.mk-table tr[data-ov-view]')];
                    const boxes = cards.map(card => {
                        const count = card.querySelector('[data-ov-view-count]'), link = card.querySelector('a');
                        const r = card.getBoundingClientRect(), c = count.getBoundingClientRect();
                        link.scrollIntoView({block:'center',inline:'center'}); link.focus();
                        const l = link.getBoundingClientRect(), hit = document.elementFromPoint(l.left+l.width/2,l.top+l.height/2);
                        return { inside: c.left >= r.left-1 && c.right <= r.right+1 && c.top >= r.top-1 && c.bottom <= r.bottom+1, shown: c.width>0&&c.height>0, w:l.width,h:l.height,focus:document.activeElement===link,hit:hit===link||link.contains(hit) };
                    });
                    return { boxes, width:document.documentElement.scrollWidth, ink:getComputedStyle(document.documentElement).getPropertyValue('--bg-primary').trim() };
                })()`);
                const label = `${width} ${theme.id} page ${index}`;
                assert.equal(result.boxes.length, [2, 2, 3, 1][index], label);
                assert.equal(result.ink, theme.variables['--bg-primary'], label);
                assert.ok(result.width <= width, `${label}: sideways scroll ${result.width}`);
                for (const box of result.boxes) {
                    assert.ok(box.shown && box.inside && box.focus && box.hit, `${label}: ${JSON.stringify(box)}`);
                    if (width === 390) assert.ok(box.w >= 44 && box.h >= 44, `${label}: ${JSON.stringify(box)}`);
                    targets++;
                }
                total++;
            }
        }
        console.log(`instrument-table-view-refs: ${total} offline mounted page/theme/width cases, ${targets} count/link boxes; touch 44px, focus, hit, contained and no sideways scroll`);
    } finally { await browser.close(); }
}
main().catch(err => { console.error(err); process.exitCode = 1; });
