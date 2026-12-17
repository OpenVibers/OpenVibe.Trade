'use strict';

/**
 * Indexability and OpenVibe.Search for instrument pages (openvibe-publishing/seo gate and
 * index-hooks), on the shared publication glue (openvibe-publishing/publication).
 *
 * The gate facts, the document body and the canonical path are Trade's; the mechanics — the
 * sequencer revision, the two events, the outbox write and the IndexNow ping — are createPublication,
 * which stamps and enqueues on the caller's transaction handle so the document, its event and
 * Trade's own change commit or roll back together. The only public, indexable objects Trade has are
 * instrument pages; watchlists, alert rules and deliveries are private and never reach this module.
 *
 * Gate facts for an instrument page:
 *   state        active → published, archived → unpublished
 *   sensitive    always (financial information): unreviewed_sensitive until a person-reviewed
 *                context is published (human-written, or an AI draft a person approved)
 *   authorship   the published context's record (an unreviewed AI draft is never published anyway)
 *   text         the published context (policy minWords, TRADE_GATE_MIN_WORDS)
 *   price        the newest monetary observation's observed_at: older than TRADE_PRICE_MAX_AGE_SEC
 *                → stale_price (noindex), so a crawler never indexes an old number as current
 *
 * A page without a context is a page of records (2026-12-06): what the SEC, the ECB and the other sources stated, each with its
 * time and source, and no text of ours (the AI brief is on its own noindex page, render/views.js briefPlace). There is nothing in
 * it to review, so it is indexable from MIN_RECORDS observations and filings on; the people, fund and Congress pages are judged
 * the same way. Under that the old rule holds and it stays hidden. Until then no instrument page was ever indexable: 8,273 of
 * them, and not one context published.
 *
 * Search gets a document only while the page is listable; otherwise a tombstone (and nothing at all
 * for a page that was never indexed). The sequencer raises the document revision only when the
 * document changes, so replays and worker ticks send nothing new.
 */
const seo = require('openvibe-publishing/seo');
const hooks = require('openvibe-publishing/index-hooks');
const authorship = require('openvibe-publishing/authorship');
const EDITORIAL_POLICY = require('./editorial-policy');
const ssr = require('openvibe-publishing/ssr');
const { createPublication } = require('openvibe-publishing/publication');

const OWNER = 'trade';
const MIN_RECORDS = 5;
// A reference rate is stated on working days only: over a weekend or a holiday Friday's is the current one.
const RATE_MAX_AGE_MS = 5 * 86_400_000;

