'use strict';
/**
 * test/helpers/server.js: the tests that start the real server wait for the server itself, not a fixed time
 * (perf-budget and service-kit failed with "the server did not start" on busy machines, 2026-12-28). Ready is the
 * server's own line or its health address; a process that exits first fails at once with its output; the upper limit
 * follows OV_TEST_TIMEOUT_SCALE; and the server's PGlite folder is a copy of a migrated template.
 */
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { check, done } = require('./helpers/boot');
const { startServer, waitForReady, startLimitMs, seedPglite, freePort } = require('./helpers/server');

const node = (code, env = {}) => spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } });
const stopped = (child) => new Promise((r) => { if (child.exitCode !== null || child.signalCode !== null) r(); else { child.once('exit', r); child.kill('SIGKILL'); } });

(async () => {
    await check('the upper limit follows OV_TEST_TIMEOUT_SCALE (1 to 10)', async () => {
        assert.strictEqual(startLimitMs(40000, {}), 40000);
        assert.strictEqual(startLimitMs(40000, { OV_TEST_TIMEOUT_SCALE: '3' }), 120000);
        assert.strictEqual(startLimitMs(40000, { OV_TEST_TIMEOUT_SCALE: '2.5' }), 100000);
        assert.strictEqual(startLimitMs(40000, { OV_TEST_TIMEOUT_SCALE: '50' }), 400000, 'at most 10 times');
        assert.strictEqual(startLimitMs(40000, { OV_TEST_TIMEOUT_SCALE: '0.2' }), 40000, 'never shorter');
        assert.strictEqual(startLimitMs(40000, { OV_TEST_TIMEOUT_SCALE: 'slow' }), 40000);
    });

    await check('ready when the process prints the server\'s own line, after any fixed time would have guessed', async () => {
        const child = node(`console.warn('[Trade] migrating'); setTimeout(() => console.log('[Trade] test on http://127.0.0.1:1 (db pglite)'), 600); setTimeout(() => {}, 60000);`);
        try {
            const r = await waitForReady(child, { limitMs: 20000 });
            assert.strictEqual(r.how, 'line');
            assert.ok(r.ms >= 500, `ready after ${r.ms} ms, before the line`);
        } finally { await stopped(child); }
    });

    await check('ready when the health address answers, without a line', async () => {
        const port = await freePort();
        const child = node(`setTimeout(() => require('http').createServer((q, s) => s.end('ok')).listen(${port}, '127.0.0.1'), 300);`);
        try {
            const r = await waitForReady(child, { url: `http://127.0.0.1:${port}/api/health`, limitMs: 20000, pollMs: 50 });
            assert.strictEqual(r.how, 'health');
        } finally { await stopped(child); }
    });

    await check('a process that exits first fails at once, with its exit code and last output', async () => {
        const child = node(`console.error('Error: embedded PGlite database: boom'); process.exit(3);`);
        const t0 = Date.now();
        await assert.rejects(waitForReady(child, { url: 'http://127.0.0.1:9/api/health', limitMs: 60000 }), (err) => {
            assert.match(err.message, /did not start: it exited \(code 3\)/);
            assert.match(err.message, /embedded PGlite database: boom/);
            return true;
        });
        assert.ok(Date.now() - t0 < 10000, `took ${Date.now() - t0} ms, not at once`);
    });

    await check('a server that never gets ready fails at the limit, with its last output', async () => {
        const child = node(`console.log('still migrating'); setTimeout(() => {}, 60000);`);
        try {
            await assert.rejects(waitForReady(child, { limitMs: 500 }), /did not start within 500 ms[^]*still migrating/);
        } finally { await stopped(child); }
    });

    await check('the PGlite folder is a copy of the migrated template, and the server starts on it', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ov-trade-start-'));
        let s = null;
        try {
            assert.ok(['built', 'copied'].includes(await seedPglite(path.join(dir, 'warm'))), 'the template was not used');
            assert.ok(fs.existsSync(path.join(dir, 'warm', 'PG_VERSION')));
            s = await startServer({ dir });
            assert.strictEqual(s.seeded, 'copied');
            assert.ok(s.log().includes(s.pgliteDir), `the server did not open its own folder:\n${s.log()}`);
            const r = await fetch(`${s.base}/api/v1/instruments`);   // read from the copied, migrated tables
            assert.strictEqual(r.status, 200, await r.text());
            console.log(`    seeded in ${s.seedMs} ms, ready in ${s.startMs} ms`);
        } finally {
            if (s) await s.stop();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    done();
})().catch((err) => { console.error(err); process.exit(1); });
