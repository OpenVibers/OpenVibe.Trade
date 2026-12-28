'use strict';
/**
 * Background work in the Trade process (two timers):
 *
 *   Sources sync     every TRADE_SYNC_INTERVAL_MS (and early when a signed webhook arrives):
 *                    domain/ingest.js pulls the trade category; idempotent per item revision
 *   freshness        every TRADE_FRESHNESS_INTERVAL_MS: re-evaluate every source on Trade's clock
 *                    (trade.source.stale / recovered on transitions only) and re-send any instrument
 *                    Search document whose gate decision changed (e.g. a price observation aged
 *                    past TRADE_PRICE_MAX_AGE_SEC → noindex)
 *   briefs           every TRADE_BRIEFS_INTERVAL_MS: read SEC's numbers for the companies that filed a report since
 *                    their last read (domain/facts.js, TRADE_SEC_PER_TICK at most), then write AI briefs for the
 *                    companies whose numbers changed (domain/briefs.js, TRADE_BRIEFS_PER_TICK at most, within the
 *                    site's hourly budget)
 *   market brief     every TRADE_MARKET_BRIEFS_INTERVAL_MS: write today's market-wide AI brief if none exists yet
 *                    (domain/market-briefs.js; one a UTC day at most)
 *   SEC watch list   every TRADE_SEC_WATCHLIST_CHECK_MS, only with TRADE_SEC_WATCHLIST=on: the companies
 *                    OpenVibe.Sources reads SEC's page of (domain/sec-watch.js; its own pauses when Sources fails)
 *   day files        every TRADE_ARCHIVE_INTERVAL_MS, only with TRADE_ARCHIVE=on (never in a restore drill): the finished
 *                    UTC days not written yet, a week of them at most a tick (domain/archive.js)
 */
