'use strict';
/**
 * One list of everything new (12-28; migrations/0023_changes.sql, GET /api/v1/changes): filings, insider rows, signals
 * and Congress trades in the order Trade stored them. Triggers write trade_changes in the same transaction as each row;
 * this module reads it.
 *
 * The cursor is "<tx>.<id>": the writing transaction and the row. Rows are read in (tx, id) order and only below the
 * oldest transaction still running (the horizon), so a cursor handed out never has a row appear behind it later: not
 * for two rows of one millisecond, not for a transaction that began first and commits last. The cursor is never a time.
 *
 * History: rows stored more than keepDays ago go, whole transactions at a time (purge). The newest transaction purged
 * is kept in trade_sync_state ('changes.purged'); "<that>.0" is where history begins. A cursor below it answers 410
 * with that beginning; a well-formed cursor above it that names no row answers 400.
 *
 * Waiting (hold): one shared check per process, only while someone waits, asks for the newest row once per checkMs and
 * wakes the waiters behind it. Caps on waiters in all and per address; a place is freed when its client goes away;
 * stop() answers everyone at once. No price of any kind is in a row (data rights: shown is not passed on).
 */
const { dayOf, annotateCongressChange } = require('./congress-date');
const KINDS = Object.freeze(['filing', 'insider', 'signal', 'congress']);
const PURGED = 'changes.purged';
const DAY = 86_400_000;

const iso = (ms) => (ms == null ? null : new Date(Number(ms)).toISOString().replace(/\.\d{3}Z$/, 'Z'));
const key = (tx, id) => `${tx}.${id}`;
const behind = (a, b) => a.tx < b.tx || (a.tx === b.tx && a.id < b.id);   // a before b

class ChangesError extends Error {
    constructor(status, code, detail, extra = {}) { super(detail); this.status = status; this.code = code; this.extra = extra; }
}

/** "<tx>.<id>" → { tx, id }, or null when it is not one. */
function parseCursor(s) {
    const m = /^(\d{1,16})\.(\d{1,16})$/.exec(String(s));
    if (!m) return null;
    const c = { tx: Number(m[1]), id: Number(m[2]) };
    return Number.isSafeInteger(c.tx) && Number.isSafeInteger(c.id) ? c : null;
}

