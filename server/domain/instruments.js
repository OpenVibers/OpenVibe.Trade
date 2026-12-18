'use strict';

/**
 * Instruments and their aliases, with deterministic resolution.
 *
 * Normalisation (the key an alias is stored and looked up under):
 *   ticker  upper case, trimmed; A–Z, 0–9, '.', '-' only, 1–16 characters (BRK.B, RDS-A)
 *   cik     digits only ("CIK" prefix allowed), zero-padded to 10 (320193 → 0000320193)
 *   name    NFKD without diacritics, upper case, '&' → AND, dots and apostrophes removed (S.A. → SA),
 *           other punctuation → space, whitespace
 *           collapsed, a trailing SEC state marker (/DE/) dropped, then trailing corporate-form
 *           words (INC, CORP, CO, LTD, PLC, LLC, …, and a dangling AND from "& Co") dropped
 *
 * resolve(query, { kind }) tries, in this fixed order, and stops at the first rule that matches:
 *   1. CIK      when the query is all digits (optionally "CIK…"): the instrument's CIK or a cik alias
 *   2. ticker   the instrument's symbol, then a ticker alias
 *   3. name     name aliases; one instrument → resolved, several → ambiguous (candidates listed,
 *               none chosen), none → not_found
 * There is no fuzzy or prefix matching and no ranking: the same database answers the same query the
 * same way. A ticker or CIK names exactly one instrument (a unique index enforces it).
 */
const { ApiError } = require('../http/errors');
const { newId, invalid, str } = require('./helpers');

const KINDS = ['equity', 'fund', 'index', 'currency', 'commodity', 'crypto', 'other'];
const SYMBOL_RE = /^[A-Z0-9][A-Z0-9.-]{0,15}$/;
const CORPORATE_WORDS = new Set(['INC', 'INCORPORATED', 'CORP', 'CORPORATION', 'CO', 'COMPANY', 'LTD', 'LIMITED', 'PLC', 'LLC', 'LP', 'LLP', 'SA', 'AG', 'NV', 'SE', 'THE']);

function normSymbol(v) {
    if (v == null) return null;
    const s = String(v).trim().toUpperCase();
    return SYMBOL_RE.test(s) ? s : null;
}

function normCik(v) {
    if (v == null) return null;
    const s = String(v).trim().toUpperCase().replace(/^CIK/, '');
    return /^\d{1,10}$/.test(s) ? s.padStart(10, '0') : null;
}

