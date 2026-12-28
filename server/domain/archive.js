'use strict';
/**
 * Day files for back-testing (12-28; http/archive.js): for each kind of /api/v1/changes (filing, insider, signal,
 * congress), news, releases and documents, and each finished UTC day, one gzipped NDJSON file of what Trade had by the
 * end of that day, and an index.
 *
 *   <data folder>/<kind>/<YYYY-MM-DD>.ndjson.gz   one line per row, in the order first seen (first_seen_at, then the
 *                                                  /changes order): the /changes fields and stored_at
 *   <data folder>/index.json                       days: per kind and day, rows, bytes, sha256, first and last first_seen_at,
 *                                                  withheld (not ours to pass on) and removed (Sources took it back)
 *
 * Which day a row is in: the day Trade knew it, the later of first_seen_at and stored_at (the as_of rule, as-of.js). A
 * revision is a row of its own: it stands in the file of its own day and names the row it corrects (corrects: that
 * row's cursor, which is in an earlier file). Rows whose source's terms do not let Trade pass them on (data-rights, as
 * every public answer asks) are left out and counted. A file is written once, to a temporary name, synced and renamed;
 * it never changes after.
 *
 * News, releases and documents (migrations/0029_day_rows.sql) are read from trade_day_rows, where each row and revision
 * is kept as it read when stored: first_seen_at is when Trade first had it (a news result when found, a document or a
 * release snapshot when stored). A line has the row, text_url (where its text is) and text (what Trade holds of it: a
 * news snippet, a release's parsed snapshot) only when its JSON is under 64 KB; a larger one says text_left_out. Each kind
 * asks its own source's terms: a news result its site's (data-rights by host: a site nobody has read the terms of is
 * withheld), a release its agency's (store and pass_on), a document its source's. Each of them goes on from its own
 * first day: news from its first row (every one was copied), documents and releases from the first whole day after the
 * table began (day_rows.since); the index says it (kinds.<kind>.from).
 *
 * A day is finished when it has ended and every transaction that could still add a row to it has ended (the fence: the
 * next transaction id when the day was seen to be over; once the oldest running one is past it, nothing older runs).
 * The job catches up one day at a time, a page of rows at a time through gzip (bounded memory). Days before the first
 * row kept are not listed; a day with nothing is listed with 0 rows. At the size cap, or with the disk short, it stops
 * and says so in the index (stopped), and deletes nothing.
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { once } = require('events');
const { pipeline } = require('stream/promises');
const { KINDS } = require('./changes');

/** The kinds kept in trade_day_rows; all: every kind with day files. */
const LOGGED = ['news', 'release', 'document'];
const ALL = [...KINDS, ...LOGGED];
const TEXT_MAX = 64 * 1024;
const TIMES = ['published_at', 'retrieved_at', 'found_at'];

const DAY = 86_400_000;
const PAGE = 500;
const LOG_PAGE = 100;
const DAY_RE = /^\d{4}-\d\d-\d\d$/;
const iso = (ms) => (ms == null ? null : new Date(Number(ms)).toISOString().replace(/\.\d{3}Z$/, 'Z'));
const startOf = (day) => Date.parse(`${day}T00:00:00Z`);
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const next = (day) => dayOf(startOf(day) + DAY);

/** The data-rights id of a row's source: SEC's filings and Trade's signals read from them are SEC EDGAR's; Congress reports are the disclosures. */
function rightsId(source) {
    const s = String(source || '');
    if (s === 'house-clerk' || s === 'senate-efd') return 'congress-disclosures';
    if (s === 'sec-ownership' || s === 'openvibe-signals' || s.startsWith('sec-')) return 'sec-edgar';
    return s;
}

/** The data-rights id of a news site: the entry that names its host (www. or not), else the host itself (no entry: no). */
function siteRightsId(rights, host) {
    const h = String(host || '').toLowerCase();
    const hit = Object.entries(rights.SOURCES || {}).find(([, s]) => (s.hosts || []).some((x) => x === h || x === `www.${h}`));
    return hit ? hit[0] : h;
}