function createChanges({ store, config = {}, abs = (p) => p }) {
    const { db } = store;
    const keepDays = config.keepDays || 90;
    const total = config.waiting == null ? 500 : config.waiting;
    const perAddress = config.waitingPerAddress == null ? 4 : config.waitingPerAddress;
    const checkMs = config.checkMs || 1000;
    const COLS = 'tx, id, kind, ref, first_seen_at, published_at, symbol, cik, form, items, title, url, source, corrects';
    // as_of (ms, or null): only rows first seen and stored by then. A row is never rewritten (a revision is a row of its
    // own that corrects the last); one Sources has removed since is not shown, then or now.
    const KNOWN = 'AND (@asof::bigint IS NULL OR (first_seen_at <= @asof::bigint AND stored_at <= @asof::bigint))';
    const q = {
        horizon: db.prepare('SELECT pg_snapshot_xmin(pg_current_snapshot())::text::bigint AS h'),
        head: db.prepare('SELECT tx, id FROM trade_changes WHERE tx < ? ORDER BY tx DESC, id DESC LIMIT 1'),
        exists: db.prepare('SELECT 1 AS ok FROM trade_changes WHERE id = ? AND tx = ?'),
        purged: db.prepare('SELECT cursor FROM trade_sync_state WHERE name = ?'),
        oldest: db.prepare('SELECT first_seen_at FROM trade_changes ORDER BY tx, id LIMIT 1'),
        after: db.prepare(`SELECT ${COLS} FROM trade_changes WHERE tx < @h AND (tx, id) > (@tx, @id) AND retracted_at IS NULL ${KNOWN}
            AND (@kinds::text[] IS NULL OR kind = ANY(@kinds::text[])) AND (@symbols::text[] IS NULL OR symbol = ANY(@symbols::text[]))
            ORDER BY tx, id LIMIT @limit`),
        newest: db.prepare(`SELECT * FROM (SELECT ${COLS} FROM trade_changes WHERE tx < @h AND retracted_at IS NULL ${KNOWN}
            AND (@kinds::text[] IS NULL OR kind = ANY(@kinds::text[])) AND (@symbols::text[] IS NULL OR symbol = ANY(@symbols::text[]))
            ORDER BY tx DESC, id DESC LIMIT @limit) newest ORDER BY tx, id`),
        congressDates: db.prepare(`SELECT t.doc_id || ':' || t.row_no AS ref,t.traded_on,f.filed FROM trade_congress_trades t
            JOIN trade_congress_filings f ON f.doc_id=t.doc_id WHERE t.doc_id || ':' || t.row_no = ANY(?::text[])`),
        cut: db.prepare('SELECT max(tx) AS tx FROM trade_changes WHERE stored_at < ?'),
        purge: db.prepare('DELETE FROM trade_changes WHERE tx <= ?'),
        mark: db.prepare(`INSERT INTO trade_sync_state (name, cursor, last_ok_at) VALUES (?, ?, ?)
            ON CONFLICT (name) DO UPDATE SET cursor = GREATEST(trade_sync_state.cursor, EXCLUDED.cursor), last_ok_at = EXCLUDED.last_ok_at`),
    };

    const dto = (r) => ({
        cursor: key(r.tx, r.id), first_seen_at: iso(r.first_seen_at), published_at: iso(r.published_at), kind: r.kind,
        symbol: r.symbol || null, cik: r.cik || null, form: r.form || null, items: r.items && r.items.length ? r.items : null,
        title: r.title || null, url: r.url ? (r.url.startsWith('/') ? abs(r.url) : r.url) : null, source: r.source, corrects: r.corrects || null,
    });

    const purgedTx = async () => { const r = await q.purged.get(PURGED); return r ? Number(r.cursor) : 0; };
    async function beginning() {
        const tx = await purgedTx();
        const oldest = await q.oldest.get();
        return { cursor: key(tx, 0), first_seen_at: oldest ? iso(oldest.first_seen_at) : null };
    }
    /** The newest row below the horizon h, or null. */
    const headBelow = async (h) => { const r = await q.head.get(h); return r ? { tx: Number(r.tx), id: Number(r.id) } : null; };
    const head = async () => headBelow(Number((await q.horizon.get()).h));

    /**
     * { after?, kinds?, symbols?, limit, asOf? } → { rows, next }. Without after: the newest rows (oldest first) and the
     * cursor to go on from. asOf ({ at }, http/as-of.js): only what was known then. Throws ChangesError 400 (malformed
     * or unknown cursor) or 410 (a cursor or as_of older than what is kept).
     */
    async function page({ after = null, kinds = null, symbols = null, limit = 100, asOf = null } = {}) {
        if (asOf && asOf.at < store.now() - keepDays * DAY) {
            throw new ChangesError(410, 'changes.as_of_expired', `This list keeps ${keepDays} days, so an older as_of would not get the same answer twice; ask /api/v1/insiders, /signals or /congress/trades.`, { history_begins: await beginning() });
        }
        let from = null;
        if (after != null) {
            from = parseCursor(after);
            if (!from) throw new ChangesError(400, 'changes.cursor_malformed', 'after is a cursor from this list ("<number>.<number>")');
            const tx = await purgedTx();
            const start = { tx, id: 0 };
            const isStart = from.tx === start.tx && from.id === 0;
            if (!isStart && tx > 0 && from.tx <= tx) {
                throw new ChangesError(410, 'changes.cursor_expired', `That cursor is older than the ${keepDays} days kept; history begins at the cursor below.`, { history_begins: await beginning() });
            }
            if (!isStart && !(await q.exists.get(from.id, from.tx))) throw new ChangesError(400, 'changes.cursor_unknown', 'No row of this list has that cursor');
        }
        const h = Number((await q.horizon.get()).h);
        const p = { h, kinds: kinds && kinds.length ? kinds : null, symbols: symbols && symbols.length ? symbols : null, limit, asof: asOf ? asOf.at : null };
        const rows = from ? await q.after.all({ ...p, tx: from.tx, id: from.id }) : await q.newest.all(p);
        let next;
        if (from && rows.length === limit) next = rows[rows.length - 1];
        else {
            // Everything below the horizon was read (or the newest were asked for): go on from the newest row of all,
            // so a filtered reader does not read the same rows again.
            const top = await headBelow(h);
            next = top && (!from || behind(from, top)) ? top : from;
        }
        // Only the read-time presentation of the public filing is annotated; cursors, stored rows and old day files stay as they were.
        const refs = rows.filter(r => r.kind === 'congress').map(r => r.ref);
        const dates = refs.length ? new Map((await q.congressDates.all(refs)).map(r => [r.ref, r])) : new Map();
        const today = dayOf(asOf ? asOf.at : store.now());
        return { rows: rows.map(r => {
            const out = annotateCongressChange(dto(r), dates.get(r.ref), today);
            return asOf ? { ...out, changed_since: false } : out;
        }), next: next ? key(next.tx, next.id) : (await beginning()).cursor };
    }

    // ── Waiting ──
    const held = new Set();
    const per = new Map();
    let ticker = null;
    let checking = false;
    let stopped = false;
    async function check() {
        if (!held.size) { clearInterval(ticker); ticker = null; return; }
        if (checking) return;
        checking = true;
        try {
            const top = await head();
            if (top) for (const p of held) if (p.at && behind(p.at, top)) p.settle('changed');
        } catch { /* the next check tries again */ } finally { checking = false; }
    }
    /** A place to wait for address, or null (full, or stopping): then answer at once. */
    function hold(address) {
        const n = per.get(address) || 0;
        if (stopped || held.size >= total || n >= perAddress) return null;
        const p = { at: null, resolve: null, timer: null };
        p.settle = (why) => { if (!p.resolve) return; clearTimeout(p.timer); const r = p.resolve; p.resolve = null; r(why); };
        held.add(p);
        per.set(address, n + 1);
        if (!ticker) { ticker = setInterval(() => { check().catch(() => {}); }, checkMs); ticker.unref(); }
        return {
            /** Resolves 'changed' once a row past cursor is readable, else 'timeout', 'stopped' or 'gone'. */
            next(cursor, ms) {
                return new Promise((resolve) => {
                    if (!held.has(p)) return resolve(stopped ? 'stopped' : 'gone');
                    // Stopped between a wake and this wait (the route was reading the page): answer now, not in ms.
                    if (stopped) return resolve('stopped');
                    if (ms <= 0) return resolve('timeout');
                    p.at = parseCursor(cursor);
                    p.resolve = resolve;
                    p.timer = setTimeout(() => p.settle('timeout'), ms);
                });
            },
            release() {
                if (!held.delete(p)) return;
                const left = (per.get(address) || 1) - 1;
                if (left > 0) per.set(address, left); else per.delete(address);
                p.settle('gone');
            },
        };
    }
    function stop() { stopped = true; for (const p of held) p.settle('stopped'); clearInterval(ticker); ticker = null; }

    /** Rows stored more than keepDays ago (stored_at: the database's clock) go, whole transactions at a time. → rows deleted */
    async function purge(now = Date.now()) {
        const r = await q.cut.get(now - keepDays * DAY);
        if (!r || r.tx == null) return 0;
        return store.tx(async () => {
            await q.mark.run(PURGED, Number(r.tx), now);
            return (await q.purge.run(Number(r.tx))).changes || 0;
        });
    }

    return { KINDS, page, head, hold, stop, purge, beginning, row: dto, waiting: () => held.size };
}

module.exports = { createChanges, parseCursor, ChangesError, KINDS };
