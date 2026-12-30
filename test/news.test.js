'use strict';
/**
 * News (12-04; the owner: "track news on that … uses the AI features to keep constantly updated"): the people and
 * companies with fresh signals are searched through OpenVibe.Exchange (category news, free engines only), what the search
 * returned is kept with its source and date (only https, each once), a subject is searched again only after a few
 * hours, and the person, company and /news pages show it. A fake search; no request leaves the machine.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const quiet = { log() {}, warn() {}, error() {} };
const filing = (acc, owner, issuer, rows, { title = 'CEO' } = {}) => ({
    accession: acc, form: '4', filed: rows[0].date, accepted_at: null, period: rows[0].date, issuer,
    owners: [{ cik: owner.cik, name: owner.name, director: false, officer: true, title, ten_percent: false, other: false, other_text: null }], plan_10b5_1: false,
    rows: rows.map((r, i) => ({ seq: i, derivative: false, holding: false, security: 'Common Stock', direct: 'D', nature: null, underlying: null, exercise_price: null, expires: null, acquired: r.code === 'S' ? 'D' : 'A', ...r })),
});

(async () => {
    const asked = [];
    const ai = {
        enabled: true, WORKFLOW: 'trade.summarize_market_context', DONE: new Set(['succeeded']), FAILED: new Set(['failed']),
        async run() { throw new Error('not in this test'); }, async start() { throw new Error('no'); }, async get() { return null; },
        async search(body) {
            asked.push(body);
            const who = /Stark/.test(body.q) ? 'Tony Stark' : 'Acme';
            return { status: 200, ok: true, body: { results: [
                { title: `${who} sells shares as Acme rockets rally`, url: `https://news.example.com/${who.replace(/ /g, '-')}-sells`, published: '2026-09-21T10:00:00Z', excerpt: 'Filings show the sale was planned.' },
                { title: 'Not over https', url: 'http://plain.example.com/x' },
                { title: `${who} sells shares as Acme rockets rally`, url: `https://news.example.com/${who.replace(/ /g, '-')}-sells` },
            ] } };
        },
    };
    const t = await boot({ ai, log: quiet });
    const ago = (d) => new Date(t.clock.now() - d * 86400000).toISOString().slice(0, 10);
    const ACME = { cik: '0000099999', name: 'ACME ROCKETS INC', symbol: 'ACME' };
    await t.instrument({ symbol: 'ACME', name: 'Acme Rockets Inc.', cik: '99999' });
    await t.ctx.people.record(filing('0000000001-26-000002', { cik: '0001111111', name: 'STARK ANTHONY E' }, ACME, [{ code: 'S', date: ago(3), shares: 60000, price: 50, after: 40000 }]));

    await check('the people and companies with fresh signals are searched, on free engines, for news', async () => {
        const due = await t.ctx.news.due(6);
        assert.deepStrictEqual(due.map((s) => [s.kind, s.key]), [['person', 'ppl_0001111111'], ['issuer', '0000099999']]);
        assert.strictEqual(t.ctx.news.queryOf(due[0]), '"Anthony E Stark" ACME ROCKETS shares');
        const r = await t.ctx.worker.newsTick();
        assert.deepStrictEqual([r.searched, r.kept, r.failed], [2, 2, 0], JSON.stringify(r));
        assert.ok(asked.every((b) => b.category === 'news' && b.free_only === true), 'news, on free engines only');
        const again = await t.ctx.worker.newsTick();
        assert.strictEqual(again.searched, 0, 'not again within a few hours');
        t.clock.advance(7 * 3_600_000);
        assert.strictEqual((await t.ctx.worker.newsTick()).kept, 0, 'searched again later: the same story is kept once');
    });

    await check('the pages: a person\'s news, a company\'s, and /news; only https links, each once', async () => {
        const p = await t.get('/p/1111111-anthony-e-stark');
        assert.match(p.text, /<h2 id="pp-news">In the news<\/h2>/);
        assert.match(p.text, /<a href="https:\/\/news\.example\.com\/Tony-Stark-sells" rel="noopener nofollow ugc">Tony Stark sells shares as Acme rockets rally<\/a> <small>news\.example\.com · <time datetime="2026-09-21">2026-09-21<\/time>/);
        assert.ok(!/plain\.example\.com/.test(p.text));
        const i = await t.get('/i/ACME');
        assert.match(i.text, /<h3>In the news<\/h3>/);
        const n = await t.get('/news');
        assert.strictEqual(n.status, 200);
        assert.match(n.text, /about <a href="\/p\/1111111-anthony-e-stark">Anthony E Stark<\/a>/);
        const j = (await t.get('/api/v1/news')).json();
        assert.strictEqual(j.data.length, 2);
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
