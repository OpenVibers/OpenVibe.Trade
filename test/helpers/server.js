'use strict';
/**
 * The real entry point (server/index.js) as its own process, for the tests that need the server as it runs
 * (perf-budget, service-kit's SIGTERM drain):
 *
 *   const s = await startServer({ dir });   // dir: a temp folder of the test's own; s.base, s.child, s.log()
 *
 * It waits for the server itself instead of a fixed time: ready is the server's own "[Trade] … on http://" line or
 * a 200 from /api/health, whichever comes first. A process that exits before that fails at once, with its exit
 * code and its last output. The upper limit is 40 s times OV_TEST_TIMEOUT_SCALE (1 to 10, the same stretch
 * openvibe-shared/test-runner gives the file), so a busy machine gets the time it needs and a stuck server still
 * ends in a message.
 *
 * The database is an embedded PGlite folder of the test's own (TRADE_PGLITE_DIR), copied from a migrated template
 * (os.tmpdir()/openvibe-trade-pglite-template/<key>) when it can be: the template is migrated once per set of
 * migrations, SDK and PGlite versions (the key), so a started server only checks the migrations instead of
 * running all of them. OV_TEST_SNAPSHOT=off (openvibe-sdk/testing's switch) or a failed copy: the server migrates
 * the empty folder itself, as before.
 */
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const MIGRATIONS = path.join(ROOT, 'migrations');
const READY_LINE = /\[Trade\] \S+ on http:\/\//;
const BASE_LIMIT_MS = 40000;
const KEEP_MS = 7 * 86400e3;   // templates unused this long are removed when another is built
const quiet = { log() {}, info() {}, debug() {}, warn() {}, error: (...a) => console.error(...a) };

/** OV_TEST_TIMEOUT_SCALE (1 to 10; anything else is 1) times baseMs. */
function startLimitMs(baseMs = BASE_LIMIT_MS, env = process.env) {
    const scale = Math.min(10, Math.max(1, Number(env.OV_TEST_TIMEOUT_SCALE) || 1));
    return Math.round(baseMs * scale);
}

const freePort = () => new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

/**
 * Resolves when `child` prints a line matching readyLine (stdout or stderr) or `url` answers 2xx; rejects at once when
 * the child exits first, and after limitMs otherwise. Both rejections carry the last output (tail()).
 */
function waitForReady(child, { url, readyLine = READY_LINE, limitMs = startLimitMs(), pollMs = 200, tail = () => '' } = {}) {
    return new Promise((resolve, reject) => {
        const t0 = Date.now();
        let ended = false;
        let seen = '';
        let poll = null;
        const finish = (err, how) => {
            if (ended) return;
            ended = true;
            clearTimeout(limit);
            clearTimeout(poll);
            for (const s of [child.stdout, child.stderr]) if (s) s.off('data', onData);
            child.off('exit', onExit);
            if (err) reject(err); else resolve({ how, ms: Date.now() - t0 });
        };
        const onData = (d) => {
            seen = (seen + d).slice(-4000);
            if (readyLine && readyLine.test(seen)) finish(null, 'line');
        };
        const onExit = (code, signal) => finish(new Error(`the server did not start: it exited (${signal || `code ${code}`}) after ${Date.now() - t0} ms; its last output:\n${tail() || seen}`));
        const limit = setTimeout(() => finish(new Error(`the server did not start within ${limitMs} ms (OV_TEST_TIMEOUT_SCALE=${process.env.OV_TEST_TIMEOUT_SCALE || 'unset'}); its last output:\n${tail() || seen}`)), limitMs);
        for (const s of [child.stdout, child.stderr]) if (s) s.on('data', onData);
        child.on('exit', onExit);
        if (child.exitCode !== null || child.signalCode !== null) return onExit(child.exitCode, child.signalCode);
        const check = async () => {
            if (ended || !url) return;
            const ok = await fetch(url, { signal: AbortSignal.timeout(Math.max(1000, pollMs * 5)) }).then((r) => r.ok).catch(() => false);
            if (ok) finish(null, 'health');
            else if (!ended) poll = setTimeout(check, pollMs);
        };
        check();
    });
}

