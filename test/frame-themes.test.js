'use strict';
/**
 * The colour check sees embedded frames (plan 230, #1085): a frame from another site is out of a colour tool's reach, so
 * a navy TradingView chart in a white Bright page went unflagged. The probe (server/render/frame-check.js) reads the
 * theme each frame asks for in its address and sets it beside the page's mode. Here it runs on the real /stocks and
 * /i/AAPL as served, in a small page model: in Bright it flags the dark chart as served, and passes once the page's own
 * picker has swapped it; a foreign chart stuck on dark is flagged; a frame that names no theme is "unknown".
 *   node test/frame-themes.test.js
 */
const assert = require('assert');
const vm = require('vm');
const { boot, check, done } = require('./helpers/boot');
const { askedTheme, PROBE, judge, flagged, format } = require('../server/render/frame-check');
const tv = require('../server/render/tradingview');
const { parse } = require('../scripts/frame-themes');

const ORIGIN = 'https://openvibe.trade';
const unescape = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, '\'').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

// The page as a browser holds it, as far as the probe and TradingView's picker look: <html>'s mode, its iframes (a frame
// that is replaced takes its place), and the inline picker scripts run in order. Other scripts are not run.
function page(body, mode, { picker = true } = {}) {
    const html = { getAttribute: (n) => (n === 'data-theme-mode' ? mode : n === 'data-theme' ? (mode === 'light' ? 'bright' : mode ? 'vibe' : null) : null) };
    const frames = [];
    const parent = { replaceChild: (n, o) => { frames[frames.indexOf(o)] = n; } };
    const frame = (a) => ({
        a, parentNode: parent,
        getAttribute: (n) => (n in a ? a[n] : null),
        setAttribute: (n, v) => { a[n] = v; },
        cloneNode: () => frame({ ...a }),
    });
    const document = { documentElement: html, querySelectorAll: (sel) => (sel === 'iframe' ? frames : sel === 'iframe[data-tv-light]' ? frames.filter((f) => 'data-tv-light' in f.a) : []) };
    const window = { document, location: { href: `${ORIGIN}/`, origin: ORIGIN }, URL, addEventListener() {} };
    window.window = window;
    vm.createContext(window);
    for (const part of String(body).split(/(<iframe\b[^>]*>|<script>[\s\S]*?<\/script>)/)) {
        if (part.startsWith('<iframe')) {
            const a = {};
            for (const m of part.matchAll(/ ([\w-]+)="([^"]*)"/g)) a[m[1]] = unescape(m[2]);
            frames.push(frame(a));
        } else if (picker && part === `<script>${tv.THEMED}</script>`) vm.runInContext(tv.THEMED, window);
    }
    // Plain JSON back, as DevTools' returnByValue gives it.
    return { probe: () => JSON.parse(JSON.stringify(vm.runInContext(PROBE, window))), frames };
}

(async () => {
    await check('the theme a frame asks for, read from its address', async () => {
        assert.strictEqual(askedTheme(tv.priceOf('AAPL').toString().match(/ src="([^"]+)"/)[1].replace(/&amp;/g, '&')), 'dark', 'TradingView: colorTheme in the JSON after the #');
        assert.strictEqual(askedTheme('https://www.tradingview-widget.com/embed-widget/hotlists/?locale=en#%7B%22colorTheme%22%3A%22light%22%7D'), 'light');
        assert.strictEqual(askedTheme('https://charts.example/embed?symbol=AAPL&theme=Dark'), 'dark');
        assert.strictEqual(askedTheme('https://player.example/v/1?color_scheme=light'), 'light');
        assert.strictEqual(askedTheme('https://maps.example/embed?q=themeless'), null, 'no theme named');
        assert.strictEqual(askedTheme('https://x.example/?theme=darkest'), null, 'not a theme it knows');
        assert.strictEqual(askedTheme('https://x.example/#%E0%A4%A'), null, 'a broken escape is no error');
    });

    const t = await boot();
    await t.instrument({ symbol: 'AAPL', name: 'Apple Inc.', cik: '320193' });
    const PAGES = { '/stocks': (await t.get('/stocks')).text, '/i/AAPL': (await t.get('/i/AAPL')).text };

    await check('/stocks and /i/AAPL in Bright: the dark chart as served is flagged, the picked one passes', async () => {
        for (const [p, body] of Object.entries(PAGES)) {
            const served = page(body, 'light', { picker: false }).probe();
            const tvRows = judge(served).filter((r) => r.host === 'www.tradingview-widget.com');
            assert.ok(tvRows.length >= 1, `${p}: TradingView's frame is seen`);
            assert.ok(tvRows.every((r) => r.asked === 'dark' && r.verdict === 'mismatch'), `${p}: a dark chart in Bright is a mismatch`);
            assert.ok(flagged(judge(served)).length >= 1, `${p}: and flagged`);
            assert.match(format(`1280 ${p}`, served), /www\.tradingview-widget\.com asks dark {2}MISMATCH/);

            const picked = page(body, 'light').probe();
            assert.strictEqual(picked.mode, 'light');
            assert.deepStrictEqual(flagged(judge(picked)), [], `${p}: Bright, after the page's picker, nothing is flagged`);
            assert.ok(judge(picked).some((r) => r.asked === 'light' && r.verdict === 'match'), `${p}: the light chart matches`);

            assert.deepStrictEqual(flagged(judge(page(body, 'dark').probe())), [], `${p}: Vibe passes as served`);
            const bare = judge(page(body, null).probe());
            assert.ok(bare.length && bare.every((r) => r.verdict === 'no page mode'), `${p}: no theme loader, nothing to judge, and said so`);
        }
    });

    await check('a foreign chart stuck on dark is flagged; its own frames and a frame naming no theme are not', async () => {
        const body = [
            '<iframe src="https://charts.example/w?theme=dark" title="Other chart"></iframe>',
            '<iframe src="/embed/brief" title="Our own"></iframe>',
            `<iframe src="${ORIGIN}/i/AAPL/brief" title="Ours, absolute"></iframe>`,
            '<iframe src="https://maps.example/embed?q=x" title="A map"></iframe>',
            '<iframe src="about:blank" title="Blank"></iframe>',
        ].join('');
        const rows = judge(page(body, 'light').probe());
        assert.deepStrictEqual(rows.map((r) => [r.host, r.asked, r.verdict]), [['charts.example', 'dark', 'mismatch'], ['maps.example', null, 'unknown']]);
        assert.deepStrictEqual(flagged(rows).map((r) => r.title), ['Other chart']);
        assert.match(format('390 /x', { theme: 'bright', mode: 'light', frames: [] }), /no frame from another site/);
    });

    await check('the script: Bright on /stocks and /i/AAPL at 390 and 1280 unless told otherwise', async () => {
        assert.deepStrictEqual(parse([]), { base: 'http://127.0.0.1:4860', theme: 'bright', paths: ['/stocks', '/i/AAPL'], widths: [390, 1280] });
        const o = parse(['https://openvibe.trade/markets', '--theme', 'Paper', '--paths', '/markets']);
        assert.deepStrictEqual([o.base, o.theme, o.paths], ['https://openvibe.trade', 'paper', ['/markets']]);
        assert.throws(() => parse(['--theme', 'x;y']), /not a theme id/);
    });

    await done(t);
})();
