'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createDb } = require('openvibe-sdk/db');
const rights = require('openvibe-sdk/data-rights');
const { createStore } = require('../server/db');
const { createReleases } = require('../server/domain/releases');
const pages = require('./fixtures/release-clock-pages.json');

test('reviewed SDK registry stores and lists recorded BLS and DOL public releases', async () => {
    // No service boot, credentials, retrieval, or rights override. The same DB adapter,
    // migration, parser, and list used by the public API, with a fresh in-memory database.
    const db = createDb({ pglite: true, service: 'trade-release-rights-fixture' });
    const store = createStore(db, { now: () => Date.parse('2026-12-28T08:15:00Z') });
    try {
        await db.exec(fs.readFileSync(path.join(__dirname, '../migrations/0028_release_clock.sql'), 'utf8'));
        const releases = createReleases({ store, rights });
        const recorded = [
            { id: 'fixture-bls', source_key: 'bls-economic-releases', revision: 1,
                canonical_url: 'https://www.bls.gov/news.release/archives/empsit_12042026.htm',
                fields: { release_clock: { series: 'jobs', text: pages.jobs_winter } },
                provenance: { retrieved_at: '2026-12-28T08:00:00Z' } },
            { id: 'fixture-dol', source_key: 'dol-weekly-claims', revision: 1,
                canonical_url: 'https://oui.doleta.gov/press/2026/122326.pdf',
                fields: { release_clock: { series: 'claims', text: pages.claims_winter } },
                provenance: { retrieved_at: '2026-12-28T08:01:00Z' } },
        ];
        for (const item of recorded) {
            assert.equal(await releases.applyItem(item), 'release_applied', item.source_key);
            for (const use of ['store', 'show', 'pass_on']) assert.equal(rights.may(item.source_key, use), true);
        }
        assert.equal(await releases.applyItem({ ...recorded[0], id: 'fixture-unknown', source_key: 'unknown-release-fixture' }), 'skipped_release_rights');
        assert.deepEqual((await db.prepare('SELECT item_id, source FROM trade_release_clock_items ORDER BY item_id').all()),
            recorded.map(item => ({ item_id: item.id, source: item.source_key })));
        // first_seen_at proves that this is the stored fixture rather than the bundled archive fallback.
        for (const use of ['show', 'pass_on']) {
            const result = await releases.list({ from: '2026-12-01', to: '2026-12-28' }, use);
            assert.deepEqual(result.withheld, []);
            const jobs = result.data.find(row => row.id === 'jobs:2026-11');
            const claims = result.data.find(row => row.id === 'claims:2026-12-19');
            assert.deepEqual([jobs.first_seen_at, jobs.scheduled_at, jobs.published_at, jobs.value, jobs.credit],
                ['2026-12-28T08:00:00Z', '2026-12-04T13:30:00Z', null, -6000, rights.credit(recorded[0].source_key)]);
            assert.deepEqual([claims.first_seen_at, claims.scheduled_at, claims.published_at, claims.value, claims.credit],
                ['2026-12-28T08:01:00Z', '2026-12-23T13:30:00Z', null, 181000, rights.credit(recorded[1].source_key)]);
        }
    } finally {
        await db.close();
    }
});
