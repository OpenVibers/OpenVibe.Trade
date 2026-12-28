'use strict';
// Size budgets for openvibe.trade's home page (roadmap WS-T task 1, openvibe-shared/perf-budget): the
// server as it runs (a fresh database), measured without a browser. Budgets sit a little above the
// 2026-09-29 measurement; raising one is a decision to state in the commit.
//   node test/perf-budget.test.js
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { measure, check, format } = require('openvibe-shared/perf-budget');

const BUDGETS = {
    htmlRawKB: 51, // 51 the site and organisation nodes the shared head rule adds, the shipped rows the server prints and the home's dates as <time> (2026-12-28; measured 50.4 with openvibe-shared after 4.557.0); 50 openvibe-shared v4.547.0 (2026-12-27: the footer's look moved out of the HTML into the cached /shared/footer.css, Shared #1248: measured 49.3, lowered from 61.5); 61.5 openvibe-shared v4.531.0 (2026-12-26: measured 61.3, raised by pin-bump from 60); 60 openvibe-shared v4.492.0 (2026-12-23: measured 59.8, raised by pin-bump from 59); 59 openvibe-shared v4.479.0 (2026-12-21: measured 58.6, raised by pin-bump from 56); 56 openvibe-shared v4.464.0 (2026-12-17: measured 55.7, raised by pin-bump from 55.6); 55.6 (2026-12-13: measured 55.6, the market and people tables read the theme's status ink, UI note #937); 55.5 openvibe-shared v4.422.0 (2026-12-13: measured 55.5, raised by pin-bump from 52.5); 52.5 openvibe-shared v4.405.0 (2026-12-11: measured 52.4, raised by pin-bump from 52); 52 (2026-12-07: measured 51.3 with the credit CoinGecko asks for and TradingView's frame styles); 51 (2026-12-04: measured 50.1, the home's Trade v2 tabs: selling now, signals, prices, games, and their styles); 47 (2026-12-04: measured 46.6 with Markets and People in the nav, Trade v2); 46.5 openvibe-shared v4.342.0 (2026-11-28: measured 46.1, raised by pin-bump from 46); 46 openvibe-shared v4.336.0 (2026-11-21: measured 45.9, raised by pin-bump from 45.5); 45.5 openvibe-shared v4.285.0 (2026-11-16: measured 45.1, raised by pin-bump from 45); 45 openvibe-shared v4.249.0 (2026-11-14: measured 44.6, raised by pin-bump from 44); 44: measured 43.7 with openvibe-shared 4.190.0 (2026-11-10: the site name's dropdown, the footer's online strip, the balances pill); 36.2 openvibe-shared 4.22.0: the navbar's magnifier search button and More dropdown (search.js and loading.js load only when used); ~32.5 with the curated front page (numbers, sections, six questions and their JSON-LD; 2026-10-22); 27.4 with the AI briefs (2026-10-15)
    htmlBrotliKB: 9.5, // 9.5 openvibe-shared v4.547.0 (2026-12-27: the footer's look moved out of the HTML into the cached /shared/footer.css, Shared #1248: measured 8.9, lowered from 12.5); 12.5 openvibe-shared v4.492.0 (2026-12-23: measured 12.1, raised by pin-bump from 12); 12 openvibe-shared v4.479.0 (2026-12-21: measured 12, raised by pin-bump from 11.8); 11.8 (2026-12-16: CI measured 11.5 and 11.6 on the same commit: the page's live rows vary); 11.5 openvibe-shared v4.422.0 (2026-12-13: measured 11.5, raised by pin-bump from 11); 11 (2026-12-04: measured 10.6, the home's Trade v2 tabs); 10: measured 9.8 with openvibe-shared 4.190.0 (2026-11-10: the site name's dropdown, the footer's online strip, the balances pill); 9.1 with openvibe-shared 4.66.0: the mark with depth and motion, ov-fx loaded on request (2026-10-31); 8.9 with the phone pick block (the chips and the fold script, 2026-10-30); 8.6 with openvibe-shared 4.48.0 (the site switcher on the mark, the menu's Start tab and quick tools; Kit's touch hit areas and the phone navbar fix, 4.44-4.47.3); 7.7 with the curated front page; 6.2 before (4.7 before the showcase)
    jsFiles: 6,   // 6: the signed-out page's passkey enhancement (2026-11-11, related-origin passkeys); 5 before it (theme-loader, web-runtime, navbar, footer, boost, 2026-10-04)
    jsRawKB: 394.5, // 394.5: measured 394.1 KB raw with openvibe-shared 4.197.0 (2026-11-10: the menu's row of places, the You tab's row, the Sign in mark, the tooltip); 393: measured 392.5 KB raw with openvibe-shared 4.190.0 (2026-11-10: the site name's dropdown, the footer's online strip, the balances pill); 376.4: measured 376.3 KB raw with openvibe-shared 4.186.0 (2026-11-10: the mark's Working and Thinking states, the Dock and the menu as one sheet, bare controls styled by the loader); 375.1: measured 367.1 with openvibe-shared 4.161.0, plus room for 4.162.0–4.163.0, 2026-11-09
    jsBrotliKB: 94, // 94: measured 93.7 KB brotli with openvibe-shared 4.190.0 (2026-11-10: the site name's dropdown, the footer's online strip, the balances pill); 89.8: measured 89.7 KB brotli with openvibe-shared 4.186.0 (2026-11-10: the mark's Working and Thinking states, the Dock and the menu as one sheet, bare controls styled by the loader); 89.5: measured 87.5 with openvibe-shared 4.163.0, plus room for 4.162.0–4.163.0, 2026-11-09
    cssFiles: 3,   // 3 (trade.css, openvibe-shared showcase.css and footer.css: openvibe-shared v4.547.0 (2026-12-27: the footer's look moved out of the HTML into the cached /shared/footer.css, Shared #1248); 2 (trade.css, openvibe-shared showcase.css)
    cssRawKB: 104, // 104 openvibe-shared v4.554.0 (2026-12-27: measured 103.6, raised by pin-bump from 103.5); 103.5 openvibe-contracts v0.513.0 (2026-12-27: measured 103.2, raised by pin-bump from 103); 103 openvibe-shared v4.549.0 (2026-12-27: measured 102.7, raised by pin-bump from 102.5); 102.5 openvibe-shared v4.547.0 (2026-12-27: the footer's look moved out of the HTML into the cached /shared/footer.css, Shared #1248, 27.5 KB: measured 102, raised from 75.5); 75.5 (2026-12-26: measured 75.4 with the views count's dot after a row's time); 75 openvibe-shared v4.518.0 (2026-12-25: measured 74.8, raised by pin-bump from 74.5); 74.5 openvibe-shared v4.515.0 (2026-12-24: measured 74.5, raised by pin-bump from 74); 74 (2026-12-23: measured 73.7 with the home list links 44 x 44 px on touch, UI note #818, raised from 73.5); 73.5 (2026-12-22: measured 73.3 with the filings form filter as one phone strip, UI note #1117, raised from 73); 73 openvibe-shared v4.476.0 (2026-12-20: measured 72.6, raised by pin-bump from 72.5); 72.5 Task 129 (2026-12-16: measured 72.3 with Congress 44px filters/rows, raised from 72); 72, // 72 citations 44 px wide (2026-12-16: measured 71.6); // 71.5 (2026-12-16: measured 71.3 with the Congress and insider table links, Congress chips, pagination and rate-card taps, UI notes #504, #771, #818, #1115, #1116, #1187, #1492, #1540-#1544, #1566, #1567; #1585); 70 (2026-12-16: measured 69.9 with the instruments table's phone rows, UI note #1280); 69.5 (2026-12-16: measured 69.3 with the AI brief's citation taps, UI note #1459); 69 (2026-12-16: measured 68.8 with the market tables' tap areas, UI note #1331); 68.5 openvibe-shared v4.439.0 (2026-12-15: measured 68.4, raised by pin-bump from 68.3); 68.3 (2026-12-13: 44 px touch targets and the skip link on top, #469; CI measured 68.3); 67.5 (2026-12-06: the room kept for the AI brief that arrives on its own; CI measured 66.7; was 66.5); 66.5 openvibe-shared v4.345.0 (2026-11-28: measured 66.4, raised by pin-bump from 66); 66 rule-201 page top (Trade #320, 2026-11-18: measured 65.9, raised from 65.5); 65.5 openvibe-shared v4.291.0 (2026-11-17: measured 65.3, raised by pin-bump from 58); 58 openvibe-shared v4.256.0 (2026-11-14: measured 57.6, raised by pin-bump from 57); 57: measured 56.5 with the drawn arrow glyphs (design rule 169, 2026-11-14); 56 openvibe-shared v4.248.0 (2026-11-14: measured 55.8, raised by pin-bump from 53.5); 53.5 openvibe-shared v4.228.0 (2026-11-12: measured 53.4, raised by pin-bump from 49.6); 49.6: measured 44.6 with openvibe-shared 4.161.0, plus room for 4.162.0–4.163.0, 2026-11-09
    cssBrotliKB: 19.5, // 19.5 openvibe-shared v4.554.0 (2026-12-27: measured 19.3, raised by pin-bump from 19.2); 19.2 openvibe-shared v4.547.0 (2026-12-27: the footer's look moved out of the HTML into the cached /shared/footer.css, Shared #1248: measured 18.9, raised from 14.2); 14.2 (2026-12-26: measured 14 with the views count's dot after a row's time, raised from 13.9); 13.9 (2026-12-22: measured 13.7 with the filings form filter as one phone strip, UI note #1117, raised from 13.5); 13.5 (2026-12-16: measured 13.3 with the table links, Congress chips, pagination and rate-card taps, UI notes #504, #771, #818, #1115, #1116, #1187, #1492, #1540-#1544, #1566, #1567; #1585); 13 (2026-12-16: measured 12.9 with the citation taps); 12.8 (2026-12-16: measured 12.7, the same); 12.6 (2026-12-13: touch targets and skip link, #469; CI measured 12.6); 12.5 intros never clamped (2026-12-09: measured 12.1); 12 openvibe-shared v4.291.0 (2026-11-17: measured 11.8, raised by pin-bump from 10.5); 10.5 openvibe-shared v4.248.0 (2026-11-14: measured 10.1, raised by pin-bump from 10); 10 openvibe-shared v4.228.0 (2026-11-12: measured 9.7, raised by pin-bump from 9.5); 9.4 with the phone pick block and the folds (2026-10-30); 8.7 with openvibe-shared 4.48.0 (the site switcher on the mark, the menu's Start tab and quick tools; Kit's touch hit areas and the phone navbar fix, 4.44-4.47.3); 8.3 the home's phone rows and fold (2026-10-29); 6.3 with Shared 4.13.0 (2026-10-26: account links); ~5.3 with the front page (2026-10-22); 4.5 with the tablet table rule (1.3 before showcase.css)
    externalFiles: 1,   // 0
};

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

