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
const { parse, check: checkPages } = require('../scripts/frame-themes');

const ORIGIN = 'https://openvibe.trade';
const unescape = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, '\'').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

// The page as a browser holds it, as far as the probe and TradingView's picker look: <html>'s mode, its iframes (a frame
// that is replaced takes its place), and the inline picker scripts run in order. Other scripts are not run.
function page(body, mode, { picker = true, ready = 'complete' } = {}) {
    const html = { getAttribute: (n) => (n === 'data-theme-mode' ? mode : n === 'data-theme' ? (mode === 'light' ? 'bright' : mode ? 'vibe' : null) : null) };
    const frames = [];
    const parent = { replaceChild: (n, o) => { frames[frames.indexOf(o)] = n; } };
    const frame = (a) => ({
        a, parentNode: parent,
        getAttribute: (n) => (n in a ? a[n] : null),
        setAttribute: (n, v) => { a[n] = v; },
        cloneNode: () => frame({ ...a }),
    });
    const document = { readyState: ready, documentElement: html, querySelectorAll: (sel) => (sel === 'iframe' ? frames : sel === 'iframe[data-tv-light]' ? frames.filter((f) => 'data-tv-light' in f.a) : []) };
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
        // One stray % elsewhere in the address must not hide the theme: before, the whole address stayed encoded and a dark chart was "unknown".
        const tvDark = tv.priceOf('AAPL').toString().match(/ src="([^"]+)"/)[1].replace(/&amp;/g, '&');
        assert.strictEqual(askedTheme(tvDark.replace('?locale=en', '?locale=en&label=100%')), 'dark', 'a stray % in the query');
        assert.strictEqual(askedTheme('https://x.example/w?a=%E0%A4#%E0%7B%22colorTheme%22%3A%22dark%22%7D'), 'dark', 'an escape run that is not UTF-8');
        assert.strictEqual(askedTheme('https://x.example/w?title=caf%C3%A9&theme=light'), 'light');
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
        assert.strictEqual(page(body, 'light', { ready: 'loading' }).probe().ready, 'loading', 'the probe says when the page is still loading');
        assert.strictEqual(page(body, 'light').probe().ready, 'complete');
    });

    await check('the script: Bright on /stocks and /i/AAPL at 390 and 1280 unless told otherwise', async () => {
        assert.deepStrictEqual(parse([]), { base: 'http://127.0.0.1:4860', theme: 'bright', paths: ['/stocks', '/i/AAPL'], widths: [390, 1280] });
        const o = parse(['https://openvibe.trade/markets', '--theme', 'Paper', '--paths', '/markets']);
        assert.deepStrictEqual([o.base, o.theme, o.paths], ['https://openvibe.trade', 'paper', ['/markets']]);
        assert.throws(() => parse(['--theme', 'x;y']), /not a theme id/);
        assert.throws(() => parse(['--paths', ',']), /no path to check/, 'an empty list checks nothing, so it cannot pass');
        assert.throws(() => parse(['--paths', 'stocks']), /not a path/, 'stocks would be http://127.0.0.1:4860stocks');
        assert.throws(() => parse(['https://openvibe.trade', '--paths', '//evil.example/x']), /not a path/, 'another site is not this one');
    });

    // The script's loop as Chrome answers it: each path gets what the stand-in says (the harness's state.doc and the probe's read).
    async function runScript(answers, theme = 'bright') {
        const lines = [];
        const browser = { newContext: async () => ({ dispose: async () => {} }), close: async () => {} };
        const open = async () => {
            const state = { doc: null };
            let seen = null;
            return {
                state, send: async () => ({}), close: async () => {},
                goto: async (url) => { const a = answers[new URL(url).pathname]; state.doc = a.doc; seen = a.seen; return a.settled !== false; },
                evaluate: async () => seen,
            };
        };
        const r = await checkPages(parse(['http://127.0.0.1:4860', '--theme', theme, '--paths', Object.keys(answers).join(',')]), { browser, open, log: (l) => lines.push(l) });
        return { ...r, lines };
    }

    await check('the script: a page that did not load, or did not take the theme, is never a pass', async () => {
        const blank = { ready: 'complete', theme: '', mode: null, frames: [] };
        const good = { ready: 'complete', theme: 'bright', mode: 'light', frames: [{ title: 'c', host: 'www.tradingview-widget.com', asked: 'light' }] };
        const ok = { status: 200 };
        // Nothing listening: Chrome's error page, no theme, no frame.
        let r = await runScript({ '/stocks': { doc: { status: null, error: 'net::ERR_CONNECTION_REFUSED' }, seen: blank } });
        assert.deepStrictEqual([r.bad, r.failed], [0, 2], 'refused at 390 and 1280');
        assert.match(r.lines.join('\n'), /did not load: net::ERR_CONNECTION_REFUSED/);
        r = await runScript({ '/stocks': { doc: { status: 500 }, seen: { ...blank, theme: 'bright', mode: 'light' } }, '/i/AAPL': { doc: { status: 404 }, seen: { ...blank, theme: 'bright', mode: 'light' } } });
        assert.deepStrictEqual([r.bad, r.failed], [0, 4], 'a 5xx and a 404 show no chart to check');
        r = await runScript({ '/stocks': { doc: null, seen: blank } });
        assert.strictEqual(r.failed, 2, 'no answer at all');
        // Loaded, but no theme loader ran and there is no frame: the page did not take the theme.
        r = await runScript({ '/stocks': { doc: ok, seen: blank } });
        assert.deepStrictEqual([r.bad, r.failed], [2, 0]);
        assert.match(r.lines.join('\n'), /the page shows no theme, not bright/);
        r = await runScript({ '/stocks': { doc: ok, seen: { ...good, theme: 'frost', mode: 'dark', frames: [] } } });
        assert.deepStrictEqual([r.bad, r.failed], [2, 0], 'another theme than the one asked for');
        // A 200 whose body is still arriving when goto gives up (a slow server): the head took the theme, the chart below is not
        // there yet. Before, that read as "no frame from another site" and passed; seen in Chrome with a server that stalls 20 s.
        r = await runScript({ '/stocks': { doc: ok, settled: false, seen: { ...good, ready: 'loading', frames: [] } } });
        assert.deepStrictEqual([r.bad, r.failed], [0, 2], 'a page still loading was not checked');
        assert.match(r.lines.join('\n'), /did not load: the page was still loading when the wait ran out/);
        r = await runScript({ '/stocks': { doc: ok, seen: null } });
        assert.deepStrictEqual([r.bad, r.failed], [0, 2], 'nothing read from the page');
        // A page that is parsed but whose network never went quiet has every frame in it: it is checked.
        r = await runScript({ '/stocks': { doc: ok, settled: false, seen: { ...good, ready: 'interactive' } } });
        assert.deepStrictEqual([r.bad, r.failed], [0, 0]);
        r = await runScript({ '/stocks': { doc: ok, seen: good }, '/i/AAPL': { doc: { status: 200 }, seen: good } });
        assert.deepStrictEqual([r.bad, r.failed], [0, 0], 'Bright with a light chart passes');
    });

    await done(t);
})();
