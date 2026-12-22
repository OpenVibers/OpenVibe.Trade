'use strict';
// TradingView's charts match the reader's theme (plan 230, #1085: Bright showed a navy chart in a white page). Each frame
// carries its dark and light addresses; the inline script beside it picks the one for the html's data-theme-mode, and
// follows the theme loader's 'ov:theme' event when the reader changes theme. The frame's ground is the theme's card.
//   node test/tradingview-theme.test.js
const assert = require('assert');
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

// The picker in a page: two frames, the html in Bright, then back to a dark theme.
function page(mode) {
    const frames = [0, 1].map(() => {
        const a = { src: attr('src'), 'data-tv-dark': attr('data-tv-dark'), 'data-tv-light': attr('data-tv-light') };
        return { a, sets: 0, getAttribute: (n) => (n in a ? a[n] : null), setAttribute(n, v) { a[n] = v; this.sets += 1; } };
    });
    const html = { mode, getAttribute: (n) => (n === 'data-theme-mode' ? html.mode : null) };
    const listeners = {};
    const window = { addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); } };
    const document = { documentElement: html, querySelectorAll: (sel) => (sel === 'iframe[data-tv-light]' ? frames : []) };
    window.window = window; window.document = document;
    const run = () => vm.runInNewContext(tv.THEMED, window);
    const fire = (type) => (listeners[type] || []).forEach((fn) => fn());
    return { frames, html, listeners, run, fire };
}

const bright = page('light');
bright.run();
for (const f of bright.frames) assert.strictEqual(theme(f.a.src), 'light', 'Bright gets the light chart');
bright.run();   // a second frame's script, or the same page again after an in-place swap
assert.strictEqual(bright.listeners['ov:theme'].length, 1, 'one listener, however many frames');
assert.ok(bright.frames.every((f) => f.sets === 1), 'a frame already right is not reloaded');
bright.html.mode = 'dark';
bright.fire('ov:theme');
for (const f of bright.frames) assert.strictEqual(theme(f.a.src), 'dark', 'a change to a dark theme follows');

const dark = page(null);   // no mode yet: the page's dark default
dark.run();
assert.ok(dark.frames.every((f) => f.sets === 0 && theme(f.a.src) === 'dark'), 'dark stays as served, not reloaded');

console.log('tradingview theme: the charts follow the reader\'s light or dark theme');
