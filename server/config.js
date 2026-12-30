'use strict';

/**
 * OpenVibe.Trade configuration. Every value comes from the environment (production:
 * /etc/openvibe/trade.env, see .env.example). Only environment variable NAMES appear in code and
 * docs; secrets are never logged.
 *
 * load(env) is pure so tests can build a config without touching process.env.
 */
require('dotenv').config();

const trim = (s) => String(s || '').replace(/\/+$/, '');
const int = (v, def) => (Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : def);
const list = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);


/** A secret kept in a file (TRADE_STOCKS_KEY_FILE): its first line, or '' when there is no such file. */
function readKeyFile(file) {
    if (!file) return '';
    try { return require('fs').readFileSync(String(file), 'utf8').split(/\r?\n/)[0]; } catch { return ''; }
}

function load(env = process.env) {
    const nodeEnv = env.NODE_ENV || 'development';
    const isProduction = nodeEnv === 'production';
    const port = int(env.PORT, 4860);
    const baseUrl = trim(env.BASE_URL || (isProduction ? 'https://openvibe.trade' : `http://localhost:${port}`));

    return {
        service: 'trade',
        port,
        host: env.HOST || '127.0.0.1',
        nodeEnv,
        isProduction,
        // Public origin: canonical URLs, feeds, sitemaps and JSON-LD are built from it.
        baseUrl,
        // The sitemaps' and /llms-full.txt's instrument list (every index candidate's gate decision) is built at most
        // once in this window and shared (one build serves concurrent readers either way). Each crawler fetch of
        // /sitemap.xml weighed every candidate: a few queries each, all at once. 0 = no reuse.
        sitemapTtlMs: int(env.TRADE_SITEMAP_TTL_MS, isProduction ? 10 * 60 * 1000 : 0),
        trustProxy: env.TRUST_PROXY != null ? Number(env.TRUST_PROXY) : 2,
        // Per-actor limits (server/http/actor-limits.js, roadmap WS-R task 4): the API reads one caller
        // may make per minute and per hour. Writes set their own numbers there.
        actorLimits: {
            minute: Math.max(1, int(env.TRADE_LIMITS_MINUTE, 120)),
            hour: Math.max(1, int(env.TRADE_LIMITS_HOUR, 3000)),
        },

        // PostgreSQL (ADR-035): DATABASE_URL serves (PgBouncer), DATABASE_DIRECT_URL migrates (owner role).
        // TRADE_PGLITE_DIR overrides the embedded dev database directory (tests: one of their own).
        db: { url: env.DATABASE_URL || '', directUrl: env.DATABASE_DIRECT_URL || '', pgliteDir: env.TRADE_PGLITE_DIR || '' },
        valkey: { url: env.VALKEY_URL || '', prefix: env.VALKEY_PREFIX || 'ov:trade:' },

        // OpenVibe.Network: SSO (OAuth2 authorization server), JWKS, client-credentials tokens.
        networkUrl: trim(env.OV_NETWORK_URL || 'https://openvibe.network'),
        networkInternalUrl: trim(env.OV_NETWORK_INTERNAL_URL || 'http://127.0.0.1:4000'),
        oauth: {
            clientId: env.OV_OAUTH_CLIENT_ID || 'trade',
            clientSecret: env.OV_OAUTH_CLIENT_SECRET || '',
            redirectUri: env.OV_OAUTH_REDIRECT_URI || `${baseUrl}/auth/callback`,
            scope: 'profile theme',
        },
        cookies: { secure: env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : isProduction },
        // Signs the per-session form token (CSRF). Unset: a random per-process key.
        formSecret: env.TRADE_FORM_SECRET || '',

        // Editors: Network subjects (usr_…) who may create instruments, write context and review
        // AI drafts (a product role). Staff with staff.editorial.manage are editors too.
        editors: list(env.TRADE_EDITORS),

        // OpenVibe.Sources: the trade category (filings, market data feeds). Read with a service
        // token (sources.item.read, sources.source.read). Off until the client secret is set.
        sources: {
            internalUrl: trim(env.OV_SOURCES_INTERNAL_URL || 'http://127.0.0.1:4720'),
            category: 'trade',
            syncIntervalMs: int(env.TRADE_SYNC_INTERVAL_MS, 60_000),
            pageLimit: Math.min(Math.max(int(env.TRADE_SYNC_PAGE_LIMIT, 200), 1), 500),
            maxPagesPerRun: Math.max(int(env.TRADE_SYNC_MAX_PAGES, 20), 1),
        },

        // The companies OpenVibe.Sources reads SEC's page of every 75 s (domain/sec-watch.js): Trade's list, sent at most
        // every checkMs when it changed and every everyMs anyway. Off unless TRADE_SEC_WATCHLIST=on: Sources' address
        // needs the capability `scope`, which Contracts, Sources and Network do not have yet.
        secWatch: {
            enabled: env.TRADE_SEC_WATCHLIST === 'on',
            scope: 'sources.watchlist.write',
            checkMs: Math.max(int(env.TRADE_SEC_WATCHLIST_CHECK_MS, 5 * 60_000), 10_000),
            everyMs: 60 * 60_000,
            maxPauseMs: 2 * 60 * 60_000,
            timeoutMs: Math.max(int(env.TRADE_SEC_WATCHLIST_TIMEOUT_MS, 10_000), 100),
        },

        // Freshness. A source without its own window (Sources' stale_after_sec) uses this one.
        freshness: {
            defaultStaleAfterSec: Math.max(int(env.TRADE_DEFAULT_STALE_AFTER_SEC, 3 * 3600), 60),
            // How old a monetary observation may be before the page is noindex (stale_price).
            priceMaxAgeMs: Math.max(int(env.TRADE_PRICE_MAX_AGE_SEC, 24 * 3600), 60) * 1000,
        },

        // Indexability policy for instrument pages (openvibe-publishing/seo gate). Financial pages
        // are a sensitive category: nothing is indexable before a person-reviewed context exists.
        gate: { minWords: Math.max(int(env.TRADE_GATE_MIN_WORDS, 60), 0) },

        // IndexNow (openvibe-shared/indexnow): a key makes search engines recrawl an instrument page
        // the moment it appears, changes or leaves the index (the key file is served at /<key>.txt).
        // Unset → off: no key file, nothing sent. Tests and drills never set it.
        indexnow: { key: String(env.INDEXNOW_KEY || '').trim() },

        // OpenVibe.Events: the outbox relay runs only when EVENTS_URL and the client secret are set.
        events: {
            url: trim(env.EVENTS_URL || ''),
            intervalMs: int(env.EVENTS_RELAY_INTERVAL_MS, 2000),
            // Signed webhook deliveries (sources.* topics) wake the Sources sync early.
            webhookSecret: env.TRADE_EVENTS_WEBHOOK_SECRET || '',
        },

        worker: {
            enabled: env.TRADE_WORKER !== 'off',
            freshnessIntervalMs: int(env.TRADE_FRESHNESS_INTERVAL_MS, 60_000),
        },

        // SEC EDGAR's XBRL company facts (domain/facts.js, clients/sec.js): read for a company when it files a report
        // (the briefs tick, at most perTick a tick) or when a reader asks for a brief. SEC's fair access wants a
        // User-Agent with a contact and at most 10 requests a second; requests here are spaced minIntervalMs apart.
        sec: {
            enabled: env.TRADE_SEC_FACTS !== 'off',
            userAgent: String(env.TRADE_SEC_USER_AGENT || 'OpenVibe.Trade/1 (+https://openvibe.trade; Contact@OpenVibe.Network)'),
            minIntervalMs: Math.max(int(env.TRADE_SEC_MIN_INTERVAL_MS, 1000), 150),
            perTick: Math.max(int(env.TRADE_SEC_PER_TICK, 10), 0),
        },

        // People (domain/people.js, clients/edgar.js; 12-04): SEC's ownership filings (Forms 3, 4, 5). Every intervalMs
        // the worker queues the live feed's new filings, walks one daily index (yesterday's once a day, then back to
        // backfillDays) and reads up to perTick filings, requests spaced minIntervalMs apart (with the facts client's
        // one a second, well under SEC's ten).
        insiders: {
            enabled: env.TRADE_INSIDERS !== 'off',
            intervalMs: Math.max(int(env.TRADE_INSIDERS_INTERVAL_MS, 5 * 60_000), 30_000),
            perTick: Math.max(int(env.TRADE_INSIDERS_PER_TICK, 120), 0),
            backfillDays: Math.min(Math.max(int(env.TRADE_INSIDERS_BACKFILL_DAYS, 30), 0), 3650),
            minIntervalMs: Math.max(int(env.TRADE_INSIDERS_MIN_INTERVAL_MS, 250), 110),
        },

        // Markets (domain/markets.js, clients/coingecko.js; 12-04): every intervalMs the top coins and gold and silver
        // (by their tokens) are read from CoinGecko's public API, calls spaced minIntervalMs apart.
        markets: {
            enabled: env.TRADE_MARKETS !== 'off',
            intervalMs: Math.max(int(env.TRADE_MARKETS_INTERVAL_MS, 5 * 60_000), 60_000),
            top: Math.min(Math.max(int(env.TRADE_MARKETS_TOP, 100), 10), 250),
            minIntervalMs: Math.max(int(env.TRADE_MARKETS_MIN_INTERVAL_MS, 6000), 1000),
            coingeckoKey: String(env.TRADE_COINGECKO_KEY || ''),
        },

        // Stock prices (domain/stocks.js, clients/stocks.js; 12-04): every intervalMs up to perTick trading days read
        // from the provider (Massive: every US stock's day in one call; its free plan answers at end of day, five calls a
        // minute), the newest finished day first, then back backfillDays. Off without a key: TRADE_STOCKS_KEY, or
        // TRADE_STOCKS_KEY_FILE naming a file that holds it.
        stocks: {
            enabled: env.TRADE_STOCKS !== 'off',
            provider: String(env.TRADE_STOCKS_PROVIDER || 'massive'),
            key: String(env.TRADE_STOCKS_KEY || readKeyFile(env.TRADE_STOCKS_KEY_FILE) || '').trim(),
            intervalMs: Math.max(int(env.TRADE_STOCKS_INTERVAL_MS, 15 * 60_000), 60_000),
            perTick: Math.min(Math.max(int(env.TRADE_STOCKS_PER_TICK, 3), 1), 5),
            backfillDays: Math.min(Math.max(int(env.TRADE_STOCKS_BACKFILL_DAYS, 365), 7), 730),
        },

        // News (domain/news.js; 12-04): every intervalMs up to perTick people and companies with fresh signals are
        // searched through OpenVibe.Exchange (category news, free engines), each at most every few hours.
        news: {
            enabled: env.TRADE_NEWS !== 'off',
            intervalMs: Math.max(int(env.TRADE_NEWS_INTERVAL_MS, 15 * 60_000), 60_000),
            perTick: Math.min(Math.max(int(env.TRADE_NEWS_PER_TICK, 6), 0), 30),
        },

        // Funds (domain/funds.js; 12-04): every intervalMs up to perTick well-known managers' newest 13F reports are read
        // (each fund checked every 12 hours); their CUSIPs are mapped to tickers by OpenFIGI (a key is optional).
        funds: {
            enabled: env.TRADE_FUNDS !== 'off',
            intervalMs: Math.max(int(env.TRADE_FUNDS_INTERVAL_MS, 30 * 60_000), 60_000),
            perTick: Math.min(Math.max(int(env.TRADE_FUNDS_PER_TICK, 3), 0), 20),
            openfigiKey: String(env.TRADE_OPENFIGI_KEY || ''),
        },

        // Game economies (domain/games.js; 12-04): every intervalMs each game's market is read once (one call per
        // endpoint; item names once a day).
        games: {
            enabled: env.TRADE_GAMES !== 'off',
            intervalMs: Math.max(int(env.TRADE_GAMES_INTERVAL_MS, 15 * 60_000), 5 * 60_000),
        },

        // Congress (domain/congress.js; 12-04): the House Clerk's disclosure indexes and the Senate's eFD list for this
        // year and the last (every three hours), then every intervalMs up to perTick periodic transaction reports read,
        // the newest first (the House's PDFs with poppler's pdftotext, the Senate's HTML tables).
        congress: {
            enabled: env.TRADE_CONGRESS !== 'off',
            senate: env.TRADE_CONGRESS_SENATE !== 'off',
            intervalMs: Math.max(int(env.TRADE_CONGRESS_INTERVAL_MS, 15 * 60_000), 60_000),
            perTick: Math.min(Math.max(int(env.TRADE_CONGRESS_PER_TICK, 8), 0), 40),
            years: Math.min(Math.max(int(env.TRADE_CONGRESS_YEARS, 2), 1), 5),
            pdftotext: String(env.TRADE_PDFTOTEXT || 'pdftotext'),
        },

        // One list of everything new (domain/changes.js; GET /api/v1/changes?wait=): at most `waiting` clients wait at
        // once, `waitingPerAddress` from one address; past either the answer comes at once. One check per checkMs per
        // process wakes them. Rows are kept keepDays.
        changes: {
            waiting: Math.min(Math.max(int(env.TRADE_CHANGES_WAITING, 500), 0), 5000),
            waitingPerAddress: Math.min(Math.max(int(env.TRADE_CHANGES_WAITING_PER_ADDRESS, 4), 0), 100),
            checkMs: Math.min(Math.max(int(env.TRADE_CHANGES_CHECK_MS, 1000), 100), 5000),
            keepDays: Math.min(Math.max(int(env.TRADE_CHANGES_KEEP_DAYS, 90), 14), 365),
        },
        // Day files (domain/archive.js; GET /api/v1/archive/…): one file per kind and finished UTC day, written under
        // the service's data folder (systemd's STATE_DIRECTORY, or TRADE_ARCHIVE_DIR; an absolute path only, never
        // ./data). Off unless TRADE_ARCHIVE=on, and off in a restore drill (TRADE_DRILL=1 or OV_DRILL=1) like the
        // other jobs. It stops (and says so in the index) at maxBytes in all or below minFreeBytes left on the disk.
        archive: (() => {
            const dir = String(env.TRADE_ARCHIVE_DIR || (env.STATE_DIRECTORY ? `${String(env.STATE_DIRECTORY).split(':')[0]}/archive` : ''));
            return {
                enabled: env.TRADE_ARCHIVE === 'on' && env.TRADE_DRILL !== '1' && env.OV_DRILL !== '1',
                dir: require('path').isAbsolute(dir) ? require('path').normalize(dir) : '',
                intervalMs: Math.max(int(env.TRADE_ARCHIVE_INTERVAL_MS, 15 * 60_000), 60_000),
                maxBytes: Math.max(int(env.TRADE_ARCHIVE_MAX_BYTES, 20 * 2 ** 30), 0),
                minFreeBytes: Math.max(int(env.TRADE_ARCHIVE_MIN_FREE_BYTES, 2 ** 30), 0),
            };
        })(),

        // Dossiers (domain/dossiers.js; 12-05): every intervalMs up to perTick people and members of Congress with fresh
        // activity get an AI-written profile (OpenVibe.AI trade.summarize_person), at most perDay a day for the site.
        dossiers: {
            enabled: env.TRADE_DOSSIERS !== 'off',
            intervalMs: Math.max(int(env.TRADE_DOSSIERS_INTERVAL_MS, 30 * 60_000), 60_000),
            perTick: Math.min(Math.max(int(env.TRADE_DOSSIERS_PER_TICK, 2), 1), 10),
            perDay: Math.min(Math.max(int(env.TRADE_DOSSIERS_PER_DAY, 40), 0), 500),
        },

        // OpenVibe.AI (clients/ai.js): trade.summarize_market_context writes the AI briefs. Off without the URL.
        ai: {
            internalUrl: trim(env.OV_AI_INTERNAL_URL || ''),
            waitMs: int(env.TRADE_AI_WAIT_MS, 60_000),
        },
        // AI briefs (domain/briefs.js): the worker writes at most perTick each intervalMs, and the whole site (the
        // worker and readers together) at most perHour.
        briefs: {
            intervalMs: Math.max(int(env.TRADE_BRIEFS_INTERVAL_MS, 10 * 60_000), 10_000),
            perTick: Math.max(int(env.TRADE_BRIEFS_PER_TICK, 6), 0),
            perHour: Math.max(int(env.TRADE_BRIEFS_PER_HOUR, 40), 0),
            // The worker's report briefs ask OpenVibe.AI for the batch class. TRADE_BRIEFS_BATCH=off keeps them
            // synchronous (an incident switch); the deadline is 1 to 72 hours and OpenVibe.AI's own default is 24.
            batch: String(env.TRADE_BRIEFS_BATCH || 'on').trim().toLowerCase() !== 'off',
            batchDeadlineHours: Math.max(1, Math.min(72, int(env.TRADE_BRIEFS_BATCH_DEADLINE_HOURS, 3))),
        },
        // The market-wide brief (domain/market-briefs.js): one UTC day at most, from the day's filings, euro rates and
        // companies with new filings or figures. Off when TRADE_MARKET_BRIEFS=off, and always off without OpenVibe.AI.
        marketBriefs: {
            enabled: env.TRADE_MARKET_BRIEFS !== 'off',
            intervalMs: Math.max(int(env.TRADE_MARKET_BRIEFS_INTERVAL_MS, 10 * 60_000), 10_000),
        },

        // Browser origins that may call /api/v1 with a Bearer Network JWT (no cookies cross origins).
        apiCorsOrigins: list(env.API_CORS_ORIGINS || 'https://openvibe.network'),

        limits: {
            watchlistsPerSubject: 20,
            itemsPerWatchlist: 200,
            alertRulesPerSubject: 100,
        },
    };
}

module.exports = { load };
