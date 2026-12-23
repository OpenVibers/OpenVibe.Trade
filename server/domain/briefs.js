'use strict';

/**
 * AI briefs: a short market context for one instrument, written by OpenVibe.AI (trade.summarize_market_context) from
 * what Trade itself recorded — SEC's filed numbers (observations, ./facts.js) and the filings list (documents) — and
 * shown on the instrument page labelled as AI-written and not reviewed by a person.
 *
 *   sources sent     one per metric series (its last values with their periods and accessions) and one per recent
 *                    filing, at most 50; nothing else about the company, and nothing about any reader
 *   kept             the summary, and each point the model tied to a source (a point without a valid citation is
 *                    dropped and listed as a gap); citations become Trade's own { kind, id } refs
 *   grounded         every amount in a point is one its own cited sources state, and every amount in a sentence of
 *                    the summary is one some source states (./grounding.js, 12-23: an annual revenue shown with a
 *                    zero added, UI note #1418); what fails is left out and listed as a gap. A brief already kept is
 *                    checked again when shown, against every figure and filing Trade holds for the company, so one
 *                    written before this rule shows no amount Trade does not hold either
 *   refused          text that reads as advice or a recommendation (context.js ADVICE_RE, ADR-025), a stub run, or
 *                    a run with no result: no brief at all, never a partial one
 *   once per input   the inputs' hash is stored; the same numbers and filings make no second brief
 *
 * Briefs are made after a company's report brings new numbers (the worker, trigger 'report') or when a reader asks
 * (POST /i/:symbol/brief, trigger 'reader'), within TRADE_BRIEFS_PER_HOUR for the whole site.
 *
 * A report brief asks OpenVibe.AI for the batch class: the run is queued now and collected on a later worker tick
 * (trade_ai_brief_jobs keeps the pending run id and the exact inputs). The worker survives a restart because the
 * queue is a table, not a promise. A batch refused at the door, or a run that ends without an answer, falls back
 * to the background class once; a second failure sends the company back through the worker on a later tick. The
 * reader's ask stays synchronous: the person is waiting on the page.
 */
const crypto = require('crypto');
const { ADVICE_RE } = require('./context');
const { labelOf, SOURCE_KEY: FACTS_KEY } = require('./facts');
const { newId, iso } = require('./helpers');
const { grounded } = require('./grounding');
const { ApiError } = require('../http/errors');

const MAX_SOURCES = 50;
const MAX_DOCS = 12;
const PER_SERIES = 7;
const FALLBACK_GRACE_MS = 30 * 60 * 1000;   // after the batch deadline, give OpenVibe.AI's reroute half an hour
// Part of the inputs hash: a new way of reading the answer (the amounts guard, 12-23) lets a reader's ask rewrite a brief
// kept before it, where the same inputs would otherwise answer "already current".
const FORMAT = 'brief-2';

// A figure the model garbled ("6,326,? (2024-12-31)", UI note #259, 12-08) is never printed as if it were a filed amount:
// its sentence or point is left out, when a brief is kept and when one already kept is shown. So is one grouped wrongly,
// a digit added or lost ("12,8310,000,000 USD" for 12,831,000,000, UI note #1418, 12-16): a group after a comma of four
// or more digits, a first group of four or more before a whole group, or a short last group after whole ones.
const GARBLED = /\d[\d,.]*\?(?!\s*$)|\d,\?|\?\s*\(\d{4}-\d{2}-\d{2}\)|\d,\d{4,}|(?<![\d.,])\d{4,},\d{3}(?!\d)|\d{1,3}(?:,\d{3})+,\d{1,2}(?![\d.])/;
const withoutGarbled = (text) => String(text || '').split(/(?<=[.!])\s+/).filter((one) => !GARBLED.test(one)).join(' ');
/** The summary's sentences whose amounts `sourceText` states; each one left out is passed to `dropped`. */
const groundedSentences = (text, sourceText, dropped = () => {}) => String(text || '').split(/(?<=[.!?])\s+(?=[A-Z])/)
    .filter((one) => { if (grounded(one, sourceText)) return true; dropped(one); return false; }).join(' ').trim();