function createIndexing({ store, config, ctx, indexnow }) {
    const { db } = store;
    // A price or rate (no period): a filed figure for a quarter or a year is history, not a price that can go stale.
    const latestMonetary = db.prepare(`SELECT observed_at FROM trade_market_observations WHERE instrument_id = ? AND currency IS NOT NULL AND period IS NULL
                                       ORDER BY observed_at DESC LIMIT 1`);

    async function publishedContext(instrument) {
        if (!instrument.context_published_revision) return null;
        return await store.revisions.get(instrument.id, instrument.context_published_revision);
    }

    const countRecords = db.prepare(`SELECT (SELECT COUNT(*) FROM trade_market_observations WHERE instrument_id = ?)
                                       + (SELECT COUNT(*) FROM trade_source_documents WHERE instrument_id = ? AND removed_at IS NULL) AS n`);
    // Every active instrument without a context that has the records, read at once for the sitemap (decide() is three reads each).
    const recordPages = db.prepare(`SELECT i.*, COALESCE(o.n, 0) + COALESCE(d.n, 0) AS records, o.priced_at FROM trade_instruments i
        LEFT JOIN (SELECT instrument_id, COUNT(*) AS n, MAX(CASE WHEN currency IS NOT NULL AND period IS NULL THEN observed_at END) AS priced_at
                     FROM trade_market_observations GROUP BY instrument_id) o ON o.instrument_id = i.id
        LEFT JOIN (SELECT instrument_id, COUNT(*) AS n FROM trade_source_documents WHERE removed_at IS NULL GROUP BY instrument_id) d ON d.instrument_id = i.id
        WHERE i.status = 'active' AND i.context_published_revision IS NULL AND COALESCE(o.n, 0) + COALESCE(d.n, 0) >= ? ORDER BY i.symbol`);

    /** The gate for a page of records: nothing of ours to review, so what counts is that a stated price is still current. */
    const decideRecords = (instrument, pricedAt, now) => seo.evaluate({
        state: 'published', visibility: 'public', canonicalUrl: ctx.urls.instrument(instrument), wordCount: 0,
        ...(pricedAt ? { price: { observedAt: Number(pricedAt) } } : {}),
    }, { policy: { minWords: 0, priceMaxAgeMs: instrument.kind === 'currency' ? Math.max(RATE_MAX_AGE_MS, config.freshness.priceMaxAgeMs) : config.freshness.priceMaxAgeMs }, now });

    async function decide(instrument, now = store.now()) {
        const rev = await publishedContext(instrument);
        if (!rev && instrument.status === 'active' && Number((await countRecords.get(instrument.id, instrument.id)).n) >= MIN_RECORDS) {
            const m = await latestMonetary.get(instrument.id);
            return decideRecords(instrument, m && m.observed_at, now);
        }
        const rec = rev ? rev.meta.authorship : null;
        const review = rev ? await store.reviews.latest(instrument.id, rev.number) : null;
        const reviewedContext = Boolean(rec && authorship.canPublish(rec, review, EDITORIAL_POLICY).ok);
        const facts = {
            state: instrument.status === 'active' ? 'published' : 'unpublished',
            visibility: 'public',
            canonicalUrl: ctx.urls.instrument(instrument),
            text: rev ? ssr.markdownToText(rev.content) : '',
            sensitive: true,
            sensitiveReviewed: reviewedContext,
        };
        if (rec) Object.assign(facts, authorship.gateFacts(rec, review));
        const m = await latestMonetary.get(instrument.id);
        if (m) facts.price = { observedAt: m.observed_at };
        return seo.evaluate(facts, { policy: { ...EDITORIAL_POLICY, minWords: config.gate.minWords, priceMaxAgeMs: config.freshness.priceMaxAgeMs }, now });
    }

    async function document(instrument, decision) {
        const rev = await publishedContext(instrument);
        const identity = { owner: OWNER, type: 'instrument', id: instrument.id, revision: 0 };
        if (!decision.listable || instrument.status !== 'active') return hooks.tombstone(identity);
        const rec = rev ? rev.meta.authorship : null;
        const aliases = (await ctx.instruments.aliases(instrument)).map((a) => a.value);
        return hooks.buildIndexDocument({
            ...identity,
            state: 'published',
            visibility: 'public',
            canonicalUrl: ctx.urls.instrument(instrument),
            title: `${instrument.symbol} — ${instrument.name}`,
            summary: rev ? ssr.markdownToText(rev.content, 300) : null,
            body: [rev ? ssr.markdownToText(rev.content) : '', `Also known as: ${aliases.join(', ')}`].join('\n\n'),
            facets: { kind: instrument.kind, symbol: instrument.symbol, ...(instrument.exchange ? { exchange: instrument.exchange } : {}) },
            authorship: rec,
            provenance: (rev && rev.fields.cites || []).slice(0, 40).map((c) => ({ service: OWNER, type: c.kind, id: c.id })),
            decision,
            publishedAt: instrument.context_published_at,
            updatedAt: rev ? rev.createdAt : null,
            language: 'en',
        });
    }

    const publication = createPublication({
        owner: OWNER, sequencer: store.sequencer, outbox: ctx.outbox, baseUrl: config.baseUrl, indexnow, now: store.now,
        decide: (instrument, now) => decide(instrument, now),
        document: (instrument, decision) => document(instrument, decision),
        page: (instrument) => ctx.urls.instrument(instrument),
    });

    /** Stamp and enqueue the Search document when it changed, on the caller's handle (ambient tx). */
    async function refresh(instrument, { traceparent } = {}) {
        if (!instrument) return null;
        return await publication.sync(db, instrument, { traceparent });
    }

    return {
        OWNER,
        decide,
        /** [{ instrument, decision }] for every page of records, in one read: the sitemap's. */
        records: async (now = store.now()) => (await recordPages.all(MIN_RECORDS)).map(({ records: _n, priced_at: pricedAt, ...instrument }) => ({ instrument, decision: decideRecords(instrument, pricedAt, now) })),
        refresh,
        // Every minute (the freshness tick): only the instruments that can have a Search document (instruments.js
        // indexCandidates), not the whole SEC list.
        refreshAll: async () => await store.tx(async () => (await Promise.all((await ctx.instruments.indexCandidates()).map(async (i) => await refresh(i)))).filter(Boolean)),
    };
}

module.exports = { createIndexing, OWNER, MIN_RECORDS };