function templateKey() {
    const h = crypto.createHash('sha256');
    h.update(`trade-pglite-template:1\0sdk ${require('openvibe-sdk/package.json').version}\0`);
    try { h.update(`pglite ${require('@electric-sql/pglite/package.json').version}\0`); } catch { h.update('pglite ?\0'); }
    for (const f of fs.readdirSync(MIGRATIONS).sort()) h.update(`${f}\0`).update(fs.readFileSync(path.join(MIGRATIONS, f))).update('\0');
    return h.digest('hex').slice(0, 20);
}

const templateRoot = () => path.join(os.tmpdir(), 'openvibe-trade-pglite-template');

/** The migrated template folder, built here when missing (a concurrent build: the first rename wins). */
async function ensureTemplate() {
    const root = templateRoot();
    const template = path.join(root, templateKey());
    const ready = () => fs.existsSync(path.join(template, 'PG_VERSION'));
    if (ready()) return { template, built: false };
    fs.mkdirSync(root, { recursive: true });
    const tmp = fs.mkdtempSync(path.join(root, `.build-${process.pid}-`));
    const { createDb } = require('openvibe-sdk/db');
    let db = null;
    try {
        db = createDb({ pglite: tmp, service: 'trade-template', log: quiet });
        await db.migrate({ dir: MIGRATIONS, log: quiet });
        await db.close();
        db = null;
        if (!ready()) {
            try { fs.renameSync(tmp, template); } catch (e) { if (!ready()) throw e; }
        }
    } finally {
        if (db) await db.close().catch(() => {});
        fs.rmSync(tmp, { recursive: true, force: true });
    }
    for (const name of fs.readdirSync(root)) {   // old templates (earlier migrations) and abandoned builds
        const p = path.join(root, name);
        if (p === template) continue;
        try { if (Date.now() - fs.statSync(p).mtimeMs > KEEP_MS) fs.rmSync(p, { recursive: true, force: true }); } catch {}
    }
    return { template, built: true };
}

/** Fills dest (absent or empty) with a copy of the migrated template: 'copied', 'built' (and copied) or 'off'. */
async function seedPglite(dest) {
    if (/^(0|false|off|no)$/i.test(String(process.env.OV_TEST_SNAPSHOT || '').trim())) return 'off';
    try {
        const { template, built } = await ensureTemplate();
        fs.cpSync(template, dest, { recursive: true });
        const now = new Date();
        try { fs.utimesSync(template, now, now); } catch {}
        return built ? 'built' : 'copied';
    } catch (e) {
        console.warn(`[test] migrated PGlite template not used (${e.message}); the server migrates its own folder`);
        fs.rmSync(dest, { recursive: true, force: true });
        return 'off';
    }
}

/**
 * Starts server/index.js on a free port with its own PGlite folder in dir (TRADE_PGLITE_DIR=dir/pglite), the worker
 * off, no DATABASE_URL and no Valkey; opts.env adds to that. Resolves once it is ready (waitForReady), else rejects
 * after stopping it. s.log() is its last output (stdout and stderr); s.stop() kills it and waits for the exit.
 */
async function startServer({ dir, env = {}, limitMs = startLimitMs() } = {}) {
    if (!dir) throw new Error('startServer: dir (a temp folder of the test\'s own) is required');
    const pgliteDir = path.join(dir, 'pglite');
    const t0 = Date.now();
    const seeded = await seedPglite(pgliteDir);
    const seedMs = Date.now() - t0;
    const port = await freePort();
    const child = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
        cwd: ROOT,
        env: {
            ...process.env, PORT: String(port), HOST: '127.0.0.1', NODE_ENV: 'test',
            DATABASE_URL: '', DATABASE_DIRECT_URL: '', VALKEY_URL: '', TRADE_PGLITE_DIR: pgliteDir,
            TRADE_WORKER: 'off', ...env,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const keep = (d) => { out = (out + d).slice(-16000); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const base = `http://127.0.0.1:${port}`;
    const stop = async (signal = 'SIGKILL') => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const exited = new Promise((r) => child.once('exit', r));
        child.kill(signal);
        await exited;
    };
    try {
        const ready = await waitForReady(child, { url: `${base}/api/health`, limitMs, tail: () => out });
        return { base, port, child, pgliteDir, seeded, seedMs, startMs: ready.ms, log: () => out, stop };
    } catch (err) {
        await stop();
        throw err;
    }
}

module.exports = { startServer, waitForReady, startLimitMs, seedPglite, freePort, READY_LINE };
