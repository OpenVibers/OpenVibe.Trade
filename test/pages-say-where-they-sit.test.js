'use strict';
/**
 * Public pages say where they sit and what they belong to (the owner, 12-27: pages say what they belong to; easy to
 * read for a program): the trail is on the page and in its structured data, the site's feeds are named in the head,
 * every date is a <time>, a person's page says it is a profile, and a company or a person links to what else OpenVibe
 * has on them in the HTML the server sends. A page kept out of the index says none of it.
 *   node test/pages-say-where-they-sit.test.js
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const audit = require('openvibe-shared/crawler-readability');

const BASE = 'https://openvibe.trade';
const quiet = { log() {}, warn() {}, error() {} };
/** A made-up Form 4 as parseSubmission returns one (test/people.test.js). */
const filing = (acc, owner, issuer, rows, { title = 'CEO', filed = rows[0].date } = {}) => ({
    accession: acc, form: '4', filed, accepted_at: null, period: rows[0].date,
    issuer: { cik: issuer.cik, name: issuer.name, symbol: issuer.symbol },
    owners: [{ cik: owner.cik, name: owner.name, director: false, officer: true, title, ten_percent: false, other: false, other_text: null }],
    plan_10b5_1: false,
    rows: rows.map((r, i) => ({ seq: i, derivative: false, holding: false, security: 'Common Stock', direct: 'D', nature: null, underlying: null, exercise_price: null, expires: null, acquired: r.code === 'S' ? 'D' : 'A', ...r })),
});
// What the public Search Fabric answers: rows on other sites, one on this site, one private.
const ROWS = [
    { url: 'https://openvibe.wiki/Acme_Corp', title: 'Acme Corp', type: 'wiki', snippet: 'The company and its rockets.' },
    { url: 'https://openvibe.community/p/acme-thread', title: 'A thread on Acme', type: 'thread' },
    { url: 'https://openvibe.news/stories/acme-launch', title: 'Acme launches a rocket', type: 'page' },
    { url: 'https://openvibe.trade/i/ACME', title: 'This page again', type: 'page' },
    { url: 'https://openvibe.pics/p/1?token=abc', title: 'A private picture', type: 'pic' },
];
const ACME = { cik: '0000099999', name: 'ACME ROCKETS INC', symbol: 'ACME' };
const CEO = { cik: '0001111111', name: 'STARK ANTHONY E' };
const PERSON = '/p/1111111-anthony-e-stark';

