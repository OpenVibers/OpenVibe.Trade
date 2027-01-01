'use strict';
// People, funds, Congress members and game items use the same public ref on their page and cards.
// Fictional presentation rows only: no analytics script, application server, database or external request.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createUrls } = require('../server/domain/urls');
const { renderPage } = require('../server/render/layout');
const people = require('../server/render/people');
const funds = require('../server/render/funds');
const congress = require('../server/render/congress');
const games = require('../server/render/games');
const markets = require('../server/render/markets');
const home = require('../server/render/home');
const urls = createUrls({ baseUrl: 'https://fixture.invalid' });
const p = { id: 'ppl_0000000042', cik: '0000000042', slug: 'sample-person', name: 'Sample Person', roles: [], portfolio: { positions: [] }, last_90_days: {}, signals: [], holdings: [], rows: [] };
const f = { cik: '0000000042', slug: 'sample-fund', label: 'Sample Fund', manager: 'Sample manager', top: [], positions: [], sold_out: [] };
const m = { id: 42, slug: 'sample-member', name: 'Sample Member', chamber: 'house', state_dst: 'WA01' };
const game = { game: 'osrs', name: 'Example Game', market: 'Exchange', coin: 'gp', source: 'Example source', source_url: 'https://fixture.invalid', rights: 'runescape-wiki', buyWord: 'Buy', sellWord: 'Sell', items: 2 };
const g = { game: 'osrs', id: '42', slug: 'sample-item', name: 'Sample item', market: game, points: [], range: '7d' };
const otherGame = { ...g, game: 'hypixel', name: 'Other sample item' };
const P = 'trade:person:ppl_0000000042', F = 'trade:fund:0000000042', M = 'trade:congress_member:42', G = 'trade:game_item:osrs:42', H = 'trade:game_item:hypixel:42';
const mover = { person: p, trades: 1, last: '2026-12-31', value_usd: null };
const trade = { member: m, kind: 'P', kind_label: 'Purchase', asset: 'Example asset', owner_label: 'Self', report_url: 'https://fixture.invalid', traded_on: '2026-12-30', filed: '2026-12-31' };
const cards = [
    String(people.peoplePage({ stats: {}, sellers: [mover], buyers: [], signals: [], newest: [{ person: p }], q: 'Sample', found: [p] })),
    String(funds.fundsPage({ list: [f] })),
    String(congress.congressPage({ trades: [trade], popular: [], members: [{ member: m, trades: 1, purchases: 1, sales: 0 }], late: [{ member: m, trades: 1, late: 1, worst_days: 46 }], stats: {} })),
    String(games.gamesPage({ overviews: [{ ...game, traded: [g], gainers: [], losers: [otherGame] }] })),
    String(games.gamePage({ o: game, list: [g], sort: 'traded', q: '', page: 1 })),
];
function refs(body) { return [...String(body).matchAll(/data-ov-view="([^"]+)"/g)].map(x => x[1]); }
function countPlaces(body) { return (String(body).match(/data-ov-view-count(?:\s|>)/g) || []).length; }
const want = [[P, P, P], [F], [M, M, M], [G, H], [G]];
for (const [i, body] of cards.entries()) {
    assert.deepEqual(refs(body), want[i], `list ${i}: public cards use their own stable ref`);
    assert.equal(countPlaces(body), want[i].length, `list ${i}: one count place per card`);
}
// The count comes last in its card: the link keeps no extra attribute and the words beside it follow it as before.
const COUNT = '<span class="tr-entity-views" data-ov-view-count></span></span>';
assert.match(cards[0], new RegExp(`<a href="/p/42-sample-person">Sample Person</a> <span>[^]*?</small>${COUNT}</li>`), 'a person card');
assert.match(cards[1], new RegExp(`<a href="/f/42-sample-fund"><strong>Sample Fund</strong></a> <span class="muted">Sample manager</span>${COUNT}`), 'a fund card');
assert.match(cards[2], new RegExp(`<a href="/congress/42-sample-member">Sample Member</a> <small>[^<]*</small>${COUNT}</li>`), 'a member card');
assert.match(cards[4], new RegExp(`<a href="/games/osrs/42-sample-item">Sample item</a>${COUNT}</td>`), 'a game item row');
assert.ok(!/<span class="tr-entity-label"><a (?!href=)/.test(cards.join('')), 'no card link carries an attribute before its href');
assert.equal(new Set([P, F, M, G, H]).size, 5);
assert.deepEqual(refs(funds.holdersSection([{ fund: f }])), [F]);
assert.deepEqual(refs(congress.companySection([trade])), [M]);
assert.deepEqual(refs(people.issuerSection({ insiders: [{ person: p }], rows: [], last_90_days: {}, signals: [] })), [P]);
assert.deepEqual(refs(markets.marketsPage({ crypto: [], metals: [], movers: [mover], stats: {} })), [P]);
const homeData = { stats: {}, v2: { sellers: [mover], congress: [trade], osrs: [g], hypixel: [otherGame] }, briefs: [], rates: [], reports: [], forms: [], recent: [], movers: { instruments: [], latest: new Map(), latestDocs: new Map() }, faq: [] };
assert.deepEqual(refs(home.homePage(homeData, urls)), [P, M, G, H]);
assert.deepEqual(refs(games.gamePage({ o: game, list: [{ ...g, id: null }], sort: 'traded', q: '', page: 1 })), [], 'unknown id has no ref');

async function pageCases() {
    const common = { page: (_q, res, o) => { res.o = o; }, notFound: (_q, res) => { res.missing = true; } };
    const ctx = { common, urls, instruments: { existing: async () => new Set() }, relatedFetch: async () => ({ ok: true, json: async () => ({ items: [] }) }) };
    const d = { member: m, trades: [], by_ticker: [], filings: [] };
    const specs = [
        [require('../server/http/people').createPeoplePages({ ...ctx, people: { person: async c => c === '42' ? p : null } }), '/p/:ref', { ref: '42-sample-person' }, '/p/42-sample-person', P],
        [require('../server/http/funds').createFundsPages({ ...ctx, funds: { fund: async c => c === '42-sample-fund' || c === '42-sample-fund.json' ? f : null } }), '/f/:ref', { ref: '42-sample-fund' }, '/f/42-sample-fund', F],
        [require('../server/http/congress').createCongressPages({ ...ctx, congress: { member: async c => c === '42-sample-member' ? d : null } }), '/congress/:ref', { ref: '42-sample-member' }, '/congress/42-sample-member', M],
        [require('../server/http/games').createGamesPages({ ...ctx, gameMarkets: { item: async (game, id) => game === 'osrs' && id === '42' ? g : null } }), '/games/:game/:ref', { game: 'osrs', ref: '42-sample-item' }, '/games/osrs/42-sample-item', G],
    ];
    const detail = [];
    for (const [router, route, params, url, ref] of specs) {
        const handler = router.stack.find(x => x.route?.path === route).route.stack.at(-1).handle;
        const res = { set() {}, redirect() { throw Error('unexpected redirect'); } };
        await handler({ params, query: {}, path: url }, res);
        assert.equal(res.o.viewOpen, ref, url);
        const body = String(res.o.body);
        assert.equal((body.match(new RegExp(`data-ov-view-count="${ref}"`, 'g')) || []).length, 1, `${url}: one count on the page`);
        assert.ok(!refs(body).includes(ref), `${url}: the page is not a card of itself`);
        const full = renderPage({ ...res.o, config: { baseUrl: 'https://fixture.invalid' }, path: url });
        assert.match(full, new RegExp(`<main id="main" data-ov-view-open="${ref}"`));
        detail.push(body);
        const missing = { set() {} };
        await handler({ params: { ...params, ref: '99-missing' }, query: {}, path: '/missing' }, missing);
        assert.equal(missing.missing, true); assert.equal(missing.o, undefined);
    }
    await browserCases([...cards, ...detail]);
}
async function browserCases(bodies) {
    const h = require('openvibe-shared/browser-harness');
    if (process.env.OV_SKIP_BROWSER === '1' || !h.findChrome()) { if (process.env.OV_REQUIRE_BROWSER === '1') throw Error('Chrome required'); console.log('entity-view-refs: Chrome unavailable/skipped'); return; }
    const os = require('node:os');
    const { BUILTIN_THEMES } = require('openvibe-shared/builtin-themes');
    const shared = path.dirname(require.resolve('openvibe-shared/package.json'));
    const css = ['showcase.css', 'ov-views.css', 'ov-small-actions.css'].map(x => fs.readFileSync(path.join(shared, x), 'utf8')).join('\n') + fs.readFileSync(path.join(__dirname, '../public/css/trade.css'), 'utf8') + people.STYLES + funds.STYLES + congress.STYLES + markets.STYLES;
    const browser = await h.launch({ tmpDir: fs.mkdtempSync(path.join(os.tmpdir(), 'trade-entity-views-')), args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
    try {
        const page = await h.openPage(browser, await browser.newContext(), { width: 390, height: 844, block: ['https://*', 'http://*'] });
        let cells = 0, counts = 0;
        for (const width of [390, 1280]) {
            await page.send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
            await page.send('Emulation.setTouchEmulationEnabled', { enabled: width === 390, maxTouchPoints: 1 });
            for (const theme of BUILTIN_THEMES.filter(x => ['paper', 'vibe'].includes(x.id))) {
                const vars = Object.entries(theme.variables).map(([k,v]) => `${k}:${v}`).join(';');
                const filled = bodies.join('\n').replace(/<span class="tr-entity-views"( data-ov-view-count(?:="[^"]+")?)><\/span>/g, '<span class="tr-entity-views ov-view-count"$1 role="button" tabindex="0">123 views</span>');
                const html = `<!doctype html><html data-theme-mode="${theme.mode}" data-theme="${theme.id}" data-ov-motion="off"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"><style>${css}\n:root{${vars};color-scheme:${theme.mode}}</style></head><body><main class="page">${filled}</main></body></html>`;
                await page.goto('data:text/html;base64,' + Buffer.from(html).toString('base64'), { maxMs: 6000, quietMs: 50 });
                const result = await page.evaluate(`(() => {
                    const all = [...document.querySelectorAll('.tr-entity-views[role=button]')];
                    return { width:document.documentElement.scrollWidth, boxes:all.map(n => {
                        const card=n.closest('[data-ov-view]'); const link=card && card.querySelector('.tr-entity-label > a:first-child');
                        n.scrollIntoView({block:'center',inline:'center'}); n.focus(); const r=n.getBoundingClientRect(), hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
                        const inside=!card || (r.left>=card.getBoundingClientRect().left-1 && r.right<=card.getBoundingClientRect().right+1); const focused=document.activeElement===n;
                        let l=null; if(link){link.scrollIntoView({block:'center',inline:'center'});link.focus();const b=link.getBoundingClientRect(),lh=document.elementFromPoint(b.left+b.width/2,b.top+b.height/2);l={w:b.width,h:b.height,focused:document.activeElement===link,hit:lh===link||link.contains(lh)}}
                        return {w:r.width,h:r.height,inside,focused,hit:hit===n||n.contains(hit),nested:!!n.closest('a'),l};
                    })}; })()`);
                assert.equal(result.boxes.length, 14, `${width} ${theme.id}: ten card and four page counts`);
                assert.ok(result.width <= width, `${width} ${theme.id}: document width ${result.width}`);
                for (const b of result.boxes) {
                    assert.ok(b.w>=44&&b.h>=44&&b.inside&&b.focused&&b.hit&&!b.nested, `${width} ${theme.id}: ${JSON.stringify(b)}`);
                    if (b.l) assert.ok(b.l.focused&&b.l.hit&&(width!==390||(b.l.w>=44&&b.l.h>=44)), `${width} ${theme.id}: ${JSON.stringify(b)}`);
                    counts++;
                }
                cells++;
            }
        }
        console.log(`entity-view-refs: ${cells} offline theme/width cells, ${counts} count targets (44px, separate focus/hit, no overflow)`);
    } finally { await browser.close(); }
}
pageCases().then(() => console.log('entity-view-refs: public list and page refs agree; unknown/missing absent')).catch(err => { console.error(err); process.exitCode = 1; });
