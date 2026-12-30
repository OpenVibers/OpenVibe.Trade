'use strict';
// The home draws its market sections when the reader comes near them (render/layout.js FOLD_HEAD, render/home.js,
// openvibe-shared docs/fold.md). The served HTML is whole: the eleven sections of "The market, by kind" are blocks of one
// root, and nothing in the hero is one. In real Chrome at 390 (touch), 768 and 1280: on a fresh visit what is on the first
// screen is open and what is far below is folded; a hard swipe to the bottom shows a folded block in two frames at most;
// the page shifts no more than the same page unfolded as it loads, never scrolls sideways, keeps the places for the next
// visit and is not folded on a reload. A link to a section inside a folded block opens it and goes there; a page opened
// on a #section is not folded; a Boost swap opens everything.
//   node test/home-fold-chrome.test.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const shared = require('openvibe-shared/serve');
const h = require('openvibe-shared/browser-harness');
const home = require('../server/render/home');
const people = require('../server/render/people');
const markets = require('../server/render/markets');
const { renderPage } = require('../server/render/layout');
const urls = require('../server/domain/urls').createUrls({ baseUrl: 'https://openvibe.trade' });

const BLOCKS = ['selling', 'signals', 'congress', 'prices', 'games', 'briefs', 'reports', 'forms', 'recent'];
const SYMBOLS = ['KO', 'C', 'AAPL', 'MSFT', 'NVDA', 'PEP', 'XOM', 'JPM'];
const person = (i) => ({ cik: 1000 + i, slug: `person-${i}`, name: `Person Number ${i}` });
const at = (i) => `2026-12-${String(28 - i).padStart(2, '0')}T10:00:00Z`;
// Rows enough for each section to be about as tall as on openvibe.trade, so the page is many screens long.
const data = {
    stats: { people: 30, insiderRows: 400, coins: 8, congressTrades: 60, companies: 8000, filingsDay: 40, filings: 9000, figureCompanies: 3000, briefs: 4, currencies: 0, instruments: 8000 },
    v2: {
        sellers: SYMBOLS.slice(0, 6).map((s, i) => ({ person: person(i), symbol: s, value_usd: 9e6 - i * 1e6, trades: i + 1, last: at(i).slice(0, 10) })),
        buyers: SYMBOLS.slice(0, 4).map((s, i) => ({ person: person(10 + i), symbol: s, value_usd: 5e5, trades: 1, last: at(i).slice(0, 10) })),
        signals: SYMBOLS.slice(0, 6).map((s, i) => ({ on: at(i).slice(0, 10), kind: 'big_sale', person: person(i), symbol: s, value_usd: 2e6, data: {} })),
        crypto: ['BTC', 'ETH', 'SOL', 'XRP', 'ADA', 'DOGE'].map((s, i) => ({ symbol: s, name: `Coin ${s}`, price: 1000 / (i + 1), change_24h_pct: i % 2 ? -1.2 : 2.3 })),
        metals: [{ symbol: 'XAU', name: 'Gold', price: 2600, change_24h_pct: 0.4 }, { symbol: 'XAG', name: 'Silver', price: 30, change_24h_pct: -0.3 }],
        osrs: [1, 2, 3, 4, 5].map((i) => ({ game: 'osrs', id: i, slug: `item-${i}`, name: `Item ${i}`, price: 1e6 * i })),
        hypixel: [1, 2, 3, 4, 5].map((i) => ({ game: 'hypixel', id: `H${i}`, slug: `thing-${i}`, name: `Thing ${i}`, price: 500 * i })),
        congress: SYMBOLS.slice(0, 6).map((s, i) => ({ member: { id: i + 1, slug: `member-${i}`, name: `Member ${i}` }, symbol: s, kind_label: 'Sale', amount_low: 1001, amount_high: 15000, traded_on: at(i + 3).slice(0, 10), filed: at(i).slice(0, 10) })),
    },
    marketBriefPending: { date: '2026-12-28' },
    briefs: SYMBOLS.slice(0, 4).map((s) => ({ symbol: s, name: `Company ${s}`, summary: 'Revenue rose and cash fell in the quarter, as filed.', created_at: at(1), as_of: at(20) })),
    rates: [],
    reports: SYMBOLS.map((s, i) => ({ instrument: { symbol: s, name: `Company ${s}` }, document: { id: `doc_r${i}`, form_type: i % 2 ? '10-K' : '10-Q', published_at: at(i) } })),
    forms: ['8-K', '4', '10-Q', '10-K', 'S-1', '13F-HR', 'SC 13G', '6-K'].map((f, i) => ({ form_type: f, count: 80 - i * 9 })),
    recent: SYMBOLS.map((s, i) => ({ instrument: { symbol: s, name: `Company ${s}` }, document: { id: `doc_${i}`, form_type: '8-K', title: `Company ${s} current report`, published_at: at(i), retrieved_at: at(i) } })),
    movers: { instruments: [], latest: new Map(), latestDocs: new Map() }, sync: null, faq: home.faqItems(),
};
const config = { baseUrl: 'http://127.0.0.1' };
const pageOf = (p, body) => String(renderPage({ title: 'The markets and the people moving them', body, path: p, config, canonical: `https://openvibe.trade${p}`,
    decision: { indexable: true, robots: 'index, follow' }, bodyClass: 'home', styles: ['showcase.css'], inlineStyles: [people.STYLES, markets.STYLES] }));

