'use strict';
/**
 * News about members of Congress (12-05): the members who reported trades in the last two weeks are searched through
 * OpenVibe Exchange like insiders and companies (category news, free engines only, the most trades first), what the
 * search returned is kept once, and the member's page, its JSON and /news show it, linked back to the member. Two real
 * House reports; a fake search; no request leaves the machine.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { boot, check, done } = require('./helpers/boot');
const { parseIndex } = require('../server/clients/house');

const fx = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', 'house', n), 'utf8');
const quiet = { log() {}, warn() {}, error() {} };

(async () => {
    const asked = [];
    const ai = {
        enabled: true, WORKFLOW: 'trade.summarize_market_context', DONE: new Set(['succeeded']), FAILED: new Set(['failed']),
        async run() { throw new Error('not in this test'); }, async start() { throw new Error('no'); }, async get() { return null; },
        async search(body) {
            asked.push(body);
            const who = (body.q.match(/^"([^"]+)"/) || [])[1] || 'someone';
            return { status: 200, ok: true, body: { results: [
                { title: `${who} discloses new stock trades`, url: `https://news.example.com/${who.replace(/ /g, '-').toLowerCase()}`, published: '2026-12-08T10:00:00Z', excerpt: 'A periodic transaction report shows…' },
            ] } };
        },
    };
    const house = {
        reportUrl: (year, id) => `https://clerk.test/${year}/${id}.pdf`,
        async index(year) { return year === 2026 ? parseIndex(fx('2026FD.xml')) : []; },
        async report(year, id) { return { 20037952: fx('ptr-stocks.txt'), 20036879: fx('ptr-ranges.txt') }[id] || ''; },
    };
    const t = await boot({ log: quiet, house, senate: null, ai });
    t.clock.advance(Date.parse('2026-12-10T12:00:00Z') - t.T0);
    await t.ctx.congress.tick({ perTick: 8 });
    const hageman = (await t.ctx.congress.members({ days: 90 })).find((m) => m.member.name === 'Harriet Hageman').member;

    await check('members who reported trades lately are searched for news, the most trades first, once in a while', async () => {
        const due = (await t.ctx.news.due(6)).filter((s) => s.kind === 'congress');
        assert.deepStrictEqual(due.map((s) => s.name), ['Harriet Hageman', 'Sheri Biggs']);
        assert.strictEqual(t.ctx.news.queryOf(due[0]), '"Harriet Hageman" representative stock trades');
        assert.strictEqual(t.ctx.news.queryOf({ kind: 'congress', name: 'Tim Sheehy', chamber: 'senate' }), '"Tim Sheehy" senator stock trades');
        const r = await t.ctx.worker.newsTick();
        assert.strictEqual(r.failed, 0);
        assert.ok(asked.some((b) => b.q.startsWith('"Harriet Hageman"') && b.category === 'news' && b.free_only === true));
        assert.deepStrictEqual((await t.ctx.news.due(6)).filter((s) => s.kind === 'congress'), [], 'not again within a few hours');
    });

    await check('a member\'s page, its JSON and /news show their news', async () => {
        const page = await t.get(`/congress/${hageman.id}-harriet-hageman`);
        assert.match(page.text, /<h2 id="cg-news">In the news<\/h2>/);
        assert.match(page.text, /<a href="https:\/\/news\.example\.com\/harriet-hageman" rel="noopener nofollow ugc">Harriet Hageman discloses new stock trades<\/a>/);
        const json = (await t.get(`/congress/${hageman.id}-harriet-hageman.json`)).json();
        assert.deepStrictEqual(json.news.map((n) => [n.subject.kind, n.source, n.published]), [['congress', 'news.example.com', '2026-12-08']]);
        const all = await t.get('/news');
        assert.match(all.text, new RegExp(`about <a href="/congress/${hageman.id}-harriet-hageman">Harriet Hageman</a>`));
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
