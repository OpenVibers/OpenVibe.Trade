'use strict';
const assert = require('node:assert/strict');
const h = require('openvibe-shared/browser-harness');
const { BUILTIN_THEMES } = require('openvibe-shared/builtin-themes');
const { start } = require('./helpers/home-arrow-fixture');

(async () => {
    const fixture = await start();
    let browser;
    try {
        browser = await h.launch({});
        // coarse-link-hit: on a touch screen the trimmed labels made each short section link 14.5 px tall, so the
        // pointer-coarse tap (10 px above and below) reached only 34.5 px. The harness gives a 390 px page a touch screen,
        // so the phone pass measures that extent too.
        for (const width of [390, 1280]) for (const scheme of ['dark', 'light']) {
            const touch = width < 700;
            const context = await browser.newContext(), page = await h.openPage(browser, context, { width, height: 900 });
            const theme = BUILTIN_THEMES.find(t => t.id === (scheme === 'light' ? 'paper' : 'vibe'));
            await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('ov_theme',${JSON.stringify(JSON.stringify({ id: theme.id, variables: theme.variables }))});localStorage.setItem('ov_display',JSON.stringify({scheme:'manual',seasonal:'off',motion:'full'}));` });
            await page.goto(fixture.url);
            await page.evaluate('document.fonts.ready.then(()=>true)');
            assert.equal(await page.evaluate("matchMedia('(pointer: coarse)').matches"), touch, touch ? 'a touch screen' : 'a mouse');
            const links = await page.evaluate(`Array.from(document.querySelectorAll('.tr-more:has(svg),.tr-market-teaser a'), link => {
                // Open the real phone tab and any folded section before measuring its arrow.
                const part = link.closest('.ov-part'), parts = part && part.parentElement;
                if (part) { const radio = [...parts.querySelectorAll(':scope > .ov-parts-r')].find(r => r.value === part.dataset.part); if (radio) radio.click(); }
                for (let node = link.parentElement; node; node = node.parentElement) if (node.tagName === 'DETAILS') node.open = true;
                const label = link.querySelector('.tr-link-label'), glyph = link.querySelector('svg');
                const r = link.getBoundingClientRect(), g = glyph.getBoundingClientRect(), after = getComputedStyle(link, '::after');
                // The tap's reach: the link's own box, grown by its absolutely placed ::after where one is drawn.
                const tap = after.content !== 'none' && after.position === 'absolute'
                    ? Math.max(r.height, r.height - parseFloat(after.top) - parseFloat(after.bottom)) : r.height;
                link.scrollIntoView({ block: 'center' });
                const c = link.getBoundingClientRect(), at = document.elementFromPoint(c.left + c.width / 2, c.top + c.height / 2);
                return { label: label && label.textContent, width: g.width, height: g.height, short: link.classList.contains('tr-more'),
                    tap, hit: at === link || link.contains(at),
                    dy: g.y + g.height/2 - r.y - r.height/2, raw: [...link.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()),
                    trim: label && getComputedStyle(label).textBoxTrim };
            })`);
            assert(links.length >= 4, 'all populated home sections expose their arrow links');
            if (touch) assert(links.filter(link => link.short).length >= 4, 'the short section links are measured on a touch screen');
            for (const link of links) {
                assert(link.label && !link.raw, 'words have a separate measurable label cell');
                assert.equal(link.width, 14); assert.equal(link.height, 14);
                assert(Math.abs(link.dy) <= 1, 'glyph cell stays centred beside short and wrapped labels');
                assert.equal(link.trim, 'trim-both', 'font leading does not move the painted label from its cell');
                if (touch && link.short) {
                    assert(link.tap >= 44, `${link.label} reaches at least 44 px on a touch screen: ${link.tap}`);
                    assert.equal(link.hit, true, `a tap at the centre of ${link.label} reaches it`);
                }
            }
            assert(await page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), 'home links fit both widths');
            await page.close(); await context.dispose();
        }
        console.log('Trade home arrows have equal centred cells beside their labels in both themes and widths');
    } finally { if (browser) await browser.close(); await fixture.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