(async () => {
    // A database of its own (not the shared dev PGlite in data/pglite, and not whatever the caller's
    // DATABASE_URL names), so the measurement is the server on a fresh database and the run leaves nothing.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ov-budget-'));
    const pgliteDir = path.join(dir, 'pglite');
    const port = await freePort();
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], {
        cwd: path.join(__dirname, '..'),
        env: {
            ...process.env, PORT: String(port), HOST: '127.0.0.1', NODE_ENV: 'test',
            DATABASE_URL: '', DATABASE_DIRECT_URL: '', VALKEY_URL: '', TRADE_PGLITE_DIR: pgliteDir,
            TRADE_WORKER: 'off',
        },
        stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
    const base = `http://127.0.0.1:${port}`;
    try {
        let up = false;
        for (let i = 0; i < 150 && !up; i++) {
            up = await fetch(`${base}/api/health`).then((r) => r.ok).catch(() => false);
            if (!up) await new Promise((r) => setTimeout(r, 100));
        }
        assert.ok(up, `the server did not start:\n${stderr}`);
        assert.ok(fs.existsSync(pgliteDir), 'the server did not use the isolated database (TRADE_PGLITE_DIR)');
        const m = await measure({ base });
        const over = check(m, BUDGETS);
        assert.deepStrictEqual(over, [], format(m, over));
        console.log(format(m));
        console.log('perf budget: all checks passed');
    } finally {
        child.kill();
        fs.rmSync(dir, { recursive: true, force: true });
    }
})().catch((err) => { console.error(err); process.exitCode = 1; });
