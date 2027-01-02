'use strict';

/**
 * Source documents (filings and other documents) linked from OpenVibe.Sources items. Sources owns
 * the item; Trade keeps the metadata it shows (form type, filer, dates, URL, provenance) keyed by
 * the item id, follows the item's revisions, and hides the document when Sources removes the item
 * (takedown or licence), keeping the row as the record that it happened.
 *
 * A newly seen document is what new_document and filing_type alert rules trigger on (once per rule
 * and document: alerts.onDocument). Item revisions update the row and never trigger again.
 */
const { newId, invalid } = require('./helpers');
const { ITEM, is8k, parseItemCodes, parseHeaderItems, itemName } = require('./sec-items');

/** Epoch ms as an ISO moment, or null when it is no moment a Date can name (past the last, or not a time). */
const isoOf = (v) => {
    if (v == null) return null;
    const d = new Date(typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : v);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

const RETRY_MS = 60 * 60_000;
const DOC_ID = /^doc_[0-9A-HJKMNP-TV-Z]{26}$/i;
function cursorOf(row) { return Buffer.from(JSON.stringify([String(row.first_seen_at), row.id])).toString('base64url'); }
function readCursor(value) {
    if (value == null || value === '') return [null, ''];
    if (typeof value !== 'string' || value.length > 160 || !/^[A-Za-z0-9_-]+$/.test(value)) throw invalid('Invalid documents cursor');
    try {
        const decoded = Buffer.from(value, 'base64url');
        if (decoded.toString('base64url') !== value) throw new Error('not canonical');
        const tuple = JSON.parse(decoded.toString('utf8'));
        if (!Array.isArray(tuple) || tuple.length !== 2 || typeof tuple[0] !== 'string' || !/^\d{1,16}$/.test(tuple[0]) || !Number.isSafeInteger(Number(tuple[0])) || typeof tuple[1] !== 'string' || !DOC_ID.test(tuple[1])) throw new Error('shape');
        return [Number(tuple[0]), tuple[1]];
    } catch { throw invalid('Invalid documents cursor'); }
}

function createDocuments({ store, ctx }) {
    const { db } = store;
    const q = {
        byItem: db.prepare('SELECT * FROM trade_source_documents WHERE source_item_id = ?'),
        byId: db.prepare('SELECT * FROM trade_source_documents WHERE id = ?'),
        insert: db.prepare(`INSERT INTO trade_source_documents (id, instrument_id, source_key, source_item_id, source_revision, kind, form_type, title, filer_name,
                            cik, accession, url, published_at, source_updated_at, retrieved_at, first_seen_at, license_note, terms_note, item_codes, recorded_at, updated_at)
                            VALUES (@id, @instrument_id, @source_key, @source_item_id, @source_revision, @kind, @form_type, @title, @filer_name,
                            @cik, @accession, @url, @published_at, @source_updated_at, @retrieved_at, @first_seen_at, @license_note, @terms_note, @item_codes::text[], @now, @now)`),
        revise: db.prepare(`UPDATE trade_source_documents SET source_revision = @source_revision, form_type = @form_type, title = @title, filer_name = @filer_name,
                            url = @url, published_at = @published_at, source_updated_at = @source_updated_at, retrieved_at = @retrieved_at,
                            license_note = @license_note, terms_note = @terms_note,
                            item_codes = CASE WHEN @form_type IN ('8-K', '8-K/A') THEN COALESCE(@item_codes::text[], item_codes) ELSE NULL END,
                            items_checked_at = NULL, updated_at = @now WHERE id = @id`),
        touch: db.prepare('UPDATE trade_source_documents SET retrieved_at = @retrieved_at, updated_at = @now WHERE id = @id AND retrieved_at < @retrieved_at'),
        remove: db.prepare('UPDATE trade_source_documents SET removed_at = @at, removed_reason = @reason, updated_at = @now WHERE id = @id AND removed_at IS NULL'),
        forInstrument: db.prepare(`SELECT * FROM trade_source_documents WHERE instrument_id = ? AND removed_at IS NULL
                                   ORDER BY COALESCE(published_at, first_seen_at) DESC, id DESC LIMIT ? OFFSET ?`),
        countFor: db.prepare('SELECT COUNT(*) AS n FROM trade_source_documents WHERE instrument_id = ? AND removed_at IS NULL'),
        recent: db.prepare(`SELECT d.* FROM trade_source_documents d JOIN trade_instruments i ON i.id = d.instrument_id
                            WHERE d.removed_at IS NULL AND i.status = 'active' ORDER BY COALESCE(d.published_at, d.first_seen_at) DESC, d.id DESC LIMIT ?`),
        // The home asks for eight groups, not eight individual rows. A group includes all of that
        // company's filings on the chosen UTC day; /filings and the individual-document feeds keep their rows.
        recentGroups: db.prepare(`WITH chosen AS (
            SELECT d.instrument_id, floor(COALESCE(d.published_at,d.first_seen_at)::numeric / 86400000) AS day,
                   max(COALESCE(d.published_at,d.first_seen_at)) AS newest, max(d.id) AS tie
              FROM trade_source_documents d JOIN trade_instruments i ON i.id=d.instrument_id
             WHERE d.removed_at IS NULL AND i.status='active' GROUP BY d.instrument_id, day
             ORDER BY newest DESC,tie DESC LIMIT ?)
            SELECT d.* FROM trade_source_documents d JOIN chosen c ON c.instrument_id=d.instrument_id
               AND c.day=floor(COALESCE(d.published_at,d.first_seen_at)::numeric / 86400000)
            WHERE d.removed_at IS NULL ORDER BY COALESCE(d.published_at,d.first_seen_at) DESC,d.id DESC`),
        // /filings and the front page: newest first, optionally of some form types; counts by form type since a time.
        recentOf: db.prepare(`SELECT d.* FROM trade_source_documents d JOIN trade_instruments i ON i.id = d.instrument_id
                              WHERE d.removed_at IS NULL AND i.status = 'active' AND (@forms::text[] IS NULL OR d.form_type = ANY(@forms::text[]))
                              ORDER BY COALESCE(d.published_at, d.first_seen_at) DESC, d.id DESC LIMIT @limit OFFSET @offset`),
        countOf: db.prepare(`SELECT COUNT(*) AS n FROM trade_source_documents d JOIN trade_instruments i ON i.id = d.instrument_id
                             WHERE d.removed_at IS NULL AND i.status = 'active' AND (@forms::text[] IS NULL OR d.form_type = ANY(@forms::text[]))`),
        formCounts: db.prepare(`SELECT d.form_type, COUNT(*) AS n FROM trade_source_documents d JOIN trade_instruments i ON i.id = d.instrument_id
                                WHERE d.removed_at IS NULL AND i.status = 'active' AND d.form_type IS NOT NULL AND COALESCE(d.published_at, d.first_seen_at) > ?
                                GROUP BY d.form_type ORDER BY n DESC, d.form_type LIMIT 40`),
        // Public SEC documents only; a cursor carries both immutable sort keys. Filter before the page.
        publicPage: db.prepare(`SELECT d.*, i.symbol FROM trade_source_documents d JOIN trade_instruments i ON i.id = d.instrument_id
                                WHERE d.removed_at IS NULL AND i.status = 'active' AND d.kind = 'filing'
                                AND (@form::text IS NULL OR d.form_type = @form)
                                AND (@item::text IS NULL OR @item = ANY(d.item_codes))
                                AND (@at::bigint IS NULL OR d.first_seen_at < @at OR (d.first_seen_at = @at AND d.id < @id))
                                ORDER BY d.first_seen_at DESC, d.id DESC LIMIT @limit`),
        needItems: db.prepare(`SELECT d.id, d.cik, d.accession, d.source_revision FROM trade_source_documents d JOIN trade_instruments i ON i.id = d.instrument_id
                               WHERE d.removed_at IS NULL AND i.status = 'active' AND d.kind = 'filing' AND d.form_type IN ('8-K','8-K/A')
                               AND d.cik IS NOT NULL AND d.accession IS NOT NULL AND d.item_codes IS NULL
                               AND (d.items_checked_at IS NULL OR d.items_checked_at < ?)
                               ORDER BY d.items_checked_at NULLS FIRST, d.first_seen_at DESC, d.id DESC LIMIT ?`),
        setItems: db.prepare(`UPDATE trade_source_documents SET item_codes = @codes::text[], items_checked_at = @now,
                              updated_at = CASE WHEN @codes::text[] IS NOT NULL THEN @now ELSE updated_at END
                              WHERE id = @id AND source_revision = @revision AND removed_at IS NULL AND item_codes IS NULL`),
        stats: db.prepare(`SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE d.first_seen_at > ?) AS day, COUNT(DISTINCT d.instrument_id) AS companies
                             FROM trade_source_documents d WHERE d.removed_at IS NULL`),
    };

    let filling = null;
    const rights = () => ctx.rights || require('openvibe-sdk/data-rights');
    async function enrich({ limit = 4 } = {}) {
        const edgar = ctx.edgar;
        if (!edgar || !rights().may('sec-edgar', 'store') || !rights().may('sec-edgar', 'pass_on')) return { checked: 0, known: 0 };
        const rows = await q.needItems.all(store.now() - RETRY_MS, Math.min(20, Math.max(0, Number(limit) || 0)));
        const companies = new Map();
        let known = 0;
        for (const d of rows) {
            let codes = null;
            try {
                if (!companies.has(d.cik)) companies.set(d.cik, Promise.resolve().then(() => edgar.filings(d.cik)));
                const { recent } = await companies.get(d.cik);
                const match = Array.isArray(recent) && recent.find(f => f.accession === d.accession && is8k(f.form));
                codes = match ? parseItemCodes(match.items) : null;
                if (!codes && typeof edgar.filingHeader === 'function') codes = parseHeaderItems(await edgar.filingHeader(d.cik, d.accession), d.accession);
            } catch { /* The item is still unknown and may be read again in an hour. */ }
            const updated = await q.setItems.run({ codes, now: store.now(), id: d.id, revision: d.source_revision });
            if (codes && updated.changes) known++;
        }
        return { checked: rows.length, known };
    }

    const api = {
        async publicPage({ form = null, item = null, cursor = null, limit = 50 } = {}) {
            if (form != null && (typeof form !== 'string' || !/^[A-Z0-9][A-Z0-9 /.-]{0,19}$/.test(form))) throw invalid('Invalid form');
            if (item != null && (typeof item !== 'string' || !ITEM.test(item))) throw invalid('Invalid SEC item number');
            const [at, id] = readCursor(cursor);
            if (!rights().may('sec-edgar', 'pass_on')) return { documents: [], next: null, withheld: rights().why('sec-edgar', 'pass_on') };
            const rows = await q.publicPage.all({ form, item, at, id, limit: limit + 1 });
            const page = rows.slice(0, limit);
            return { documents: page.map(d => ({ ...api.dto(d), symbol: d.symbol })),
                next: rows.length > limit ? cursorOf(page.at(-1)) : null };
        },
        /** Background only: existing EDGAR client shares its paced queue. Never from a public read. */
        enrich8k(options) {
            if (!filling) filling = enrich(options).finally(() => { filling = null; });
            return filling;
        },
        get: async (id) => await q.byId.get(id) || null,
        byItem: async (itemId) => await q.byItem.get(itemId) || null,
        forInstrument: async (instrument, { limit = 50, offset = 0 } = {}) => await q.forInstrument.all(instrument.id, limit, offset),
        count: async (instrument) => (await q.countFor.get(instrument.id)).n,
        recent: async (limit = 50) => await q.recent.all(limit),
        recentGroups: async (limit = 8) => await q.recentGroups.all(limit),
        /** Newest documents of these form types (null: any), paginated. */
        recentOf: async (forms, { limit = 50, offset = 0 } = {}) => await q.recentOf.all({ forms: forms && forms.length ? forms : null, limit, offset }),
        countOf: async (forms) => Number((await q.countOf.get({ forms: forms && forms.length ? forms : null })).n),
        /** Form type → documents published (or first seen) since `since`, the most first. */
        formCounts: async (since) => (await q.formCounts.all(since)).map((r) => ({ form_type: r.form_type, count: Number(r.n) })),
        /** { total, day (first seen since `since`), companies } over documents still shown. */
        stats: async (since) => { const r = await q.stats.get(since); return { total: Number(r.total), day: Number(r.day), companies: Number(r.companies) }; },

        /** From a mapped Sources item (domain/mapping.js). → { document, created, changed } */
        async upsert(doc, instrument, { traceparent } = {}) {
            return await store.tx(async () => {
                const existing = await q.byItem.get(doc.source_item_id);
                if (existing) {
                    if (existing.instrument_id !== instrument.id) return { document: existing, created: false, changed: false };
                    if (doc.source_revision > existing.source_revision) {
                        await q.revise.run({ ...doc, item_codes: rights().may('sec-edgar', 'store') ? (doc.item_codes || null) : null, id: existing.id, now: store.now() });
                    } else {
                        await q.touch.run({ id: existing.id, retrieved_at: doc.retrieved_at, now: store.now() });
                    }
                    await ctx.freshness.noteRetrieval(doc.source_key, doc.retrieved_at);
                    return { document: await q.byId.get(existing.id), created: false, changed: doc.source_revision > existing.source_revision };
                }
                const id = newId('doc', store.now());
                await q.insert.run({ ...doc, item_codes: rights().may('sec-edgar', 'store') ? (doc.item_codes || null) : null, id, instrument_id: instrument.id, now: store.now() });
                const row = await q.byId.get(id);
                await ctx.freshness.noteRetrieval(doc.source_key, doc.retrieved_at);
                await ctx.alerts.onDocument(row, instrument, { traceparent });
                return { document: row, created: true, changed: true };
            });
        },

        /** Sources removed the item: hide the document (the row stays as the record). */
        async remove(itemId, { at, reason }) {
            const row = await q.byItem.get(itemId);
            if (!row) return false;
            return (await q.remove.run({ id: row.id, at: at || store.now(), reason: String(reason || 'removed at the source').slice(0, 500), now: store.now() })).changes > 0;
        },

        dto(d) {
            return {
                id: d.id, kind: d.kind, form_type: d.form_type, title: d.title, filer_name: d.filer_name, cik: d.cik, accession: d.accession, url: d.url,
                ...(is8k(d.form_type) ? { items: rights().may('sec-edgar', 'pass_on') && d.item_codes ? d.item_codes : null,
                    item_names: rights().may('sec-edgar', 'pass_on') && d.item_codes ? d.item_codes.map(itemName) : null } : {}),
                published_at: isoOf(d.published_at), source_updated_at: isoOf(d.source_updated_at), retrieved_at: isoOf(d.retrieved_at), first_seen_at: isoOf(d.first_seen_at),
                source: { key: d.source_key, item_id: d.source_item_id, revision: d.source_revision, license_note: d.license_note, terms_note: d.terms_note },
            };
        },
    };
    return api;
}

module.exports = { createDocuments };