function createArchive({ store, changes, rights, config = {}, keepDays = 90, log = console }) {
    const { db } = store;
    const dir = config.dir || '';
    const maxBytes = config.maxBytes == null ? Infinity : config.maxBytes;
    const minFree = config.minFreeBytes || 0;
    const q = {
        snap: db.prepare(`SELECT pg_snapshot_xmin(s)::text::bigint AS xmin, pg_snapshot_xmax(s)::text::bigint AS xmax,
            (extract(epoch FROM clock_timestamp()) * 1000)::bigint AS now FROM pg_current_snapshot() s`),
        oldest: db.prepare('SELECT min(stored_at) AS at FROM trade_changes'),
        purged: db.prepare("SELECT last_ok_at FROM trade_sync_state WHERE name = 'changes.purged'"),
        // stored_at bounds the read to the index on it (a row first seen more than a day after it was stored is not one).
        rows: db.prepare(`SELECT tx, id, kind, first_seen_at, published_at, stored_at, symbol, cik, form, items, title, url, source, corrects, retracted_at
            FROM trade_changes WHERE kind = @kind AND stored_at >= @lo::bigint AND stored_at < @b::bigint
              AND GREATEST(first_seen_at, stored_at) >= @a::bigint AND GREATEST(first_seen_at, stored_at) < @b::bigint
              AND (first_seen_at, tx, id) > (@fs::bigint, @tx::bigint, @id::bigint)
            ORDER BY first_seen_at, tx, id LIMIT ${PAGE}`),
        // The same for trade_day_rows; a text of 64 KB or more is not read (bounded memory), only measured.
        // row and text as JSON text, parsed here once (a driver may or may not parse jsonb itself).
        logged: db.prepare(`SELECT tx, id, kind, ref, rev, first_seen_at, stored_at, source, row::text AS row, text_url, corrects, retracted_at,
                CASE WHEN octet_length(text::text) < ${TEXT_MAX} THEN text::text END AS text, octet_length(text::text) AS text_bytes
            FROM trade_day_rows WHERE kind = @kind AND stored_at >= @lo::bigint AND stored_at < @b::bigint
              AND GREATEST(first_seen_at, stored_at) >= @a::bigint AND GREATEST(first_seen_at, stored_at) < @b::bigint
              AND (first_seen_at, tx, id) > (@fs::bigint, @tx::bigint, @id::bigint)
            ORDER BY first_seen_at, tx, id LIMIT ${LOG_PAGE}`),
        since: db.prepare("SELECT cursor FROM trade_sync_state WHERE name = 'day_rows.since'"),
        copied: db.prepare('SELECT min(stored_at) AS at FROM trade_day_rows WHERE kind = ? AND stored_at < ?'),
    };
    const MAY = {
        news: (s) => rights.may(siteRightsId(rights, s), 'pass_on') === true,
        release: (s) => rights.may(s, 'store') === true && rights.may(s, 'pass_on') === true,
        document: (s) => rights.may(rightsId(s), 'pass_on') === true,
    };
    const decode = (v) => (v == null ? null : JSON.parse(v));
    function loggedLine(r) {
        const row = decode(r.row);
        for (const k of TIMES) if (typeof row[k] === 'number' || /^\d+$/.test(row[k] || '')) row[k] = iso(row[k]);
        const big = r.text == null && r.text_bytes != null;
        return { cursor: `${r.tx}.${r.id}`, first_seen_at: iso(r.first_seen_at), kind: r.kind, ref: r.ref, rev: Number(r.rev), source: r.source, corrects: r.corrects,
            row, text_url: r.text_url, text: big ? null : decode(r.text), ...(big ? { text_left_out: `${r.text_bytes} bytes, 64 KB or more: read it at text_url` } : {}), stored_at: iso(r.stored_at) };
    }
    const READ = {
        changes: { q: () => q.rows, ok: (r) => rights.may(rightsId(r.source), 'pass_on'), line: (r) => ({ ...changes.row(r), stored_at: iso(r.stored_at) }), page: PAGE },
        logged: { q: () => q.logged, ok: (r) => MAY[r.kind](r.source), line: loggedLine, page: LOG_PAGE },
    };
    const indexFile = () => (dir ? path.join(dir, 'index.json') : null);
    const fileOf = (kind, day) => path.join(dir, kind, `${day}.ndjson.gz`);
    let idx = null;
    let fence = null;
    let running = false;

    async function load() {
        if (idx) return idx;
        try { idx = JSON.parse(await fsp.readFile(indexFile(), 'utf8')); } catch (err) {
            if (err.code !== 'ENOENT') throw err;
            idx = { format: 1, file: '/api/v1/archive/<kind>/<YYYY-MM-DD>.ndjson.gz', begins: null, through: null, stopped: null, kinds: {}, days: [] };
        }
        idx.kinds = idx.kinds || {};
        return idx;
    }
    async function writeAtomic(file, text) {
        const tmp = `${file}.tmp`;
        const fh = await fsp.open(tmp, 'w');
        try { await fh.writeFile(text); await fh.sync(); } finally { await fh.close(); }
        await fsp.rename(tmp, file);
    }
    const save = () => writeAtomic(indexFile(), `${JSON.stringify(idx, null, 1)}\n`);

    /** Every row of kind known on day, in file order: write(line) for those passed on. → the counts for the index. */
    async function scan(kind, day, write) {
        const a = startOf(day);
        const s = { kind, day, rows: 0, bytes: 0, sha256: null, first: null, last: null, withheld: 0, removed: 0 };
        const read = READ[LOGGED.includes(kind) ? 'logged' : 'changes'];
        let at = { fs: -1, tx: -1, id: -1 };
        for (;;) {
            const page = await read.q().all({ kind, lo: a - DAY, a, b: a + DAY, fs: at.fs, tx: at.tx, id: at.id });
            for (const r of page) {
                if (r.retracted_at != null) { s.removed++; continue; }
                if (!read.ok(r)) { s.withheld++; continue; }
                const line = read.line(r);
                await write(`${JSON.stringify(line)}\n`);
                s.rows++;
                s.first = s.first || line.first_seen_at;
                s.last = line.first_seen_at;
            }
            if (page.length < read.page) return s;
            const l = page[page.length - 1];
            at = { fs: Number(l.first_seen_at), tx: Number(l.tx), id: Number(l.id) };
        }
    }

    /** One kind's file for one day → its index entry. A file already there (renamed, then a restart before the index) is kept as it is. */
    async function writeDay(kind, day) {
        const final = fileOf(kind, day);
        const hash = crypto.createHash('sha256');
        let bytes = 0;
        if (fs.existsSync(final)) {
            for await (const c of fs.createReadStream(final)) { hash.update(c); bytes += c.length; }
            return { ...(await scan(kind, day, async () => {})), bytes, sha256: hash.digest('hex') };
        }
        await fsp.mkdir(path.dirname(final), { recursive: true });
        const tmp = `${final}.tmp`;
        const gz = zlib.createGzip({ level: 9 });
        gz.on('data', (c) => { hash.update(c); bytes += c.length; });
        const done = pipeline(gz, fs.createWriteStream(tmp));
        try {
            const s = await scan(kind, day, async (line) => { if (!gz.write(line)) await once(gz, 'drain'); });
            gz.end();
            await done;
            const fh = await fsp.open(tmp, 'r+');
            try { await fh.sync(); } finally { await fh.close(); }
            await fsp.rename(tmp, final);
            return { ...s, bytes, sha256: hash.digest('hex') };
        } catch (err) {
            gz.destroy(err);
            await done.catch(() => {});
            await fsp.unlink(tmp).catch(() => {});
            throw err;
        }
    }

    /** Why the job may not write now ('' when it may): the size cap, or too little room left on the disk. */
    async function short() {
        const total = idx.days.reduce((n, e) => n + (e.bytes || 0), 0);
        if (total >= maxBytes) return `The size cap of ${maxBytes} bytes is reached (${total} written). Nothing is deleted; raise TRADE_ARCHIVE_MAX_BYTES to go on.`;
        const st = await fsp.statfs(dir);
        const free = Number(st.bavail) * Number(st.bsize);
        return free < minFree ? `The disk is short: ${free} bytes free, ${minFree} wanted. Nothing is deleted.` : '';
    }

    /** The end of the newest stretch no running transaction can still add to, or null (wait for the next tick). */
    async function finishedBy(now) {
        const s = await q.snap.get();
        const at = now == null ? Number(s.now) : now;
        if (!fence) fence = { xmax: Number(s.xmax), at };
        if (Number(s.xmin) < fence.xmax) return null;
        const by = fence.at;
        fence = { xmax: Number(s.xmax), at };
        return by;
    }

    /** Write the finished days not written yet, oldest first, at most max of them. now: tests. → { written, stopped? } */
    async function tick({ now = null, max = 7 } = {}) {
        if (!dir || running) return { written: 0 };
        running = true;
        let written = 0;
        try {
            await fsp.mkdir(dir, { recursive: true });
            await load();
            const by = await finishedBy(now);
            const purge = await q.purged.get();
            const cut = purge ? Number(purge.last_ok_at) - keepDays * DAY : -Infinity;
            if (!idx.begins) {
                const o = await q.oldest.get();
                if (o && o.at != null) idx.begins = dayOf(Math.max(Number(o.at), cut + 2 * DAY));
            }
            // News, releases, documents: from their first row copied from before the table began, else the first whole day after.
            const since = await q.since.get();
            for (const kind of LOGGED) {
                const k = idx.kinds[kind] || (idx.kinds[kind] = { from: null, through: null });
                if (k.from || !since) continue;
                const o = await q.copied.get(kind, Number(since.cursor));
                k.from = o && o.at != null ? dayOf(Number(o.at)) : dayOf(Number(since.cursor) + DAY - 1);
                await save();
            }
            // The /changes kinds go on together (begins, through), each other kind on its own; the one furthest behind first.
            const groups = [{ kinds: KINDS, at: idx, from: 'begins' }, ...LOGGED.map((kind) => ({ kinds: [kind], at: idx.kinds[kind], from: 'from' }))];
            for (;;) {
                let g = null, day = null;
                for (const x of groups) {
                    const d = x.at.through ? next(x.at.through) : x.at[x.from];
                    if (d && by != null && startOf(d) + DAY <= by && (!day || d < day)) { g = x; day = d; }
                }
                if (!g || written >= max) break;
                const why = await short();
                if (why) {
                    if (!idx.stopped || idx.stopped.reason !== why) { idx.stopped = { at: iso(now == null ? Date.now() : now), day, reason: why }; await save(); log.warn(`[Trade] day files stopped: ${why}`); }
                    return { written, stopped: why };
                }
                for (const kind of g.kinds) {
                    if (idx.days.some((e) => e.kind === kind && e.day === day)) continue;
                    // A day whose rows were purged before it was written (the job was off for longer than they are kept): a gap, said as one.
                    idx.days.push(KINDS.includes(kind) && startOf(day) - DAY < cut ? { kind, day, rows: null, missing: 'purged before it was written' } : await writeDay(kind, day));
                    await save();
                }
                g.at.through = day;
                idx.stopped = null;
                await save();
                written++;
            }
            return { written };
        } catch (err) {
            if (err.code === 'ENOSPC' && idx) {
                idx.stopped = { at: iso(now == null ? Date.now() : now), reason: 'The disk is full. Nothing is deleted.' };
                await save().catch(() => {});
            }
            throw err;
        } finally { running = false; }
    }

    /** The index entry of a written day file, or null. */
    async function entry(kind, day) {
        if (!dir || !ALL.includes(kind) || !DAY_RE.test(day)) return null;
        await load();
        return idx.days.find((e) => e.kind === kind && e.day === day) || null;
    }

    return { tick, entry, fileOf, indexFile, enabled: Boolean(config.enabled && dir) };
}

module.exports = { createArchive, rightsId, siteRightsId, KINDS: ALL };
