'use strict';
/**
 * Searched titles and discovery alignment (M6-1): the layout's fallback title/description carry the words
 * people search for (insider trades, SEC filings) instead of "sourced market information"; a long page
 * title (an instrument's symbol and company name) keeps its full name in the title fields instead of
 * losing the site suffix — and part of the name — to the 60-char clip; and llms-full.txt titles match the
 * HTML titles the routes actually serve (home, games, insiders, filings, stocks). The per-route HTML
 * titles live in server/http/pages.js (held by Trade #517) and are unchanged here.
 */
delete process.env.NODE_USE_ENV_PROXY;
process.env.NO_PROXY = '127.0.0.1,localhost';
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { renderPage, SITE_SUMMARY } = require('../server/render/layout');

const decode = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const titleOf = (html) => decode((html.match(/<title>([^<]*)<\/title>/) || [])[1] || '');
const metaOf = (html, name) => decode((html.match(new RegExp(`<meta (?:name|property)="${name}" content="([^"]*)"`)) || [])[1] || '');

const config = { baseUrl: 'https://openvibe.trade' };
const decision = { indexable: true, index: true };
const page = (o) => String(renderPage({ decision, config, viewer: { kind: 'anonymous' }, path: '/', body: '<p>x</p>', ...o }));

(async () => {
    await check('fallback title and description carry the searched words', () => {
        const html = page({});
        assert.strictEqual(titleOf(html), 'Insider Trades, SEC Filings & Market Prices');
        assert.ok(titleOf(html).length <= 60, `fallback title too long (${titleOf(html).length})`);
        const desc = metaOf(html, 'description');
        assert.ok(desc.startsWith('Insider trades, Congress trades, SEC filings and the numbers in them'), desc);
        assert.ok(desc.length <= 160, `fallback description too long (${desc.length})`);
    });

    await check('a short title still carries the site suffix in HTML, OG and Twitter', () => {
        const html = page({ title: 'Companies and currencies' });
        assert.strictEqual(titleOf(html), 'Companies and currencies · OpenVibe.Trade');
        assert.strictEqual(metaOf(html, 'og:title'), titleOf(html));
        assert.strictEqual(metaOf(html, 'twitter:title'), titleOf(html));
    });

    const LONG_TITLE = 'ZZZZ — A Very Long Company Name Holdings Corporation Inc';
    assert.ok(LONG_TITLE.length > 45 && LONG_TITLE.length <= 60, `fixture title ${LONG_TITLE.length} chars: suffix cannot fit but the title itself can`);
    await check('a long title keeps the full name and label space instead of a clipped suffix', () => {
        const html = page({ title: LONG_TITLE });
        assert.strictEqual(titleOf(html), LONG_TITLE);
        assert.strictEqual(metaOf(html, 'og:title'), LONG_TITLE);
        assert.strictEqual(metaOf(html, 'twitter:title'), LONG_TITLE);
        assert.ok(titleOf(html).length <= 60, 'long title within 60 chars');
    });

    const t = await boot();
    try {
        await check('served instrument page with a long company name keeps the full title', async () => {
            const name = 'A Very Long Company Name Holdings Corporation Inc';
            await t.instrument({ symbol: 'ZZZZ', name });
            const r = await t.get('/i/ZZZZ');
            assert.strictEqual(r.status, 200);
            assert.strictEqual(titleOf(r.text), `ZZZZ — ${name}`);
            assert.strictEqual(metaOf(r.text, 'og:title'), `ZZZZ — ${name}`);
            assert.strictEqual(metaOf(r.text, 'twitter:title'), `ZZZZ — ${name}`);
        });

        await check('llms-full titles match the HTML titles the routes serve', async () => {
            const full = await t.get('/llms-full.txt');
            assert.strictEqual(full.status, 200);
            for (const title of ['The markets and the people moving them', 'Game economies: in-game prices', 'Insider trades as they are filed', 'SEC filings as they arrive', 'Stocks: the most traded, up and down the most']) {
                assert.ok(full.text.includes(title), `llms-full carries served title: ${title}`);
            }
            assert.ok(!full.text.includes('OpenVibe.Trade home\n'), 'no bare home label remains');
        });

        await check('the llms summary leads with the searched market words', async () => {
            assert.ok(SITE_SUMMARY.startsWith('Insider trades, Congress stock trades'), SITE_SUMMARY);
            const llms = await t.get('/llms.txt');
            assert.strictEqual(llms.status, 200);
            assert.ok(llms.text.includes(`> ${SITE_SUMMARY}`), 'served summary is the layout summary verbatim');
            assert.ok(/insider trades/i.test(llms.text) && /SEC filings/i.test(llms.text), 'served summary carries the searched words');
        });
    // Follow-up to #531: the home description clipped its disclaimer at 160, and
    // the filings Markdown twin dropped the ?form= filter (the agent layer passes
    // { query }, which renderPublicPage ignored).
    const { createAgentPages } = require('../server/agent-pages');
    const { firstQuery } = require('../server/first-query');
    const parseQuery = t.app.get('query parser fn');
    const HOME_DESC = 'Insider and Congress trades, gold, silver and crypto prices, and SEC filings. Information only — not investment advice; no trading here.';
    await check('the served home description fits 160 with the full disclaimer', async () => {
        const home = await t.get('/');
        assert.strictEqual(home.status, 200);
        assert.strictEqual(metaOf(home.text, 'description'), HOME_DESC);
        assert.strictEqual(metaOf(home.text, 'og:description'), HOME_DESC);
        assert.strictEqual(metaOf(home.text, 'twitter:description'), HOME_DESC);
        assert.ok(HOME_DESC.length <= 160, `home description too long (${HOME_DESC.length})`);
    });

    await check('the filings Markdown twin carries the ?form= filter', async () => {
        let seenQuery = null;
        const fakeRouter = { handle(req, res) { seenQuery = req.query; res.send('<h1>filings</h1>'); } };
        const out = await createAgentPages({ router: fakeRouter, parseQuery }).renderPublicPage('/filings', { query: new URLSearchParams('form=8-K') });
        assert.ok(out && out.html.includes('filings'), 'twin rendered');
        assert.strictEqual(seenQuery && seenQuery.form, '8-K', 'twin request carried the form filter');
    });

    await check('Markdown twins keep HTML parity: repeated params first-wins, errors and redirects are no twin', async () => {
        let seen = null;
        const r1 = { handle(req, res) { seen = req.query; res.send('<h1>x</h1>'); } };
        await createAgentPages({ router: r1, parseQuery }).renderPublicPage('/filings', { query: new URLSearchParams('form=8-K&form=10-K&page=2&page=1') });
        assert.strictEqual(firstQuery(seen.form), '8-K', 'repeated form takes the first value, like the HTML handler');
        assert.strictEqual(firstQuery(seen.page), '2', 'repeated page takes the first value, like the HTML handler');

        const r2 = { handle(req, res) { res.status(404).send('<h1>not found</h1>'); } };
        const out2 = await createAgentPages({ router: r2, parseQuery }).renderPublicPage('/filings', { query: new URLSearchParams('page=99999') });
        assert.strictEqual(out2, null, 'an out-of-range (404) render is no twin, so the twin request 404s like HTML');

        const r3 = { handle(req, res) { res.redirect(301, '/instruments?page=2'); } };
        const out3 = await Promise.race([
            createAgentPages({ router: r3, parseQuery }).renderPublicPage('/', { query: new URLSearchParams('page=2') }),
            new Promise((_, rej) => setTimeout(() => rej(new Error('twin render stalled on a redirect')), 5000)),
        ]);
        assert.strictEqual(out3, null, 'a redirecting render is no twin, so the twin request redirects like HTML');
    });

    await check('the head twin link preserves the filter query', async () => {
        const html = page({ path: '/filings?form=8-K&page=2', canonical: 'https://openvibe.trade/filings' });
        assert.ok(html.includes('href="https://openvibe.trade/filings.md?form=8-K&amp;page=2"'), 'head twin link carries form and page');
    });

    await check('served filings and their three Markdown forms use the same filter, pagination and status', async () => {
        const instrument = await t.instrument({ symbol: 'EXAMPLE', name: 'Fictional filing test company' });
        const db = t.ctx.store.db;
        const insert = db.prepare('INSERT INTO trade_source_documents (id, instrument_id, source_key, source_item_id, source_revision, kind, form_type, title, accession, url, published_at, retrieved_at, first_seen_at, recorded_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
        const names = (kind, start = 1, last = 54) => Array.from({ length: last - start + 1 }, (_, i) => 'TEST' + kind + String(i + start).padStart(3, '0'));
        await db.tx(async () => {
            for (const [form, kind] of [['8-K', '8K'], ['10-K', '10K']]) {
                for (const [index, title] of names(kind).entries()) {
                    const stamp = t.clock.now() - index * 60000 - (kind === '10K' ? 1000 : 0);
                    await insert.run('doc-' + title, instrument.id, 'edgar', 'src-' + title, 1, 'filing', form, title, 'ref-' + title, 'https://records.fixture.example/' + title, stamp, stamp, stamp, stamp, stamp);
                }
            }
        });

        const head = await t.get('/filings?form=8-K&page=2');
        assert.strictEqual(head.status, 200);
        assert.ok(head.text.includes('href="https://openvibe.trade/filings.md?form=8-K&amp;page=2"'), 'served head twin link carries form and page');
        assert.ok(String(head.headers.get('link') || '').includes('<https://openvibe.trade/filings.md?form=8-K&page=2>; rel="alternate"; type="text/markdown"'), 'served HTTP Link carries form and page');

        const transports = [
            (q) => ['/filings?' + q, {}],
            (q) => ['/filings.md?' + q, {}],
            (q) => ['/filings?format=markdown&' + q, {}],
            (q) => ['/filings?' + q, { headers: { Accept: 'text/markdown' } }],
        ];
        const first8 = names('8K', 1, 50);
        const last8 = names('8K', 51);
        const last10 = names('10K', 51);
        const allFirst = names('8K', 1, 25).flatMap((n, i) => [n, names('10K', i + 1, i + 1)[0]]);
        const cases = [
            ['form=8-K', 200, first8],
            ['form=8-K&page=2', 200, last8],
            ['form=8-K&form=10-K&page=2&page=1', 200, last8],
            ['form=&form=10-K&page=1&page=2', 200, allFirst],
            ['form=10-k&page=02', 200, last10],
            ['form[]=8-K&form[]=10-K&page[]=2', 200, last8],
            ['form[]=8-K&form=10-K&page[]=2&page=1', 200, last8],
            ['form=8-K&form[0]=10-K&page=2', 200, last8],
            ['form[2]=10-K&form[0]=8-K&page[3]=1&page[0]=2', 200, last8],
            ['form[0]=8-K&form[0]=10-K&page[0]=2&page[0]=1', 200, last8],
            ['form=8-K&page=99999', 404, []],
            ['form[]=8-K&page[]=99999', 404, []],
            ['form[0]=8-K&page[0]=99999&page[0]=1', 404, []],
        ];
        for (const [query, expectedStatus, expectedRows] of cases) {
            const encoded = new URLSearchParams(query).toString();
            for (const [index, make] of transports.entries()) {
                const [url, opts] = make(encoded);
                const res = await t.get(url, opts);
                const label = url + ' (transport ' + index + ')';
                assert.strictEqual(res.status, expectedStatus, label);
                if (index > 0 && expectedStatus === 200) assert.match(res.headers.get('content-type'), /^text\/markdown\b/, label);
                const seen = [...new Set(res.text.match(/TEST(?:8K|10K)\d{3}/g) || [])];
                assert.deepStrictEqual(seen, expectedRows, label);
            }
        }

        // Raw sparse-index spellings, sent unencoded exactly as a client would write them:
        // only index 2, a gap at 0/1, single bracket — Express's parser and the twin's shared
        // parser must resolve the same first value before any URL encoding normalizes them.
        const rawCases = [
            ['form[]=8-K&page[]=2', 200, last8],
            ['form[2]=8-K', 200, first8],
            ['form[1]=10-K&form[3]=8-K', 200, names('10K', 1, 50)],
            ['form=8-K&page[2]=2', 200, last8],
            ['form[2]=8-K&page[5]=99999', 404, []],
        ];
        for (const [query, expectedStatus, expectedRows] of rawCases) {
            for (const [index, make] of transports.entries()) {
                const [url, opts] = make(query);
                const res = await t.get(url, opts);
                const label = 'raw ' + url + ' (transport ' + index + ')';
                assert.strictEqual(res.status, expectedStatus, label);
                if (expectedStatus === 200) assert.match(res.headers.get('content-type'), index > 0 ? /^text\/markdown\b/ : /^text\/html\b/, label);
                const seen = [...new Set(res.text.match(/TEST(?:8K|10K)\d{3}/g) || [])];
                assert.deepStrictEqual(seen, expectedRows, label);
            }
        }
        for (const [path, opts, target, type] of [['/?page[1]=2', {}, '/instruments?page=2', /^text\/plain\b/], ['/index.md?page[2]=2', {}, '/instruments.md?page=2', null], ['/?format=markdown&page[3]=2', {}, '/instruments.md?page=2', null], ['/?page[0]=2&page[2]=1', { headers: { Accept: 'text/markdown' } }, '/instruments.md?page=2', null]]) {
            const res = await t.get(path, opts);
            assert.strictEqual(res.status, 301, 'raw sparse ' + path + ' redirects');
            assert.strictEqual(res.headers.get('location'), target, 'raw sparse ' + path + ' redirect target');
            if (type) assert.match(res.headers.get('content-type'), type, 'raw sparse ' + path + ' redirect type');
            else assert.strictEqual(res.headers.get('content-type'), null, 'raw sparse ' + path + ' redirect type');
        }

        for (const [query, redirects] of [
            ['page=2', true], ['page=2&page=1', true], ['page[]=2&page[]=1', true],
            ['page[2]=1&page[0]=2', true], ['page[0]=2&page[0]=1', true],
            ['page=2&page[0]=1', true], ['page=&page=2', false], ['page[0]=&page[0]=2', false],
        ]) {
            const q = new URLSearchParams(query).toString();
            for (const [url, opts, target] of [
                ['/?' + q, {}, '/instruments?page=2'],
                ['/index.md?' + q, {}, '/instruments.md?page=2'],
                ['/?format=markdown&' + q, {}, '/instruments.md?page=2'],
                ['/?' + q, { headers: { Accept: 'text/markdown' } }, '/instruments.md?page=2'],
            ]) {
                const res = await t.get(url, opts);
                assert.strictEqual(res.status, redirects ? 301 : 200, url + ' ' + target);
                assert.strictEqual(res.headers.get('location'), redirects ? target : null, url + ' ' + target);
            }
        }
    });

    } finally {
        await t.close();
    }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
