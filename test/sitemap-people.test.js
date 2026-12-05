'use strict';
/**
 * The people sitemap (12-05): insiders who filed in the last two years, members of Congress with a reported trade and
 * the funds are listed for search engines (each page is public and indexable), an insider quiet for longer is not, and
 * the sitemap index names it. Paper portfolios are kept out of crawlers' way (robots.txt).
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

const quiet = { log() {}, warn() {}, error() {} };

(async () => {
    const t = await boot({ log: quiet });
    const db = t.ctx.store.db;
    const now = t.clock.now();
    const ago = (days) => new Date(now - days * 86_400_000).toISOString().slice(0, 10);
    await db.prepare(`INSERT INTO trade_people (id, cik, raw_name, name, slug, kind, first_seen, last_filed, updated_at) VALUES
        ('ppl_0001111111', '0001111111', 'STARK ANTHONY E', 'Anthony E Stark', 'anthony-e-stark', 'person', ?, ?, ?),
        ('ppl_0002222222', '0002222222', 'OLD TIMER', 'Old Timer', 'old-timer', 'person', ?, ?, ?)`).run(now, ago(3), now, now, ago(900), now);
    await db.prepare(`INSERT INTO trade_funds (cik, name, label, manager, slug, updated_at) VALUES ('0001067983', 'BERKSHIRE HATHAWAY INC', 'Berkshire Hathaway', 'Warren Buffett', 'berkshire-hathaway', ?)`).run(now);
    const m = await db.prepare(`INSERT INTO trade_congress_members (chamber, first_name, last_name, state_dst, name, slug, updated_at) VALUES ('senate', 'Tim', 'Sheehy', 'MT', 'Tim Sheehy', 'tim-sheehy', ?) RETURNING id`).get(now);
    await db.prepare(`INSERT INTO trade_congress_members (chamber, first_name, last_name, state_dst, name, slug, updated_at) VALUES ('house', 'No', 'Trades', 'TX07', 'No Trades', 'no-trades', ?)`).run(now);
    await db.prepare(`INSERT INTO trade_congress_filings (doc_id, chamber, member_id, year, filed, url, status) VALUES ('senate:x', 'senate', ?, 2026, ?, 'https://efd.test/x', 'read')`).run(m.id, ago(2));
    await db.prepare(`INSERT INTO trade_congress_trades (doc_id, row_no, member_id, asset, kind, traded_on, amount_text) VALUES ('senate:x', 1, ?, 'Select Medical', 'P', ?, '$1,001 - $15,000')`).run(m.id, ago(20));

    await check('insiders active in two years, members with trades and the funds are in the people sitemap', async () => {
        const r = await t.get('/sitemaps/people.xml');
        assert.strictEqual(r.status, 200);
        const locs = [...r.text.matchAll(/<loc>([^<]+)<\/loc>/g)].map((x) => new URL(x[1]).pathname);
        assert.deepStrictEqual(locs, ['/p/1111111-anthony-e-stark', `/congress/${m.id}-tim-sheehy`, '/f/1067983-berkshire-hathaway']);
        assert.match(r.text, new RegExp(`<lastmod>${ago(3)}</lastmod>`));
        assert.match((await t.get('/sitemap.xml')).text, /\/sitemaps\/people\.xml<\/loc>/);
        assert.match((await t.get('/robots.txt')).text, /Disallow: \/portfolios/);
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
