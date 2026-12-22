'use strict';
// TradingView's charts match the reader's theme (plan 230, #1085: Bright showed a navy chart in a white page). Each frame
// carries its dark and light addresses; the inline script beside it picks the one for the html's data-theme-mode, and
// follows the theme loader's 'ov:theme' event when the reader changes theme. The frame's ground is the theme's card.
//   node test/tradingview-theme.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const tv = require('../server/render/tradingview');

const theme = (url) => JSON.parse(decodeURIComponent(url.slice(url.indexOf('#') + 1))).colorTheme;
const out = String(tv.priceOf('AAPL'));
const attr = (name) => (out.match(new RegExp(`<iframe[^>]* ${name}="([^"]+)"`)) || [])[1];

// The page as served: dark by default (and without JavaScript), the light address beside it.
assert.strictEqual(theme(attr('src')), 'dark', 'src is the dark chart');
assert.strictEqual(theme(attr('data-tv-dark')), 'dark');
assert.strictEqual(theme(attr('data-tv-light')), 'light', 'the light chart is there to pick');
assert.ok(out.includes(`<script>${tv.THEMED}</script>`), 'the picker comes with the frame');
assert.ok(String(tv.hotlists()).includes('data-tv-light="'), 'the stocks list too');
assert.match(tv.STYLES, /\.tv-frame\{[^}]*background:var\(--bg-card,[^)]+\)/, 'the frame\'s ground is the theme\'s card');
assert.ok(!/#0f1420/i.test(tv.STYLES), 'not a fixed navy');

// The picker in a page, with the HTML rule their frame lives by: a new src that differs from the loaded address only after the '#' is a
// fragment navigation and loads nothing, so their widget keeps the theme it was loaded with; a new frame element loads its src afresh.
// A frame loads when it comes into view (loading="lazy"); `show()` scrolls every frame in.
const base = (u) => u.slice(0, u.indexOf('#'));
function page(body, mode) {
    const html = { mode, getAttribute: (n) => (n === 'data-theme-mode' ? html.mode : null) };
    const listeners = {};
    const window = { innerWidth: 390, addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); } };
    const pg = { html, listeners, window, loads: 0, visible: false, figures: [] };
    class Frame {
        constructor(a) { this.a = { ...a }; this.parentNode = null; this.doc = null; this.widget = null; }
        getAttribute(n) { return n in this.a ? this.a[n] : null; }
        setAttribute(n, v) {
            this.a[n] = v;
            if (n !== 'src' || this.doc === null) return;
            if (base(v) === base(this.doc)) this.doc = v;   // fragment navigation: nothing loads, the widget stays as it was
            else this.load();
        }
        cloneNode() { return new Frame(this.a); }
        load() { this.doc = this.a.src; this.widget = theme(this.doc); pg.loads += 1; }
    }
    class Figure {
        constructor() { this.children = []; }
        append(f) { f.parentNode = this; this.children.push(f); if (pg.visible) f.load(); }
        replaceChild(n, o) { this.children[this.children.indexOf(o)] = n; o.parentNode = null; n.parentNode = this; if (pg.visible) n.load(); }
    }
    const document = { documentElement: html, querySelectorAll: (sel) => (sel === 'iframe[data-tv-light]' ? pg.figures.flatMap((g) => g.children) : []) };
    window.window = window; window.document = document;
    // Parse the page in order: each frame, then the script that follows it.
    const parts = String(body).split(/(<iframe[^>]*>|<script>[\s\S]*?<\/script>)/);
    for (const part of parts) {
        if (part.startsWith('<iframe')) {
            const a = {};
            for (const m of part.matchAll(/ (src|data-tv-dark|data-tv-light)="([^"]+)"/g)) a[m[1]] = m[2].replace(/&amp;/g, '&');
            const g = new Figure(); pg.figures.push(g); g.append(new Frame(a));
        } else if (part.startsWith('<script>')) vm.runInNewContext(part.slice(8, -9), window);
    }
    pg.frames = () => pg.figures.flatMap((g) => g.children);
    pg.show = () => { pg.visible = true; pg.frames().forEach((f) => { if (f.doc === null) f.load(); }); };
    pg.fire = (type) => (listeners[type] || []).forEach((fn) => fn());
    pg.pick = (id) => { html.mode = MODES[id]; pg.fire('ov:theme'); };   // what Shared's theme loader does on a change of theme
    pg.resize = (w) => { window.innerWidth = w; pg.fire('resize'); pg.fire('ov:theme'); };
    return pg;
}