const sourceText = (s) => (s ? `${s.title || ''}\n${s.content || s.snippet || ''}` : '');

function createBriefs({ store, config, ctx, ai, log = console }) {
    const { db } = store;
    const q = {
        latest: db.prepare('SELECT * FROM trade_ai_briefs WHERE instrument_id = ? ORDER BY created_at DESC, id DESC LIMIT 1'),
        byRun: db.prepare('SELECT * FROM trade_ai_briefs WHERE run_id = ? LIMIT 1'),
        recent: db.prepare(`SELECT b.*, i.symbol, i.name FROM trade_ai_briefs b JOIN trade_instruments i ON i.id = b.instrument_id
                            WHERE i.status = 'active' AND b.id = (SELECT id FROM trade_ai_briefs x WHERE x.instrument_id = b.instrument_id ORDER BY created_at DESC, id DESC LIMIT 1)
                            ORDER BY b.created_at DESC LIMIT ?`),
        // The site's hourly budget counts a brief when it is written and a report brief when its batch is started
        // (an open job has not been written yet, but it has been asked for and will be paid for).
        lastHour: db.prepare(`SELECT (SELECT COUNT(*) FROM trade_ai_briefs WHERE created_at > ?)
                            + (SELECT COUNT(*) FROM trade_ai_brief_jobs WHERE status IN ('pending', 'fallback') AND created_at > ?) AS n`),
        stats: db.prepare('SELECT COUNT(*) AS n, COUNT(DISTINCT instrument_id) AS companies FROM trade_ai_briefs'),
        insert: db.prepare(`INSERT INTO trade_ai_briefs (id, instrument_id, summary, points, cites, gaps, as_of, inputs_hash, run_id, model, trigger, created_at)
                            VALUES (@id, @instrument_id, @summary, @points, @cites, @gaps, @as_of, @inputs_hash, @run_id, @model, @trigger, @created_at)`),
        series: db.prepare(`SELECT * FROM trade_market_observations WHERE instrument_id = ?
                            ORDER BY metric, observed_at DESC, recorded_at DESC`),
        // What Trade holds for a company, for checking a kept brief's amounts when it is shown.
        held: db.prepare(`SELECT o.period, o.value, o.unit FROM trade_market_observations o WHERE o.instrument_id = ?`),
        heldDocs: db.prepare(`SELECT form_type, title, filer_name, accession FROM trade_source_documents WHERE instrument_id = ? AND removed_at IS NULL
                              ORDER BY COALESCE(published_at, retrieved_at) DESC LIMIT 50`),
        docs: db.prepare(`SELECT * FROM trade_source_documents WHERE instrument_id = ? AND removed_at IS NULL
                          ORDER BY COALESCE(published_at, retrieved_at) DESC LIMIT ?`),
        // Companies whose numbers were read after their last brief (or that have none): a report brought new
        // numbers. A company whose batch is still open is not due again: its work is already in flight.
        due: db.prepare(`SELECT i.* FROM trade_instruments i JOIN trade_facts_state s ON s.instrument_id = i.id
                          WHERE i.status = 'active' AND s.ok = 1 AND s.observations > 0
                            AND NOT EXISTS (SELECT 1 FROM trade_ai_briefs b WHERE b.instrument_id = i.id AND b.created_at >= s.fetched_at)
                            AND NOT EXISTS (SELECT 1 FROM trade_ai_brief_jobs j WHERE j.instrument_id = i.id AND j.status IN ('pending', 'fallback'))
                          ORDER BY s.fetched_at ASC LIMIT ?`),
        instrument: db.prepare('SELECT * FROM trade_instruments WHERE id = ?'),
        job: db.prepare('SELECT * FROM trade_ai_brief_jobs WHERE instrument_id = ?'),
        openJobs: db.prepare("SELECT * FROM trade_ai_brief_jobs WHERE status IN ('pending', 'fallback') ORDER BY created_at ASC LIMIT ?"),
        upsertJob: db.prepare(`INSERT INTO trade_ai_brief_jobs (instrument_id, run_id, inputs, inputs_hash, status, attempts, deadline_at, created_at, updated_at)
                               VALUES (?, ?, ?::jsonb, ?, 'pending', ?, ?, ?, ?)
                               ON CONFLICT (instrument_id) DO UPDATE SET run_id = excluded.run_id, inputs = excluded.inputs, inputs_hash = excluded.inputs_hash,
                                 status = 'pending', attempts = excluded.attempts, deadline_at = excluded.deadline_at, created_at = excluded.created_at, updated_at = excluded.updated_at
                               WHERE trade_ai_brief_jobs.status IN ('done', 'failed') RETURNING *`),
        claimFallback: db.prepare(`UPDATE trade_ai_brief_jobs SET status = 'fallback', attempts = attempts + 1, updated_at = ?
                                   WHERE instrument_id = ? AND run_id = ? AND status = 'pending' RETURNING *`),
        finishJob: db.prepare(`UPDATE trade_ai_brief_jobs SET status = 'done', updated_at = ? WHERE instrument_id = ? AND run_id = ? AND status IN ('pending', 'fallback')`),
        failJob: db.prepare(`UPDATE trade_ai_brief_jobs SET status = 'failed', updated_at = ? WHERE instrument_id = ? AND run_id = ? AND status IN ('pending', 'fallback')`),
    };

    const fmtDay = (t) => (t == null ? 'no date' : new Date(Number(t)).toISOString().slice(0, 10));

    /** The model's sources, in citation order, and what each one cites on Trade's side. */
    async function inputsFor(instrument) {
        const sources = [];
        const refs = [];
        const groups = new Map();
        for (const o of await q.series.all(instrument.id)) {
            const key = `${o.metric}|${o.unit}`;
            if (!groups.has(key)) groups.set(key, []);
            const g = groups.get(key);
            // One value per period (a restatement under a later accession is newer: the first row seen is kept).
            if (g.length < PER_SERIES && !g.some((x) => x.observed_at === o.observed_at && (x.period || '') === (o.period || ''))) g.push(o);
        }
        for (const rows of groups.values()) {
            if (sources.length >= MAX_SOURCES - MAX_DOCS) break;
            const o = rows[0];
            const fromSec = o.source_key === FACTS_KEY;
            sources.push({
                source_type: fromSec ? 'trade.sec_fact' : 'trade.observation',
                source_id: o.id,
                title: `${instrument.symbol}: ${labelOf(o.metric)}${fromSec ? ', from SEC filings' : ''}`,
                observed_at: iso(o.observed_at),
                retrieved_at: iso(o.retrieved_at),
                ...(o.source_url ? { url: o.source_url } : {}),
                content: rows.map((r) => `${r.period || iso(r.observed_at)}: ${r.value} ${r.unit}${fromSec ? ` (filing ${String(r.source_ref).split(':')[1]})` : ` (${r.source_key})`}`).join('\n'),
                provenance: { service: 'trade', source_key: o.source_key },
            });
            // Cited by its newest row: the one the page's observations table shows, so each citation links to a row on the page.
            refs.push([{ kind: 'observation', id: o.id, at: o.observed_at }]);
        }
        for (const d of await q.docs.all(instrument.id, MAX_DOCS)) {
            if (sources.length >= MAX_SOURCES) break;
            sources.push({
                source_type: d.kind === 'filing' ? 'trade.sec_filing' : 'trade.document',
                source_id: d.id,
                title: `${d.form_type ? `${d.form_type}: ` : ''}${d.title || d.filer_name || 'document'}`,
                ...(d.published_at ? { published_at: iso(d.published_at) } : {}),
                retrieved_at: iso(d.retrieved_at),
                ...(d.url ? { url: d.url } : {}),
                snippet: `${d.form_type || 'Document'} filed ${fmtDay(d.published_at)}${d.accession ? `, accession ${d.accession}` : ''}.`,
                provenance: { service: 'trade', source_key: d.source_key },
            });
            refs.push([{ kind: 'document', id: d.id, at: d.published_at || d.retrieved_at }]);
        }
        const hash = crypto.createHash('sha256').update(JSON.stringify([FORMAT, sources.map((s) => [s.source_id, s.content || s.snippet])])).digest('hex');
        const input = {
            instrument: { symbol: instrument.symbol, name: String(instrument.name).slice(0, 200), ...(instrument.exchange ? { exchange: instrument.exchange } : {}) },
            stale_after_hours: 24 * 120,
            sources,
        };
        return { sources, refs, hash, input };
    }

    const lastHour = async () => (await q.lastHour.get(store.now() - 3600_000, store.now() - 3600_000)).n;

    const parse = (v, d) => { if (v == null) return d; if (typeof v !== 'string') return v; try { return JSON.parse(v); } catch { return d; } };
    const isUnique = (err) => String((err && err.code) || '') === '23505' || /unique|duplicate key/i.test(String((err && err.message) || ''));

    /**
     * Write one run's output as this instrument's next brief. The run id is the idempotency key: an answer
     * collected twice (a retried tick, a restart, another poller) is read once and never written twice.
     * Throws ApiError when the answer is a stub, empty, or advice. → { brief, created }
     */
    async function keep(instrument, r, { refs, hash, input }, trigger) {
        if (!r) throw new ApiError(502, 'brief.no_run', 'OpenVibe.AI returned no run for the brief');
        if (r.stub) throw new ApiError(503, 'brief.stub', 'OpenVibe.AI answered with a placeholder (no model is configured); no brief was made');
        if (r.runId) {
            const previous = await q.byRun.get(r.runId);
            if (previous) return { brief: view(previous), created: false, duplicate: true };
        }
        const out = r.output || {};
        const gaps = Array.isArray(out.gaps) ? out.gaps.map((g) => String(g).slice(0, 300)).slice(0, 20) : [];
        const citeRefs = (list) => {
            const seen = new Set();
            const got = [];
            for (const n of Array.isArray(list) ? list : []) {
                if (!Number.isInteger(n) || n < 0 || n >= refs.length) continue;
                for (const ref of refs[n]) {
                    const k = `${ref.kind}:${ref.id}`;
                    if (!seen.has(k)) { seen.add(k); got.push(ref); }
                }
            }
            return got;
        };
        // The sources the model was given, in citation order (a job saved without them grounds nothing: every amount fails).
        const given = input && Array.isArray(input.sources) ? input.sources : [];
        const everything = given.map(sourceText).join('\n');
        const summary = groundedSentences(withoutGarbled(String(out.summary || '').trim().slice(0, 3000)), everything,
            (one) => gaps.push(`Left out of the summary (an amount no source states): ${one.slice(0, 200)}`));
        const points = [];
        for (const p of Array.isArray(out.observations) ? out.observations : []) {
            const text = String(p && p.text || '').trim().slice(0, 600);
            if (!text) continue;
            const cites = citeRefs(p.citations);
            if (!cites.length) { gaps.push(`Left out (no source cited): ${text.slice(0, 200)}`); continue; }
            if (GARBLED.test(text)) { gaps.push('Left out: a figure in one point did not come through whole.'); continue; }
            const own = [...new Set(p.citations.filter((n) => Number.isInteger(n) && n >= 0 && n < refs.length))].map((n) => sourceText(given[n])).join('\n');
            if (!grounded(text, own)) { gaps.push(`Left out (an amount its sources do not state): ${text.slice(0, 200)}`); continue; }
            points.push({ text, observed_at: p.observed_at ? String(p.observed_at).slice(0, 40) : null, cites: cites.map(({ kind, id }) => ({ kind, id })) });
        }
        if (!summary && !points.length) throw new ApiError(502, 'brief.empty', 'OpenVibe.AI returned no text it could support from the sources');
        if (ADVICE_RE.test(summary) || points.some((p) => ADVICE_RE.test(p.text))) {
            log.warn(`[Trade] AI brief for ${instrument.symbol} refused: it read as advice`);
            throw new ApiError(422, 'brief.advice_refused', 'The AI text read as investment advice, so it was not kept (Trade publishes information only)');
        }
        const all = citeRefs(out.citations).concat(points.flatMap((p) => p.cites.map((c) => refs.flat().find((x) => x.kind === c.kind && x.id === c.id))).filter(Boolean));
        const cites = [];
        const seen = new Set();
        let asOf = null;
        for (const c of all) {
            const k = `${c.kind}:${c.id}`;
            if (seen.has(k)) continue;
            seen.add(k);
            cites.push({ kind: c.kind, id: c.id });
            if (c.at != null && (asOf == null || c.at > asOf)) asOf = c.at;
        }
        const row = {
            id: newId('tbr', store.now()), instrument_id: instrument.id, summary, points: JSON.stringify(points), cites: JSON.stringify(cites),
            gaps: JSON.stringify(gaps.slice(0, 20)), as_of: asOf, inputs_hash: hash, run_id: r.runId, model: r.model, trigger, created_at: store.now(),
        };
        try {
            await q.insert.run(row);
        } catch (err) {
            if (!isUnique(err)) throw err;
            const previous = r.runId ? await q.byRun.get(r.runId) : null;
            if (!previous) throw err;
            return { brief: view(previous), created: false, duplicate: true };
        }
        return { brief: view(await q.latest.get(instrument.id)), created: true };
    }

    /** The run input and the Trade rows its citations will point at, for one instrument. */
    async function prepare(instrument) {
        const { sources, refs, hash, input } = await inputsFor(instrument);
        if (!sources.length) throw new ApiError(409, 'brief.no_inputs', `Trade has no SEC numbers or filings for ${instrument.symbol} yet, so there is nothing to write a brief from`);
        return { sources, refs, hash, input };
    }

    /** A batch run refused at the door: answer it once in the background, with the same input. */
    async function startBackground(instrument, prepared, attempt) {
        const { input, hash } = prepared;
        try {
            const r = await ai.run(input, { latency: 'background', idempotencyKey: `trade-brief:${instrument.id}:${hash}:bg:${attempt}` });
            return await keep(instrument, r, prepared, 'report');
        } catch (err) {
            throw new ApiError(err.status || 502, err.code || 'ai.error', `No AI brief: ${err.message}`);
        }
    }

    /**
     * Ask for one report brief in the batch class. → { brief, created, pending, runId }.
     * The pending run id and the exact inputs are stored before this returns, so the answer survives a restart.
     */
    async function startBatch(instrument, prepared) {
        const { input, refs, hash } = prepared;
        const open = await q.job.get(instrument.id);
        if (open && ['pending', 'fallback'].includes(open.status)) {
            return { brief: null, created: false, pending: true, runId: open.run_id };
        }
        const attempt = open ? Math.max(1, Number(open.attempts) || 1) + 1 : 1;
        let started;
        try {
            started = await ai.start(input, {
                deadlineHours: config.briefs.batchDeadlineHours,
                idempotencyKey: `trade-brief:${instrument.id}:${hash}:batch:${attempt}`,
            });
        } catch (err) {
            // The batch class was refused (a batch deadline/limit, no native route, a quota, an unreachable
            // service): the same run goes to the background class once, never in a loop.
            log.warn(`[Trade] AI batch brief for ${instrument.symbol} refused (${err.code || err.status || 'error'}); falling back to background`);
            return await startBackground(instrument, prepared, attempt);
        }
        if (started.done) return await keep(instrument, started, prepared, 'report');
        const now = store.now();
        const stored = await q.upsertJob.get(instrument.id, started.runId, JSON.stringify({ input, refs }), hash, attempt,
            now + Math.max(1, Math.min(72, Number(config.briefs.batchDeadlineHours) || 24)) * 3600_000, now, now);
        if (!stored) {
            // Another start won the row between the read and the insert: it is the pending work item.
            const current = await q.job.get(instrument.id);
            return { brief: null, created: false, pending: true, runId: current ? current.run_id : started.runId };
        }
        return { brief: null, created: true, pending: true, runId: started.runId };
    }

    /**
     * Write a brief for the instrument now. → { brief, created } (created false: the inputs are unchanged since the
     * last brief). A report-triggered brief returns { pending: true } when its batch is queued. Throws ApiError: 409
     * nothing to write from, 429 the hourly budget is spent, 422 advice refused, 502/503 OpenVibe.AI.
     */
    async function make(instrument, { trigger = 'report' } = {}) {
        const prepared = await prepare(instrument);
        const prior = await q.latest.get(instrument.id);
        if (prior && prior.inputs_hash === prepared.hash) return { brief: view(prior), created: false };
        if (await lastHour() >= config.briefs.perHour) throw new ApiError(429, 'brief.budget', 'The AI briefs budget for this hour is used up; try again later');
        if (trigger === 'report' && config.briefs.batch !== false) return await startBatch(instrument, prepared);

        let r;
        try {
            r = await ai.run(prepared.input);
        } catch (err) {
            throw new ApiError(err.status || 502, err.code || 'ai.error', `No AI brief: ${err.message}`);
        }
        return await keep(instrument, r, prepared, trigger);
    }

    /** One background attempt for a batch that ended without an answer, or passed its deadline. */
    async function fallBack(job, instrument, prepared) {
        const now = store.now();
        const claimed = await q.claimFallback.get(now, instrument.id, job.run_id);
        if (!claimed) return { brief: null, created: false, pending: true };   // another pass took it
        const attempt = Number(claimed.attempts) || 2;
        try {
            const r = await ai.run(prepared.input, { latency: 'background', idempotencyKey: `trade-brief:${instrument.id}:${prepared.hash}:bg:${attempt}` });
            const kept = await keep(instrument, r, prepared, 'report');
            await q.finishJob.run(now, instrument.id, job.run_id);
            return kept;
        } catch (err) {
            await q.failJob.run(now, instrument.id, job.run_id);
            log.warn(`[Trade] AI brief for ${instrument.symbol} fell back and did not answer: ${err.message}`);
            throw err;
        }
    }

    /**
     * The later pass: read every pending batch's answer (or fall back once when it is refused/expired), and write
     * each brief at most once. → { briefs, pending, failed } (briefs written, still waiting, errors this pass).
     */
    async function collect(limit = 6) {
        const out = { briefs: 0, pending: 0, failed: 0 };
        const jobs = await q.openJobs.all(Math.max(1, Number(limit) || 1));
        for (const job of jobs) {
            const instrument = await q.instrument.get(job.instrument_id);
            const saved = parse(job.inputs, null);
            if (!instrument || !saved || !saved.input) { await q.failJob.run(store.now(), job.instrument_id, job.run_id); out.failed++; continue; }
            const prepared = { input: saved.input, refs: Array.isArray(saved.refs) ? saved.refs : [], hash: job.inputs_hash };
            // A fallback that was in progress when the process stopped: the same idempotency key reads the same run.
            if (job.status === 'fallback') {
                try {
                    const r = await ai.run(prepared.input, { latency: 'background', idempotencyKey: `trade-brief:${instrument.id}:${prepared.hash}:bg:${job.attempts}` });
                    const kept = await keep(instrument, r, prepared, 'report');
                    await q.finishJob.run(store.now(), job.instrument_id, job.run_id);
                    if (kept.created) out.briefs++;
                } catch (err) {
                    await q.failJob.run(store.now(), job.instrument_id, job.run_id);
                    out.failed++;
                    log.warn(`[Trade] AI brief for ${instrument.symbol} did not finish its fallback: ${err.message}`);
                }
                continue;
            }
            let run;
            try { run = await ai.get(job.run_id); } catch (err) { out.failed++; log.warn(`[Trade] AI brief run ${job.run_id} not read: ${err.message}`); continue; }
            if (run && ai.DONE.has(run.status)) {
                try {
                    const kept = await keep(instrument, run, prepared, 'report');
                    await q.finishJob.run(store.now(), job.instrument_id, job.run_id);
                    if (kept.created) out.briefs++;
                } catch (err) {
                    await q.failJob.run(store.now(), job.instrument_id, job.run_id);
                    out.failed++;
                    log.warn(`[Trade] AI brief for ${instrument.symbol} was refused: ${err.message}`);
                }
                continue;
            }
            const dead = !run || ai.FAILED.has(run.status) || store.now() >= Number(job.deadline_at) + FALLBACK_GRACE_MS;
            if (dead) {
                try {
                    const kept = await fallBack(job, instrument, prepared);
                    if (kept.created) out.briefs++;
                    if (kept.pending) out.pending++;
                } catch { out.failed++; }
                continue;
            }
            out.pending++;
        }
        return out;
    }

    /** Every figure and recent filing Trade holds for a company, as text: what a kept brief's amounts are checked against. */
    async function heldText(instrumentId) {
        const [obs, docs] = await Promise.all([q.held.all(instrumentId), q.heldDocs.all(instrumentId)]);
        return obs.map((o) => `${o.period || ''}: ${o.value} ${o.unit || ''}`).concat(docs.map((d) => `${d.form_type || ''} ${d.title || d.filer_name || ''} ${d.accession || ''}`)).join('\n');
    }

    /** A kept brief for the reader; with `held` (heldText), its amounts Trade does not hold are left out as well. */
    function view(row, held) {
        if (!row) return null;
        const ok = (text) => held == null || grounded(text, held);
        return {
            id: row.id, summary: held == null ? withoutGarbled(row.summary) : groundedSentences(withoutGarbled(row.summary), held),
            points: parse(row.points, []).filter((p) => !GARBLED.test(String(p && p.text || '')) && ok(String(p && p.text || ''))), cites: parse(row.cites, []), gaps: parse(row.gaps, []),
            as_of: iso(row.as_of), created_at: iso(row.created_at), model: row.model || null, trigger: row.trigger,
            authorship: { kind: 'ai', reviewed: false, workflow: ai.WORKFLOW, run_id: row.run_id || null },
            disclaimer: 'Written by OpenVibe.AI from the SEC numbers and filings on this page, not reviewed by a person. Informational only; not investment advice.',
            ...(row.symbol ? { symbol: row.symbol, name: row.name } : {}),
        };
    }

    return {
        enabled: ai.enabled,
        make,
        collect,
        inputsFor,
        latest: async (instrument) => { const row = await q.latest.get(instrument.id); return row ? view(row, await heldText(instrument.id)) : null; },
        // The home's cards show the summary: a brief whose every sentence was left out has no card.
        recent: async (limit = 8) => (await Promise.all((await q.recent.all(limit)).map(async (row) => view(row, await heldText(row.instrument_id))))).filter((b) => b.summary),
        /** { briefs written, companies with one } */
        stats: async () => { const r = await q.stats.get(); return { total: Number(r.n), companies: Number(r.companies) }; },
        due: async (limit) => await q.due.all(limit),
        lastHour,
    };
}

module.exports = { createBriefs, GARBLED, withoutGarbled };
