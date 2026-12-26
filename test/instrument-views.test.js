'use strict';
/**
 * Views on every instrument (12-25, the owner: "add the views feature to everything else"): Media's one view store
 * through Shared's ov-views.js, never a counter of Trade's own.
 *   - every instrument row (the home's "Companies with something new" and /instruments, whatever its Latest cell
 *     shows) is a card: data-ov-view="trade:instrument:<id>" and a <span data-ov-view-count> after its time (on a
 *     phone the one under its symbol);
 *   - the instrument's page says it is opened on <main> (data-ov-view-open) and has its count in the meta line;
 *   - one ref per instrument, the one Search indexes it by (trade:instrument:<id>);
 *   - an archived instrument (on no list) and a private watchlist page carry neither.
 *   node test/run.js instrument-views
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const strip = (html) => html.replace(/<script[\s\S]*?<\/script>/g, '');
/** Each <tr …>…</tr> of the instruments table, with the ref it carries. */
const rows = (html) => [...strip(html).matchAll(/<table[^>]*class="data it-table"[^>]*>[\s\S]*?<\/table>/g)]
    .flatMap((m) => [...m[0].matchAll(/<tr([^>]*)>([\s\S]*?)<\/tr>/g)].filter((r) => r[2].includes('<td')))
    .map((r) => ({ ref: (/data-ov-view="([^"]+)"/.exec(r[1]) || [])[1] || null, body: r[2] }));

(async () => {
    const t = await boot();
    const acme = await t.instrument({ symbol: 'ACME', name: 'Acme Corp', exchange: 'NYSE' });
    await t.observe(acme, { metric: 'price.close', value: '10.50', source_ref: 'a', observed_at: t.iso(t.T0 - 60e3), retrieved_at: t.iso(t.T0) });
    const filer = await t.instrument({ symbol: 'FILR', name: 'Filer Inc', cik: '1234567' });
    t.sources.putItem({ canonical_url: 'https://www.sec.gov/Archives/edgar/data/1234567/000123456726000001/0001234567-26-000001-index.htm', title: 'FILER INC', summary: '10-K', published_at: '2026-09-22T10:00:00Z', retrieved_at: t.iso(t.T0) });
    await t.ctx.sync.run();
    const plain = await t.instrument({ symbol: 'PLN', name: 'Plain Co' });
    const old = await t.instrument({ symbol: 'OLD', name: 'Old Co' });
    await t.ctx.instruments.update(old, { status: 'archived' });
    const ref = (i) => `trade:instrument:${i.id}`;

    for (const p of ['/', '/instruments']) {
        await check(`${p}: every instrument row is a views card with its count place after the time`, async () => {
            const r = await t.get(p);
            assert.strictEqual(r.status, 200, r.text);
            const list = rows(r.text);
            assert.ok(list.length >= 3, `${p} lists the instruments`);
            const byRef = new Map(list.map((x) => [x.ref, x]));
            for (const i of [acme, filer, plain]) {
                const row = byRef.get(ref(i));
                assert.ok(row, `${p}: ${i.symbol}'s row carries data-ov-view="${ref(i)}"`);
                assert.strictEqual((row.body.match(/<span class="it-views-wide" data-ov-view-count><\/span>/g) || []).length, 1, `${p}: ${i.symbol}'s row has its count place after the time`);
                // A phone's place: under the symbol, where the row is taller anyway (trade.css shows one of the two).
                assert.match(row.body, /^\s*<td><a [^>]*><strong>[^<]+<\/strong><\/a><span class="it-views-sm" data-ov-view-count><\/span><\/td>/, `${p}: ${i.symbol}'s phone place`);
            }
            // The three Latest cells: the figure's label and time, the filing's time, the SEC list line; the number follows each.
            assert.match(byRef.get(ref(acme)).body, /<span class="muted">[^<]*<time[^>]*>[^<]*<\/time><span class="it-views-wide" data-ov-view-count><\/span><\/span>/);
            assert.match(byRef.get(ref(filer)).body, /filed <time[^>]*>[^<]*<\/time><span class="it-views-wide" data-ov-view-count><\/span><\/a>/);
            assert.match(byRef.get(ref(plain)).body, /on the SEC's company list<span class="it-views-wide" data-ov-view-count><\/span><\/span>/);
            assert.ok(list.every((x) => x.ref !== ref(old)), `${p}: the archived instrument is on no list`);
            assert.ok(!r.text.includes('data-ov-view-open'), `${p} shows no one item`);
        });
    }

    await check('/i/ACME: <main> says the page is that one instrument, and its meta line has the count', async () => {
        const r = await t.get('/i/ACME');
        assert.strictEqual(r.status, 200, r.text);
        const html = strip(r.text);
        assert.match(html, new RegExp(`<main id="main" data-ov-view-open="${ref(acme)}" class="page">`));
        assert.strictEqual((html.match(/data-ov-view-open=/g) || []).length, 1, 'one open per page');
        assert.match(html, new RegExp(`<p class="meta">[^\\n]*<span data-ov-view-count="${ref(acme)}"></span></p>`));
        assert.ok(!/data-ov-view="/.test(html), 'the page itself is no impression card');
        // The same ref as its row and as Search's index (owner trade, type instrument, its id).
        assert.ok(rows((await t.get('/instruments')).text).some((x) => x.ref === ref(acme)));
    });

    await check('/i/FILR: a company with only filings opens under its own ref', async () => {
        const r = await t.get('/i/FILR');
        assert.match(strip(r.text), new RegExp(`<main id="main" data-ov-view-open="${ref(filer)}"`));
    });

    await check('an archived instrument is counted for nobody and says no number', async () => {
        const r = await t.get('/i/OLD');
        assert.strictEqual(r.status, 200, 'an archived company keeps its page');
        const html = strip(r.text);
        assert.ok(!/data-ov-view/.test(html), 'no ref, no open, no count place');
    });

    await check('a private watchlist page carries no ref and no count place', async () => {
        const made = await t.get('/api/v1/watchlists', { as: t.alice, json: { name: 'Mine' } });
        assert.strictEqual(made.status, 201, made.text);
        const id = made.json().watchlist.id;
        await t.get(`/api/v1/watchlists/${id}/items/ACME`, { method: 'PUT', as: t.alice, json: {} });
        for (const p of [`/watchlists/${id}`, '/watchlists']) {
            const r = await t.get(p, { as: t.alice });
            assert.strictEqual(r.status, 200, r.text);
            assert.ok(r.text.includes('ACME'), `${p} lists ACME`);
            assert.ok(!/data-ov-view/.test(strip(r.text)), `${p}: nothing counted`);
        }
    });

    done();
})().catch((e) => { console.error(e); process.exit(1); });
