'use strict';
/**
 * Day files (12-28; domain/archive.js): public, read only.
 *
 *   GET /api/v1/archive/index.json                       per kind and day: rows, bytes, sha256, first, last, withheld
 *   GET /api/v1/archive/<kind>/<YYYY-MM-DD>.ndjson.gz    one finished day of filing, insider, signal, congress, news,
 *                                                        release or document: gzip, one JSON row per line
 *
 * A day file never changes: its ETag is its sha256, it may be cached for a year (immutable) and read in ranges. A day
 * not written yet, or one whose rows were gone before it could be, answers 404 and says which.
 */
const fs = require('fs');
const express = require('express');
const contracts = require('openvibe-contracts');
const { define } = require('./routes');

function createArchiveApi(ctx) {
    const { archive } = ctx;
    const router = express.Router();
    const problem = (req, res, status, code, detail) => contracts.http.sendProblem(res, status, code, { detail, ctx: req.ov });
    const sent = (req, res, next) => (err) => { if (err && !res.headersSent) next(err); };

    define(router, 'get', '/archive/index.json', 'showArchiveIndex', (req, res, next) => {
        const file = archive.indexFile();
        if (!file || !fs.existsSync(file)) return problem(req, res, 404, 'archive.none', 'No day files are written here yet.');
        res.set('Cache-Control', 'public, max-age=300').type('application/json');
        res.sendFile(file, { cacheControl: false }, sent(req, res, next));
    });

    define(router, 'get', '/archive/:kind/:file', 'readArchiveDay', async (req, res, next) => {
        const m = /^(\d{4}-\d\d-\d\d)\.ndjson\.gz$/.exec(req.params.file);
        let e;
        try { e = m && await archive.entry(req.params.kind, m[1]); } catch (err) { return next(err); }
        if (!e) return problem(req, res, 404, 'archive.no_day', 'No such day file: a kind (filing, insider, signal, congress, news, release, document) and a finished UTC day listed in /api/v1/archive/index.json.');
        if (e.rows == null) return problem(req, res, 404, 'archive.day_missing', `This day was not written: ${e.missing}.`);
        res.set({ 'Cache-Control': 'public, max-age=31536000, immutable', ETag: `"${e.sha256}"`, 'Content-Type': 'application/gzip' });
        res.sendFile(archive.fileOf(req.params.kind, e.day), { cacheControl: false, lastModified: false }, sent(req, res, next));
    });
    return router;
}

module.exports = { createArchiveApi };