// The four themes named in the review, with the mode Shared's own theme loader gives each.
const loader = fs.readFileSync(path.join(__dirname, '../node_modules/openvibe-shared/theme-loader.js'), 'utf8');
const MODES = {};
for (const id of ['paper', 'bright', 'vibe', 'abyss']) MODES[id] = (loader.match(new RegExp(`'${id}':'(light|dark)'`)) || [])[1];
assert.deepStrictEqual(MODES, { paper: 'light', bright: 'light', vibe: 'dark', abyss: 'dark' });

const markets = require('../server/render/markets');
const PAGES = {
    stocks: markets.stocksPage({ list: [], gainers: [], losers: [], stocks: null }),
    markets: markets.marketsPage({ crypto: [], metals: [], movers: [], stats: {}, equities: [] }),
    instrument: markets.priceSection({ quote: null, kind: 'equity', symbol: 'AAPL' }),
};
const widgets = (pg) => pg.frames().map((f) => f.widget);
for (const [name, body] of Object.entries(PAGES)) {
    for (const width of [390, 1280]) {
        const at = `${name} at ${width}`;
        // Served in Vibe: the dark chart loads once, nothing swaps it.
        const pg = page(body, MODES.vibe);
        pg.window.innerWidth = width;
        assert.ok(pg.frames().length >= 1, `${at}: a chart`);
        pg.show();
        const n = pg.frames().length;
        assert.deepStrictEqual(widgets(pg), Array(n).fill('dark'), `${at}: Vibe shows the dark chart`);
        assert.strictEqual(pg.loads, n, `${at}: each chart loads once`);
        assert.strictEqual(pg.listeners['ov:theme'].length, 1, `${at}: one listener, however many frames`);
        // The loaded chart follows a change to a light theme...
        pg.pick('paper');
        assert.deepStrictEqual(widgets(pg), Array(n).fill('light'), `${at}: Vibe to Paper, the loaded chart turns light`);
        assert.strictEqual(pg.loads, 2 * n, `${at}: once each`);
        // ...not again for a light theme after a light one, nor for a resize...
        pg.pick('bright');
        pg.resize(width === 390 ? 1280 : 390);
        assert.strictEqual(pg.loads, 2 * n, `${at}: Paper to Bright and a resize load nothing`);
        // ...and back to a dark one.
        pg.pick('abyss');
        assert.deepStrictEqual(widgets(pg), Array(n).fill('dark'), `${at}: Bright to Abyss, the loaded chart turns dark`);
        pg.pick('vibe');
        assert.strictEqual(pg.loads, 3 * n, `${at}: Abyss to Vibe loads nothing`);
        pg.pick('bright');
        assert.deepStrictEqual(widgets(pg), Array(n).fill('light'), `${at}: Vibe to Bright turns light`);
        pg.pick('abyss');
        assert.deepStrictEqual(widgets(pg), Array(n).fill('dark'), `${at}: Bright to Abyss turns dark`);
        assert.strictEqual(pg.frames().every((f) => f.a['data-tv-light'] && f.a['data-tv-dark']), true, `${at}: a fresh frame keeps both addresses`);

        // Served in Bright: the light chart is the first one to load, the dark one never does.
        const lit = page(body, MODES.bright);
        lit.show();
        assert.deepStrictEqual(widgets(lit), Array(n).fill('light'), `${at}: Bright loads the light chart first`);
        assert.strictEqual(lit.loads, n, `${at}: and only it`);
    }
}

// No mode yet (no theme loader): the page's dark default, left as served.
const bare = page(PAGES.instrument, null);
bare.show();
assert.ok(bare.frames().every((f) => f.widget === 'dark' && f.getAttribute('src') === attr('src')), 'dark stays as served');
assert.strictEqual(bare.loads, 1);

console.log('tradingview theme: the charts follow the reader\'s light or dark theme');
