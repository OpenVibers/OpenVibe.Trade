'use strict';
/**
 * News goes out only as far as its site's terms allow (domain/news-rights.js, openvibe-sdk/data-rights), and showing on
 * our pages is a different question from passing on through the API and MCP. One site of each kind:
 *   sec.gov              SEC EDGAR's entry: everything, both ways (full)
 *   summary.example.com  an entry with news: 'summary' (summary)
 *   unknown.example.com  no entry: title and link only, text null with a reason; listed once for the staff (link)
 *   closed.example.com   an entry that lets us show it and not pass it on (none for programs, full on pages)
 *   hidden.example.com   an entry that allows neither (none both ways)
 * for /api/v1/news, the MCP tools news, person and company_insiders, a member's JSON, the pages and /editor.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const real = require('openvibe-sdk/data-rights');
const { boot, check, done } = require('./helpers/boot');
const { parseIndex } = require('../server/clients/house');
const newsRights = require('../server/domain/news-rights');

const quiet = { log() {}, warn() {}, error() {} };
const fx = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', 'house', n), 'utf8');
const wire = (name, host, uses, more = {}) => ({ name, hosts: [host], terms: `https://${host}/terms`, checked: '2026-12-28', uses: { store: true, sell: false, ...uses }, says: `${name} terms`, ...more });
const OURS = {
    'summary-wire': wire('Summary Wire', 'summary.example.com', { show: true, pass_on: true }, { news: 'summary' }),
    'closed-wire': wire('Closed Wire', 'closed.example.com', { show: true, pass_on: false }),
    'hidden-wire': wire('Hidden Wire', 'hidden.example.com', { show: false, pass_on: false }),
};
const rights = {
    ...real, SOURCES: { ...real.SOURCES, ...OURS },
    may: (id, use) => (OURS[id] ? OURS[id].uses[use] === true : real.may(id, use)),
    why: (id, use) => (OURS[id] ? (OURS[id].uses[use] === true ? '' : `${OURS[id].name}: not allowed to ${use.replace('_', ' ')}`) : real.why(id, use)),
};
const HOSTS = ['sec.gov', 'summary.example.com', 'unknown.example.com', 'closed.example.com', 'hidden.example.com'];
const filing = (acc, owner, issuer, rows) => ({
    accession: acc, form: '4', filed: rows[0].date, accepted_at: null, period: rows[0].date, issuer,
    owners: [{ cik: owner.cik, name: owner.name, director: false, officer: true, title: 'CEO', ten_percent: false, other: false, other_text: null }], plan_10b5_1: false,
    rows: rows.map((r, i) => ({ seq: i, derivative: false, holding: false, security: 'Common Stock', direct: 'D', nature: null, underlying: null, exercise_price: null, expires: null, acquired: 'D', ...r })),
});
/** host → [level, text] of each row given out. */
const byHost = (rows) => Object.fromEntries(rows.map((r) => [r.source, [r.rights.level, r.text]]));
const PASSED = (who) => ({
    'sec.gov': ['full', `sec.gov says more about ${who}`],
    'summary.example.com': ['summary', `summary.example.com says more about ${who}`],
    'unknown.example.com': ['link', null],
});