function normName(v) {
    if (v == null) return null;
    let s = String(v).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
    s = s.replace(/&/g, ' AND ').replace(/\s*\/[A-Z]{2}\/\s*$/, ' ');
    s = s.replace(/[.'’]/g, '').replace(/[^A-Z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
    const words = s.split(' ').filter(Boolean);
    while (words.length > 1 && (CORPORATE_WORDS.has(words[words.length - 1]) || words[words.length - 1] === 'AND')) words.pop();
    while (words.length > 1 && words[0] === 'THE') words.shift();
    const out = words.join(' ');
    return out || null;
}

const NORMALIZE = { ticker: normSymbol, cik: normCik, name: normName };

function createInstruments({ store }) {
    const { db } = store;
    const q = {
        byId: db.prepare('SELECT * FROM trade_instruments WHERE id = ?'),
        bySymbol: db.prepare('SELECT * FROM trade_instruments WHERE symbol = ?'),
        // Which of a list of symbols /i/:symbol answers for (existing()): the two lookups the route itself makes.
        withPage: db.prepare(`SELECT symbol FROM trade_instruments WHERE symbol = ANY(?::text[])
            UNION SELECT a.normalized FROM trade_instrument_aliases a JOIN trade_instruments i ON i.id = a.instrument_id WHERE a.kind = 'ticker' AND a.normalized = ANY(?::text[])`),
        byCik: db.prepare('SELECT * FROM trade_instruments WHERE cik = ?'),
        alias: db.prepare('SELECT DISTINCT i.* FROM trade_instrument_aliases a JOIN trade_instruments i ON i.id = a.instrument_id WHERE a.kind = ? AND a.normalized = ? ORDER BY i.symbol'),
        aliasesOf: db.prepare('SELECT kind, value, normalized, created_at FROM trade_instrument_aliases WHERE instrument_id = ? ORDER BY kind, normalized'),
        insert: db.prepare(`INSERT INTO trade_instruments (id, symbol, name, kind, exchange, cik, currency, status, created_by, created_at, updated_at)
                            VALUES (@id, @symbol, @name, @kind, @exchange, @cik, @currency, 'active', @by, @now, @now)`),
        insertAlias: db.prepare(`INSERT INTO trade_instrument_aliases (instrument_id, kind, value, normalized, added_by, created_at)
                                 VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`),
        count: db.prepare("SELECT COUNT(*) AS n FROM trade_instruments WHERE status = 'active'"),
        countByKind: db.prepare("SELECT kind, COUNT(*) AS n FROM trade_instruments WHERE status = 'active' GROUP BY kind"),
        // The home's list: the instruments with the newest document or observation first, then the rest by symbol (about
        // 10,000 companies from SEC's list, most of them quiet on any given day).
        page: db.prepare(`SELECT i.* FROM trade_instruments i
            LEFT JOIN (SELECT instrument_id, MAX(t) AS t FROM (
                SELECT instrument_id, retrieved_at AS t FROM trade_source_documents WHERE removed_at IS NULL
                UNION ALL SELECT instrument_id, observed_at AS t FROM trade_market_observations) x GROUP BY instrument_id) a ON a.instrument_id = i.id
            WHERE i.status = 'active' ORDER BY a.t DESC NULLS LAST, i.symbol LIMIT ? OFFSET ?`),
        active: db.prepare("SELECT * FROM trade_instruments WHERE status = 'active' ORDER BY symbol"),
        // Only these can have a Search document or change one: a published context (the gate needs it) or a document
        // Search already holds (it may need a tombstone). Every other instrument is noindex and stays out of Search.
        indexCandidates: db.prepare(`SELECT i.* FROM trade_instruments i WHERE i.status = 'active' AND (i.context_published_revision IS NOT NULL
            OR EXISTS (SELECT 1 FROM trade_index_revisions r WHERE r.owner = 'trade' AND r.type = 'instrument' AND r.id = i.id)) ORDER BY i.symbol`),
        withPending: db.prepare(`SELECT i.* FROM trade_instruments i WHERE i.status = 'active' AND EXISTS (SELECT 1 FROM trade_context_revisions r
            WHERE r.entity_id = i.id AND r.number > COALESCE(i.context_published_revision, 0)) ORDER BY i.symbol`),
        editorAdded: db.prepare("SELECT * FROM trade_instruments WHERE status = 'active' AND created_by LIKE 'usr\\_%' ORDER BY symbol"),
    };

    function fields(input, { partial = false } = {}) {
        const out = {};
        if (!partial || input.name !== undefined) out.name = str(input.name, 200, 'name', { required: !partial });
        if (!partial || input.kind !== undefined) {
            const kind = input.kind == null || input.kind === '' ? (partial ? undefined : 'equity') : String(input.kind);
            if (kind !== undefined && !KINDS.includes(kind)) throw invalid(`kind must be one of ${KINDS.join(', ')}`);
            if (kind !== undefined) out.kind = kind;
        }
        if (!partial || input.exchange !== undefined) out.exchange = str(input.exchange, 40, 'exchange');
        if (!partial || input.cik !== undefined) {
            if (input.cik == null || input.cik === '') out.cik = null;
            else {
                out.cik = normCik(input.cik);
                if (!out.cik) throw invalid('cik must be up to 10 digits');
            }
        }
        if (!partial || input.currency !== undefined) {
            const c = input.currency == null || input.currency === '' ? null : String(input.currency).trim().toUpperCase();
            if (c && !/^[A-Z]{3}$/.test(c)) throw invalid('currency must be an ISO 4217 code like USD');
            out.currency = c;
        }
        return out;
    }

    async function conflictGuard(fn) {
        try { return await fn(); } catch (err) {
            // PostgreSQL unique_violation (23505): err.table and err.detail ("Key (symbol)=(…) already exists.") name it.
            if (err && err.code === '23505') {
                const own = err.table === 'trade_instruments';
                if (own && /\(symbol\)/.test(err.detail || '')) throw new ApiError(409, 'instrument.symbol_taken', 'Another instrument has this symbol');
                if (own && /\(cik\)/.test(err.detail || '')) throw new ApiError(409, 'instrument.cik_taken', 'Another instrument has this CIK');
                throw new ApiError(409, 'alias.taken', 'This ticker or CIK already names another instrument');
            }
            throw err;
        }
    }

    const api = {
        KINDS,
        normSymbol, normCik, normName,

        get: async (id) => await q.byId.get(id) || null,
        bySymbol: async (symbol) => { const s = normSymbol(symbol); return s ? await q.bySymbol.get(s) || null : null; },
        /**
         * Which of these symbols have a page: /i/:symbol answers for them (their own instrument, or a ticker alias
         * that redirects to one); every other symbol answers 404. One query for the whole list.
         * → a Set of normalised symbols (see normSymbol).
         */
        async existing(symbols) {
            const want = new Set();
            for (const s of symbols || []) { const norm = normSymbol(s); if (norm) want.add(norm); }
            if (!want.size) return new Set();
            const list = [...want];
            return new Set((await q.withPage.all(list, list)).map((r) => r.symbol));
        },
        aliases: async (instrument) => await q.aliasesOf.all(instrument.id),
        active: async () => await q.active.all(),
        indexCandidates: async () => await q.indexCandidates.all(),
        withPending: async () => await q.withPending.all(),
        editorAdded: async () => await q.editorAdded.all(),
        /** kind → active instruments of that kind ({ equity: 8028, currency: 28, … }). */
        async countByKind() { return Object.fromEntries((await q.countByKind.all()).map((r) => [r.kind, Number(r.n)])); },
        async page({ limit = 50, offset = 0 } = {}) {
            return { total: (await q.count.get()).n, instruments: await q.page.all(limit, offset) };
        },

        /** input: { symbol, name, kind?, exchange?, cik?, currency? } → the new row. Aliases for the symbol, CIK and name are added. */
        async create(input, by) {
            const symbol = normSymbol(input.symbol);
            if (!symbol) throw invalid('symbol must be 1–16 characters of A–Z, 0–9, "." or "-"');
            const f = fields(input);
            const id = newId('ins', store.now());
            return await conflictGuard(async () => await store.tx(async () => {
                // A ticker alias of another instrument must not be shadowed by a new symbol.
                const holder = (await q.alias.all('ticker', symbol)).find((i) => i.symbol !== symbol);
                if (holder) throw new ApiError(409, 'alias.taken', `${symbol} is already an alias of ${holder.symbol}`);
                await q.insert.run({ id, symbol, ...f, by: by || null, now: store.now() });
                await q.insertAlias.run(id, 'ticker', symbol, symbol, by || null, store.now());
                if (f.cik) await q.insertAlias.run(id, 'cik', f.cik, f.cik, by || null, store.now());
                const n = normName(f.name);
                if (n) await q.insertAlias.run(id, 'name', f.name, n, by || null, store.now());
                return await q.byId.get(id);
            }));
        },

        async update(instrument, input) {
            const f = fields(input, { partial: true });
            if (input.status !== undefined) {
                if (!['active', 'archived'].includes(input.status)) throw invalid('status must be active or archived');
                f.status = input.status;
            }
            const keys = Object.keys(f);
            if (!keys.length) return instrument;
            return await conflictGuard(async () => await store.tx(async () => {
                await db.prepare(`UPDATE trade_instruments SET ${keys.map((k) => `${k} = @${k}`).join(', ')}, updated_at = @now WHERE id = @id`).run({ ...f, now: store.now(), id: instrument.id });
                if (f.cik) await q.insertAlias.run(instrument.id, 'cik', f.cik, f.cik, null, store.now());
                if (f.name) { const n = normName(f.name); if (n) await q.insertAlias.run(instrument.id, 'name', f.name, n, null, store.now()); }
                return await q.byId.get(instrument.id);
            }));
        },

        async addAlias(instrument, kind, value, by) {
            if (!NORMALIZE[kind]) throw invalid('alias kind must be ticker, cik or name');
            const raw = str(value, 200, 'alias', { required: true });
            const n = NORMALIZE[kind](raw);
            if (!n) throw invalid(`not a valid ${kind}`);
            if (kind === 'ticker') {
                const owner = await q.bySymbol.get(n);
                if (owner && owner.id !== instrument.id) throw new ApiError(409, 'alias.taken', `${n} is the symbol of ${owner.symbol}`);
            }
            if (kind === 'cik') {
                const owner = await q.byCik.get(n);
                if (owner && owner.id !== instrument.id) throw new ApiError(409, 'alias.taken', `${n} is the CIK of ${owner.symbol}`);
            }
            await conflictGuard(async () => await q.insertAlias.run(instrument.id, kind, raw, n, by || null, store.now()));
            return { kind, value: raw, normalized: n };
        },

        /**
         * → { query, status: 'resolved'|'ambiguous'|'not_found', match: { kind, value } | null,
         *     instrument | null, candidates: [] }
         */
        async resolve(query, { kind = null } = {}) {
            const raw = String(query == null ? '' : query).trim().slice(0, 200);
            const out = (status, match, instrument, candidates = []) => ({ query: raw, status, match, instrument: instrument || null, candidates });
            if (!raw) return out('not_found', null, null);
            if (kind && !NORMALIZE[kind]) throw invalid('kind must be ticker, cik or name');

            if (!kind || kind === 'cik') {
                const cik = /^(CIK)?\d{1,10}$/i.test(raw) ? normCik(raw) : null;
                if (cik) {
                    const hit = await q.byCik.get(cik) || (await q.alias.all('cik', cik))[0];
                    if (hit) return out('resolved', { kind: 'cik', value: cik }, hit);
                }
            }
            if (!kind || kind === 'ticker') {
                const sym = normSymbol(raw);
                if (sym) {
                    const hit = await q.bySymbol.get(sym);
                    if (hit) return out('resolved', { kind: 'symbol', value: sym }, hit);
                    const alias = (await q.alias.all('ticker', sym))[0];
                    if (alias) return out('resolved', { kind: 'ticker', value: sym }, alias);
                }
            }
            if (!kind || kind === 'name') {
                const n = normName(raw);
                if (n) {
                    const hits = await q.alias.all('name', n);
                    if (hits.length === 1) return out('resolved', { kind: 'name', value: n }, hits[0]);
                    if (hits.length > 1) return out('ambiguous', { kind: 'name', value: n }, null, hits);
                }
            }
            return out('not_found', null, null);
        },
    };
    return api;
}

module.exports = { createInstruments, normSymbol, normCik, normName, KINDS };
