'use strict';
/**
 * Dossiers (12-05): an insider and a member of Congress with fresh activity get a short AI-written profile
 * (OpenVibe.AI trade.summarize_person) from only what Trade holds about them: roles and trades from the filings or the
 * Congress report rows, signals, news. A fact without a source is dropped and listed as a gap; advice is never kept;
 * the same inputs are not asked twice; the site's daily cap holds; the page shows it labelled AI-written with each
 * fact's sources. A fake OpenVibe.AI; no request leaves the machine.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { boot, check, done } = require('./helpers/boot');
const { parseIndex } = require('../server/clients/house');

const fx = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', 'house', n), 'utf8');
const quiet = { log() {}, warn() {}, error() {} };
const filing = (acc, owner, issuer, rows) => ({
    accession: acc, form: '4', filed: rows[0].date, accepted_at: null, period: rows[0].date, issuer,
    owners: [{ cik: owner.cik, name: owner.name, director: false, officer: true, title: 'Chief Executive Officer', ten_percent: false, other: false, other_text: null }], plan_10b5_1: false,
    rows: rows.map((r, i) => ({ seq: i, derivative: false, holding: false, security: 'Common Stock', direct: 'D', nature: null, underlying: null, exercise_price: null, expires: null,
        acquired: r.code === 'P' ? 'A' : 'D', code: r.code, date: r.date, shares: r.shares, price: r.price, after: r.after })),
});

(async () => {
    const runs = [];
    let answer = (input) => ({
        summary: `${input.person.name} is ${input.person.role}. They reported trades lately.`,
        facts: [
            { text: `${input.person.name} sold shares.`, date: '2026-12-02', citations: [1] },
            { text: 'Something no source says.', date: null, citations: [] },
            { text: 'Cited twice to the roles.', date: null, citations: [0, 0, 99] },
        ],
        disclaimer: 'Informational only; not investment advice.', citations: [0, 1], gaps: [],
    });
    const ai = {
        enabled: true, WORKFLOW: 'trade.summarize_market_context', DONE: new Set(['succeeded']), FAILED: new Set(['failed']),
        async run(input, opts) { runs.push({ input, opts }); return { runId: `run_${runs.length}`, status: 'succeeded', model: 'test-model', stub: false, output: answer(input) }; },
        async start() { throw new Error('no batch here'); }, async get() { return null; }, async search() { return { ok: true, body: { results: [] } }; },
    };
    const house = {
        reportUrl: (year, id) => `https://clerk.test/${year}/${id}.pdf`,
        async index(year) { return year === 2026 ? parseIndex(fx('2026FD.xml')) : []; },
        async report(year, id) { return { 20037952: fx('ptr-stocks.txt'), 20036879: fx('ptr-ranges.txt') }[id] || ''; },
    };
    const t = await boot({ log: quiet, house, senate: null, ai });
    t.clock.advance(Date.parse('2026-12-10T12:00:00Z') - t.T0);
    await t.ctx.congress.tick({ perTick: 8 });
    const ACME = { cik: '0000099999', name: 'ACME ROCKETS INC', symbol: 'ACME' };
    await t.instrument({ symbol: 'ACME', name: 'Acme Rockets Inc.', cik: '99999' });
    await t.ctx.people.record(filing('0000000001-26-000002', { cik: '0001111111', name: 'STARK ANTHONY E' }, ACME, [{ code: 'S', date: '2026-12-02', shares: 60000, price: 50, after: 40000 }]));
    const D = t.ctx.dossiers;

    await check('who is due: people with a signal and members with a report in two weeks, the newest first', async () => {
        const due = await D.due(4);
        assert.deepStrictEqual(due.map((s) => [s.kind, s.name]), [['congress', 'Sheri Biggs'], ['congress', 'Harriet Hageman'], ['person', 'Anthony E Stark']]);
        const prepared = await D.inputsFor(due.find((s) => s.kind === 'person'));
        assert.deepStrictEqual(prepared.input.person, { name: 'Anthony E Stark', kind: 'insider', role: 'Chief Executive Officer of ACME ROCKETS INC' });
        assert.match(prepared.input.sources[1].content, /^On 2026-12-02 Anthony E Stark sold on the market 60,000 Common Stock of ACME at \$50\.00 a share \(\$3,000,000\); 40,000 held after\.$/);
        const member = await D.inputsFor(due[1]);
        assert.strictEqual(member.input.person.role, 'Member of the House for WY, at large');
        assert.ok(member.input.sources.every((s) => s.source_type === 'trade.congress_report'));
    });

    await check('a tick writes dossiers: facts keep their sources, an unsourced one is a gap; the same inputs are not asked again', async () => {
        const r = await t.ctx.worker.dossiersTick();
        assert.deepStrictEqual(r, { made: 2, skipped: 0, failed: 0 }, 'perTick 2');
        assert.ok(runs.every((x) => x.opts.workflow === 'trade.summarize_person' && x.opts.latency === 'background'));
        const biggs = (await t.ctx.congress.members()).find((m) => m.member.name === 'Sheri Biggs').member;
        const d = await D.latest('congress', biggs.id);
        assert.strictEqual(d.facts.length, 2);
        assert.deepStrictEqual(d.facts[1].sources.map((s) => s.title), ['Sheri Biggs\'s periodic transaction report filed 2026-12-03'], 'a repeated or out-of-range number is dropped');
        assert.ok(d.gaps.some((g) => /Left out \(no source cited\): Something no source says\./.test(g)));
        await t.ctx.worker.dossiersTick();
        const before = runs.length;
        assert.deepStrictEqual(await D.make({ kind: 'congress', key: String(biggs.id) }), { made: false, reason: 'unchanged' });
        assert.strictEqual(runs.length, before, 'no run for the same inputs');
    });

    await check('the guard: numbers its sources do not state, a lead date, a guessed pronoun, a repeat', async () => {
        answer = (input) => ({
            summary: `${input.person.name} is a chief executive. He sold 60,000 shares at $50.00 a share. He also sold 999,999 shares.`,
            facts: [
                { text: '2026-12-02: On 2026-12-02, he sold 60,000 shares at $50.00 a share for $3,000,000.', date: '2026-12-02', citations: [1] },
                { text: 'His sale of 60,000 shares brought $3,000,000.', date: '2026-12-02', citations: [1] },
                { text: 'He sold 200,000 shares at $30 a share.', date: '2026-08-27', citations: [1] },
                { text: 'On December 2, 2026 his stake stood at about 40,000 shares, worth some $2 million.', date: '2026-12-02', citations: [1] },
                { text: 'His holding went from 40,000 shares to 40,000 shares.', date: '2026-12-02', citations: [1] },
                { text: 'A report a day later said he sold 60,000 shares for $3,000,000.', date: '2026-12-03', citations: [1] },
                { text: 'Trade flagged it as a big sale.', date: '2026-12-02', citations: [2] },
            ],
            citations: [], gaps: [],
        });
        t.ctx.store.db.prepare("DELETE FROM trade_dossiers WHERE subject_kind = 'person'").run();
        assert.deepStrictEqual(await D.make({ kind: 'person', key: 'ppl_0001111111' }), { made: true });
        const d = await D.latest('person', 'ppl_0001111111');
        assert.strictEqual(d.summary, 'Anthony E Stark is a chief executive. Stark sold 60,000 shares at $50.00 a share.');
        assert.deepStrictEqual(d.facts.map((f) => f.text), ['Stark sold 60,000 shares at $50.00 a share for $3,000,000.']);
        assert.ok(d.gaps.some((g) => /^Left out of the summary \(a number no source states\): Stark also sold 999,999/.test(g)));
        assert.ok(d.gaps.some((g) => /^Left out \(repeats an earlier fact\): Stark's sale of 60,000/.test(g)));
        assert.ok(d.gaps.some((g) => /^Left out \(a number its sources do not state\): Stark sold 200,000 shares at \$30/.test(g)));
        assert.ok(d.gaps.some((g) => /^Left out \(a number its sources do not state\): .*\$2 million/.test(g)), 'a stake worth "$2 million" no source states');
        assert.ok(d.gaps.some((g) => /^Left out \(a change to the same number\): Stark's holding went from 40,000 shares to 40,000/.test(g)));
        assert.ok(d.gaps.some((g) => /^Left out \(repeats an earlier fact\): A report a day later/.test(g)), 'the same trade told again a day later');
        assert.ok(d.gaps.some((g) => /^Left out \(repeats an earlier fact\): Trade flagged it/.test(g)), "Trade's signal restating the filing fact");
    });

    await check('the guard reads a small or scaled amount too: "$5 a share" for $50, "$3 trillion" for $3,000,000', async () => {
        answer = (input) => ({
            summary: `${input.person.name} is a chief executive. He sold shares worth $3 trillion.`,
            facts: [
                { text: 'He sold 60,000 shares at $5 a share.', date: '2026-12-02', citations: [1] },
                { text: 'He sold 60,000 shares for $3 trillion.', date: '2026-12-02', citations: [1] },
                { text: 'He sold 60,000 shares at $50.00 a share for $3,000,000.', date: '2026-12-02', citations: [1] },
            ],
            citations: [], gaps: [],
        });
        t.ctx.store.db.prepare("DELETE FROM trade_dossiers WHERE subject_kind = 'person'").run();
        assert.deepStrictEqual(await D.make({ kind: 'person', key: 'ppl_0001111111' }), { made: true });
        const d = await D.latest('person', 'ppl_0001111111');
        assert.strictEqual(d.summary, 'Anthony E Stark is a chief executive.');
        assert.deepStrictEqual(d.facts.map((f) => f.text), ['Stark sold 60,000 shares at $50.00 a share for $3,000,000.']);
        assert.ok(d.gaps.some((g) => /^Left out \(a number its sources do not state\): Stark sold 60,000 shares at \$5 a share/.test(g)), JSON.stringify(d.gaps));
        assert.ok(d.gaps.some((g) => /^Left out \(a number its sources do not state\): Stark sold 60,000 shares for \$3 trillion/.test(g)), JSON.stringify(d.gaps));
        assert.ok(d.gaps.some((g) => /^Left out of the summary \(a number no source states\): Stark sold shares worth \$3 trillion/.test(g)), JSON.stringify(d.gaps));
    });

    await check('dollar-amount-in-year-range: "$2000 a share" for $50 is left out, the year 2026 is not an amount', async () => {
        answer = (input) => ({
            summary: `${input.person.name} is a chief executive. He sold shares worth $2026.`,
            facts: [
                { text: 'He sold 60,000 shares at $2000 a share.', date: '2026-12-02', citations: [1] },
                { text: 'In 2026 he sold 60,000 shares at $50.00 a share for $3,000,000.', date: '2026-12-02', citations: [1] },
            ],
            citations: [], gaps: [],
        });
        t.ctx.store.db.prepare("DELETE FROM trade_dossiers WHERE subject_kind = 'person'").run();
        assert.deepStrictEqual(await D.make({ kind: 'person', key: 'ppl_0001111111' }), { made: true });
        const d = await D.latest('person', 'ppl_0001111111');
        assert.strictEqual(d.summary, 'Anthony E Stark is a chief executive.');
        assert.deepStrictEqual(d.facts.map((f) => f.text), ['In 2026 Stark sold 60,000 shares at $50.00 a share for $3,000,000.']);
        assert.ok(d.gaps.some((g) => /^Left out \(a number its sources do not state\): Stark sold 60,000 shares at \$2000 a share/.test(g)), JSON.stringify(d.gaps));
        assert.ok(d.gaps.some((g) => /^Left out of the summary \(a number no source states\): Stark sold shares worth \$2026/.test(g)), JSON.stringify(d.gaps));
    });

    await check('dotted currency: "2000 U.S. dollars" for $50 is left out when kept; one kept by an older guard is not shown, and is redone', async () => {
        const STARK = { kind: 'person', key: 'ppl_0001111111' };
        const GOOD = 'Stark sold 60,000 shares at $50.00 a share for $3,000,000.';
        answer = (input) => ({
            // Spaced and lower-case too (review of 12-25: "2000 U. S. dollars." split into "2000 U." and "S. dollars.", both kept).
            summary: `${input.person.name} is a chief executive. He was paid 2000 U.S. Dollars. He was paid 2000 U. S. dollars. He was paid 2000 u.s. Dollars.`,
            facts: [
                { text: 'He sold 60,000 shares for 2000 U.S. dollars.', date: '2026-12-02', citations: [1] },
                { text: 'He sold 60,000 shares at $50.00 a share for $3,000,000.', date: '2026-12-02', citations: [1] },
            ],
            citations: [], gaps: [],
        });
        await t.ctx.store.db.prepare("DELETE FROM trade_dossiers WHERE subject_kind = 'person'").run();
        assert.deepStrictEqual(await D.make(STARK), { made: true });
        const made = await t.ctx.store.db.prepare("SELECT summary, facts FROM trade_dossiers WHERE subject_kind = 'person'").get();
        const stored = `${made.summary} ${typeof made.facts === 'string' ? made.facts : JSON.stringify(made.facts)}`;
        assert.ok(stored.includes('$3,000,000') && !/U\.S\. dollars|S\. dollars|2000 U\./i.test(stored), `never stored: ${stored}`);
        const d = await D.latest('person', STARK.key);
        assert.strictEqual(d.summary, 'Anthony E Stark is a chief executive.');
        assert.deepStrictEqual(d.facts.map((f) => f.text), [GOOD]);
        assert.ok(d.gaps.some((g) => /^Left out \(a number its sources do not state\): Stark sold 60,000 shares for 2000 U\.S\. dollars/.test(g)), JSON.stringify(d.gaps));
        assert.ok(d.gaps.some((g) => /^Left out of the summary \(a number no source states\): Stark was paid 2000 U\.S\. Dollars/.test(g)), JSON.stringify(d.gaps));
        assert.ok(d.gaps.some((g) => /^Left out of the summary \(a number no source states\): Stark was paid 2000 U\. S\. dollars\.$/.test(g)), JSON.stringify(d.gaps));
        assert.ok(d.gaps.some((g) => /^Left out of the summary \(a number no source states\): Stark was paid 2000 u\.s\. Dollars\.$/.test(g)), JSON.stringify(d.gaps));

        // A dossier the release before this one kept ("dossier-3": "$2000" and "U.S. dollars" read as years) is shown only
        // with the amounts its sources state, and the next run redoes it rather than answering "unchanged".
        const prepared = await D.inputsFor(STARK);
        const oldHash = require('crypto').createHash('sha256').update(JSON.stringify(['dossier-3', prepared.input.person, prepared.input.sources.map((x) => [x.source_id, x.content])])).digest('hex');
        const insert = (id, summary, facts, hash) => t.ctx.store.db.prepare(`INSERT INTO trade_dossiers (id, subject_kind, subject_key, summary, facts, sources, gaps, inputs_hash, run_id, model, created_at)
            VALUES (?, 'person', ?, ?, ?, ?, '[]', ?, ?, 'old-model', ?)`).run(id, STARK.key, summary, JSON.stringify(facts), JSON.stringify(prepared.refs), hash, `run_${id}`, t.clock.now());
        await t.ctx.store.db.prepare("DELETE FROM trade_dossiers WHERE subject_kind = 'person'").run();
        t.clock.advance(1000);
        await insert('tds_old_1', 'Anthony E Stark is a chief executive. Stark was paid 2000 U.S. Dollars. Stark was paid 2000 U. S. dollars. Stark was paid 2000 u.s. Dollars. Stark sold shares at $2000 a share.', [
            { text: 'Stark sold 60,000 shares for 2000 U.S. dollars.', date: '2026-12-02', sources: [1] },
            { text: 'Stark sold 60,000 shares at $2000 a share.', date: '2026-12-02', sources: [1] },
            { text: GOOD, date: '2026-12-02', sources: [1] },
        ], oldHash);
        const old = await D.latest('person', STARK.key);
        assert.strictEqual(old.summary, 'Anthony E Stark is a chief executive.');
        assert.deepStrictEqual(old.facts.map((f) => [f.text, f.sources.length]), [[GOOD, 1]]);
        const page = (await t.get('/p/1111111-anthony-e-stark')).text;
        assert.ok(!page.includes('U.S. dollars') && !page.includes('U.S. Dollars') && !page.includes('$2000') && !/S\. dollars|u\.s\. Dollars|2000 U\./.test(page) && page.includes(GOOD), 'nor on the page');
        assert.ok(!JSON.stringify((await t.get('/p/1111111-anthony-e-stark.json')).json().dossier).includes('2000 U.S.'), 'nor in the JSON');

        // Written from the inputs Trade holds now: a fact is checked against its own sources (the roles do not state $3,000,000).
        t.clock.advance(1000);
        await insert('tds_old_2', 'Anthony E Stark is a chief executive.', [{ text: 'Stark sold shares for $3,000,000.', date: null, sources: [0] }, { text: GOOD, date: null, sources: [1] }], prepared.hash);
        assert.deepStrictEqual((await D.latest('person', STARK.key)).facts.map((f) => f.text), [GOOD]);

        // Nothing left to show is no dossier at all, not an empty box.
        t.clock.advance(1000);
        await insert('tds_old_3', 'Stark was paid 2000 U.S. dollars.', [{ text: 'Stark was paid $2000.', date: null, sources: [1] }], oldHash);
        assert.strictEqual(await D.latest('person', STARK.key), null);
        assert.ok(!(await t.get('/p/1111111-anthony-e-stark')).text.includes('id="pp-brief"'), 'no "In brief" on the page');

        const before = runs.length;
        answer = (input) => ({ summary: `${input.person.name} is a chief executive.`, facts: [{ text: 'He sold 60,000 shares at $50.00 a share.', date: '2026-12-02', citations: [1] }], citations: [], gaps: [] });
        t.clock.advance(1000);
        await insert('tds_old_4', 'Anthony E Stark is a chief executive.', [], oldHash);
        assert.deepStrictEqual(await D.make(STARK), { made: true }, 'a dossier kept by the older guard is redone');
        assert.strictEqual(runs.length, before + 1);
    });

    await check('signed-amount: "-$50.00 a share" for a source\'s $50.00 is left out, kept or shown', async () => {
        const STARK = { kind: 'person', key: 'ppl_0001111111' };
        const GOOD = 'Stark sold 60,000 shares at $50.00 a share for $3,000,000.';
        // Review of 12-25: the sign was dropped, so -$50 read as 50 and was "grounded" by a source's $50.
        answer = (input) => ({
            summary: `${input.person.name} is a chief executive. He was paid -$3,000,000. He was paid minus $3,000,000.`,
            facts: [
                { text: 'He sold 60,000 shares at -$50.00 a share.', date: '2026-12-02', citations: [1] },
                { text: 'He sold 60,000 shares at $-50.00 a share.', date: '2026-12-02', citations: [1] },
                { text: 'He sold 60,000 shares at $50.00 a share for $3,000,000.', date: '2026-12-02', citations: [1] },
            ],
            citations: [], gaps: [],
        });
        await t.ctx.store.db.prepare("DELETE FROM trade_dossiers WHERE subject_kind = 'person'").run();
        assert.deepStrictEqual(await D.make(STARK), { made: true });
        const d = await D.latest('person', STARK.key);
        assert.strictEqual(d.summary, 'Anthony E Stark is a chief executive.');
        assert.deepStrictEqual(d.facts.map((f) => f.text), [GOOD]);
        assert.ok(d.gaps.some((g) => /^Left out \(a number its sources do not state\): Stark sold 60,000 shares at -\$50\.00 a share/.test(g)), JSON.stringify(d.gaps));
        assert.ok(d.gaps.some((g) => /^Left out \(a number its sources do not state\): Stark sold 60,000 shares at \$-50\.00 a share/.test(g)), JSON.stringify(d.gaps));
        assert.ok(d.gaps.some((g) => /^Left out of the summary \(a number no source states\): Stark was paid -\$3,000,000/.test(g)), JSON.stringify(d.gaps));
        assert.ok(d.gaps.some((g) => /^Left out of the summary \(a number no source states\): Stark was paid minus \$3,000,000/.test(g)), JSON.stringify(d.gaps));

        // One kept before this rule is shown without its negative amounts.
        const prepared = await D.inputsFor(STARK);
        await t.ctx.store.db.prepare("DELETE FROM trade_dossiers WHERE subject_kind = 'person'").run();
        t.clock.advance(1000);
        await t.ctx.store.db.prepare(`INSERT INTO trade_dossiers (id, subject_kind, subject_key, summary, facts, sources, gaps, inputs_hash, run_id, model, created_at)
            VALUES (?, 'person', ?, ?, ?, ?, '[]', ?, ?, 'old-model', ?)`).run('tds_sign_1', STARK.key, 'Anthony E Stark is a chief executive. Stark was paid -$3,000,000.',
            JSON.stringify([{ text: 'Stark sold 60,000 shares at -$50.00 a share.', date: '2026-12-02', sources: [1] }, { text: GOOD, date: '2026-12-02', sources: [1] }]),
            JSON.stringify(prepared.refs), prepared.hash, 'run_tds_sign_1', t.clock.now());
        const old = await D.latest('person', STARK.key);
        assert.strictEqual(old.summary, 'Anthony E Stark is a chief executive.');
        assert.deepStrictEqual(old.facts.map((f) => f.text), [GOOD]);
        assert.ok(!(await t.get('/p/1111111-anthony-e-stark')).text.includes('-$'), 'nor on the page');
    });

    await check('leading-dot and sentence-dot: "$.50 a share" for a source\'s $50.00, and "2000 US. Dollars", are left out, kept or shown', async () => {
        const STARK = { kind: 'person', key: 'ppl_0001111111' };
        const GOOD = 'Stark sold 60,000 shares at $50.00 a share for $3,000,000.';
        // Review of 12-26: "$.50" read as 50, grounded by the filing's $50.00; and the summary was split after "US.", so
        // "He was paid 2000 US." read as a year and "Dollars went to a trust." had no amount.
        answer = (input) => ({
            summary: `${input.person.name} is a chief executive. He was paid $.50 a share. He was paid 2000 US. Dollars went to a trust.`,
            facts: [
                { text: 'He sold 60,000 shares at $.50 a share.', date: '2026-12-02', citations: [1] },
                { text: 'He sold 60,000 shares at $50.00 a share for $3,000,000.', date: '2026-12-02', citations: [1] },
            ],
            citations: [], gaps: [],
        });
        await t.ctx.store.db.prepare("DELETE FROM trade_dossiers WHERE subject_kind = 'person'").run();
        assert.deepStrictEqual(await D.make(STARK), { made: true });
        const made = await t.ctx.store.db.prepare("SELECT summary, facts FROM trade_dossiers WHERE subject_kind = 'person'").get();
        const stored = `${made.summary} ${typeof made.facts === 'string' ? made.facts : JSON.stringify(made.facts)}`;
        assert.ok(!/\$\.50|2000 US\.|Dollars went/.test(stored), `never stored: ${stored}`);
        const d = await D.latest('person', STARK.key);
        assert.strictEqual(d.summary, 'Anthony E Stark is a chief executive.');
        assert.deepStrictEqual(d.facts.map((f) => f.text), [GOOD]);
        assert.ok(d.gaps.includes('Left out (a number its sources do not state): Stark sold 60,000 shares at $.50 a share.'), JSON.stringify(d.gaps));
        assert.ok(d.gaps.includes('Left out of the summary (a number no source states): Stark was paid $.50 a share.'), JSON.stringify(d.gaps));
        assert.ok(d.gaps.includes('Left out of the summary (a number no source states): Stark was paid 2000 US. Dollars went to a trust.'), JSON.stringify(d.gaps));

        // One kept before this rule is shown without them.
        const prepared = await D.inputsFor(STARK);
        await t.ctx.store.db.prepare("DELETE FROM trade_dossiers WHERE subject_kind = 'person'").run();
        t.clock.advance(1000);
        await t.ctx.store.db.prepare(`INSERT INTO trade_dossiers (id, subject_kind, subject_key, summary, facts, sources, gaps, inputs_hash, run_id, model, created_at)
            VALUES (?, 'person', ?, ?, ?, ?, '[]', ?, ?, 'old-model', ?)`).run('tds_dot_1', STARK.key, 'Anthony E Stark is a chief executive. Stark was paid $.50 a share. Stark was paid 2000 US. Dollars went to a trust.',
            JSON.stringify([{ text: 'Stark sold 60,000 shares at $.50 a share.', date: '2026-12-02', sources: [1] }, { text: GOOD, date: '2026-12-02', sources: [1] }]),
            JSON.stringify(prepared.refs), prepared.hash, 'run_tds_dot_1', t.clock.now());
        const old = await D.latest('person', STARK.key);
        assert.strictEqual(old.summary, 'Anthony E Stark is a chief executive.');
        assert.deepStrictEqual(old.facts.map((f) => f.text), [GOOD]);
        const page = (await t.get('/p/1111111-anthony-e-stark')).text;
        assert.ok(!/\$\.50|2000 US\.|Dollars went/.test(page) && page.includes(GOOD), 'nor on the page');
    });

    await check('advice is refused; the daily cap holds', async () => {
        answer = () => ({ summary: 'You should buy ACME now.', facts: [], citations: [], gaps: [] });
        t.ctx.store.db.prepare("DELETE FROM trade_dossiers WHERE subject_kind = 'person'").run();
        assert.deepStrictEqual(await D.make({ kind: 'person', key: 'ppl_0001111111' }), { made: false, reason: 'advice' });
        assert.deepStrictEqual(await D.tick({ perTick: 5, perDay: 2 }), { made: 0, skipped: 0, failed: 0 }, 'two today already');
    });

    await check('the pages show it, labelled AI-written, each fact with its sources; the JSON carries it', async () => {
        const biggs = (await t.ctx.congress.members()).find((m) => m.member.name === 'Sheri Biggs').member;
        const page = await t.get(`/congress/${biggs.id}-sheri-biggs`);
        assert.match(page.text, /<h2 id="pp-brief">In brief <small class="pp-ai">AI-written, not reviewed<\/small><\/h2>/);
        assert.match(page.text, /Sheri Biggs is Member of the House for SC-03\./);
        assert.match(page.text, /<a href="https:\/\/clerk\.test\/2026\/20036879\.pdf" rel="noopener nofollow" title="Sheri Biggs(&#39;|')s periodic transaction report filed 2026-12-03">\[1\]<\/a>/);
        assert.strictEqual((await t.get(`/congress/${biggs.id}-sheri-biggs.json`)).json().dossier.ai_written, true);
        answer = (input) => ({ summary: `${input.person.name} is a chief executive.`, facts: [{ text: 'Sold 60,000 shares.', date: '2026-12-02', citations: [1] }], citations: [], gaps: [] });
        await D.make({ kind: 'person', key: 'ppl_0001111111' });
        const p = await t.get('/p/1111111-anthony-e-stark');
        assert.match(p.text, /Anthony E Stark is a chief executive\./);
        assert.match(p.text, /href="https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/1111111\/000000000126000002\/"/);
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
