'use strict';
/**
 * A company's page of official records is for search engines; the AI brief nobody reviewed is not (2026-12-06: 8,273 instrument
 * pages, not one ever indexable). The page carries no word of the brief, the brief has a noindex page of its own, and the
 * sitemap lists exactly the pages whose own robots tag says index.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const SUMMARY = 'Acme kept its margins while revenue rose on subscriptions.';
const POINT = 'Revenue grew against the year before.';

(async () => {
    const t = await boot();
    const robots = (r) => /<meta name="robots" content="([^"]*)">/.exec(r.text)[1];
    const sitemap = async () => [...(await t.get('/sitemaps/instruments.xml')).text.matchAll(/<loc>https:\/\/openvibe\.trade([^<]+)<\/loc>/g)].map((m) => m[1]);
    const acme = await t.instrument({ symbol: 'ACME', name: 'Acme Corp', cik: '1234567', exchange: 'NYSE' });
    const thin = await t.instrument({ symbol: 'THIN', name: 'Thin Corp', cik: '7654321', exchange: 'NYSE' });
    await t.instrument({ symbol: 'NONE', name: 'Nothing Corp', cik: '7654322', exchange: 'NYSE' });
    const seen = [];
    for (let i = 0; i < 6; i += 1) seen.push((await t.observe(acme, { metric: `figure.${i}`, value: String(100 + i), source_ref: `a${i}`, observed_at: t.iso(t.T0 - 60e3), retrieved_at: t.iso(t.T0) })).observation);
    for (let i = 0; i < 2; i += 1) await t.observe(thin, { metric: `figure.${i}`, value: '1', source_ref: `t${i}`, observed_at: t.iso(t.T0 - 60e3), retrieved_at: t.iso(t.T0) });
    const cites = JSON.stringify([{ kind: 'observation', id: seen[0].id }]);
    await t.ctx.store.db.prepare(`INSERT INTO trade_ai_briefs (id, instrument_id, summary, points, cites, gaps, as_of, inputs_hash, run_id, model, trigger, created_at)
        VALUES ('brf_records_test', ?, ?, ?, ?, '[]', ?, 'h', 'run', 'm', 'reader', ?)`).run(acme.id, SUMMARY, JSON.stringify([{ text: POINT, cites: JSON.parse(cites) }]), cites, t.T0, t.T0);

    await check('a page of records is indexable and has no word of the unreviewed brief', async () => {
        const r = await t.get('/i/ACME');
        assert.strictEqual(r.status, 200);
        assert.strictEqual(robots(r), 'index, follow');
        assert.strictEqual(r.headers.get('x-robots-tag'), 'index, follow');
        for (const words of [SUMMARY, POINT]) assert.ok(!r.text.includes(words), 'no AI text in the page');
        assert.ok(r.text.includes('data-brief="/i/ACME/brief?part=1"') && r.text.includes('AI-written, not reviewed by a person'), 'its place, labelled');
        assert.match(r.text, /<a rel="nofollow" href="\/i\/ACME\/brief">/, 'a link without JavaScript');
    });

    await check('the brief is on its own page, noindex, and its part is kept from crawlers', async () => {
        const own = await t.get('/i/ACME/brief');
        assert.strictEqual(own.status, 200);
        assert.match(robots(own), /^noindex/);
        assert.ok(own.text.includes(SUMMARY) && own.text.includes(POINT) && own.text.includes(`href="/i/ACME#${seen[0].id}"`), 'its citations lead to the company\'s page');
        const part = await t.get('/i/ACME/brief?part=1');
        assert.strictEqual(part.status, 200);
        assert.match(part.headers.get('x-robots-tag'), /^noindex/);
        assert.ok(part.text.startsWith('<section') && part.text.includes('id="ai-brief"') && part.text.includes(SUMMARY) && part.text.includes(`href="#${seen[0].id}"`));
        assert.match((await t.get('/robots.txt')).text, /^Disallow: \/i\/\*\/brief\?part$/m);
        assert.strictEqual((await t.get('/i/THIN/brief')).status, 404, 'no brief, no page');
        assert.strictEqual((await t.get('/i/NOPE/brief')).status, 404);
    });

    await check('too few records stay hidden, as before', async () => {
        for (const p of ['/i/THIN', '/i/NONE']) assert.strictEqual(robots(await t.get(p)), 'noindex, nofollow', p);
    });

    await check('the sitemap lists exactly the pages that say index', async () => {
        assert.deepStrictEqual(await sitemap(), ['/i/ACME']);
        for (const { instrument, decision } of await t.ctx.indexing.records()) assert.deepStrictEqual(decision, await t.ctx.indexing.decide(instrument), `${instrument.symbol}: one answer, read at once or alone`);
    });

    await check('a stated price that is no longer current takes the page out; a reference rate holds over a weekend', async () => {
        const eur = await t.instrument({ symbol: 'EURUSD', name: 'Euro in US dollars', kind: 'currency' });
        for (const i of [acme, eur]) for (let k = 0; k < 6; k += 1) await t.observe(i, { metric: `price.${k}`, value: '1.1', currency: 'USD', source_ref: `${i.symbol}${k}`, observed_at: t.iso(t.T0 - 60e3), retrieved_at: t.iso(t.T0) });
        assert.deepStrictEqual(await sitemap(), ['/i/ACME', '/i/EURUSD']);
        t.clock.advance(3 * 86_400_000);
        assert.deepStrictEqual(await sitemap(), ['/i/EURUSD']);
        assert.match(robots(await t.get('/i/ACME')), /^noindex/);
        t.clock.advance(3 * 86_400_000);
        assert.deepStrictEqual(await sitemap(), []);
    });

    await t.close();
    done();
})().catch((err) => { process.stderr.write(`${err.stack}\n`); process.exit(1); });
