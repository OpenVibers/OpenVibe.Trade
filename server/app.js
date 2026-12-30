'use strict';

/**
 * OpenVibe.Trade — Express app factory. server/index.js listens and starts the worker; tests build
 * their own instance with a temp database, an injectable clock and mock neighbours.
 *
 *   Pages (http/pages.js)          /, /resolve, /i/:symbol(.json), /sources
 *   Private (http/private.js)      /watchlists, watchlist and alert forms
 *   Editor (http/editor.js)        /editor/…
 *   Discovery (http/discovery.js)  robots, llms, sitemaps, feeds
 *   API (http/api.js)              /api/v1/…
 *   Webhook (events/consumer.js)  POST /internal/events (signed OpenVibe.Events deliveries)
 *   Machine                        /api/health, /api/ready, /release.json, /metrics
 *
 * Information only (ADR-025): no route takes an order, holds value, runs escrow, lists goods
 * between users or gives personal advice. test/route-inventory.test.js enforces it.
 */
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const contracts = require('openvibe-contracts');

const { createSsoClient } = require('openvibe-sdk/sso');
const { jwksClient } = require('openvibe-sdk/auth');
const { createServiceOutbox } = require('openvibe-sdk/events');
const { createIndexNow } = require('openvibe-shared/indexnow');
const cache = require('openvibe-shared/cache-policy');
const { createSourcesClient } = require('openvibe-publishing/ingest');

const configLib = require('./config');
const { openStore } = require('./db');
const { createViewerResolver } = require('./auth/viewer');
const { createWebhook } = require('./events/consumer');
const accountDataLib = require('./domain/account-data');
const { createNetworkSender } = require('openvibe-sdk/account-data');
const { createUrls } = require('./domain/urls');
const { createInstruments } = require('./domain/instruments');
const { createFreshness } = require('./domain/source-status');
const { createObservations } = require('./domain/observations');
const { createDocuments } = require('./domain/documents');
const { createAlerts } = require('./domain/alerts');
const { createWatchlists } = require('./domain/watchlists');
const { createSharing } = require('./sharing');
const { createContext } = require('./domain/context');
const { createIndexing } = require('./domain/indexing');
const { createReading } = require('./domain/reading');
const { createIngest } = require('./domain/ingest');
const { createCommon } = require('./http/common');
const { createPages } = require('./http/pages');
const { createPrivate } = require('./http/private');
const { createEditor } = require('./http/editor');
const { createDiscovery } = require('./http/discovery');
const { createApi } = require('./http/api');
const { createActorLimits } = require('./http/actor-limits');
const { define } = require('./http/routes');
const { createTradeReadiness } = require('./observability');
const { createWorker } = require('./worker');
const { assetVersion } = require('./render/layout');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const VERSION = require('../package.json').version;
const { createHttpTelemetry } = require('openvibe-sdk/service');
const { createPgTelemetrySink } = require('openvibe-sdk/telemetry');

/** opts: config, store, now (clock), fetchImpl, auth (a createSsoClient-like object), log,
 *  limitsNow (the per-actor limiter's clock, tests; default the wall clock) */