(async () => {
    const t = await boot({ log: quiet });
    const asked = [];
    t.ctx.relatedFetch = async (url) => { asked.push(url); return { ok: true, json: async () => ({ results: ROWS }) }; };
    const today = new Date(t.clock.now()).toISOString().slice(0, 10);
    const acme = await t.instrument({ symbol: 'ACME', name: 'ACME ROCKETS INC', cik: '99999', exchange: 'NYSE' });
    await t.ctx.people.record(filing('0000000001-26-000001', CEO, ACME, [{ code: 'S', date: today, shares: 60000, price: 50, after: 40000 }]));
    for (const [metric, value, period] of [['revenue', '100', '3 months to 2026-06-27'], ['net_income', '12', '3 months to 2026-06-27'], ['price.close', '50.00', null], ['eps', '1.20', '3 months to 2026-06-27']]) {
        await t.observe(acme, { metric, value, ...(period ? { period } : {}), source_ref: metric, observed_at: t.iso(t.T0 - 60e3), retrieved_at: t.iso(t.T0) });
    }
    t.sources.setSource('sec-xbrl-filings', { lastSuccessAt: t.iso(t.T0), staleAfterSec: 2700 });
    t.sources.putItem({ canonical_url: 'https://www.sec.gov/Archives/edgar/data/99999/000123456726000001/0001234567-26-000001-index.htm', title: 'ACME ROCKETS INC', summary: '10-K', published_at: '2026-09-22T10:00:00Z', retrieved_at: t.iso(t.T0) });
    await t.ctx.sync.run();

    const nodes = (text) => [...text.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
    const problemsOf = (text, path, type = 'page') => audit.page(text, { url: BASE + path, type }).problems.map((p) => p.code);
    const relatives = (text) => text.match(/<section class="ovrl" data-ov-related data-ov-ssr[\s\S]*?<\/section>/);

    for (const [path, names] of [
        ['/instruments', ['Trade', 'Companies and currencies']],
        ['/filings', ['Trade', 'Filings']],
        ['/people', ['Trade', 'People']],
        ['/insiders', ['Trade', 'People', 'Insider trades']],
        ['/signals', ['Trade', 'People', 'Signals']],
        ['/news', ['Trade', 'People', 'News']],
        ['/updates', ['Trade', 'What shipped']],
        ['/i/ACME', ['Instruments', 'ACME']],
    ]) {
        await check(path + ' shows its trail, names the feeds and carries the trail as BreadcrumbList', async () => {
            const page = await t.get(path);
            assert.strictEqual(page.status, 200, page.text.slice(0, 300));
            assert.match(page.text, /<nav class="ov-breadcrumbs" aria-label="Breadcrumb">/, 'the trail is on the page');
            assert.match(page.text, /<link rel="alternate" type="application\/rss\+xml"/, 'the head names the feeds');
            const crumbs = nodes(page.text).find((n) => n['@type'] === 'BreadcrumbList');
            assert.ok(crumbs, 'the page carries a BreadcrumbList');
            assert.deepStrictEqual(crumbs.itemListElement.map((i) => i.name), names);
            const problems = problemsOf(page.text, path);
            for (const code of ['no-breadcrumbs', 'no-feed-link', 'no-structured-data', 'date-not-time']) assert.ok(!problems.includes(code), path + ' is not named for ' + code + ': ' + problems.join(', '));
        });
    }

    await check('the home page writes its dates as <time>', async () => {
        const page = await t.get('/');
        assert.strictEqual(page.status, 200);
        const problems = problemsOf(page.text, '/', 'home');
        assert.ok(!problems.includes('date-not-time'), 'the home page is not named for date-not-time: ' + problems.join(', '));
    });

    await check('an instrument page links to what else OpenVibe has on it, in the HTML', async () => {
        const page = await t.get('/i/ACME');
        assert.strictEqual(page.status, 200);
        assert.match(page.text, /<link id="ov-related-css" rel="stylesheet" href="[^"]*\/shared\/ov-related\.css/);
        const section = relatives(page.text);
        assert.ok(section, 'the section is in the HTML the server sends');
        assert.strictEqual((section[0].match(/<li>/g) || []).length, 3, 'three rows on other sites');
        for (const href of ['https://openvibe.wiki/Acme_Corp', 'https://openvibe.community/p/acme-thread', 'https://openvibe.news/stories/acme-launch']) assert.ok(section[0].includes('href="' + href + '"'), 'links to ' + href);
        assert.ok(!section[0].includes('href="https://openvibe.trade'), 'never a card for this site');
        assert.ok(!section[0].includes('token='), 'never a link carrying a secret');
        assert.ok(asked.some((u) => u.startsWith('https://openvibe.network/api/frame/query?q=ACME%20ROCKETS')), 'the rows come from the public Search Fabric');
        assert.match(page.text, /<span class="obs-period">\(3 months to <time datetime="2026-06-27">2026-06-27<\/time>\)<\/span>/, 'a period is a <time>');
        const problems = problemsOf(page.text, '/i/ACME');
        assert.ok(!problems.includes('no-related-links'), 'the main content links to another OpenVibe site: ' + problems.join(', '));
        assert.ok(!problems.includes('date-not-time'), 'no date is written as text: ' + problems.join(', '));
    });

    await check("a person's page says it is a profile, where it sits, and what else OpenVibe has on them", async () => {
        const page = await t.get(PERSON);
        assert.strictEqual(page.status, 200);
        const ld = nodes(page.text);
        const profile = ld.find((n) => n['@type'] === 'ProfilePage');
        assert.ok(profile, 'the page says it is a ProfilePage');
        assert.deepStrictEqual([profile.name, profile.mainEntity['@type'], profile.mainEntity.name, profile.mainEntity.identifier], ['Anthony E Stark', 'Person', 'Anthony E Stark', 'SEC CIK 0001111111']);
        const crumbs = ld.find((n) => n['@type'] === 'BreadcrumbList');
        assert.deepStrictEqual(crumbs.itemListElement.map((i) => i.name), ['Trade', 'People', 'Anthony E Stark']);
        assert.match(page.text, /<link rel="alternate" type="application\/rss\+xml"/);
        assert.match(page.text, /<small>as of <time datetime="\d{4}-\d{2}-\d{2}">\d{4}-\d{2}-\d{2}<\/time><\/small>/, 'a holding date is a <time>');
        const section = relatives(page.text);
        assert.ok(section, 'the relatives are in the HTML the server sends');
        assert.strictEqual((section[0].match(/<li>/g) || []).length, 3);
        assert.ok(asked.some((u) => u.startsWith('https://openvibe.network/api/frame/query?q=Anthony%20E%20Stark')), 'the rows are asked for by the person\'s name');
        const problems = problemsOf(page.text, PERSON, 'profile');
        for (const code of ['no-breadcrumbs', 'no-feed-link', 'no-structured-data', 'date-not-time', 'no-related-links', 'wrong-type', 'schema-missing']) assert.ok(!problems.includes(code), 'the page is not named for ' + code + ': ' + problems.join(', '));
    });

    await check('a page kept out of the index says nothing to a search engine', async () => {
        for (const path of ['/insiders?side=sales', '/people?q=stark']) {
            const page = await t.get(path);
            assert.strictEqual(page.status, 200);
            assert.ok(!nodes(page.text).some((n) => n['@type'] === 'BreadcrumbList'), path + ' carries no BreadcrumbList');
            assert.ok(!relatives(page.text), path + ' shows no relatives');
        }
    });

    // The relatives are asked for alongside the page's own reads, not after them: the Search Fabric's answer is held until
    // one of the page's first reads (a company's insiders, a person's news) has started, and that read must find the
    // question already asked. Like a real fetch, the stand-in gives up when the page stops waiting (the 800 ms cap).
    const held = () => {
        let open = false; let release; const gate = new Promise((r) => { release = r; });
        const fetch = async (url, { signal } = {}) => {
            fetch.asked.push(url);
            if (!open) await new Promise((resolve, reject) => { gate.then(resolve); if (signal) signal.addEventListener('abort', () => reject(new Error('aborted'))); });
            return { ok: true, json: async () => ({ results: ROWS }) };
        };
        fetch.asked = [];
        return { fetch, open() { open = true; release(); } };
    };
    const during = (obj, name, gate, seen) => {
        const real = obj[name];
        obj[name] = async (...a) => { seen.push(gate.fetch.asked.length); gate.open(); return real.apply(obj, a); };
        return () => { obj[name] = real; };
    };

    await check("an instrument page asks for its relatives while it reads its own data, not after", async () => {
        // Five records and a current price, so the page is indexed and asks for its relatives (a page kept out
        // of the index asks nothing).
        const beta = await t.instrument({ symbol: 'BETA', name: 'BETA BOOSTERS INC', cik: '88888', exchange: 'NYSE' });
        for (const [metric, value, period] of [['revenue', '100', '3 months to 2026-06-27'], ['net_income', '12', '3 months to 2026-06-27'], ['price.close', '50.00', null], ['eps', '1.20', '3 months to 2026-06-27'], ['assets', '900', '3 months to 2026-06-27']]) {
            await t.observe(beta, { metric, value, ...(period ? { period } : {}), source_ref: 'beta-' + metric, observed_at: t.iso(t.T0 - 60e3), retrieved_at: t.iso(t.T0) });
        }
        const gate = held(); const seen = [];
        t.ctx.relatedFetch = gate.fetch;
        const undo = during(t.ctx.people, 'issuer', gate, seen);
        try {
            const page = await t.get('/i/BETA');
            assert.strictEqual(page.status, 200);
            assert.deepStrictEqual(seen, [1], 'the relatives were already being asked for when the page read its insiders');
            assert.ok(relatives(page.text), 'and their links are in the HTML');
        } finally { undo(); }
    });

    await check("a person's page asks for its relatives while it reads its own data, not after", async () => {
        const CFO = { cik: '0002222222', name: 'POTTS VIRGINIA' };
        await t.ctx.people.record(filing('0000000001-26-000002', CFO, ACME, [{ code: 'S', date: today, shares: 1000, price: 50, after: 9000 }], { title: 'CFO' }));
        const gate = held(); const seen = [];
        t.ctx.relatedFetch = gate.fetch;
        const undo = during(t.ctx.news, 'forPerson', gate, seen);
        try {
            const page = await t.get('/p/2222222-virginia-potts');
            assert.strictEqual(page.status, 200, page.text.slice(0, 300));
            assert.deepStrictEqual(seen, [1], 'the relatives were already being asked for when the page read the news');
            assert.ok(relatives(page.text), 'and their links are in the HTML');
        } finally { undo(); }
    });

    await check('/instruments decides how it is indexed once', async () => {
        const seo = require('openvibe-publishing/seo');
        const real = seo.evaluate; let n = 0;
        seo.evaluate = (input, ...rest) => { if (input && input.canonicalUrl === BASE + '/instruments') n++; return real.call(seo, input, ...rest); };
        try {
            const page = await t.get('/instruments');
            assert.strictEqual(page.status, 200);
            assert.strictEqual(n, 1);
        } finally { seo.evaluate = real; }
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
