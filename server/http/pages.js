'use strict';

/**
 * Public pages, server-rendered and complete without JavaScript:
 *
 *   GET /                   the front page: numbers, AI briefs, euro rates, new reports, filings by form, newest
 *                           filings, companies with something new, questions (render/home.js)
 *   GET /instruments        every instrument, the newest filing or figure first (was the front page's list)
 *   GET /filings[?form=]    the newest SEC filings, optionally of one form type
 *   GET /resolve?q=         deterministic resolution (CIK → ticker → exact name); one match → 302
 *   GET /i/:symbol          the instrument page: observations with timestamps and sources, context
 *                           with its disclosure, documents, source freshness ("stale since")
 *   GET /i/:symbol.json     the same data as JSON
 *   GET /sources            freshness of every source
 *
 * A lower-case symbol or a ticker alias answers 301 to the canonical /i/:SYMBOL.
 */
const express = require('express');
const { firstQuery } = require('../first-query');
const ovServe = require('openvibe-shared/serve');
const showcase = require('openvibe-shared/showcase');
const frame = require('openvibe-shared/frame');
const seo = require('openvibe-publishing/seo');
const cache = require('openvibe-shared/cache-policy');
const rateLimit = require('express-rate-limit');
const { ApiError } = require('./errors');
const { paginate, breadcrumbsHtml } = require('openvibe-publishing/ssr');
const { FEEDS, trail } = require('../render/page-meta');
const { elsewhere } = require('../render/elsewhere');
const views = require('../render/views');
const home = require('../render/home');
const { SITE_SUMMARY } = require('../render/layout');
const { define } = require('./routes');
const { createTtlCache } = require('./ttl-cache');
const { symbolsOf } = require('../render/tickers');
const REVIEW_POLICY = require('../domain/review-policy');

