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
 * as unknown); 1: a frame asks for the other theme, or the page did not take the theme; 2: no Chrome or a bad run.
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
    return o;
}

async function check(o, { browser, log = console.log } = {}) {
    const own = !browser;
    browser = browser || await harness.launch();
    let bad = 0;
    try {
        for (const width of o.widths) {
            for (const p of o.paths) {
                const context = await browser.newContext();
                const page = await harness.openPage(browser, context, { width });
                try {
                    await page.send('Network.setCookie', { name: 'ov_theme_id', value: o.theme, url: o.base });
                    await page.goto(o.base + p);
                    const seen = await page.evaluate(PROBE);
                    const rows = judge(seen);
                    const wrongTheme = seen.theme && seen.theme !== o.theme;
                    if (flagged(rows).length || wrongTheme) bad++;
                    log(format(`${width} ${p}`, seen, rows) + (wrongTheme ? `\n${width} ${p}  the page shows ${seen.theme}, not ${o.theme}` : ''));
                } finally {
                    await page.close();
                    await context.dispose();
                }
            }
        }
    } finally {
        if (own) await browser.close();
    }
    return bad;
}

if (require.main === module) {
    (async () => {
        const o = parse(process.argv.slice(2));
        if (!harness.findChrome()) { console.error('frame-themes: no Chrome (set CHROME_BIN)'); process.exit(2); }
        const bad = await check(o);
        console.log(bad ? `frame-themes: ${bad} page(s) with a frame that does not match ${o.theme}` : `frame-themes: every frame matches ${o.theme}`);
        process.exit(bad ? 1 : 0);
    })().catch((e) => { console.error(`frame-themes: ${e.message}`); process.exit(2); });
}

module.exports = { parse, check };
