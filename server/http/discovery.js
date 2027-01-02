'use strict';

/**
 * Crawl, feed and machine-readability artifacts (roadmap §32.4/§32.5):
 *
 *   GET /robots.txt                        sitemap + explicit automated-consumer policy
 *   GET /llms.txt                          orientation for language models
 *   GET /llms-full.txt                     the same map, with a short summary of every indexable
 *                                          instrument (never the source's full text)
 *   GET /sitemap.xml                       sitemap index
 *   GET /sitemaps/pages.xml                the front page, /instruments and /filings (not /sources: it is noindex)
 *   GET /sitemaps/people.xml               the people pages: insiders who filed in the last two years, members of
 *                                          Congress with reported trades, the funds (12-05)
 *   GET /sitemaps/games.xml                the game items that traded in the last day
 *   GET /sitemaps/instruments.xml          INDEXABLE instrument pages only (the gate decides:
 *                                          person-reviewed context, no stale price); lastmod = the
 *                                          latest instrument, observation or document change
 *   GET /feed.xml | /atom.xml | /feed.json recent public documents across instruments
 *   GET /i/:symbol/documents.xml|.atom|.json  one instrument's documents
 *
 * Built from the database, never from the viewer (the instrument list at most once per config.sitemapTtlMs, shared by
 * concurrent readers). Watchlists, alert rules, deliveries and the editor never appear in any of them.
 */
const express = require('express');
const seo = require('openvibe-publishing/seo');
const sharedSeo = require('openvibe-shared/seo');
const cache = require('openvibe-shared/cache-policy');
const { define } = require('./routes');
const { DISCLAIMER, SITE_NAME, SITE_SUMMARY } = require('../render/layout');

// Instruments whose gate decision a list build reads at once (the pool has a handful of connections for everyone).
const INSTRUMENTS_PARALLEL = 8;

/** fn over items, `limit` at a time; results in the items' order. */
async function mapLimit(items, limit, fn) {
    const out = new Array(items.length);
    let next = 0;
    const worker = async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]); } };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return out;
}

/** One build at a time, shared by the readers that ask while it runs, reused for ttlMs (0: the next read rebuilds). */
function shared(build, ttlMs, now) {
    let value = null; let at = 0; let running = null;
    return async () => {
        if (value && now() - at < ttlMs) return value;
        if (!running) running = build().then((v) => { value = v; at = now(); return v; }).finally(() => { running = null; });
        return await running;
    };
}

/**
 * The public page catalogue: /sitemaps/pages.xml lists the entries marked for the sitemap and
 * /llms-full.txt describes every entry, so the two artifacts cannot drift apart. Entity pages are
 * appended from the database below. /sources is public but noindex — it is freshness telemetry, not
 * a landing page — so it is described for AI readers and deliberately left out of the sitemap.
 */