function createPages(ctx) {
    const { config, instruments, documents, reading, freshness, urls, watchlists, context, common, sync, observations } = ctx;
    const router = express.Router();
    require('./releases').registerReleasePage(router, ctx);
    const FILINGS_PER_PAGE = 50;
    // /filings is the same for every anonymous reader: its four queries (two counts, the page and the form list) were
    // ~15 ms each on 9k documents. A minute is as stale as its own Cache-Control header already lets a shared cache be.
    const filingsCache = createTtlCache({ ttlMs: 60_000, max: 100 });
    const listing = (path) => seo.evaluate({ state: 'published', visibility: 'public', canonicalUrl: urls.abs(path), wordCount: 0 }, { policy: { minWords: 0 } });

    // What shipped on OpenVibe.Trade: the shared update log every OpenVibe site has.
    define(router, 'get', '/updates', 'showUpdates', (req, res) => {
        const decision = listing('/updates');
        common.page(req, res, {
            title: 'What shipped on OpenVibe.Trade', canonical: urls.abs('/updates'), decision, feeds: FEEDS,
            jsonLd: [trail(decision, [{ name: 'Trade', url: '/' }, { name: 'What shipped' }], urls.abs, urls.abs('/updates'))].filter(Boolean),
            body: breadcrumbsHtml([{ name: 'Trade', url: '/' }, { name: 'What shipped' }]) + frame.updatesBody({ service: 'trade', siteName: 'OpenVibe.Trade' }) + `<script src="${ovServe.url('shipped.js')}" defer></script>`,
        });
    });
    /** Each listed instrument's headline number (its latest price, close or rate, else its first metric), else its newest filing. */
    async function headlines(list, now) {
        const latest = new Map(await Promise.all(list.map(async (i) => {
            const rows = await observations.latest(i);
            const pick = ['price', 'close', 'rate'].map((m) => rows.find((o) => o.metric === m)).find(Boolean) || rows[0];
            return [i.id, pick ? await observations.dto(pick, { now }) : null];
        })));
        // Without a headline number, the newest filing stands in on the list.
        const latestDocs = new Map((await Promise.all(list.filter((i) => !latest.get(i.id)).map(async (i) => {
            const [d] = await documents.forInstrument(i, { limit: 1 });
            return d ? [i.id, documents.dto(d)] : null;
        }))).filter(Boolean));
        return { latest, latestDocs };
    }
    const withInstruments = async (docs) => await Promise.all(docs.map(async (d) => ({ document: documents.dto(d), instrument: await instruments.get(d.instrument_id) })));
    const DAY = 24 * 3600 * 1000;

    // A repeated/bracket/indexed query parameter takes its first value, in HTML and in the Markdown twin alike (server/first-query.js, shared with agent-pages).

    // The front page (render/home.js): the numbers, briefs, rates, reports, filings by form, newest filings and movers.
    define(router, 'get', '/', 'showHome', async (req, res) => {
        // The instruments list's later pages moved to /instruments with the front page.
        const p = parseInt(firstQuery(req.query.page), 10);
        if (p > 1) { common.vary(res); res.set('Cache-Control', cache.htmlHeaders({ maxAge: 300 })); return res.redirect(301, `/instruments?page=${p}`); }
        const now = ctx.store.now();
        const [kinds, docStats, obsStats, briefStats, briefs, marketBrief, marketBriefPending, rateRows, reportDocs, forms, recentDocs, movers] = await Promise.all([
            instruments.countByKind(), documents.stats(now - DAY), observations.stats(), ctx.briefs.stats(), ctx.briefs.recent(6),
            ctx.marketBriefs.latestReviewed(), ctx.marketBriefs.latestUnreviewed(),
            observations.rates(), documents.recentOf(['10-K', '10-Q', '20-F', '40-F'], { limit: 8 }), documents.formCounts(now - 7 * DAY),
            documents.recentGroups(8), instruments.page({ limit: 8, offset: 0 }),
        ]);
        const rates = await Promise.all(rateRows.map(async (r) => ({ ...r, dto: await observations.dto(r.latest, { now }) })));
        // Trade v2 (12-04): the people moving the market, the signals, prices and the game economies, first.
        const soft = (p) => Promise.resolve(p).catch(() => null);
        const [people, sellers, buyers, signals, crypto, metals, osrs, hypixel, congressTrades, congressStats] = await Promise.all([
            ctx.people ? soft(ctx.people.stats()) : null, ctx.people ? soft(ctx.people.movers({ side: 'S', limit: 6 })) : null, ctx.people ? soft(ctx.people.movers({ side: 'P', limit: 4 })) : null,
            ctx.people ? soft(ctx.people.recentSignals({ limit: 6 })) : null, ctx.markets ? soft(ctx.markets.list({ kind: 'crypto', limit: 8 })) : null,
            ctx.markets ? soft(ctx.markets.list({ kind: 'commodity' })) : null, ctx.gameMarkets ? soft(ctx.gameMarkets.list('osrs', { limit: 5 })) : null,
            ctx.gameMarkets ? soft(ctx.gameMarkets.list('hypixel', { limit: 5 })) : null,
            ctx.congress ? soft(ctx.congress.recent({ sort: 'filed', limit: 6 })) : null, ctx.congress ? soft(ctx.congress.stats()) : null,
        ]);
        const faq = home.faqItems();
        const data = {
            stats: {
                companies: (kinds.equity || 0) + (kinds.fund || 0), currencies: kinds.currency || 0, instruments: Object.values(kinds).reduce((a, b) => a + b, 0),
                filings: docStats.total, filingsDay: docStats.day, figureCompanies: obsStats.companies, briefs: briefStats.total,
                people: people ? people.people : 0, insiderRows: people ? people.rows : 0, coins: crypto ? crypto.length : 0, congressTrades: congressStats ? congressStats.trades : 0,
            },
            v2: { sellers: sellers || [], buyers: buyers || [], signals: signals || [], crypto: crypto || [], metals: metals || [], osrs: osrs || [], hypixel: hypixel || [], congress: congressTrades || [] },
            // The home shows only a reviewed brief; while none is reviewed it links to the unreviewed one's page.
            marketBrief, marketBriefPending: marketBrief ? null : marketBriefPending,
            briefs, rates, reports: await withInstruments(reportDocs), forms, recent: await withInstruments(recentDocs),
            movers: { instruments: movers.instruments, ...await headlines(movers.instruments, now) }, sync: await sync.state(), faq,
        };
        common.page(req, res, {
            title: 'The markets and the people moving them', canonical: urls.abs('/'), decision: listing('/'),
            description: 'Insider and Congress trades, gold, silver and crypto prices, and SEC filings. Information only — not investment advice; no trading here.',
            // The home page carries the site's ai-summary meta and WebPage JSON-LD (v1.3.0 forwards it).
            summary: SITE_SUMMARY, styles: [showcase.STYLESHEET], bodyClass: 'home', feeds: FEEDS,
            inlineStyles: [require('../render/people').STYLES, require('../render/markets').STYLES],
            jsonLd: [
                seo.compact({ '@context': 'https://schema.org', '@type': 'WebSite', url: urls.abs('/'), name: 'OpenVibe.Trade', inLanguage: 'en', potentialAction: { '@type': 'SearchAction', target: `${urls.abs('/resolve')}?q={q}`, 'query-input': 'required name=q' } }),
                home.faqJsonLd(faq),
            ],
            body: home.homePage(data, urls, await instruments.existing(symbolsOf(sellers, buyers, signals, congressTrades))),
        });
    });

    // One market brief's own page. Its indexability is the brief's alone: unreviewed AI content is noindex through
    // the same publishing gate as instrument context; a person's approval makes it indexable.
    define(router, 'get', '/market/:date', 'showMarketBrief', async (req, res) => {
        const brief = /^\d{4}-\d{2}-\d{2}$/.test(String(req.params.date)) ? await ctx.marketBriefs.get(req.params.date) : null;
        if (!brief) return common.notFound(req, res);
        const canonical = urls.abs(`/market/${brief.date}`);
        const decision = seo.evaluate({ state: 'published', visibility: 'public', canonicalUrl: canonical, wordCount: 0, ...ctx.marketBriefs.gateFacts(brief) }, { policy: { ...REVIEW_POLICY, minWords: 0 } });
        common.page(req, res, {
            title: `Market brief, ${brief.date}`, canonical, decision,
            description: `What changed across the US market on ${brief.date}, from the filings, figures and euro reference rates on OpenVibe.Trade. Written by OpenVibe.AI.`,
            feeds: FEEDS, jsonLd: [trail(decision, [{ name: 'Trade', url: '/' }, { name: 'Market brief' }], urls.abs, canonical)].filter(Boolean),
            body: home.marketBriefPage(brief),
        });
    });

    define(router, 'get', '/instruments', 'showInstruments', async (req, res) => {
        const pageNo = Math.max(parseInt(firstQuery(req.query.page), 10) || 1, 1);
        const per = 50;
        const first = await instruments.page({ limit: 0, offset: 0 });
        const pager = paginate({ page: pageNo, perPage: per, total: first.total, href: (p) => (p === 1 ? '/instruments' : `/instruments?page=${p}`) });
        if (pager.outOfRange && first.total) return common.notFound(req, res);
        const page = await instruments.page({ limit: pager.limit, offset: pager.offset });
        const path = pageNo === 1 ? '/instruments' : `/instruments?page=${pageNo}`;
        const decision = listing(path);
        common.page(req, res, {
            title: pageNo === 1 ? 'Companies and currencies' : `Companies and currencies, page ${pageNo}`, canonical: urls.abs(path), decision,
            description: 'US-listed companies from the SEC\'s list and euro reference currencies, the newest filing or figure first, each with its source and time.',
            feeds: FEEDS, styles: ['kit.css'],
            jsonLd: [trail(decision, [{ name: 'Trade', url: '/' }, { name: 'Companies and currencies' }], urls.abs, urls.abs(path))].filter(Boolean),
            body: views.instrumentsPage({ page, urls, pager, ...await headlines(page.instruments, ctx.store.now()) }),
        });
    });

    // /filings[?form=]: the newest SEC filings (all forms indexable; one form's list is noindex, it repeats the whole).
    define(router, 'get', '/filings', 'showFilings', async (req, res) => {
        const formRaw = firstQuery(req.query.form);
        const form = typeof formRaw === 'string' && /^[A-Za-z0-9 ./-]{1,20}$/.test(formRaw) ? formRaw.toUpperCase() : null;
        const pageNo = Math.max(parseInt(firstQuery(req.query.page), 10) || 1, 1);
        const forms = form ? [form] : null;
        const anonymous = !req.viewer || req.viewer.kind === 'anonymous';
        const key = `${form || '*'}:${pageNo}`;
        let cached = anonymous ? filingsCache.get(key) : undefined;
        if (!cached) {
            const [total, docs, counts] = await Promise.all([
                documents.countOf(forms),
                documents.recentOf(forms, { limit: FILINGS_PER_PAGE, offset: (pageNo - 1) * FILINGS_PER_PAGE }).then(withInstruments),
                documents.formCounts(ctx.store.now() - 7 * DAY),
            ]);
            cached = { total, docs, counts };
            if (anonymous) filingsCache.set(key, cached);
        }
        const { total, docs, counts } = cached;
        const base = form ? `/filings?form=${encodeURIComponent(form)}` : '/filings';
        const pager = paginate({ page: pageNo, perPage: FILINGS_PER_PAGE, total, href: (p) => (p === 1 ? base : `${base}${form ? '&' : '?'}page=${p}`) });
        if (pager.outOfRange && total) return common.notFound(req, res);
        const path = pageNo === 1 ? base : `${base}${form ? '&' : '?'}page=${pageNo}`;
        const label = form ? (views.formLabel(form) ? `${views.formLabel(form)}s (${form})` : `${form} filings`) : 'SEC filings as they arrive';
        const decision = form ? seo.evaluate({ state: 'published', visibility: 'public', canonicalUrl: urls.abs('/filings'), wordCount: 0, noindex: true }, { policy: { minWords: 0 } }) : listing(path);
        common.page(req, res, {
            title: pageNo === 1 ? label : `${label}, page ${pageNo}`, canonical: urls.abs(form ? '/filings' : path), decision,
            jsonLd: [trail(decision, [{ name: 'Trade', url: '/' }, ...(form ? [{ name: 'Filings', url: '/filings' }, { name: form }] : [{ name: 'Filings' }])], urls.abs, urls.abs(form ? '/filings' : path))].filter(Boolean),
            description: 'The newest SEC filings from EDGAR: annual and quarterly reports, current reports, proxies and prospectuses, each with when it was published and retrieved.',
            feeds: FEEDS, body: views.filingsPage({ docs, pager, form, counts, urls }),
        });
    });

    define(router, 'get', '/resolve', 'showResolve', async (req, res) => {
        const result = await instruments.resolve(req.query.q);
        if (result.status === 'resolved') {
            common.vary(res);
            res.set('Cache-Control', cache.htmlHeaders({ maxAge: 60 }));
            return res.redirect(302, urls.path.instrument(result.instrument));
        }
        common.page(req, res, { status: result.status === 'not_found' ? 404 : 200, title: 'Find an instrument', body: views.resolvePage({ result, urls }), personal: true });
    });

    define(router, 'get', '/sources', 'showSources', async (req, res) => {
        common.page(req, res, {
            title: 'Source freshness', canonical: urls.abs('/sources'),
            styles: ['kit.css', 'kit-data.css'],
            body: views.sourcesPage({ sources: await freshness.all(), sync: await sync.state() }),
        });
    });

    define(router, 'get', '/i/:symbol', 'showInstrument', async (req, res) => {
        let raw = String(req.params.symbol);
        const asJson = raw.endsWith('.json');
        if (asJson) raw = raw.slice(0, -5);
        let instrument = await instruments.bySymbol(raw);
        if (!instrument) {
            const r = await instruments.resolve(raw, { kind: 'ticker' });
            instrument = r.status === 'resolved' ? r.instrument : null;
        }
        if (!instrument) return asJson ? res.status(404).set('Cache-Control', cache.htmlHeaders({ private: true })).json({ code: 'instrument.not_found', error: 'No such instrument' }) : common.notFound(req, res, `No instrument has the symbol “${raw}”.`);
        if (instrument.symbol !== raw) {
            common.vary(res);
            res.set('Cache-Control', cache.htmlHeaders({ maxAge: 300 }));
            return res.redirect(301, asJson ? urls.path.instrumentJson(instrument) : urls.path.instrument(instrument) + (firstQuery(req.query.page) ? `?page=${encodeURIComponent(firstQuery(req.query.page))}` : ''));
        }

        const pageNo = Math.max(parseInt(firstQuery(req.query.page), 10) || 1, 1);
        const total = await documents.count(instrument);
        const pager = paginate({ page: pageNo, perPage: 25, total, href: (p) => (p === 1 ? urls.path.instrument(instrument) : `${urls.path.instrument(instrument)}?page=${p}`) });
        if (pager.outOfRange && total) return common.notFound(req, res);
        const data = await reading.instrument(instrument, { limit: pager.limit, offset: pager.offset });
        const { decision } = data;

        if (asJson) {
            common.cacheFor(req, res);
            res.set('X-Robots-Tag', decision.robots);
            const { decision: _d, ...out } = data;
            return res.json(out);
        }
        // What else OpenVibe has on this company or currency, in the HTML the server sends (openvibe-shared/related):
        // asked for now, alongside the page's own reads, so a slow Network adds no wait of its own.
        const elsewhereHtml = elsewhere(ctx, { q: `${instrument.name} ${instrument.symbol}`, decision, here: urls.instrument(instrument) }).catch(() => '');
        const viewer = req.viewer;
        const signedIn = viewer.kind === 'user' && viewer.subject;
        const insiders = instrument.cik && ctx.people ? await ctx.people.issuer(instrument.cik).then(async (x) => (x && ctx.news ? await ctx.news.forIssuer(x.issuer_cik, 10, 'show').then((n) => ({ ...x, news: n.data, news_left_out: n.left_out }), () => x) : x)).catch(() => null) : null;
        // A failed read is said as such, not shown as "no price"; an archived instrument gets no ticker chart. The quote and its history
        // are both the price: either failing is a failed read, not a broken page. A page saying "just now" is not kept by any cache.
        const price = await (async () => {
            const archived = instrument.status !== 'active';
            const unread = (e) => { ctx.log.warn(`[Trade] the price of ${instrument.symbol} could not be read: ${e && e.message}`); return { quote: null, symbol: instrument.symbol, kind: instrument.kind, archived, failed: true }; };
            let quote;
            try { quote = ctx.markets ? await ctx.markets.quote(instrument.id) : null; } catch (e) { return unread(e); }
            if (!quote) return instrument.kind === 'equity' ? { quote: null, symbol: instrument.symbol, kind: instrument.kind, archived, failed: false } : null;
            const range = ctx.rights.keepMs(quote.source) < 7 * 86_400_000 ? '1d' : ['1d', '7d', '30d', '1y'].includes(req.query.range) ? req.query.range : '7d';
            let points;
            try { points = await ctx.markets.history(instrument.id, range); } catch (e) { return unread(e); }
            return { quote, range, keepMs: ctx.rights.keepMs(quote.source), symbol: instrument.symbol, archived, points };
        })();
        common.page(req, res, {
            title: `${instrument.symbol} — ${instrument.name}`,
            description: `${instrument.name} (${instrument.symbol}): observations with their observation times and sources, filings and source freshness. Information only.`,
            canonical: urls.abs(pageNo === 1 ? urls.path.instrument(instrument) : `${urls.path.instrument(instrument)}?page=${pageNo}`),
            decision: pageNo === 1 ? decision : { ...decision, canonical: urls.instrument(instrument) },
            jsonLd: reading.jsonLd(instrument),
            feeds: ['rss', 'atom', 'json'].map((t) => ({ type: t, href: urls.path.documentsFeed(instrument, t), title: `${instrument.symbol} documents` })),
            bodyClass: instrument.kind === 'equity' ? 'tr-company' : undefined,
            // The compact observation rows, the folds and the one-tap watch/alert forms use the OpenVibe Kit's tokens.
            styles: ['kit.css', 'kit-data.css'],
            inlineStyles: [views.observationStyles, require('../render/people').STYLES, require('../render/markets').STYLES, require('../render/funds').STYLES, require('../render/congress').STYLES, instrument.kind === 'equity' ? views.companyPhoneStyles : ''].filter(Boolean),
            personal: Boolean(signedIn) || Boolean(price && price.failed),
            viewOpen: views.viewRef(instrument),
            body: views.instrumentPage({
                ...data, instrument, urls, pager, notice: common.noticeOf(req),
                context: data.context, pending: viewer.editor ? await context.pending(instrument) : [],
                brief: await ctx.briefs.latest(instrument),
                insiders, known: insiders ? await instruments.existing(symbolsOf(insiders.signals, insiders.rows)) : null,
                holders: ctx.funds ? await ctx.funds.holders(instrument.symbol).catch(() => []) : [],
                congress: ctx.congress && instrument.symbol ? await ctx.congress.symbol(instrument.symbol, { limit: 12 }).catch(() => []) : [],
                price,
                briefs: { canAsk: ctx.briefs.enabled && Boolean(instrument.cik || data.observations.length || total) },
                viewer, watchlists: signedIn ? await watchlists.forOwner(viewer.subject) : [], csrf: common.csrf(req), loginHref: common.loginHref(req), limits: config.limits,
            }) + await elsewhereHtml,
        });
    });

    // The AI brief on its own page: public, and noindex because nobody reviewed it. ?part=1 is the section alone, which the
    // company's page puts in its place for a reader (robots.txt keeps crawlers out of that one).
    define(router, 'get', '/i/:symbol/brief', 'showBrief', async (req, res) => {
        const instrument = await instruments.bySymbol(req.params.symbol);
        const brief = instrument ? await ctx.briefs.latest(instrument) : null;
        if (!brief) return common.notFound(req, res, 'There is no AI brief for this instrument yet.');
        const total = await documents.count(instrument);
        const d = { brief, briefs: { canAsk: ctx.briefs.enabled }, hasDocuments: total > 0 };
        const canonical = urls.abs(`${urls.path.instrument(instrument)}/brief`);
        const decision = seo.evaluate({ state: 'published', visibility: 'public', canonicalUrl: canonical, wordCount: 0, authorship: { mode: 'ai', reviewed: false } }, { policy: { ...REVIEW_POLICY, minWords: 0 } });
        if (req.query.part !== undefined) {
            common.cacheFor(req, res);
            return res.set('X-Robots-Tag', decision.robots).type('html').send(String(views.briefSection(instrument, d, { hasDocuments: total > 0 })));
        }
        return common.page(req, res, {
            title: `${instrument.symbol}: AI brief`, canonical, decision,
            description: `A short brief on ${instrument.name} (${instrument.symbol}) written by OpenVibe.AI from its filings and figures, each point linked to the row it rests on. Not reviewed by a person.`,
            // The brief is read as the company's: its page is opened, and counted, under the company's one ref.
            viewOpen: views.viewRef(instrument),
            body: views.briefPage(instrument, d),
        });
    });

    // A reader asks for the AI brief (domain/briefs.js): a form post from Trade's own page only, five per address in ten
    // minutes, within the site's hourly budget. SEC's numbers are read first when this company's never were.
    const briefLimit = rateLimit({ windowMs: 10 * 60_000, max: 5, standardHeaders: true, legacyHeaders: false });
    define(router, 'post', '/i/:symbol/brief', 'writeBrief', briefLimit, async (req, res) => {
        const instrument = await instruments.bySymbol(req.params.symbol);
        if (!instrument) return common.notFound(req, res);
        const own = new URL(config.baseUrl).origin;
        const origin = req.get('origin');
        const fromHere = origin ? origin === own : String(req.get('referer') || '').startsWith(`${own}/`);
        try {
            if (!fromHere) throw new ApiError(403, 'brief.cross_site', 'Ask for a brief from the company\'s page on openvibe.trade');
            if (instrument.cik && ctx.sec.enabled && !(await ctx.facts.state(instrument))) await ctx.facts.record(instrument);
            const r = await ctx.briefs.make(instrument, { trigger: 'reader' });
            res.set('Cache-Control', cache.htmlHeaders({ private: true }));
            return res.redirect(303, `${urls.path.instrument(instrument)}?n=${r.created ? 'brief_made' : 'brief_current'}#ai-brief`);
        } catch (err) {
            return common.failure(req, res, err);
        }
    });

    return router;
}

module.exports = { createPages };
