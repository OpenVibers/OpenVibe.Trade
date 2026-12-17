'use strict';
// Task BE: Trade MCP discovery, command-line recipes executed on fixtures, and llms agent links.
const assert = require('assert');
const { execFileSync } = require('child_process');
const { boot, check, done } = require('./helpers/boot');

const jq = (selector, body) => JSON.parse(execFileSync('jq', ['-c', selector], { input: body, encoding: 'utf8' }).trim());
const WORDS = (n) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');

(async () => {
    const t = await boot();
    try {
        const acme = await t.instrument({ symbol: 'ACME', name: 'Acme Corp', cik: '1234567', exchange: 'NYSE' });
        const { observation } = await t.observe(acme, { metric: 'price.close', value: '10.50', source_ref: 'a', observed_at: t.iso(t.T0 - 60e3), retrieved_at: t.iso(t.T0) });
        t.sources.setSource('sec-xbrl-filings', { lastSuccessAt: t.iso(t.T0), staleAfterSec: 2700 });
        t.sources.putItem({ canonical_url: 'https://www.sec.gov/Archives/edgar/data/1234567/000123456726000001/0001234567-26-000001-index.htm', title: 'ACME CORP', summary: '10-K', published_at: '2026-09-22T10:00:00Z', retrieved_at: t.iso(t.T0) });
        t.sources.putItem({ canonical_url: 'https://www.sec.gov/Archives/edgar/data/1234567/000123456726000002/0001234567-26-000002-index.htm', title: 'ACME CORP', summary: '8-K', retrieved_at: t.iso(t.T0) });
        await t.ctx.sync.run();
        const published = await t.get('/editor/i/ACME/context', { as: t.editor, form: { _csrf: t.csrf(t.editor), body: `Acme's price is stated by the source. ${WORDS(70)}`, cite: `observation:${observation.id}`, publish: '1' } });
        assert.ok(/n=context_published/.test(published.headers.get('location') || ''), 'reviewed context published');

        await check('MCP card and agent descriptor advertise Trade MCP and the network server', async () => {
            const agent = await t.get('/.well-known/agent.json');
            assert.strictEqual(agent.status, 200);
            const manifest = agent.json();
            assert.strictEqual(manifest.id, 'trade');
            assert.deepStrictEqual(manifest.mcp, { transport: 'streamable-http', url: 'https://openvibe.trade/mcp' });

            for (const path of ['/.well-known/mcp.json', '/.well-known/mcp']) {
                const mcp = await t.get(path);
                assert.strictEqual(mcp.status, 200, path);
                assert.match(mcp.headers.get('content-type') || '', /^application\/json/);
                assert.strictEqual(mcp.headers.get('cache-control'), 'public, max-age=3600');
                const card = mcp.json();
                assert.strictEqual(card.site, 'openvibe.trade');
                assert.ok(card.servers.some((s) => s.url === 'https://openvibe.trade/mcp' && s.transport === 'streamable-http'), 'Trade own MCP server');
                assert.ok(card.servers.some((s) => s.url === 'https://openvibe.services/mcp' && s.transport === 'streamable-http'), 'network MCP server');
                assert.strictEqual(card.agentCard, 'https://openvibe.trade/.well-known/agent.json');
                assert.strictEqual(card.llms, 'https://openvibe.trade/llms.txt');
                assert.strictEqual(card.network_map, 'https://openvibe.network/llms.txt');
            }
        });

        await check('documented CLI recipes run on instruments, feed and OpenAPI fixtures plus home Markdown', async () => {
            const instrumentsRes = await t.get('/api/v1/instruments?limit=5');
            assert.strictEqual(instrumentsRes.status, 200);
            const instruments = instrumentsRes.json();
            const symbols = jq('.instruments | map(.symbol)', instrumentsRes.text);
            assert.deepStrictEqual(symbols, instruments.instruments.map((i) => i.symbol), 'instruments selector matches fixture');
            assert.ok(symbols.includes('ACME'));

            const feedRes = await t.get('/feed.json');
            assert.strictEqual(feedRes.status, 200);
            const feed = feedRes.json();
            const items = jq('.items | map({title, url})', feedRes.text);
            assert.deepStrictEqual(items, feed.items.map(({ title, url }) => ({ title, url })), 'feed selector matches fixture');
            assert.ok(items.some((i) => i.title.startsWith('ACME:')));

            const open = await t.get('/openapi.json');
            assert.strictEqual(open.status, 200);
            const pathCount = jq('.paths | keys | length', open.text);
            assert.strictEqual(pathCount, Object.keys(open.json().paths || {}).length, 'OpenAPI selector matches fixture');
            assert.ok(pathCount > 0);

            const md = await t.get('/', { headers: { accept: 'text/markdown' } });
            assert.strictEqual(md.status, 200);
            assert.match(md.headers.get('content-type') || '', /^text\/markdown/);
            assert.ok(md.text.includes('canonical: "https://openvibe.trade/"'), 'home Markdown twin names its canonical');
            assert.ok(md.text.includes('# The markets and the people moving them'), 'home Markdown twin answers with the public page');
            const html = await t.get('/');
            assert.strictEqual(html.status, 200);
            assert.match(html.headers.get('content-type') || '', /^text\/html/);
        });

        await check('llms.txt has one Command line block, agent links and Optional last; llms-full keeps recipes first', async () => {
            const r = await t.get('/llms.txt');
            assert.strictEqual(r.status, 200);
            const text = r.text;
            assert.strictEqual((text.match(/## Command line/g) || []).length, 1, 'one Command line section');
            assert.ok(text.includes('curl -fsS "https://openvibe.trade/api/v1/instruments?limit=5" | jq \'.instruments | map(.symbol)\''), 'instruments recipe');
            assert.ok(text.includes('curl -fsS "https://openvibe.trade/feed.json" | jq \'.items | map({title, url})\''), 'feed recipe');
            assert.ok(text.includes('curl -fsS "https://openvibe.trade/openapi.json" | jq \'.paths | keys | length\''), 'OpenAPI recipe');
            assert.ok(text.includes('curl -fsS -H "Accept: text/markdown" "https://openvibe.trade/" | head -20'), 'Markdown recipe');
            assert.ok(text.includes('https://openvibe.trade/.well-known/agent.json'), 'agent descriptor linked');
            assert.ok(text.includes('https://openvibe.trade/.well-known/mcp.json'), 'MCP card linked');
            assert.ok(text.includes('https://openvibe.trade/openapi.json'), 'OpenAPI linked');
            assert.ok(text.includes('https://openvibe.network/agents'), 'network front door linked');
            assert.ok(text.includes('```\n\n## Optional\n'), 'Command line ends before Optional');
            assert.ok(text.includes('\n## Optional\n') && text.lastIndexOf('\n## ') === text.indexOf('\n## Optional\n'), 'Optional remains last');
            for (const p of ['https://openvibe.trade/watchlists', 'https://openvibe.trade/alerts', 'https://openvibe.trade/editor', 'https://openvibe.trade/portfolios', 'https://openvibe.trade/auth/', 'https://openvibe.trade/internal/']) {
                assert.ok(!text.includes(p), `private path absent: ${p}`);
            }

            const full = await t.get('/llms-full.txt');
            assert.strictEqual(full.status, 200);
            assert.ok(Buffer.byteLength(full.text, 'utf8') <= 512 * 1024, 'within maxBytes');
            assert.strictEqual((full.text.match(/## Command line/g) || []).length, 1, 'one Command line section in full text');
            assert.ok(full.text.indexOf('## Command line') < full.text.indexOf('## Pages'), 'recipes come before page content');
            assert.ok(full.text.indexOf('## Command line') < full.text.indexOf('## Instruments'), 'recipes come before instruments');
            assert.ok(full.text.includes('curl -fsS "https://openvibe.trade/feed.json" | jq \'.items | map({title, url})\''), 'full text carries recipes');
            assert.ok(full.text.includes('https://openvibe.trade/instruments'), 'public instruments page remains in full text');
            assert.ok(full.text.includes('https://openvibe.trade/i/ACME'), 'indexable instrument remains in full text');
        });
    } finally {
        await t.close();
    }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