const PUBLIC_PAGES = [
    { path: '/', sitemap: true, title: 'The markets and the people moving them', text: 'Who is selling and buying: CEOs and insiders from SEC filings, their portfolios and sell-off signals, crypto, gold and silver prices, game economies, SEC filings and the figures in them. Information only; there is no trading here.' },
    { path: '/instruments', sitemap: true, title: 'Companies and currencies', text: 'Every instrument OpenVibe.Trade covers, the newest filing or figure first; each page states its observations, their source and when they were retrieved.' },
    { path: '/funds', sitemap: true, title: 'What the famous funds own', text: 'Berkshire Hathaway, Bridgewater, ARK and more: their 13F portfolios and what they bought and sold since the quarter before.' },
    { path: '/stocks', sitemap: true, title: 'Stocks: the most traded, up and down the most', text: 'US stocks today: the most traded and the biggest gainers and losers (TradingView\'s list).' },
    { path: '/congress', sitemap: true, title: 'Congress\'s stock trades', text: 'What members of the House and senators bought and sold, from their STOCK Act reports: every trade with its range, the most traded companies and the most active members.' },
    { path: '/games', sitemap: true, title: 'Game economies: in-game prices', text: 'In-game prices from Old School RuneScape\'s Grand Exchange and Hypixel SkyBlock\'s bazaar: the most traded items and today\'s moves.' },
    { path: '/games/osrs', sitemap: true, title: 'Old School RuneScape: Grand Exchange prices', text: 'Every Grand Exchange item\'s price in gp, most traded first, with 24-hour moves and charts.' },
    { path: '/games/hypixel', sitemap: true, title: 'Hypixel SkyBlock: bazaar prices', text: 'Every bazaar product\'s price in coins, most traded first, with 24-hour moves and charts.' },
    { path: '/markets', sitemap: true, title: 'Markets', text: 'Crypto by market cap, gold and silver, priced every few minutes with their source and time.' },
    { path: '/crypto', sitemap: true, title: 'Crypto by market cap', text: 'The largest coins: price, 24-hour and 7-day change, market cap and volume. Data provided by CoinGecko.' },
    { path: '/people', sitemap: true, title: 'People and their stocks', text: 'Chief executives, directors and big owners from SEC Form 4 filings: what they hold, what they buy and sell, their portfolios and sell-off signals.' },
    { path: '/insiders', sitemap: true, title: 'Insider trades as they are filed', text: 'Insider buys and sells on the market as they are filed with the SEC, newest first; /insiders.json is the same as JSON.' },
    { path: '/news', sitemap: true, title: 'News about the people and companies moving', text: 'News about insiders and companies with fresh signals, as OpenVibe.Exchange search finds it; /api/v1/news as JSON, with only what each site\'s terms let us pass on (a site whose terms nobody has read yet: title and link) and a count of what was left out.' },
    { path: '/signals', sitemap: true, title: 'Signals from insider filings', text: 'When insiders sell a big share of their stake, sell for the first time in years, sell together, or buy with their own money.' },
    { path: '/filings', sitemap: true, title: 'SEC filings as they arrive', text: 'The newest SEC filings across instruments; /filings?form=10-K filters to one form type.' },
    { path: '/sources', sitemap: false, title: 'Source freshness', text: 'The freshness of every data source, its last successful sync and any error. Public but noindex: a status page, not a landing page.' },
    { path: '/i/:symbol', title: 'One instrument page', text: 'One company or currency: observations with observed_at, retrieved_at and their source, the reviewed context, filings and source freshness. Append .json for the same data as JSON; /i/<SYMBOL>/documents.xml, .atom and .json are its document feeds.' },
];

/** The legal pages every OpenVibe site serves, named from the shared kit rather than retyped here. */
function legalPages() {
    const labels = { '/terms': 'Terms of use', '/privacy': 'Privacy policy', '/dmca': 'DMCA and takedown policy' };
    return require('openvibe-shared/legal').PATHS.map((path) => ({ path, title: labels[path] || path.slice(1), text: `The ${(labels[path] || path.slice(1)).toLowerCase()} for OpenVibe.Trade, served by the site itself.` }));
}