(async () => {
    const house = {
        reportUrl: (year, id) => `https://clerk.test/${year}/${id}.pdf`,
        async index(year) { return year === 2026 ? parseIndex(fx('2026FD.xml')) : []; },
        async report(year, id) { return { 20037952: fx('ptr-stocks.txt'), 20036879: fx('ptr-ranges.txt') }[id] || ''; },
    };
    const t = await boot({ log: quiet, rights, house, senate: null });
    t.clock.advance(Date.parse('2026-12-10T12:00:00Z') - t.T0);
    await t.ctx.congress.tick({ perTick: 8 });
    const member = (await t.ctx.congress.members({ days: 90 })).find((m) => m.member.name === 'Harriet Hageman').member;
    const ago = (d) => new Date(t.clock.now() - d * 86400000).toISOString().slice(0, 10);
    await t.instrument({ symbol: 'ACME', name: 'Acme Rockets Inc.', cik: '99999' });
    await t.ctx.people.record(filing('0000000001-26-000002', { cik: '0001111111', name: 'STARK ANTHONY E' }, { cik: '0000099999', name: 'ACME ROCKETS INC', symbol: 'ACME' }, [{ code: 'S', date: ago(3), shares: 60000, price: 50, after: 40000 }]));
    const subjects = [['person', 'ppl_0001111111', 'Stark'], ['issuer', '0000099999', 'Acme'], ['congress', String(member.id), 'Hageman']];
    let n = 0;
    for (const [kind, key, who] of subjects) {
        for (const host of HOSTS) {
            n++;
            await t.ctx.store.db.prepare(`INSERT INTO trade_news (id, subject_kind, subject_key, url, title, source_host, snippet, published, query, found_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(`tnw_${n}`, kind, key, `https://${host}/${who.toLowerCase()}`, `${host} story about ${who}`, host,
                `${host} says more about ${who}`, '2026-12-09', 'a query not judged', t.clock.now() - 1000 + n);
        }
    }

    await check('one function decides per site: full, summary, title and link, not at all; showing is not passing on', async () => {
        const level = (host, use) => newsRights.level(rights, host, use);
        assert.deepStrictEqual(HOSTS.map((h) => level(h, 'pass_on')), ['full', 'summary', 'link', 'none', 'none']);
        assert.deepStrictEqual(HOSTS.map((h) => level(h, 'show')), ['full', 'summary', 'link', 'full', 'none']);
        assert.strictEqual(newsRights.siteRightsId(rights, 'sec.gov'), 'sec-edgar');
        assert.throws(() => newsRights.gate([], rights, 'sell'), /not show or pass_on/);
    });

    await check('/api/v1/news: what may be passed on, each row naming its source and terms; text null with a reason; the rest counted', async () => {
        const j = (await t.get('/api/v1/news?limit=200')).json();
        assert.deepStrictEqual(byHost(j.data.filter((r) => r.subject.kind === 'person')), PASSED('Stark'));
        const sec = j.data.find((r) => r.source === 'sec.gov');
        assert.deepStrictEqual([sec.rights.source, sec.rights.name, sec.rights.terms], ['sec-edgar', 'SEC EDGAR', real.SOURCES['sec-edgar'].terms]);
        const unknown = j.data.find((r) => r.source === 'unknown.example.com');
        assert.deepStrictEqual([unknown.title, unknown.url, unknown.text, unknown.snippet, unknown.rights.name], ['unknown.example.com story about Hageman', 'https://unknown.example.com/hageman', null, null, null]);
        assert.match(unknown.text_reason, /nobody has read its terms yet.*title and link only/);
        assert.ok(!j.data.some((r) => /closed|hidden/.test(r.source)), 'never given out');
        assert.deepStrictEqual([j.left_out.rows, j.left_out.text], [6, 3]);
        assert.deepStrictEqual(j.left_out.sources.map((s) => [s.source, s.name, s.terms, s.rows]).sort(),
            [['closed-wire', 'Closed Wire', 'https://closed.example.com/terms', 3], ['hidden-wire', 'Hidden Wire', 'https://hidden.example.com/terms', 3]]);
        const newest = (await t.get('/api/v1/news?limit=1')).json();
        assert.deepStrictEqual([newest.data, newest.left_out.rows, newest.empty_reason, newest.empty_note], [[], 1, 'withheld', 'Hidden Wire: not allowed to pass on']);
    });

    const rpc = async (name, args) => {
        const r = await fetch(`${t.base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
        return JSON.parse((await r.json()).result.content[0].text);
    };
    await check('MCP news, person and company_insiders give out the same, and count what they left out', async () => {
        const all = await rpc('news', { limit: 200 });
        assert.deepStrictEqual(byHost(all.data.filter((r) => r.subject.kind === 'issuer')), PASSED('Acme'));
        assert.deepStrictEqual([all.left_out.rows, all.left_out.text], [6, 3]);
        assert.strictEqual((await rpc('news', { limit: 1 })).empty_reason, 'withheld');
        const p = await rpc('person', { cik: '1111111' });
        assert.deepStrictEqual(byHost(p.news), PASSED('Stark'));
        assert.deepStrictEqual([p.news_left_out.rows, p.news_left_out.text], [2, 1]);
        const c = await rpc('company_insiders', { symbol: 'ACME' });
        assert.deepStrictEqual(byHost(c.news), PASSED('Acme'));
        assert.strictEqual(c.news_left_out.rows, 2);
    });

    await check('a member\'s JSON gives out the same', async () => {
        const j = (await t.get(`/congress/${member.id}-harriet-hageman.json`)).json();
        assert.deepStrictEqual(byHost(j.news), PASSED('Hageman'));
        assert.deepStrictEqual([j.news_left_out.rows, j.news_left_out.text], [2, 1]);
    });

    await check('the pages show what may be shown: a site we may show and not pass on is there; title and link only for an unread one; the rest said in words', async () => {
        for (const [url, who] of [['/p/1111111-anthony-e-stark', 'Stark'], ['/i/ACME', 'Acme'], [`/congress/${member.id}-harriet-hageman`, 'Hageman'], ['/news', 'Stark']]) {
            const page = (await t.get(url)).text;
            for (const host of ['sec.gov', 'summary.example.com', 'closed.example.com']) assert.ok(page.includes(`<p>${host} says more about ${who}</p>`), `${url}: ${host} with its text`);
            assert.ok(page.includes(`>unknown.example.com story about ${who}</a>`) && !page.includes(`unknown.example.com says more about ${who}`), `${url}: unknown site, title and link only`);
            assert.ok(!page.includes('hidden.example.com'), `${url}: a site that allows nothing is not shown`);
            assert.match(page, url === '/news' ? /3 more not shown: their sites do not allow it\./ : /1 more not shown: its site does not allow it\./, url);
        }
    });

    await check('the staff see each site without a decision once', async () => {
        const page = (await t.get('/editor', { as: t.editor })).text;
        const section = page.slice(page.indexOf('News sites without a decision'));
        assert.strictEqual(section.split('unknown.example.com').length - 1, 1, 'listed once');
        assert.match(section, /unknown\.example\.com: 3 stories/);
        assert.ok(!/sec\.gov|summary\.example|closed\.example|hidden\.example/.test(section), 'sites with a decision are not listed');
        assert.deepStrictEqual((await t.ctx.news.undecided()).map((s) => [s.host, s.rows]), [['unknown.example.com', 3]]);
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