// In the page: each block's state.
const STATE = `(() => {
    const blocks = [...document.querySelectorAll('[data-ov-fold-root] [data-ov-fold]')].map((b) => {
        const r = b.getBoundingClientRect();
        return { name: b.dataset.ovFold, open: !document.documentElement.hasAttribute('data-ov-folding') || b.hasAttribute('data-ov-open'),
            top: r.top, bottom: r.bottom, shown: [...b.children].some((c) => getComputedStyle(c).display !== 'none') };
    });
    return { folding: document.documentElement.hasAttribute('data-ov-folding'), blocks, vh: innerHeight, y: scrollY, cls: Math.round(window.__cls * 1000) / 1000,
        wide: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        kept: (() => { try { return JSON.parse(localStorage.getItem('ov_fold') || '{}')['/'] || null; } catch { return null; } })() };
})()`;
const WATCH = `(() => { window.__cls = 0;
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); })()`;
// Every frame of a swipe: a folded block that is on the screen.
const SAMPLE = `(() => { window.__seen = []; window.__frames = 0; window.__sampling = true;
    const tick = () => { if (!window.__sampling) return; window.__frames++;
        for (const b of document.querySelectorAll('[data-ov-fold]:not([data-ov-open])')) { const r = b.getBoundingClientRect(); if (r.height && r.top < innerHeight && r.bottom > 0) window.__seen.push(b.dataset.ovFold + '@' + Math.round(scrollY)); }
        requestAnimationFrame(tick); };
    requestAnimationFrame(tick); })()`;
const framesWith = (swipe) => new Set(swipe.seen.map((x) => x.split('@')[1])).size;
const frames = (n) => `new Promise((r) => { let i = 0; const f = () => (++i >= ${n} ? r(true) : requestAnimationFrame(f)); requestAnimationFrame(f); })`;