async function createApp(opts = {}) {
    const config = opts.config || configLib.load();
    const log = opts.log || console;
    const fetchImpl = opts.fetchImpl || globalThis.fetch;
    // PostgreSQL (ADR-035): opened and migrated here unless the caller (a test, a script) hands in a store.
    const store = opts.store || await openStore(config, { now: opts.now, log });

    // One context object: domain modules reach each other through it at call time.
    const ctx = { config, store, log };
    ctx.urls = createUrls(config);
    ctx.outbox = createServiceOutbox({
        db: store.db, source: 'trade',
        eventsUrl: config.events.url, networkInternalUrl: config.networkInternalUrl,
        clientId: config.oauth.clientId, clientSecret: config.oauth.clientSecret,
        intervalMs: config.events.intervalMs, now: store.now, log,
        ...(fetchImpl ? { fetch: fetchImpl } : {}),
    });
    // IndexNow (openvibe-shared/indexnow): created once at boot from INDEXNOW_KEY. Unset → off, nothing
    // mounted, nothing sent; tests and drills never set it.
    const indexnow = opts.indexnow !== undefined ? opts.indexnow : createIndexNow({
        host: config.baseUrl, key: config.indexnow.key, ...(fetchImpl ? { fetch: fetchImpl } : {}), log,
    });
    ctx.indexnow = indexnow;
    ctx.instruments = createInstruments({ store });
    ctx.freshness = createFreshness({ store, config, outbox: ctx.outbox });
    ctx.alerts = createAlerts({ store, config, ctx });
    ctx.observations = createObservations({ store, ctx });
    ctx.documents = createDocuments({ store, ctx });
    // The one sharing system (design 2026-11-06): a watchlist is its owner's until the Share sheet says otherwise.
    ctx.sharing = opts.sharing || createSharing({ db: store.db, config, fetchImpl, log });
    ctx.watchlists = createWatchlists({ store, config, ctx });
    ctx.portfolios = require('./domain/portfolios').createPortfolios({ store, ctx });
    ctx.context = createContext({ store, config, ctx });
    ctx.indexing = createIndexing({ store, config, ctx, indexnow });
    ctx.reading = createReading({ store, ctx });
    ctx.sources = opts.sourcesClient || createSourcesClient({ config, fetchImpl, timeoutMs: 15_000 });
    ctx.sync = createIngest({ store, config, ctx, sources: ctx.sources, log });
    // SEC's filed numbers and the AI briefs written from them (domain/facts.js, domain/briefs.js).
    ctx.sec = opts.sec || require('./clients/sec').createSec({ config, fetchImpl });
    ctx.facts = require('./domain/facts').createFacts({ store, ctx, sec: ctx.sec, log });
    // People (12-04): insiders from SEC's ownership filings, their holdings and the signals read from them.
    ctx.edgar = opts.edgar || require('./clients/edgar').createEdgar({ config, fetchImpl });
    // Markets (12-04): quotes and history (crypto, gold, silver; stocks once a source is set). People value holdings
    // at a market quote when there is a fresh one.
    // What each source's terms allow (openvibe-sdk/data-rights, 2026-12-07: stock closes from a plan for personal use only were shown here and given out
    // by the API). Every read of a price asks: `show` for pages, `pass_on` for the API and the tools for agents.
    ctx.rights = opts.rights || require('openvibe-sdk/data-rights');
    ctx.releases = require('./domain/releases').createReleases({ store, rights: ctx.rights });
    ctx.coingecko = opts.coingecko || require('./clients/coingecko').createCoinGecko({ config, fetchImpl });
    ctx.markets = require('./domain/markets').createMarkets({ store, ctx, coingecko: ctx.coingecko, config: config.markets, log });
    ctx.people = require('./domain/people').createPeople({ store, edgar: ctx.edgar, log, quotes: (cik) => ctx.markets.quoteByCik(cik) });
    // Stock prices (domain/stocks.js): off without a provider key, and off while its terms do not let us keep and show them.
    ctx.stockSource = opts.stocks !== undefined ? opts.stocks : (config.stocks && config.stocks.enabled ? require('./clients/stocks').createStocks({ config, fetchImpl }) : null);
    for (const use of ctx.stockSource ? ['store', 'show'] : []) {
        if (ctx.stockSource && !ctx.rights.may(ctx.stockSource.provider, use)) { log.warn(`[Trade] stock prices are off. ${ctx.rights.why(ctx.stockSource.provider, use)}`); ctx.stockSource = null; }
    }
    ctx.stocks = require('./domain/stocks').createStocks({ store, stocks: ctx.stockSource, log, backfillDays: config.stocks ? config.stocks.backfillDays : 365 });
    ctx.ai = opts.ai || require('./clients/ai').createAi({ config, fetchImpl });
    // News (12-04): what Exchange's search finds about the people and companies with fresh signals.
    ctx.news = require('./domain/news').createNews({ store, ai: ctx.ai, rights: ctx.rights, log });
    ctx.dossiers = require('./domain/dossiers').createDossiers({ store, ai: ctx.ai, log });
    // Funds (12-04): well-known managers' 13F portfolios and the funds holding each company.
    ctx.openfigi = opts.openfigi || require('./clients/openfigi').createOpenFigi({ config, fetchImpl });
    ctx.funds = require('./domain/funds').createFunds({ store, edgar: ctx.edgar, figi: ctx.openfigi, log });
    // Game economies (12-04): in-game prices from the games that publish their markets.
    ctx.gameClients = opts.games || require('./clients/games').createGames({ config, fetchImpl });
    ctx.gameMarkets = require('./domain/games').createGamesDomain({ store, games: ctx.gameClients, log });
    // Congress (12-04): members of the House and their trades from the STOCK Act reports they file with the Clerk.
    ctx.house = opts.house || require('./clients/house').createHouse({ config, fetchImpl });
    ctx.senate = opts.senate !== undefined ? opts.senate : (config.congress && config.congress.senate === false ? null : require('./clients/senate').createSenate({ config, fetchImpl }));
    ctx.congress = require('./domain/congress').createCongress({ store, house: ctx.house, senate: ctx.senate, log, years: config.congress ? config.congress.years : 2 });
    // One list of everything new (domain/changes.js; GET /api/v1/changes), with waiting for the next row.
    ctx.changes = require('./domain/changes').createChanges({ store, config: config.changes, abs: (p) => ctx.urls.abs(p) });
    // Day files for back-testing (domain/archive.js; GET /api/v1/archive/…): the worker writes them when TRADE_ARCHIVE=on.
    ctx.archive = require('./domain/archive').createArchive({ store, changes: ctx.changes, rights: ctx.rights, config: config.archive, keepDays: config.changes.keepDays, log });
    ctx.briefs = require('./domain/briefs').createBriefs({ store, config, ctx, ai: ctx.ai, log });
    // The market-wide brief (domain/market-briefs.js), through the same OpenVibe.AI seam.
    ctx.marketBriefs = require('./domain/market-briefs').createMarketBriefs({ store, config, ctx, ai: ctx.ai, log });
    // Sign-in with OpenVibe.Network (openvibe-sdk/sso): routes, offline session verification through the
    // shared JWKS client, state + PKCE. ctx.jwks is the same client viewer.js verifies service tokens with.
    ctx.jwksUrl = `${String(config.networkInternalUrl || config.networkUrl).replace(/\/+$/, '')}/api/.well-known/jwks`;
    ctx.auth = opts.auth || createSsoClient({
        site: 'trade', baseUrl: config.baseUrl,
        clientId: config.oauth.clientId, clientSecret: config.oauth.clientSecret,
        redirectUri: config.oauth.redirectUri, scope: config.oauth.scope,
        networkUrl: config.networkUrl, networkInternalUrl: config.networkInternalUrl,
        issuer: config.issuer || config.networkUrl, secureCookies: config.cookies.secure, relatedPasskeys: true, log,
    });
    ctx.jwks = jwksClient(ctx.jwksUrl, { log });
    ctx.jwks.keys().catch(() => {});   // warm the key cache at boot (non-fatal if the Network is down)
    ctx.viewers = createViewerResolver({ auth: ctx.auth, config, jwksUrl: ctx.jwksUrl });
    ctx.common = createCommon({ config, store });
    // The companies OpenVibe.Sources watches on SEC (domain/sec-watch.js); off unless TRADE_SEC_WATCHLIST=on.
    ctx.secWatch = require('./domain/sec-watch').createSecWatch({ store, config, fetchImpl, log });
    ctx.worker = createWorker({ config, sync: ctx.sync, documents: ctx.documents, freshness: ctx.freshness, indexing: ctx.indexing, outbox: ctx.outbox, facts: ctx.facts, briefs: ctx.briefs, marketBriefs: ctx.marketBriefs, sec: ctx.sec, people: ctx.people, edgar: ctx.edgar, markets: ctx.markets, stocks: ctx.stocks, news: ctx.news, dossiers: ctx.dossiers, ai: ctx.ai, funds: ctx.funds, gameMarkets: ctx.gameMarkets, congress: ctx.congress, secWatch: ctx.secWatch, archive: ctx.archive, log });

    const app = express();
    // GET /openapi.json (SEO-3): this service's API as OpenAPI 3.1, generated from the contracts (openvibe-contracts)
    // without the operations they mark internal-only, plus the public reads newer than them (http/openapi.js).
    define(app, 'get', '/openapi.json', 'openApi', (_req, res) => {
        const doc = require('./http/openapi').served(require('openvibe-contracts').openapi.document('trade'));
        if (!doc) return res.status(404).type('text/plain').send('No API document.');
        res.set('Cache-Control', 'public, max-age=3600').set('Access-Control-Allow-Origin', '*').json(doc);
    });
    app.disable('x-powered-by');
    app.set('trust proxy', config.trustProxy);
    // metricsPath: open tabs report their update outcomes to POST /release-metrics (defined below).
    const release = require('openvibe-shared/release').createRelease({ service: 'trade', root: path.join(__dirname, '..'), metricsPath: '/release-metrics' });
    require('./render/layout').setRelease(release.release);
    const metrics = require('openvibe-shared/metrics').instrument(app, { service: 'trade', release: release.release });
    app.locals.metrics = metrics.registry;
    ctx.secWatch.metrics(metrics.registry);
    // Request telemetry (openvibe-sdk/service, plan T1): one aggregated sample per route template, method and status
    // class each flush, stored in this service's telemetry_samples table; /shared, health, readiness and /metrics make
    // none. server/index.js flushes it every minute and on stop, and keeps the table to 14 days.
    ctx.telemetry = createHttpTelemetry({ service: 'trade', sink: opts.telemetrySink || createPgTelemetrySink({ db: store.db, log }), skipPrefixes: ['/shared'], intervalMs: 60_000 });
    app.use(ctx.telemetry.middleware());
    app.locals.ctx = ctx;
    // Per-actor limits (http/actor-limits.js) on /api/v1 and the forms, counted once each router resolved
    // req.viewer; the per-address limits below stay.
    // Valkey (ADR-035): shared, never-authoritative state (per-actor limit counters). Optional.
    const valkey = opts.valkey !== undefined ? opts.valkey : (config.valkey.url ? require('openvibe-sdk/valkey').createValkey({ url: config.valkey.url, prefix: config.valkey.prefix, log }) : null);
    ctx.valkey = valkey;
    ctx.limits = createActorLimits({ config, now: opts.limitsNow || (() => Date.now()), registry: metrics.registry, log, valkey });

    app.use(contracts.http.middleware());
    app.use(helmet({
        contentSecurityPolicy: {
            directives: {
                defaultSrc: ["'self'"],
                // The OpenVibe Frame (theme-loader, navbar, footer) comes from the Network; the inline init is ours.
                // Cloudflare Web Analytics: the edge injects its beacon into every page (as on Wiki and Live).
                scriptSrc: ["'self'", "'unsafe-inline'", 'https://openvibe.network', 'https://static.cloudflareinsights.com'],
                styleSrc: ["'self'", "'unsafe-inline'", 'https://openvibe.network', 'https://fonts.googleapis.com', 'https://cdnjs.cloudflare.com'],
                fontSrc: ["'self'", 'data:', 'https://fonts.gstatic.com', 'https://cdnjs.cloudflare.com'],
                imgSrc: ["'self'", 'data:', 'https:'],
                // openvibe.events: release notifications (release-watch's EventSource, openvibe-shared 1.17).
                // The navbar's Messages count asks Chat (openvibe-shared 4.130.0).
                connectSrc: ["'self'", 'https://openvibe.chat', 'https://openvibe.network', 'https://openvibe.media', 'https://openvibe.events', 'https://cloudflareinsights.com'],
                // TradingView's own charts for stocks (render/tradingview.js): their frame, their numbers, their name.
                frameSrc: ["'self'", 'https://openvibe.network', 'https://openvibe.chat', 'https://www.tradingview-widget.com'],
                frameAncestors: ["'self'"],
                objectSrc: ["'none'"],
                baseUri: ["'self'"],
                formAction: ["'self'", 'https://openvibe.network'],
            },
        },
        crossOriginEmbedderPolicy: false,
        crossOriginResourcePolicy: { policy: 'same-site' },
        referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    }));
    app.use(cookieParser());

    // ── Machine endpoints ───────────────────────────────────
    const machine = express.Router();
    define(machine, 'get', '/api/health', 'health', (_req, res) => res.json({ status: 'ok', service: 'openvibe-trade', version: VERSION }));
    // What release.mount(app, { registry }) registers, through define() like every Trade route:
    // GET /release.json (ADR-016) and POST /release-metrics (release_client_updates_total in /metrics).
    define(machine, 'get', '/release.json', 'releaseInfo', release.handler);
    define(machine, 'post', '/release-metrics', 'releaseMetrics', release.collect(metrics.registry));
    const readiness = createTradeReadiness({ store, jwks: ctx.jwks, outbox: ctx.outbox, sync: ctx.sync, freshness: ctx.freshness, release: release.release, valkey: ctx.valkey });
    define(machine, 'get', '/api/ready', 'readiness', readiness.handler);
    app.use(machine);

    // ── Signed OpenVibe.Events deliveries (before any body parser) ──
    // Account export and deletion (ADR-033, domain/account-data.js), pushed to Network with this service's own token.
    ctx.accountData = accountDataLib.create({ db: store.db, log });
    ctx.accountSend = opts.accountSend || (config.oauth.clientSecret
        ? createNetworkSender({ networkInternalUrl: config.networkInternalUrl, clientId: config.oauth.clientId, clientSecret: config.oauth.clientSecret, fetch: fetchImpl })
        : null);
    app.use(createWebhook({ store, config, ingest: ctx.sync, log, accountData: ctx.accountData, accountSend: ctx.accountSend }).router);

    // ── Sign-in (OAuth2 client of OpenVibe.Network) ─────────
    // /auth/me is the navbar's who-is-signed-in read on every page, so it is not counted with sign-ins: 60 page views in 15 minutes made a signed-in visitor look signed out.
    app.use('/auth/', rateLimit({ windowMs: 15 * 60_000, max: 60, skip: (req) => req.path === '/me', standardHeaders: true, legacyHeaders: false }));
    app.use('/auth', ctx.auth.router(express));
    {
        const legal = require('openvibe-shared/legal');
        const legalRouter = express.Router();
        define(legalRouter, 'get', legal.PATHS, 'legalPage', legal.handler({ id: 'trade', service: 'trade', host: 'openvibe.trade', name: 'OpenVibe.Trade', profile: 'information' }));
        app.use(legalRouter);
    }

    // GET /<key>.txt — the IndexNow key file (mounted only when a key is configured; it serves itself).
    if (indexnow.enabled) app.use(indexnow.keyFile);

    // ── Static assets (content-hashed ?v= → immutable) ──────
    // This site's own pinned copy of the OpenVibe Frame's browser files (openvibe-shared/serve).
    app.use('/shared', require('openvibe-shared/serve').handler());
    app.use(express.static(PUBLIC_DIR, {
        index: false, redirect: false,
        setHeaders(res, filePath) {
            const rel = path.relative(PUBLIC_DIR, filePath).split(path.sep).join('/');
            const v = res.req && res.req.query && res.req.query.v;
            res.setHeader('Cache-Control', cache.assetHeaders(rel, { hashed: !!v && v === assetVersion(rel) }));
        },
    }));

    // ── API ─────────────────────────────────────────────────
    // ── /api/v1/watchlist/:id/share — the one Share sheet's API (openvibe-sdk/share) ──
    // GET/PUT .../share, .../share/requests, .../share/transfer[/accept|decline|cancel], GET /api/v1/share/people
    // and /api/v1/shared-with-me. Access is still decided by canView on every read path; the router answers only
    // its own paths.
    {
        const shareApi = express.Router();
        shareApi.use(ctx.viewers.middleware());
        shareApi.use(ctx.sharing.shares.router({
            service: 'trade',
            authenticate: (req) => ctx.sharing.shareViewer(req.viewer),
            describe: ctx.sharing.describe,
        }));
        const SHARE_PATH = /^\/api\/v1\/(?:shared-with-me$|share\/people$|[^/]+\/[^/]+\/share(?:\/|$))/;
        app.use((req, res, next) => (SHARE_PATH.test(req.path) ? shareApi(req, res, next) : next()));
    }
    // Expire members and transfers and send queued share events/notifications. Unref'd: it never holds a test open.
    if (opts.startSharingWorker !== false) {
        const timer = setInterval(() => { ctx.sharing.work().catch(() => { /* logged inside */ }); }, 15_000);
        if (timer.unref) timer.unref();
        app.locals.sharingTimer = timer;
    }
    // A public list's unknown query parameter answers 400 by name (http/known-params.js), before any router reads the query.
    app.use('/api/v1', require('./http/known-params').knownParams());
    // And an empty public list says why (empty_reason, empty_note: http/empty-reason.js).
    app.use('/api/v1', require('./http/empty-reason').explainEmpty());
    // People (12-04): insiders' holdings, trades and signals, as JSON (before the API's own not-found answer).
    app.use('/api/v1', rateLimit({ windowMs: 60_000, max: 240, standardHeaders: true, legacyHeaders: false }), require('./http/people').createPeopleApi(ctx));
    app.use('/api/v1', rateLimit({ windowMs: 60_000, max: 240, standardHeaders: true, legacyHeaders: false }), require('./http/markets').createMarketsApi(ctx));
    app.use('/api/v1', rateLimit({ windowMs: 60_000, max: 240, standardHeaders: true, legacyHeaders: false }), require('./http/funds').createFundsApi(ctx));
    app.use('/api/v1', rateLimit({ windowMs: 60_000, max: 240, standardHeaders: true, legacyHeaders: false }), require('./http/games').createGamesApi(ctx));
    app.use('/api/v1', rateLimit({ windowMs: 60_000, max: 240, standardHeaders: true, legacyHeaders: false }), require('./http/congress').createCongressApi(ctx));
    app.use('/api/v1', rateLimit({ windowMs: 60_000, max: 240, standardHeaders: true, legacyHeaders: false }), require('./http/changes').createChangesApi(ctx));
    app.use('/api/v1', rateLimit({ windowMs: 60_000, max: 240, standardHeaders: true, legacyHeaders: false }), require('./http/archive').createArchiveApi(ctx));
    app.use('/api/v1', rateLimit({ windowMs: 60_000, max: 240, standardHeaders: true, legacyHeaders: false }), require('./http/portfolios').createPortfoliosApi(ctx));
    app.use('/api/v1', rateLimit({ windowMs: 60_000, max: 240, standardHeaders: true, legacyHeaders: false }), require('./http/releases').createReleasesApi(ctx));
    app.use('/api/v1', rateLimit({ windowMs: 60_000, max: 240, standardHeaders: true, legacyHeaders: false }), createApi(ctx));
    // MCP (12-04, server/mcp.js): everything Trade shows as tools for agents; public information, read only.
    {
        const tradeMcp = require('./mcp').createTradeMcp(ctx);
        const { define: defineRoute } = require('./http/routes');
        const mcpRouter = express.Router();
        defineRoute(mcpRouter, 'post', '/mcp', 'answerMcp', rateLimit({ windowMs: 60_000, max: 120, standardHeaders: true, legacyHeaders: false }), express.json({ limit: '256kb' }),
            (req, res, next) => { tradeMcp.handler(req, res).catch(next); });
        defineRoute(mcpRouter, 'all', '/mcp', 'refuseMcpMethod', (req, res) => res.status(405).set('Allow', 'POST').json({ error: 'POST a JSON-RPC request.' }));
        app.use(mcpRouter);
    }

    // ── Pages (the viewer is resolved for browsers only; service tokens are not identities here) ──
    app.use(ctx.viewers.middleware({ services: false }));
    app.use(createDiscovery(ctx));
    app.use(['/watchlists', '/alerts', '/editor', '/portfolios'], rateLimit({ windowMs: 60_000, max: 120, standardHeaders: true, legacyHeaders: false }));
    app.use(createPrivate(ctx));
    app.use(createEditor(ctx));

    const pageRoutes = createPages(ctx);
    // The agent layer (openvibe-shared/agent-layer): /.well-known/agent.json and mcp.json, and the Markdown twins
    // of the public pages. Mounted before the page routes but gated to manifest/MCP and twin requests only, so a
    // browser keeps the page's own render (signed in or out) and only an agent request reaches the agent layer.
    // The paths are matched exactly, so /.well-known/security.txt and the rest of /.well-known/ are untouched.
    // Before every page router, not only createPages: /games/osrs/:item took /games/osrs/12203-ancient-mitre.md for an item and
    // answered 404, 10,727 times on 2026-12-06 alone.
    const agentLayer = require('openvibe-shared/agent-layer');
    agentLayer.mount({ use: (mw) => app.use((req, res, next) => {
        const p = req.path || '';
        const agentPath = p === '/.well-known/agent.json' || p === '/.well-known/mcp.json' || p === '/.well-known/mcp';
        const twin = p.endsWith('.md') || req.query.format === 'markdown' || /text\/markdown/.test(String(req.get('accept') || ''));
        if (!agentPath && !twin) return next();
        return mw(req, res, next);
    }) }, {
        descriptor: require('./agent-descriptor'),
        render: require('./agent-pages').createAgentPages({ router: pageRoutes, parseQuery: app.get('query parser fn') }).renderPublicPage,
    });

    app.use(require('./http/people').createPeoplePages(ctx));
    app.use(require('./http/markets').createMarketsPages(ctx));
    app.use(require('./http/funds').createFundsPages(ctx));
    app.use(require('./http/games').createGamesPages(ctx));
    app.use(require('./http/congress').createCongressPages(ctx));
    app.use(require('./http/portfolios').createPortfoliosPages(ctx));
    app.use(require('./link-header').linkHeader());   // SEO-24: the head's twin and llms.txt links, as a Link: header
    app.use(pageRoutes);
    app.use(function pageNotFound(req, res) { ctx.common.notFound(req, res); });

    // eslint-disable-next-line no-unused-vars
    app.use(function errorHandler(err, req, res, _next) {
        log.error('[Trade]', err && err.stack ? err.stack : err);
        if (res.headersSent) return;
        res.set('Cache-Control', cache.htmlHeaders({ private: true }));
        if (req.path.startsWith('/api/')) return contracts.http.sendProblem(res, 500, 'internal.error', { detail: 'Internal error', ctx: req.ov });
        res.status(500).type('text/plain').send('Something went wrong on our side. Try again in a moment.');
    });

    return { app, ctx };
}

module.exports = { createApp };