function createDiscovery(ctx) {
    const { config, store, instruments, documents, indexing, context, marketBriefs, urls, common } = ctx;
    const router = express.Router();
    const abs = urls.abs;
    const xml = (res, body, type = 'application/xml') => res.type(type).set('Cache-Control', cache.htmlHeaders({ maxAge: 300 })).send(body);
    const listing = (url) => seo.evaluate({ state: 'published', visibility: 'public', canonicalUrl: url, wordCount: 0 }, { policy: { minWords: 0 } });
    const commandLine = () => {
        const site = String(config.baseUrl).replace(/\/+$/, '');
        return `## Command line

Public instruments, documents, API paths and Markdown with curl and jq:

\`\`\`sh
curl -fsS "${site}/api/v1/instruments?limit=5" | jq '.instruments | map(.symbol)'
curl -fsS "${site}/feed.json" | jq '.items | map({title, url})'
curl -fsS "${site}/openapi.json" | jq '.paths | keys | length'
curl -fsS -H "Accept: text/markdown" "${site}/" | head -20
\`\`\``;
    };

    // Every index candidate and its gate decision, for the sitemaps and /llms-full.txt: built INSTRUMENTS_PARALLEL at a
    // time, once for concurrent readers, reused for config.sitemapTtlMs. All at once, each crawler fetch of
    // /sitemap.xml weighed every candidate (a few queries each), and the SEC list keeps growing.
    const instrumentEntries = shared(async () => {
        const withText = (await instruments.indexCandidates()).filter((i) => i.context_published_revision);
        return mapLimit(withText, INSTRUMENTS_PARALLEL, async (i) => ({ instrument: i, decision: await indexing.decide(i) }));
    }, Number(config.sitemapTtlMs) || 0, store.now);
    // And the pages of records (no text of ours; indexing.js), about 4,800 companies and currencies, read in one query.
    const recordEntries = shared(() => indexing.records(), Number(config.sitemapTtlMs) || 0, store.now);
    const allEntries = async () => (await Promise.all([instrumentEntries(), recordEntries()])).flat().sort((a, b) => (a.instrument.symbol < b.instrument.symbol ? -1 : 1));

    function feedItem(d, instrument) {
        const url = urls.documentAnchor(instrument, d);
        // A stored date no Date can name (e.g. past the last instant JavaScript holds) is no date stated, never a throw.
        const isoDate = (ms) => {
            if (ms == null) return null;
            const date = new Date(ms);
            return Number.isNaN(date.getTime()) ? null : date.toISOString();
        };
        const when = (ms) => isoDate(ms) || 'no date stated';
        return {
            id: `urn:openvibe:trade:document:${d.id}`,
            url,
            title: `${instrument.symbol}: ${d.form_type ? `${d.form_type} — ` : ''}${d.title || d.filer_name || 'document'}`,
            summary: `${d.kind === 'filing' ? 'Filed' : 'Published'} ${when(d.published_at)}; retrieved ${when(d.retrieved_at)} from source ${d.source_key}.${d.url ? ` Original: ${d.url}` : ''} ${DISCLAIMER}`,
            published: isoDate(d.published_at),
            tags: [instrument.symbol, ...(d.form_type ? [d.form_type] : [])],
            decision: listing(url),
        };
    }

    function sendFeed(res, type, channel, items) {
        if (type === 'json') {
            return res.type('application/feed+json').set('Cache-Control', cache.htmlHeaders({ maxAge: 300 })).send(JSON.stringify(seo.jsonFeed(channel, items)));
        }
        if (type === 'atom') {
            const newest = items.map((i) => i.published).filter(Boolean).sort().pop();
            return xml(res, seo.atomFeed({ ...channel, ...(newest ? {} : { updated: new Date(store.now()).toISOString() }) }, items), 'application/atom+xml');
        }
        return xml(res, seo.rssFeed(channel, items), 'application/rss+xml');
    }

    define(router, 'get', '/robots.txt', 'robotsTxt', (_req, res) => {
        const body = [
            '# openvibe.trade automated-consumer policy: search engines and AI crawlers are welcome to read',
            '# instrument pages, feeds and sitemaps. Watchlists, alerts, the editor, sign-in and the API are',
            '# private or not for crawling. Pages decide their own indexability (meta robots / X-Robots-Tag).',
            '# Information only: nothing here is investment advice, and there is no trading here.',
            sharedSeo.robotsTxt({ sitemaps: [abs('/sitemap.xml')], disallow: ['/watchlists', '/alerts', '/editor', '/portfolios', '/resolve', '/auth/', '/api/', '/internal/', '/i/*/brief?part'] }),
        ].join('\n');
        res.type('text/plain').set('Cache-Control', cache.htmlHeaders({ maxAge: 3600 })).send(body);
    });

    define(router, 'get', '/llms.txt', 'llmsTxt', (_req, res) => {
        const llms = sharedSeo.llmsTxt({
            name: SITE_NAME,
            // Each of this site's own pages is linked at its Markdown twin (AGT-5; openvibe-shared 4.108.0 leaves
            // files, /api/ and /.well-known/ paths and other sites' links as they are).
            markdown: true,
            base: config.baseUrl,
            summary: SITE_SUMMARY,
            details: 'Every number on an instrument page is an observation with observed_at, retrieved_at and its source; an instrument without observations shows no number. Stale sources are labelled "stale since <time>" and never replaced. Each instrument page has a JSON twin at /i/<SYMBOL>.json with the same data. AI briefs (OpenVibe.AI) are written only from the SEC numbers and filings on the page, cite each one, are labelled as AI-written and not reviewed by a person, and never give advice; editor context drafted by AI is not published before a person reviews it. There is no custody, order execution, escrow, marketplace or personal advice. Quotes and their price history are not given to programs (the API and MCP), because the price source\'s terms do not allow it. An empty list in the API says why in empty_reason and empty_note.',
            sections: [
                { title: 'Start here', links: [
                    { title: 'Front page', url: abs('/'), note: 'AI briefs, euro reference rates, new annual and quarterly reports, filings by form, newest filings' },
                    { title: 'Companies and currencies', url: abs('/instruments'), note: 'all instruments, the newest filing or figure first; each instrument page has a JSON twin, so append .json to any instrument URL (/i/<SYMBOL>.json)' },
                    { title: 'MCP for agents', url: abs('/mcp'), note: 'POST JSON-RPC: find_people, person, insider_trades, signals, movers, company_insiders, quotes, quote, funds, fund, fund_holders, game_market, game_item, news; public, read only' },
                    { title: 'Funds', url: abs('/funds'), note: 'famous managers\' 13F portfolios and quarter-over-quarter changes; /f/<CIK>-<name>.json, /api/v1/funds, /api/v1/holders/<TICKER>' },
                    { title: 'Congress', url: abs('/congress'), note: 'members of the House, senators and their trades from STOCK Act reports; /api/v1/congress/trades?symbol=&member=&side=P|S&chamber=house|senate, /api/v1/congress/members' },
                    { title: 'Game economies', url: abs('/games'), note: 'in-game prices (OSRS Grand Exchange, Hypixel SkyBlock bazaar); /api/v1/games/<game>?sort=traded|gainers|losers' },
                    { title: 'Markets', url: abs('/markets'), note: 'crypto, gold and silver prices with source and time; /api/v1/quotes, /api/v1/history/<SYMBOL>' },
                    { title: 'People', url: abs('/people'), note: 'insiders from SEC Form 4: holdings, trades, portfolios; /p/<CIK>-<name>.json per person, /api/v1/people?q=' },
                    { title: 'Insider trades', url: abs('/insiders'), note: 'market buys and sells as filed; /insiders.json, /api/v1/insiders' },
                    { title: 'Signals', url: abs('/signals'), note: 'big sales, stakes sold off, several insiders selling, buys with their own money; /signals.json' },
                    { title: 'Filings', url: abs('/filings'), note: 'the newest SEC filings; /filings?form=10-K for one form type' },
                    { title: 'Source freshness', url: abs('/sources') },
                ] },
                // The JSON data is what an agent came for: it stays in a main section, and its URL keeps its URL.
                { title: 'Data', links: [
                    { title: 'Recent documents (JSON Feed)', url: abs('/feed.json') },
                    { title: 'Everything new, in the order seen', url: abs('/api/v1/changes'), note: 'filings, insider rows, signals and Congress trades in one list; ?after=<next>&kinds=filing,insider,signal,congress&symbols=NVDA,TSLA&limit=100&wait=25 (wait answers as soon as something arrives); no prices' },
                    { title: 'One file per finished day, for back-testing', url: abs('/api/v1/archive/index.json'), note: 'filings, insider rows, signals, Congress trades, news, releases (as /api/v1/releases) and documents (as /api/v1/documents) of each UTC day as gzipped NDJSON at /api/v1/archive/<kind>/<YYYY-MM-DD>.ndjson.gz (kind: filing, insider, signal, congress, news, release, document), in the order Trade first had them, never changed once written; a row has text only when its source may be passed on and it is under 64 KB, else text_url says where it is; the index lists rows, bytes, sha256 and rows left out per day, and kinds.<kind>.from the first whole day of each. Read one: curl -s https://openvibe.trade/api/v1/archive/filing/2026-12-28.ndjson.gz | gunzip' },
                    { title: 'What was known at a moment', url: abs('/api/v1/signals?as_of=2026-12-01T00:00:00Z'), note: 'as_of=<ISO time> on /api/v1/insiders, /signals, /congress/trades and /changes: only rows Trade had first seen by then, as they read then; changed_since: true where a row may have been rewritten before earlier values were kept. The same question gives the same answer later; no prices' },
                ] },
                { title: 'Feeds', links: [
                    { title: 'Recent documents (RSS)', url: abs('/feed.xml'), note: 'per instrument, /i/<SYMBOL>/documents.xml, .atom and .json' },
                    { title: 'Atom', url: abs('/atom.xml') },
                ] },
                { title: 'API and agents', links: [
                    { title: 'OpenAPI 3.1 document', url: abs('/openapi.json'), note: 'the public Trade API' },
                    { title: 'Agent descriptor', url: abs('/.well-known/agent.json'), note: 'API, OpenAPI, MCP and policy' },
                    { title: 'MCP servers', url: abs('/.well-known/mcp.json'), note: "Trade's MCP server and the OpenVibe network MCP server" },
                    { title: 'The OpenVibe network for agents', url: 'https://openvibe.network/agents', note: 'every site and tool, MCP tools and CLI recipes' },
                ] },
            ],
            // llmstxt.org's "## Optional": what an agent may skip when it needs a shorter context.
            optional: [
                { title: 'Sitemap', url: abs('/sitemap.xml') },
                { title: 'robots.txt', url: abs('/robots.txt') },
                { title: 'llms-full.txt', url: abs('/llms-full.txt'), note: 'the indexable instrument pages, one short summary each' },
            ],
        });
        const body = llms.includes('\n## Optional\n')
            ? llms.replace('\n## Optional\n', `\n${commandLine()}\n\n## Optional\n`)
            : `${llms}\n${commandLine()}`;
        res.type('text/plain').set('Cache-Control', cache.htmlHeaders({ maxAge: 3600 })).send(body);
    });

    // The full-text AI map: the llms.txt header, then a short summary of every indexable instrument
    // page — the same gate the sitemap uses. The summary is the reviewed context, clipped; the
    // source's own full text is never reproduced (llms.txt states the rule).
    define(router, 'get', '/llms-full.txt', 'llmsFullTxt', async (_req, res) => {
        const entries = (await instrumentEntries()).filter(({ decision }) => decision.indexable);
        const instrumentsPages = await mapLimit(entries, INSTRUMENTS_PARALLEL, async ({ instrument: i }) => {
            const rev = await context.published(i);
            return { title: `${i.symbol} — ${i.name}`, url: urls.instrument(i), text: rev ? String(rev.text || '').replace(/\s+/g, ' ').trim().slice(0, 300) : '' };
        });
        const pages = [...PUBLIC_PAGES, ...legalPages()].map((p) => ({ url: abs(p.path), title: p.title, text: p.text }));
        res.type('text/plain').set('Cache-Control', cache.htmlHeaders({ maxAge: 3600 })).send(sharedSeo.llmsFull({
            site: SITE_NAME, summary: SITE_SUMMARY, base: config.baseUrl, maxBytes: 512 * 1024,
            sections: [
                // Recipes first so the 512 KiB truncation drops pages, never the command line.
                { title: 'Command line', pages: [{ title: 'curl and jq recipes', url: abs('/llms.txt'), text: commandLine().replace(/^## Command line\n\n/, '') }] },
                { title: 'Pages', pages },
                { title: 'Instruments', pages: instrumentsPages },
            ],
        }));
    });

    async function pageChanges() {
        const rows = await store.db.prepare(`SELECT instrument_id, MAX(changed_at) AS changed_at FROM (
            SELECT instrument_id, recorded_at AS changed_at FROM trade_market_observations
            UNION ALL SELECT instrument_id, updated_at AS changed_at FROM trade_source_documents
        ) changes GROUP BY instrument_id`).all();
        return new Map(rows.map((r) => [r.instrument_id, r.changed_at]));
    }
    const pageLastmod = (instrument, changes) => Math.max(instrument.updated_at || 0, instrument.context_published_at || 0, changes.get(instrument.id) || 0);

    // The people sitemap's lastmod: the newest insider filing or Congress report (a day), or now when there is none.
    async function peopleNewest() {
        const r = await store.db.prepare('SELECT GREATEST((SELECT max(last_filed) FROM trade_people), (SELECT max(filed) FROM trade_congress_filings)) AS d').get();
        return r && r.d ? `${r.d}T00:00:00.000Z` : new Date(store.now()).toISOString();
    }
    // The game markets' item pages: the ones that traded in the last day, the most traded first. Their price moves by the hour;
    // the date is the day's, so a crawler is not told that every item changed since its last visit an hour ago.
    const dayStart = (ms) => new Date(Math.floor(ms / 86_400_000) * 86_400_000).toISOString();
    const gameItems = shared(() => store.db.prepare(`SELECT i.game, i.item_id, i.slug, l.as_of FROM trade_game_items i JOIN trade_game_latest l ON l.game = i.game AND l.item_id = i.item_id
        WHERE l.volume_24h > 0 AND l.as_of IS NOT NULL ORDER BY l.value_24h DESC NULLS LAST, i.game, i.item_id LIMIT 45000`).all(), Number(config.sitemapTtlMs) || 0, store.now);
    define(router, 'get', '/sitemaps/games.xml', 'gamesSitemap', async (_req, res) => {
        const entries = (await gameItems()).map((g) => { const loc = abs(`/games/${g.game}/${encodeURIComponent(g.item_id)}-${g.slug}`); return { loc, lastmod: dayStart(Number(g.as_of)), decision: listing(loc) }; });
        xml(res, seo.sitemap(entries).files[0]);
    });

    define(router, 'get', '/sitemap.xml', 'sitemapIndex', async (_req, res) => {
        const [entries, changes, games] = await Promise.all([allEntries(), pageChanges(), gameItems()]);
        const times = entries.filter(({ decision }) => decision.indexable).map(({ instrument }) => pageLastmod(instrument, changes)).filter(Boolean);
        const newest = times.length ? new Date(Math.max(...times)).toISOString() : null;
        const pagesNewest = (await documents.recent(1))[0];
        xml(res, seo.sitemapIndex([
            { loc: abs('/sitemaps/pages.xml'), ...(pagesNewest ? { lastmod: new Date(Math.max(pagesNewest.first_seen_at, pagesNewest.published_at || 0)).toISOString() } : {}) },
            { loc: abs('/sitemaps/instruments.xml'), ...(newest ? { lastmod: newest } : {}) },
            { loc: abs('/sitemaps/people.xml'), lastmod: await peopleNewest() },
            ...(games.length ? [{ loc: abs('/sitemaps/games.xml'), lastmod: dayStart(Math.max(...games.map((g) => Number(g.as_of) || 0))) }] : []),
        ]));
    });

    // The people pages (12-05): every insider who filed in the last two years (the newest first, at most 45,000), every
    // member of Congress with a reported trade, every fund. Each is a public page the gate makes indexable.
    define(router, 'get', '/sitemaps/people.xml', 'peopleSitemap', async (_req, res) => {
        const since = new Date(store.now() - 730 * 86_400_000).toISOString().slice(0, 10);
        const day = (d) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d}T00:00:00.000Z` : null);
        const decide = (path) => seo.evaluate({ state: 'published', visibility: 'public', canonicalUrl: abs(path), wordCount: 300 }, { policy: { minWords: 0 } });
        const [people, members, funds] = await Promise.all([
            store.db.prepare(`SELECT cik, slug, last_filed FROM trade_people WHERE last_filed >= ? ORDER BY last_filed DESC LIMIT 45000`).all(since),
            store.db.prepare(`SELECT m.id, m.slug, max(f.filed) AS filed FROM trade_congress_members m JOIN trade_congress_trades t ON t.member_id = m.id
                JOIN trade_congress_filings f ON f.doc_id = t.doc_id GROUP BY m.id, m.slug ORDER BY filed DESC`).all(),
            store.db.prepare('SELECT cik, slug, updated_at FROM trade_funds ORDER BY cik').all(),
        ]);
        const entries = [];
        const add = (path, lastmod) => entries.push({ loc: abs(path), ...(lastmod ? { lastmod } : {}), decision: decide(path) });
        for (const p of people) add(`/p/${Number(p.cik)}-${p.slug || 'person'}`, day(p.last_filed));
        for (const m of members) add(`/congress/${Number(m.id)}-${m.slug || 'member'}`, day(m.filed));
        for (const f of funds) add(`/f/${Number(f.cik)}-${f.slug}`, f.updated_at ? new Date(Number(f.updated_at)).toISOString() : null);
        xml(res, seo.sitemap(entries).files[0]);
    });

    // The pages a person browses: the front page, every company and currency, the filings, and each reviewed market
    // brief's own page. Their lastmod is the newest filing's (they list it). /sources is public but noindex, so it
    // never enters the sitemap. The home never depends on a brief: an unreviewed one is noindex on its own page.
    define(router, 'get', '/sitemaps/pages.xml', 'pagesSitemap', async (_req, res) => {
        const [newestDoc, briefs] = await Promise.all([documents.recent(1), marketBriefs.reviewed(100)]);
        const newest = newestDoc[0];
        const lastmod = newest ? Math.max(newest.first_seen_at, newest.published_at || 0) : null;
        const decide = (path) => seo.evaluate({ state: 'published', visibility: 'public', canonicalUrl: abs(path), wordCount: 0 }, { policy: { minWords: 0 } });
        const entries = PUBLIC_PAGES.filter((p) => p.sitemap).map((p) => ({ loc: abs(p.path), lastmod, decision: decide(p.path) }));
        for (const b of briefs) {
            const loc = abs(`/market/${b.date}`);
            entries.push({ loc, ...(b.created_at ? { lastmod: b.created_at } : {}), decision: decide(`/market/${b.date}`) });
        }
        xml(res, seo.sitemap(entries).files[0]);
    });

    define(router, 'get', '/sitemaps/instruments.xml', 'instrumentSitemap', async (_req, res) => {
        const [weighed, changes] = await Promise.all([allEntries(), pageChanges()]);
        const entries = weighed.map(({ instrument: i, decision }) => ({
            loc: urls.instrument(i),
            ...(pageLastmod(i, changes) ? { lastmod: new Date(pageLastmod(i, changes)).toISOString() } : {}),
            decision,
        }));
        xml(res, seo.sitemap(entries).files[0]);
    });

    const siteChannel = (type) => ({
        title: 'Recent documents — OpenVibe.Trade',
        link: abs('/'),
        feedUrl: abs(type === 'atom' ? '/atom.xml' : type === 'json' ? '/feed.json' : '/feed.xml'),
        description: `Filings and documents recorded from OpenVibe.Sources, with their source dates. ${DISCLAIMER}`,
        language: 'en',
    });
    const recentItems = async () => (await Promise.all((await documents.recent(50)).map(async (d) => feedItem(d, await instruments.get(d.instrument_id)))));
    define(router, 'get', '/feed.xml', 'documentsRss', async (_req, res) => sendFeed(res, 'rss', siteChannel('rss'), await recentItems()));
    define(router, 'get', '/atom.xml', 'documentsAtom', async (_req, res) => sendFeed(res, 'atom', siteChannel('atom'), await recentItems()));
    define(router, 'get', '/feed.json', 'documentsJsonFeed', async (_req, res) => sendFeed(res, 'json', siteChannel('json'), await recentItems()));

    define(router, 'get', '/i/:symbol/documents.:format', 'instrumentDocumentsFeed', async (req, res) => {
        const type = { xml: 'rss', atom: 'atom', json: 'json' }[req.params.format];
        const instrument = await instruments.bySymbol(req.params.symbol);
        if (!type || !instrument || instrument.status !== 'active') return common.notFound(req, res);
        if (instrument.symbol !== req.params.symbol) return res.redirect(301, urls.path.documentsFeed(instrument, type));
        const items = (await documents.forInstrument(instrument, { limit: 50 })).map((d) => feedItem(d, instrument));
        sendFeed(res, type, {
            title: `${instrument.symbol} documents — OpenVibe.Trade`, link: urls.instrument(instrument),
            feedUrl: abs(urls.path.documentsFeed(instrument, type)),
            description: `Filings and documents about ${instrument.name}, with their source dates. ${DISCLAIMER}`, language: 'en',
        }, items);
    });

    return router;
}

module.exports = { createDiscovery };
