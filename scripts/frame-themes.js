#!/usr/bin/env node
'use strict';
/**
 * Do the frames from other sites on Trade's pages ask for the reader's theme? (plan 230, #1085: a navy TradingView chart
 * in a white Bright page, which the colour tooling could not see into.) Opens each page in Chrome at 390 and 1280 with
 * the theme chosen (the theme loader's own cookie), lets it settle, and reads what every frame asks for
 * (server/render/frame-check.js). Reads pages only; it signs nobody in and changes nothing.
 *
 *   node scripts/frame-themes.js [base] [--theme bright] [--paths /stocks,/i/AAPL]
 *   npm run check:frames -- https://openvibe.trade
 *
 * base defaults to the dev server (http://127.0.0.1:4860). Exit 0: every frame matches (or names no theme, listed
 * as unknown); 1: a frame asks for the other theme, or the page did not take the theme; 2: no Chrome or a bad run
 * (no path to check, or a page that did not load with a 2xx or was still loading when read: nothing there was checked,
 * so it is never a pass).
 */
const harness = require('openvibe-shared/browser-harness');
const { PROBE, judge, flagged, format } = require('../server/render/frame-check');

function parse(argv) {
    const o = { base: 'http://127.0.0.1:4860', theme: 'bright', paths: ['/stocks', '/i/AAPL'], widths: [390, 1280] };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--theme') o.theme = String(argv[++i] || '').toLowerCase();
        else if (argv[i] === '--paths') o.paths = String(argv[++i] || '').split(',').filter(Boolean);
        else o.base = argv[i];
    }
    o.base = new URL(o.base).origin;
    if (!/^[a-z0-9-]{1,40}$/.test(o.theme)) throw new Error(`not a theme id: ${o.theme}`);
    if (!o.paths.length) throw new Error('no path to check');
    for (const p of o.paths) {
        if (!p.startsWith('/') || new URL(p, o.base).origin !== o.base) throw new Error(`not a path on ${o.base}: ${p}`);
    }
    return o;
}

async function check(o, { browser, log = console.log, open = harness.openPage } = {}) {
    const own = !browser;
    browser = browser || await harness.launch();
    let bad = 0;
    let failed = 0;
    try {
        for (const width of o.widths) {
            for (const p of o.paths) {
                const context = await browser.newContext();
                const page = await open(browser, context, { width });
                try {
                    await page.send('Network.setCookie', { name: 'ov_theme_id', value: o.theme, url: o.base });
                    const settled = await page.goto(o.base + p);
                    // A refused connection, a 5xx or a 404 leaves an error page with no frame and no theme: nothing was checked.
                    const doc = page.state && page.state.doc;
                    if (!doc || !(doc.status >= 200 && doc.status < 300)) {
                        failed++;
                        log(`${width} ${p}  did not load: ${doc ? (doc.status || doc.error || 'no answer') : 'no answer'}`);
                        continue;
                    }
                    const seen = await page.evaluate(PROBE);
                    // goto gives up after its wait (15 s). A body still arriving then is read only up to where it got: the frames
                    // below are not in the page yet, and "no frame from another site" would pass a dark chart nobody saw.
                    if (!seen || (seen.ready !== 'interactive' && seen.ready !== 'complete')) {
                        failed++;
                        log(`${width} ${p}  did not load: ${seen ? `the page was still ${seen.ready || 'loading'}` : 'nothing could be read'}${settled ? '' : ' when the wait ran out'}`);
                        continue;
                    }
                    const rows = judge(seen);
                    const wrongTheme = (seen && seen.theme) !== o.theme;
                    if (flagged(rows).length || wrongTheme) bad++;
                    log(format(`${width} ${p}`, seen, rows) + (wrongTheme ? `\n${width} ${p}  the page shows ${(seen && seen.theme) || 'no theme'}, not ${o.theme}` : ''));
                } finally {
                    await page.close();
                    await context.dispose();
                }
            }
        }
    } finally {
        if (own) await browser.close();
    }
    return { bad, failed };
}

if (require.main === module) {
    (async () => {
        const o = parse(process.argv.slice(2));
        if (!harness.findChrome()) { console.error('frame-themes: no Chrome (set CHROME_BIN)'); process.exit(2); }
        const { bad, failed } = await check(o);
        if (failed) console.log(`frame-themes: ${failed} page(s) did not load, so they were not checked`);
        if (bad) console.log(`frame-themes: ${bad} page(s) with a frame that does not match ${o.theme}, or not in ${o.theme}`);
        if (!failed && !bad) console.log(`frame-themes: every frame matches ${o.theme}`);
        process.exit(failed ? 2 : bad ? 1 : 0);
    })().catch((e) => { console.error(`frame-themes: ${e.message}`); process.exit(2); });
}

module.exports = { parse, check };
