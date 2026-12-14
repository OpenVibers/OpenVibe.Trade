'use strict';
// A finger's target on Trade, measured in real Chrome with touch (12-13). The first version of this test read the CSS
// text and passed while the page still measured 328 x 32: a later .obs-how > summary { min-height: 32px } of the same
// weight undid the touch rule (UI note #822, the recheck of #399). Now trade.css itself is loaded and the boxes measured:
// - How to read this and Source details are 44 px tall on a touch screen;
// - Watchlists' Remove, Share and Add are 44 px tall (note #838: 75 x 25, 73 x 39, 59 x 39);
// - the focused skip link is on top of a fixed navbar, a click at its centre reaches it (note #821).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
let h;
try { h = require('openvibe-shared/browser-harness'); } catch { h = null; }
if (process.env.OV_SKIP_BROWSER === '1' || !h || !h.findChrome()) { console.log('summary-touch: skipped (no Chrome)'); process.exit(0); }

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'trade.css'), 'utf8');
// The page's own inline styles come after trade.css, as on the site: that is where the 32 px rule lived.
const { observationStyles } = require('../server/render/views');
const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/trade.css"><style>${observationStyles}</style><style>#nav{position:fixed;top:0;left:0;right:0;height:56px;z-index:1000;background:#141a26}#nav b{position:absolute;left:12px;top:12px;font:700 22px system-ui}</style></head>
<body><a class="skip" href="#main">Skip to content</a><div id="nav"><b>OpenVibe.Trade</b></div>
<main id="main" class="page" style="padding-top:72px">
<details class="obs-how"><summary>How to read this</summary><ul><li>A line.</li></ul></details>
<details class="obs-details"><summary>Source details</summary><p>Where it came from.</p></details>
<table><tr><td>BTC</td><td><form method="post" action="/watchlists/item/remove" class="inline"><button id="remove" type="submit">Remove</button></form></td></tr></table>
<p><button id="share" type="button" class="btn" data-ov-share-sheet data-kind="watchlist">Share</button></p>
<form method="post" action="/watchlists/item/add"><label>Add by ticker <input name="q"></label> <button id="add" type="submit">Add</button></form>
</main></body></html>`;
const server = http.createServer((req, res) => {
    if (req.url === '/trade.css') { res.writeHead(200, { 'content-type': 'text/css' }); return res.end(css); }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(page);
});
const size = (sel) => `(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })()`;

(async () => {
    await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
    const base = `http://127.0.0.1:${server.address().port}/`;
    const browser = await h.launch({ tmpDir: fs.mkdtempSync(path.join(os.tmpdir(), 'trade-touch-')) });
    try {
        const p = await h.openPage(browser, await browser.newContext(), { width: 390, height: 844 });
        await p.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
        await p.goto(base, { maxMs: 6000 });
        await h.eventually(async () => assert.ok(await p.evaluate("matchMedia('(pointer: coarse)').matches"), 'a touch screen'));
        for (const [sel, name] of [['.obs-how > summary', 'How to read this'], ['.obs-details > summary', 'Source details'], ['#remove', 'Remove'], ['#share', 'Share'], ['#add', 'Add']]) {
            const [w, hgt] = await p.evaluate(size(sel));
            assert.ok(hgt >= 44, `${name} is 44 px tall on a touch screen: ${w} x ${hgt}`);
            assert.ok(w >= 44, `${name} is 44 px wide: ${w} x ${hgt}`);
        }

        // A computer: the skip link, focused, is on top of the fixed navbar.
        const d = await h.openPage(browser, await browser.newContext(), { width: 1280, height: 800 });
        await d.goto(base, { maxMs: 6000 });
        const top = await d.evaluate(`(() => { const a = document.querySelector('.skip'); a.focus(); const r = a.getBoundingClientRect();
            const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { hit: at === a || a.contains(at), y: Math.round(r.top) }; })()`);
        assert.strictEqual(top.hit, true, `the focused skip link is on top of the navbar: ${JSON.stringify(top)}`);
        console.log('summary-touch: summaries and watchlist buttons are 44 px on a touch screen; the skip link is on top: passed');
    } finally {
        await browser.close();
        server.close();
    }
})().catch((e) => { console.error(e); process.exit(1); });