function createWorker({ config, sync, documents = null, freshness, indexing, outbox, facts = null, briefs = null, marketBriefs = null, sec = null, people = null, edgar = null, markets = null, stocks = null, news = null, dossiers = null, ai = null, funds = null, gameMarkets = null, congress = null, secWatch = null, archive = null, log = console }) {
    async function syncTick() {
        const result = await sync.run();
        // Read only evidenced SEC documents after the Sources page transaction committed. One bounded batch
        // shares EDGAR's paced client; a failed enrichment never prevents the next Sources sync.
        if (result && result.ok && documents && config.sec && config.sec.enabled) {
            try { await documents.enrich8k(); } catch (err) { log.warn('[Trade] 8-K metadata:', err.message); }
        }
        return result;
    }
    let fundsTimer = null;
    let fundsRunning = false;
    /** Funds (domain/funds.js): a few managers' newest 13F reports. */
    async function fundsTick() {
        if (!funds || !config.funds || !config.funds.enabled || fundsRunning) return null;
        fundsRunning = true;
        try { return await funds.tick(config.funds.perTick); } catch (err) { log.error('[Trade] funds tick failed:', err.message); return null; } finally { fundsRunning = false; }
    }
    let congressTimer = null;
    let congressRunning = false;
    /** Congress (domain/congress.js): the House indexes, then a few transaction reports. */
    async function congressTick() {
        if (!congress || !config.congress || !config.congress.enabled || congressRunning) return null;
        congressRunning = true;
        try { return await congress.tick({ perTick: config.congress.perTick }); } catch (err) { log.error('[Trade] congress tick failed:', err.message); return null; } finally { congressRunning = false; }
    }
    let gamesTimer = null;
    let gamesRunning = false;
    /** Game economies (domain/games.js): each game's market, once. */
    async function gamesTick() {
        if (!gameMarkets || !config.games || !config.games.enabled || gamesRunning) return null;
        gamesRunning = true;
        try { return await gameMarkets.tick(); } catch (err) { log.error('[Trade] games tick failed:', err.message); return null; } finally { gamesRunning = false; }
    }
    let newsTimer = null;
    let newsRunning = false;
    /** News (domain/news.js): a few people and companies with fresh signals, searched through Exchange. */
    async function newsTick() {
        if (!news || !ai || !ai.enabled || !config.news || !config.news.enabled || newsRunning) return null;
        newsRunning = true;
        try { return await news.tick(config.news.perTick); } catch (err) { log.error('[Trade] news tick failed:', err.message); return null; } finally { newsRunning = false; }
    }
    let marketsTimer = null;
    let marketsRunning = false;
    let marketsTicks = 0;
    /** Markets (domain/markets.js): read every source, and once an hour thin the history. */
    async function marketsTick() {
        if (!markets || !config.markets || !config.markets.enabled || marketsRunning) return null;
        marketsRunning = true;
        try {
            const r = await markets.tick();
            if (marketsTicks++ % 12 === 0) await markets.compact();
            return r;
        } catch (err) { log.error('[Trade] markets tick failed:', err.message); return null; } finally { marketsRunning = false; }
    }
    let stocksTimer = null;
    let stocksRunning = false;
    /** Stock prices (domain/stocks.js): a few trading days from the provider, the newest first. */
    async function stocksTick() {
        if (!stocks || !config.stocks || !config.stocks.enabled || stocksRunning) return null;
        stocksRunning = true;
        try { return await stocks.tick({ perTick: config.stocks.perTick }); } catch (err) { log.error('[Trade] stock prices tick failed:', err.message); return null; } finally { stocksRunning = false; }
    }
    let dossiersTimer = null;
    let dossiersRunning = false;
    /** Dossiers (domain/dossiers.js): a few AI-written profiles of the people and members with fresh activity. */
    async function dossiersTick() {
        if (!dossiers || !config.dossiers || !config.dossiers.enabled || dossiersRunning) return null;
        dossiersRunning = true;
        try { return await dossiers.tick({ perTick: config.dossiers.perTick, perDay: config.dossiers.perDay }); } catch (err) { log.error('[Trade] dossiers tick failed:', err.message); return null; } finally { dossiersRunning = false; }
    }
    let insidersTimer = null;
    let insidersRunning = false;
    let insidersTicks = 0;
    /**
     * People (domain/people.js): the live feed's new ownership filings (Form 4 each tick, Forms 3 and 5 every sixth),
     * one daily index (catch-up, then backfill), then up to perTick filings read and recorded.
     */
    async function insidersTick() {
        if (!people || !edgar || !config.insiders || !config.insiders.enabled || insidersRunning) return null;
        insidersRunning = true;
        const out = { queued: 0, read: 0, failed: 0, rows: 0, signals: 0 };
        try {
            const forms = insidersTicks++ % 6 === 0 ? ['4', '3', '5'] : ['4'];
            for (const form of forms) {
                try { out.queued += await people.queue(await edgar.recent(form), { live: true }); } catch (err) { log.warn(`[Trade] SEC feed (${form}):`, err.message); }
            }
            try { out.queued += await people.catchUp({ days: config.insiders.backfillDays }); } catch (err) { log.warn('[Trade] SEC daily index:', err.message); }
            const r = await people.readDue(config.insiders.perTick);
            out.read = r.read; out.failed = r.failed; out.rows = r.rows; out.signals = r.signals;
            return out;
        } catch (err) {
            log.error('[Trade] insiders tick failed:', err.message);
            return null;
        } finally { insidersRunning = false; }
    }
    let secWatchTimer = null;
    /** The SEC watch list (domain/sec-watch.js): never throws, never waits on more than its own request. */
    async function secWatchTick() {
        if (!secWatch || !secWatch.enabled) return null;
        try { return await secWatch.tick(); } catch (err) { log.error('[Trade] SEC watch list tick failed:', err.message); return null; }
    }
    let archiveTimer = null;
    /** Day files (domain/archive.js): one finished day after another; a failed tick tries again on the next. */
    async function archiveTick() {
        if (!archive || !archive.enabled) return null;
        try { return await archive.tick(); } catch (err) { log.error('[Trade] day files tick failed:', err.message); return null; }
    }
    let syncTimer = null;
    let freshTimer = null;
    let briefsTimer = null;
    let marketTimer = null;
    let briefsRunning = false;

    /** One market-wide brief a day at most; the daily cap lives in the domain's brief_date key. */
    async function marketBriefsTick() {
        if (!marketBriefs || !marketBriefs.enabled) return null;
        const r = await marketBriefs.tick();
        return r && r.created ? { created: 1 } : { created: 0 };
    }

    async function briefsTick() {
        if (briefsRunning) return null;
        briefsRunning = true;
        const out = { facts: 0, briefs: 0, failed: 0 };
        try {
            if (facts && sec && sec.enabled && config.sec.perTick > 0) {
                for (const i of await facts.due(config.sec.perTick)) {
                    const r = await facts.record(i);
                    if (r.error) out.failed++; else out.facts++;
                }
            }
            if (briefs && briefs.enabled && config.briefs.perTick > 0) {
                // First the batches that already answered (or fell due): a restart loses nothing, because the
                // pending run ids are rows in trade_ai_brief_jobs, not promises in this process.
                const collected = await briefs.collect(config.briefs.perTick);
                out.briefs += collected.briefs;
                out.failed += collected.failed;
                // Then the companies whose report brought new numbers, within the hourly budget. A batch that
                // was just started counts as this hour's work, so room is read after the collection.
                const room = Math.max(0, Math.min(config.briefs.perTick, config.briefs.perHour - await briefs.lastHour()));
                for (const i of room ? await briefs.due(room) : []) {
                    try {
                        const r = await briefs.make(i, { trigger: 'report' });
                        if (r.created && !r.pending) out.briefs++;
                    } catch (err) {
                        out.failed++;
                        log.warn(`[Trade] AI brief for ${i.symbol} not made:`, err.message);
                        if (err && err.code === 'brief.budget') break;
                    }
                }
            }
            outbox.kick();
            return out;
        } catch (err) {
            log.error('[Trade] briefs tick failed:', err.message);
            return null;
        } finally { briefsRunning = false; }
    }

    async function freshnessTick() {
        try {
            const changed = await freshness.evaluateAll();
            const docs = await indexing.refreshAll();
            if (changed.length || docs.length) outbox.kick();
            return { sources: changed.length, documents: docs.length };
        } catch (err) {
            log.error('[Trade] freshness tick failed:', err.message);
            return null;
        }
    }

    return {
        syncTick,
        freshnessTick,
        briefsTick,
        insidersTick,
        marketsTick,
        dossiersTick,
        stocksTick,
        newsTick,
        fundsTick,
        gamesTick,
        congressTick,
        marketBriefsTick,
        secWatchTick,
        archiveTick,
        start() {
            if (!config.worker.enabled) return;
            if (sync.enabled) {
                syncTimer = setInterval(() => syncTick().catch(() => {}), config.sources.syncIntervalMs);
                syncTimer.unref();
                setTimeout(() => syncTick().catch(() => {}), 2000).unref();
            }
            freshTimer = setInterval(freshnessTick, config.worker.freshnessIntervalMs);
            freshTimer.unref();
            if ((sec && sec.enabled) || (briefs && briefs.enabled)) {
                briefsTimer = setInterval(briefsTick, config.briefs.intervalMs);
                briefsTimer.unref();
            }
            if (funds && config.funds && config.funds.enabled) {
                fundsTimer = setInterval(() => fundsTick().catch(() => {}), config.funds.intervalMs);
                fundsTimer.unref();
                setTimeout(() => fundsTick().catch(() => {}), 90_000).unref();
            }
            if (congress && config.congress && config.congress.enabled) {
                congressTimer = setInterval(() => congressTick().catch(() => {}), config.congress.intervalMs);
                congressTimer.unref();
                setTimeout(() => congressTick().catch(() => {}), 120_000).unref();
            }
            if (gameMarkets && config.games && config.games.enabled) {
                gamesTimer = setInterval(() => gamesTick().catch(() => {}), config.games.intervalMs);
                gamesTimer.unref();
                setTimeout(() => gamesTick().catch(() => {}), 45_000).unref();
            }
            if (dossiers && ai && ai.enabled && config.dossiers && config.dossiers.enabled) {
                dossiersTimer = setInterval(() => dossiersTick().catch(() => {}), config.dossiers.intervalMs);
                dossiersTimer.unref();
                setTimeout(() => dossiersTick().catch(() => {}), 5 * 60_000).unref();
            }
            if (news && ai && ai.enabled && config.news && config.news.enabled) {
                newsTimer = setInterval(() => newsTick().catch(() => {}), config.news.intervalMs);
                newsTimer.unref();
                setTimeout(() => newsTick().catch(() => {}), 60_000).unref();
            }
            if (markets && config.markets && config.markets.enabled) {
                marketsTimer = setInterval(() => marketsTick().catch(() => {}), config.markets.intervalMs);
                marketsTimer.unref();
                setTimeout(() => marketsTick().catch(() => {}), 10_000).unref();
            }
            if (stocks && config.stocks && config.stocks.enabled && config.stocks.key) {
                stocksTimer = setInterval(() => stocksTick().catch(() => {}), config.stocks.intervalMs);
                stocksTimer.unref();
                setTimeout(() => stocksTick().catch(() => {}), 90_000).unref();
            }
            if (people && edgar && config.insiders && config.insiders.enabled) {
                insidersTimer = setInterval(() => insidersTick().catch(() => {}), config.insiders.intervalMs);
                insidersTimer.unref();
                setTimeout(() => insidersTick().catch(() => {}), 15_000).unref();
            }
            if (secWatch && secWatch.enabled) {
                secWatchTimer = setInterval(() => secWatchTick().catch(() => {}), config.secWatch.checkMs);
                secWatchTimer.unref();
                setTimeout(() => secWatchTick().catch(() => {}), 60_000).unref();
            }
            if (archive && archive.enabled) {
                archiveTimer = setInterval(() => archiveTick().catch(() => {}), config.archive.intervalMs);
                archiveTimer.unref();
                setTimeout(() => archiveTick().catch(() => {}), 120_000).unref();
            }
            if (marketBriefs && marketBriefs.enabled) {
                marketTimer = setInterval(() => marketBriefsTick().catch(() => {}), config.marketBriefs.intervalMs);
                marketTimer.unref();
                setTimeout(() => marketBriefsTick().catch(() => {}), 5000).unref();
            }
        },
        stop() { clearInterval(syncTimer); clearInterval(freshTimer); clearInterval(briefsTimer); clearInterval(marketTimer); clearInterval(insidersTimer); clearInterval(marketsTimer); clearInterval(dossiersTimer); clearInterval(stocksTimer); clearInterval(newsTimer); clearInterval(fundsTimer); clearInterval(gamesTimer); clearInterval(congressTimer); clearInterval(secWatchTimer); clearInterval(archiveTimer); },
    };
}

module.exports = { createWorker };