(async () => {
    const html = pageOf('/', home.homePage(data, urls, new Set(SYMBOLS)));
    const line = `<script src="${shared.url('ov-fold-first.js')}"></script>`;

    // The served HTML: the head line after the site's stylesheets, one root for / only, each section a block once, none
    // in the hero, and every section's words and links there for search engines, readers without scripts and Ctrl+F.
    const headEnd = html.indexOf('</head>');
    assert.ok(html.indexOf(line) > html.indexOf('/css/trade.css') && html.indexOf(line) < headEnd, 'the head line comes after trade.css, in <head>, not deferred');
    assert.equal(html.split(line).length - 1, 1, 'the head line is in the page once');
    assert.equal((html.match(/data-ov-fold-root=/g) || []).length, 1, 'one fold root');
    assert.match(html, /<div data-ov-fold-root="\/">(<link [^>]*>)?<div class="pick" id="pick-data">/, 'the root is the market sections, for / only');
    for (const name of BLOCKS) assert.equal((html.match(new RegExp(`<section class="tr-sec" data-ov-fold="${name}"`, 'g')) || []).length, 1, `${name} is a block once`);
    const hero = html.slice(html.indexOf('<section class="sc-hero'), html.indexOf('data-ov-fold-root'));
    assert.ok(hero.includes('id="find"') && !/data-ov-fold=/.test(hero), 'nothing in the hero is folded');
    for (const words of ['Insiders selling the most', 'Person Number 5', 'Sell-off signals', 'Member 5', 'Coin DOGE', 'Thing 5', 'Latest AI briefs', 'doc_r7', 'Newest filings', 'class="filing-row"'])
        assert.ok(html.includes(words), `"${words}" is in the HTML`);
    // Every other page has the same scripts (Boost swaps only between those) and no block: it folds nothing.
    const other = pageOf('/markets', '<h1>Markets</h1><section class="tr-sec"><p>x</p></section>');
    assert.ok(other.split(line).length - 1 === 1 && !/data-ov-fold/.test(other.replace(line, '')), 'another page has the head line once and no block');

    if (process.env.OV_SKIP_BROWSER === '1' || !h.findChrome()) {
        if (process.env.OV_REQUIRE_BROWSER === '1') throw new Error('home-fold-chrome requires Chrome');
        console.log('home-fold-chrome: browser part skipped (no Chrome)');
        return;
    }
    const serve = async (page) => {
        const app = express();
        app.get('/', (_req, res) => res.type('html').send(page));
        app.use('/shared', shared.handler());
        app.use(express.static(path.join(__dirname, '..', 'public')));
        return new Promise((resolve, reject) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); s.once('error', reject); });
    };
    const folded = await serve(html), unfolded = await serve(html.replace(line, ''));
    const url = (s, hash = '') => `http://127.0.0.1:${s.address().port}/${hash}`;
    const b = await h.launch({ tmpDir: fs.mkdtempSync(path.join(os.tmpdir(), 'trade-home-fold-')) });
    try {
        for (const width of [390, 768, 1280]) {
            const where = `${width}px`, height = width < 700 ? 844 : 900;
            const tab = async () => {
                const t = await h.openPage(b, await b.newContext(), { width, height, block: ['https://*'] });
                await t.send('Page.addScriptToEvaluateOnNewDocument', { source: WATCH });
                return t;
            };
            // One visit: load, then a hard swipe to the bottom at 6000 px/s, checked every frame.
            const visit = async (p, to) => {
                await p.goto(to, { maxMs: 20000 });
                const loaded = await p.evaluate(STATE);
                await p.evaluate(SAMPLE);
                const total = await p.evaluate('document.documentElement.scrollHeight');
                await p.send('Input.synthesizeScrollGesture', { x: Math.round(width / 2), y: Math.round(height * 0.7), yDistance: -total, speed: 6000 }, 30000);
                await p.evaluate(frames(2));
                const swipe = await p.evaluate('(() => { window.__sampling = false; return { seen: window.__seen, frames: window.__frames, y: scrollY }; })()');
                return { loaded, swipe, after: await p.evaluate(STATE) };
            };
            const p = await tab();
            try {
                const { loaded: s, swipe, after } = await visit(p, url(folded));
                assert.equal(s.folding, true, `${where}: a fresh visit folds`);
                assert.equal(s.blocks.length, BLOCKS.length, `${where}: every block is found`);
                let far = 0;
                for (const blk of s.blocks) {
                    if (blk.top < s.vh && blk.bottom > 0) assert.ok(blk.open && blk.shown, `${where}: ${blk.name} is on the first screen and open`);
                    if (blk.top > s.vh * 2.2) { far++; assert.ok(!blk.open && !blk.shown, `${where}: ${blk.name}, far below the first screen, is folded (top ${Math.round(blk.top)})`); }
                }
                assert.ok(far >= 3, `${where}: at least three blocks are far below the first screen (${far})`);
                assert.equal(s.wide, false, `${where}: no sideways scroll`);
                assert.ok(swipe.frames >= 5 && swipe.y > 1000, `${where}: the swipe ran (${swipe.frames} frames, at ${swipe.y})`);
                // Two frames at most, as on OpenVibe.Network and OpenVibe.Live: a loaded machine once drew one.
                assert.ok(framesWith(swipe) <= 2, `${where}: a hard swipe never shows a folded block: ${swipe.seen}`);
                assert.ok(after.blocks.every((x) => x.open && x.shown), `${where}: every block passed is open`);
                assert.equal(after.wide, false, `${where}: no sideways scroll once open`);

                // The same visit unfolded: the folded page shifts no more as it loads.
                const q = await tab();
                let plain;
                try { plain = await visit(q, url(unfolded)); } finally { await q.close(); }
                assert.equal(plain.loaded.folding, false);
                assert.ok(s.cls <= plain.loaded.cls + 0.005, `${where}: layout shift at the load ${s.cls} folded, ${plain.loaded.cls} unfolded`);

                // The next visit takes the places kept at this width. A reload is never folded.
                const { loaded: next, swipe: swipe2 } = await visit(p, url(folded));
                const kept = (next.kept || {})[`w${width}`] || {};
                assert.ok(next.folding && Object.keys(kept).length >= 3, `${where}: the blocks' places are kept for the next visit (${Object.keys(kept)})`);
                if (width > 390) for (const x of next.blocks.filter((y) => !y.open && kept[y.name])) assert.ok(Math.abs(x.bottom - x.top - kept[x.name][0]) <= 1, `${where}: folded again, ${x.name} takes the place it took open (${Math.round(x.bottom - x.top)}, ${kept[x.name][0]})`);
                assert.ok(framesWith(swipe2) <= 2, `${where}: the next visit's hard swipe shows no folded block either: ${swipe2.seen}`);
                await p.send('Page.reload');
                await h.eventually(async () => assert.equal(await p.evaluate('document.readyState'), 'complete'), { timeout: 15000 });
                const again = await p.evaluate(STATE);
                assert.ok(!again.folding && again.blocks.every((x) => x.shown), `${where}: a reload is not folded`);
                console.log(`home-fold-chrome ${where}: ok (folded at load: ${s.blocks.filter((x) => !x.open).map((x) => x.name).join(', ')}; swipe ${swipe.frames} frames; shift at load ${s.cls} vs ${plain.loaded.cls})`);
            } finally { await p.close(); }
        }

        // At 390: the hero's "AI briefs written" links to #briefs, folded far below. Tapping it opens the block and goes
        // there. A page opened on #recent is not folded and shows it. A Boost swap opens every block.
        const p = await h.openPage(b, await b.newContext(), { width: 390, height: 844, block: ['https://*'] });
        try {
            await p.goto(url(folded), { maxMs: 20000 });
            const before = await p.evaluate(STATE);
            assert.ok(before.folding && !before.blocks.find((x) => x.name === 'briefs').open, 'link: #briefs starts folded');
            await p.evaluate("document.querySelector('.tr-stats a[href=\"#briefs\"]').click()");
            await h.eventually(async () => {
                const s = await p.evaluate(STATE), blk = s.blocks.find((x) => x.name === 'briefs');
                assert.ok(blk.open && blk.shown, 'link: the block holding #briefs is open');
                assert.ok(s.y > 0, 'link: the page went down to it');
                assert.ok(await p.evaluate("(() => { const r = document.getElementById('briefs').getBoundingClientRect(); return r.top >= -2 && r.top < innerHeight / 2; })()"), 'link: #briefs is at the top of the screen');
            }, { timeout: 4000 });

            await p.goto('about:blank', { maxMs: 2000 });
            await p.goto(url(folded, '#recent'), { maxMs: 20000 });
            const hashed = await p.evaluate(STATE);
            assert.ok(!hashed.folding && hashed.blocks.every((x) => x.shown), 'a page opened on #recent is not folded');
            assert.ok(await p.evaluate("(() => { const r = document.getElementById('recent').getBoundingClientRect(); return r.top > -2 && r.top < innerHeight; })()"), '#recent is on the screen');

            await p.goto('about:blank', { maxMs: 2000 });
            await p.send('Storage.clearDataForOrigin', { origin: url(folded).slice(0, -1), storageTypes: 'local_storage' });
            await p.goto(url(folded), { maxMs: 20000 });
            assert.ok((await p.evaluate(STATE)).blocks.some((x) => !x.open), 'boost: blocks are folded before the swap');
            await p.evaluate("document.dispatchEvent(new CustomEvent('ov:boost:load', { bubbles: true }))");
            const swapped = await p.evaluate(STATE);
            assert.ok(swapped.blocks.every((x) => x.open && x.shown), 'boost: a swap opens every block');
            console.log('home-fold-chrome links, #section and Boost: ok');
        } finally { await p.close(); }
    } finally {
        await b.close();
        folded.close(); unfolded.close();
    }
    console.log('home-fold-chrome: ok');
})().catch((e) => { console.error(e); process.exit(1); });
