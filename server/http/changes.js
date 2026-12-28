'use strict';
/**
 * GET /api/v1/changes?after=&kinds=filing,insider,signal,congress&symbols=NVDA,TSLA&limit=100&wait=25&as_of= (12-28;
 * domain/changes.js): one list of everything new in the order Trade stored it. Public, read only, no price in it.
 *
 *   { "changes": [ { cursor, first_seen_at, published_at, kind, symbol, cik, form, items, title, url, source, corrects } ],
 *     "next": "<cursor>" }
 *
 * Without after: the newest rows and the cursor to go on from. wait (seconds, at most 25): when nothing is new yet, the
 * answer comes the moment something is; past the caps on waiting clients it comes at once, as without wait. An answer
 * with wait is never stored by a cache; one without it may be for a few seconds and carries an ETag. as_of=<ISO time>
 * (http/as-of.js): only what was known then, each row with changed_since; within the days kept, else 410.
 */
const express = require('express');
const contracts = require('openvibe-contracts');
const { define } = require('./routes');
const { ChangesError, KINDS } = require('../domain/changes');
const { asOfParam } = require('./as-of');
const { asApiError } = require('./errors');

const MAX_WAIT = 25;
const listOf = (v) => (v == null ? [] : String(v).split(',').map((s) => s.trim()).filter(Boolean));

function createChangesApi(ctx) {
    const { changes } = ctx;
    const router = express.Router();
    const problem = (req, res, status, code, detail, extra) => contracts.http.sendProblem(res, status, code, { detail, ctx: req.ov, extra });

    // Anyone may read; a request presenting a service token is judged on it: a bad one answers 401, never anonymous
    // (auth/viewer.js). On this route only, so the routers mounted after it on /api/v1 are not touched.
    define(router, 'get', '/changes', 'listChanges', ctx.viewers.middleware(), async (req, res, next) => {
        const one = (name) => (Array.isArray(req.query[name]) ? null : req.query[name]);
        for (const name of ['after', 'kinds', 'symbols', 'limit', 'wait', 'as_of']) {
            if (Array.isArray(req.query[name])) return problem(req, res, 400, 'query.repeated_parameter', `${name} is given once`);
        }
        const kinds = listOf(one('kinds')).map((k) => k.toLowerCase());
        const bad = kinds.filter((k) => !KINDS.includes(k));
        if (bad.length) return problem(req, res, 400, 'changes.unknown_kind', `kinds are ${KINDS.join(', ')}; not ${bad.slice(0, 3).join(', ').slice(0, 80)}`);
        const symbols = listOf(one('symbols')).map((s) => s.toUpperCase());
        if (symbols.length > 100 || symbols.some((s) => !/^[A-Z0-9.\-]{1,16}$/.test(s))) return problem(req, res, 400, 'changes.bad_symbols', 'symbols are up to 100 tickers, comma-separated');
        const num = (name, lo, hi, def) => {
            const v = one(name);
            if (v == null || v === '') return def;
            return /^\d{1,4}$/.test(v) && Number(v) >= lo && Number(v) <= hi ? Number(v) : NaN;
        };
        const limit = num('limit', 1, 500, 100);
        if (Number.isNaN(limit)) return problem(req, res, 400, 'changes.bad_limit', 'limit is a whole number from 1 to 500');
        const wait = num('wait', 0, MAX_WAIT, 0);
        if (Number.isNaN(wait)) return problem(req, res, 400, 'changes.bad_wait', `wait is a whole number of seconds from 0 to ${MAX_WAIT}`);
        let asOf;
        try { asOf = await asOfParam(req.query, ctx.store); } catch (err) { const e = asApiError(err); if (!e || e.status !== 400) return next(err); return problem(req, res, 400, e.code, e.message); }
        if (asOf && wait) return problem(req, res, 400, 'changes.as_of_wait', 'as_of asks about a moment past, wait for what is new: one or the other');
        const after = one('after');
        const ask = { after: after == null || after === '' ? null : after, kinds, symbols, limit, asOf };

        let out;
        try {
            out = await changes.page(ask);
            if (wait && !out.rows.length) {
                const place = changes.hold(req.ip);
                if (place) {
                    res.on('close', place.release);
                    const until = Date.now() + wait * 1000;
                    try {
                        for (;;) {
                            const why = await place.next(out.next, until - Date.now());
                            if (why === 'gone') return;
                            if (why !== 'changed') break;
                            out = await changes.page({ ...ask, after: out.next });
                            if (out.rows.length) break;
                        }
                    } finally { place.release(); }
                }
            }
        } catch (err) {
            res.set('Cache-Control', 'no-store');
            if (err instanceof ChangesError) return problem(req, res, err.status, err.code, err.message, err.extra);
            return next(err);
        }
        if (res.writableEnded || res.destroyed) return;
        res.set('Cache-Control', wait ? 'no-store' : 'public, max-age=5');
        res.json({ changes: out.rows, next: out.next });
    });
    return router;
}

module.exports = { createChangesApi };
