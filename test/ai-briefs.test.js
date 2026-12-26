'use strict';
/**
 * AI market context (domain/facts.js, domain/briefs.js, the briefs tick, POST /i/:symbol/brief):
 *   - SEC's company facts become observations: only framed facts (one per period), the newest revenue concept,
 *     the last quarters and years, the period and the filing kept; a re-read records nothing new;
 *   - a filed figure is not a price: the stale-price gate ignores it;
 *   - a new report makes the tick read the numbers again, then write a brief that cites Trade's own rows;
 *   - the same inputs make no second brief; an uncited point is dropped; advice is refused; a stub run is refused;
 *   - the page labels the brief and links each point to its row; the home lists the latest briefs;
 *   - a reader's ask must come from Trade's own page, and the hourly budget holds.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { extract } = require('../server/domain/facts');
const { createAi } = require('../server/clients/ai');

const q = (start, end, val, accn, frame, form = '10-Q') => ({ start, end, val, accn, fy: 2026, fp: 'Q3', form, filed: '2026-07-31', ...(frame ? { frame } : {}) });
const i = (end, val, accn, frame) => ({ end, val, accn, fy: 2026, fp: 'Q3', form: '10-Q', filed: '2026-07-31', ...(frame ? { frame } : {}) });
const FACTS = {
    cik: 320193, entityName: 'Apple Inc.',
    facts: {
        dei: { EntityCommonStockSharesOutstanding: { units: { shares: [i('2026-07-17', 14594180000, '0000320193-26-000020', 'CY2026Q2I')] } } },
        'us-gaap': {
            // An old revenue tag that stopped in 2018, and the one in use now: the newer one wins.
            Revenues: { units: { USD: [q('2018-07-01', '2018-09-29', 62900000000, '0000320193-18-000145', 'CY2018Q3')] } },
            RevenueFromContractWithCustomerExcludingAssessedTax: { units: { USD: [
                q('2025-03-30', '2025-06-28', 94036000000, '0000320193-25-000073', 'CY2025Q2'),
                q('2025-03-30', '2025-06-28', 94036000000, '0000320193-26-000020'),   // the comparative repeated: no frame, not read
                q('2025-12-28', '2026-03-28', 95359000000, '0000320193-26-000013', 'CY2026Q1'),
                q('2026-03-29', '2026-06-27', 109417000000, '0000320193-26-000020', 'CY2026Q2'),
                q('2024-09-29', '2025-09-27', 416161000000, '0000320193-25-000079', 'CY2025', '10-K'),
            ] } },
            EarningsPerShareDiluted: { units: { 'USD/shares': [q('2026-03-29', '2026-06-27', 2.02, '0000320193-26-000020', 'CY2026Q2')] } },
            Assets: { units: { USD: [i('2026-06-27', 383266000000, '0000320193-26-000020', 'CY2026Q2I')] } },
        },
    },
};

// A company whose diluted EPS is fifty cents (the leading-dot check): the same facts, EPS 0.5.
const DOT_CIK = 1001006;
const DOT_FACTS = JSON.parse(JSON.stringify(FACTS));
DOT_FACTS.cik = DOT_CIK;
DOT_FACTS.facts['us-gaap'].EarningsPerShareDiluted.units['USD/shares'][0].val = 0.5;
// A company with a loss (the explicit-positive-sign check): the same facts, diluted EPS -2.02.
const LOSS_CIK = 1001008;
const LOSS_FACTS = JSON.parse(JSON.stringify(FACTS));
LOSS_FACTS.cik = LOSS_CIK;
LOSS_FACTS.facts['us-gaap'].EarningsPerShareDiluted.units['USD/shares'][0].val = -2.02;

const quiet = { log() {}, warn() {}, error() {} };

(async () => {
    const secCalls = [];
    const sec = { enabled: true, async companyFacts(cik) { secCalls.push(cik); return { doc: Number(cik) === DOT_CIK ? DOT_FACTS : Number(cik) === LOSS_CIK ? LOSS_FACTS : FACTS, retrievedAt: t.clock.now() }; } };
    const aiCalls = [];
    const aiRuns = new Map();
    let aiSeq = 0;
    let aiOutput = null;
    let aiStub = false;
    let aiStartError = null;
    let backgroundCalls = 0;
    const ai = {
        enabled: true, WORKFLOW: 'trade.summarize_market_context',
        DONE: new Set(['succeeded', 'cached']), FAILED: new Set(['failed', 'cancelled', 'expired']),
        // A report brief asks for the batch class and gets a pending run id; the answer comes later through get().
        async start(input, opts = {}) {
            aiCalls.push(input);
            if (aiStartError) { const err = aiStartError; aiStartError = null; throw err; }
            const id = `run_batch_${++aiSeq}`;
            aiRuns.set(id, { runId: id, status: 'queued', model: 'test-model', stub: false, output: null, error: null, input, opts });
            return { ...aiRuns.get(id), done: false };
        },
        async get(id) { const r = aiRuns.get(id); return r ? { ...r } : null; },
        async run(input, opts = {}) { aiCalls.push(input); backgroundCalls++; return { runId: `run_bg_${++aiSeq}`, model: 'test-model', stub: aiStub, output: aiOutput(input), options: opts }; },
    };
    const answerBatch = (id) => { const r = aiRuns.get(id); r.status = 'succeeded'; r.stub = aiStub; r.output = aiOutput(r.input); return r; };
    const failBatch = (id, status = 'failed') => { const r = aiRuns.get(id); r.status = status; r.error = { code: 'batch.failed', detail: 'test' }; return r; };
    const t = await boot({ sec, ai, log: quiet, env: { TRADE_BRIEFS_PER_HOUR: '3' } });
    const db = t.ctx.store.db;
    // These checks isolate one instrument at a time: close any batch left by an earlier check, and take every
    // other company out of the briefs queue (its facts row stays, but s.ok = 0 is not due).
    const resetBriefs = async () => {
        await db.prepare('DELETE FROM trade_ai_brief_jobs').run();
        await db.prepare('UPDATE trade_facts_state SET ok = 0').run();
        t.clock.advance(3600_000 + 1);
    };
    const apple = await t.instrument({ symbol: 'AAPL', name: 'Apple Inc.', cik: '320193', exchange: 'Nasdaq' });
    const rev = (input) => input.sources.findIndex((s) => /Revenue \(quarter\)/.test(s.title));
    aiOutput = (input) => ({
        summary: 'Apple reported revenue of 109.4 billion US dollars for the three months to 27 June 2026, up from 94.0 billion a year earlier.',
        observations: [
            { text: 'Quarterly revenue rose from 94,036 million USD to 109,417 million USD year over year.', observed_at: '2026-06-27', citations: [rev(input)] },
            { text: 'A sentence with nothing behind it.', citations: [] },
        ],
        disclaimer: 'Informational only; not investment advice.', citations: [rev(input)], gaps: [],
    });

    await check('SEC facts: framed facts only, the newest concept, periods and filings kept; a re-read adds nothing', async () => {
        const rows = extract(FACTS);
        const revq = rows.filter((r) => r.metric === 'revenue.q');
        assert.deepStrictEqual(revq.map((r) => [r.value, r.period, r.concept]), [
            ['109417000000', '3 months to 2026-06-27', 'us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax'],
            ['95359000000', '3 months to 2026-03-28', 'us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax'],
            ['94036000000', '3 months to 2025-06-28', 'us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax'],
        ]);
        assert.deepStrictEqual(rows.filter((r) => r.metric === 'revenue.fy').map((r) => r.period), ['12 months to 2025-09-27']);
        assert.deepStrictEqual(rows.find((r) => r.metric === 'shares_outstanding'), { ...rows.find((r) => r.metric === 'shares_outstanding'), unit: 'shares', currency: null, period: 'at 2026-07-17' });
        assert.strictEqual(rows.find((r) => r.metric === 'eps_diluted.q').unit, 'USD/shares');

        const r = await t.ctx.facts.record(apple);
        assert.strictEqual(r.recorded, rows.length, JSON.stringify(r));
        const again = await t.ctx.facts.record(apple);
        assert.strictEqual(again.recorded, 0);
        assert.strictEqual(again.unchanged, rows.length);
        const o = await db.prepare("SELECT * FROM trade_market_observations WHERE instrument_id = ? AND metric = 'revenue.q' ORDER BY observed_at DESC LIMIT 1").get(apple.id);
        assert.strictEqual(o.source_key, 'sec-companyfacts');
        assert.strictEqual(o.source_url, 'https://www.sec.gov/Archives/edgar/data/320193/000032019326000020/');
        assert.strictEqual(o.source_ref, '0000320193:0000320193-26-000020:us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax:CY2026Q2');
        const decision = await t.ctx.indexing.decide(apple);
        assert.ok(!decision.reasons || !decision.reasons.includes('stale_price'), `a filed figure is not a stale price: ${JSON.stringify(decision.reasons)}`);
    });

    await check('a new report: the tick reads the numbers again and writes a brief citing Trade\'s own rows', async () => {
        t.clock.advance(60_000);
        await t.ctx.documents.upsert({
            source_key: 'sec-xbrl-filings', source_item_id: 'itm_01J8Z3V9Q6N1X2Y3Z4A5B6C7D8', source_revision: 1, title: 'Apple Inc. (0000320193) (Filer)',
            url: 'https://www.sec.gov/Archives/edgar/data/320193/000032019326000090/0000320193-26-000090-index.htm', published_at: t.clock.now() - 1000,
            source_updated_at: null, retrieved_at: t.clock.now(), first_seen_at: t.clock.now(), license_note: null, terms_note: null,
            kind: 'filing', form_type: '10-Q', filer_name: 'Apple Inc.', cik: '0000320193', accession: '0000320193-26-000090',
        }, apple);
        const calls = secCalls.length;
        const started = await t.ctx.worker.briefsTick();
        assert.deepStrictEqual(started, { facts: 1, briefs: 0, failed: 0 }, 'the batch was started, not waited for');
        assert.strictEqual(secCalls.length, calls + 1, 'the numbers were read again after the report');
        const input = aiCalls[aiCalls.length - 1];
        assert.deepStrictEqual(input.instrument, { symbol: 'AAPL', name: 'Apple Inc.', exchange: 'Nasdaq' });
        assert.ok(input.sources.length <= 50 && input.sources.some((s) => s.source_type === 'trade.sec_fact') && input.sources.some((s) => s.source_type === 'trade.sec_filing'));
        assert.match(input.sources[rev(input)].content, /3 months to 2026-06-27: 109417000000 USD \(filing 0000320193-26-000020\)/);
        const job = await db.prepare('SELECT * FROM trade_ai_brief_jobs WHERE instrument_id = ?').get(apple.id);
        assert.ok(job && job.status === 'pending' && /^run_batch_/.test(job.run_id), 'the pending run id is kept with the work item');
        assert.strictEqual(job.inputs_hash.length, 64);
        assert.strictEqual(aiRuns.get(job.run_id).opts.deadlineHours, 3, 'the run asks for the batch class with a deadline (a market brief is stale after 3 h)');
        assert.match(aiRuns.get(job.run_id).opts.idempotencyKey, /:batch:1$/, 'a retried start replays the same run');
        assert.strictEqual(await t.ctx.briefs.latest(apple), null, 'no brief before the answer is read');
        answerBatch(job.run_id);
        assert.deepStrictEqual(await t.ctx.worker.briefsTick(), { facts: 0, briefs: 1, failed: 0 }, 'the answer is collected on a later pass');
        const b = await t.ctx.briefs.latest(apple);
        assert.strictEqual(b.points.length, 1, 'the uncited point is dropped');
        assert.ok(b.gaps.some((g) => /nothing behind it/.test(g)), 'and listed as a gap');
        assert.ok(b.points[0].cites.every((c) => c.kind === 'observation' && /^obs_/.test(c.id)));
        assert.strictEqual(b.authorship.reviewed, false);
        assert.strictEqual(b.authorship.run_id, job.run_id);
        assert.strictEqual(b.as_of, '2026-06-27T00:00:00.000Z');
        assert.deepStrictEqual(await t.ctx.worker.briefsTick(), { facts: 0, briefs: 0, failed: 0 }, 'nothing new, nothing written');
    });

    await check('the page labels the brief and links each point to its row; the home lists it', async () => {
        const page = await t.get('/i/AAPL');
        assert.strictEqual(page.status, 200);
        assert.ok(page.text.includes('AI-written, not reviewed by a person'));
        const b = await t.ctx.briefs.latest(apple);
        // The brief's words come from its own address into the page's place for them (test/record-pages.test.js).
        const part = await t.get('/i/AAPL/brief?part=1');
        assert.ok(part.text.includes(`href="#${b.points[0].cites[0].id}"`), 'the citation links to the observation row');
        const briefHtml = (part.text.match(/<section[^>]*class="[^"]*ai-brief[\s\S]*?<\/section>/) || part.text.match(/class="ai-brief[\s\S]*?<\/(article|section|div)>/) || [''])[0];
        assert.ok(briefHtml.includes('class="cite"'), 'the brief was found on the page');
        assert.ok(!/<\/a><a (class="cite" )?href/.test(briefHtml), 'citations and sources are separated, never one run-on word');
        for (const c of b.points.flatMap((p) => p.cites)) assert.ok(page.text.includes(`id="${c.id}"`), `cited row ${c.id} is on the page`);
        assert.strictEqual(b.points[0].cites.length, 1, 'a series is cited once, by its newest row');
        assert.ok(page.text.includes('<data value="109417000000">109,417,000,000</data> <small>USD</small>'), 'the stated value, digit for digit, grouped');
        assert.ok(page.text.indexOf('Revenue (quarter)') < page.text.indexOf('Revenue (year)') && page.text.indexOf('Revenue (year)') < page.text.indexOf('Total assets'), 'statement order');
        assert.ok(page.text.includes('not investment advice'));
        const home = await t.get('/');
        assert.ok(home.text.includes('Latest AI briefs') && home.text.includes('#ai-brief'));
    });

    await check('the same inputs make no second brief; advice and stub runs are refused', async () => {
        const n = aiCalls.length;
        const same = await t.ctx.briefs.make(apple, { trigger: 'reader' });
        assert.strictEqual(same.created, false);
        assert.strictEqual(aiCalls.length, n, 'the model was not asked again');
        const msft = await t.instrument({ symbol: 'MSFT', name: 'Microsoft', cik: '789019' });
        await t.ctx.facts.record(msft);
        const keep = aiOutput;
        aiOutput = () => ({ summary: 'Strong buy: you should buy before the price target is reached.', observations: [], citations: [0], gaps: [] });
        await assert.rejects(t.ctx.briefs.make(msft, { trigger: 'reader' }), (e) => e.code === 'brief.advice_refused');
        aiOutput = keep;
        aiStub = true;
        await assert.rejects(t.ctx.briefs.make(msft, { trigger: 'reader' }), (e) => e.code === 'brief.stub');
        aiStub = false;
        assert.strictEqual(await t.ctx.briefs.latest(msft), null, 'nothing kept');
    });

    await check('a reader asks from Trade\'s own page only, and the hourly budget holds', async () => {
        const cross = await t.get('/i/MSFT/brief', { method: 'POST', headers: { origin: 'https://evil.example' } });
        assert.strictEqual(cross.status, 403);
        const ok = await t.get('/i/MSFT/brief', { method: 'POST', headers: { origin: 'https://openvibe.trade' } });
        assert.strictEqual(ok.status, 303, ok.text.slice(0, 300));
        assert.match(ok.headers.get('location'), /^\/i\/MSFT\?n=brief_made#ai-brief$/);
        const again = await t.get('/i/MSFT/brief', { method: 'POST', headers: { referer: 'https://openvibe.trade/i/MSFT' } });
        assert.match(again.headers.get('location'), /n=brief_current/);
        // Two briefs this hour (AAPL, MSFT) and a budget of three: one more, then 429.
        const nvda = await t.instrument({ symbol: 'NVDA', name: 'NVIDIA', cik: '1045810' });
        await t.ctx.facts.record(nvda);
        const goog = await t.instrument({ symbol: 'GOOGL', name: 'Alphabet', cik: '1652044' });
        await t.ctx.facts.record(goog);
        aiOutput = (input) => ({ summary: `Figures for ${input.instrument.symbol}.`, observations: [], citations: [0], gaps: [] });
        assert.strictEqual((await t.ctx.briefs.make(nvda)).created, true);
        await assert.rejects(t.ctx.briefs.make(goog), (e) => e.code === 'brief.budget');
        t.clock.advance(3600_000 + 1);
        assert.strictEqual((await t.ctx.briefs.make(goog)).created, true, 'the next hour has room again');
    });

    aiOutput = (input) => ({ summary: `Figures for ${input.instrument.symbol}.`, observations: [], citations: [0], gaps: [] });
    aiStub = false;
    await resetBriefs();

    await check('a pending batch survives a restart and its answer is collected after it', async () => {
        const tsla = await t.instrument({ symbol: 'TSLA', name: 'Tesla, Inc.', cik: '1318605' });
        await t.ctx.facts.record(tsla);
        const started = await t.ctx.worker.briefsTick();
        assert.strictEqual(started.briefs, 0, 'nothing written while the batch waits');
        const job = await db.prepare('SELECT * FROM trade_ai_brief_jobs WHERE instrument_id = ?').get(tsla.id);
        assert.ok(job && job.status === 'pending' && job.run_id, 'the run id is a row, not a promise');
        await t.restart();
        answerBatch(job.run_id);
        const collected = await t.ctx.worker.briefsTick();
        assert.strictEqual(collected.briefs, 1, 'the restarted worker reads the same pending run');
        const b = await t.ctx.briefs.latest(tsla);
        assert.ok(b && b.authorship.run_id === job.run_id);
        assert.strictEqual((await db.prepare('SELECT status FROM trade_ai_brief_jobs WHERE instrument_id = ?').get(tsla.id)).status, 'done');
    });

    await check('an expired batch falls back to the background class once', async () => {
        await resetBriefs();
        const amd = await t.instrument({ symbol: 'AMD', name: 'Advanced Micro Devices', cik: '2488' });
        await t.ctx.facts.record(amd);
        await t.ctx.worker.briefsTick();
        const job = await db.prepare('SELECT * FROM trade_ai_brief_jobs WHERE instrument_id = ?').get(amd.id);
        assert.ok(job && job.status === 'pending');
        const before = backgroundCalls;
        t.clock.advance(4 * 3600_000);                          // past the 3 h deadline and the 30 min grace
        const tick = await t.ctx.worker.briefsTick();           // the run is still 'queued' in the mock
        assert.strictEqual(backgroundCalls, before + 1, 'one background run, not a retry loop');
        assert.strictEqual(tick.briefs, 1);
        const b = await t.ctx.briefs.latest(amd);
        assert.ok(b && /^run_bg_/.test(b.authorship.run_id), 'the fallback answer is the brief');
        const count = async () => Number((await db.prepare('SELECT COUNT(*) AS n FROM trade_ai_briefs WHERE instrument_id = ?').get(amd.id)).n);
        assert.strictEqual(await count(), 1);
        await t.ctx.worker.briefsTick();
        assert.strictEqual(backgroundCalls, before + 1, 'the fallback is not repeated on the next tick');
        assert.strictEqual(await count(), 1, 'and the answer is not written twice');
        t.clock.advance(3600_000 + 1);
    });

    await check('a run collected twice writes one brief', async () => {
        await resetBriefs();
        const intc = await t.instrument({ symbol: 'INTC', name: 'Intel Corporation', cik: '50863' });
        await t.ctx.facts.record(intc);
        await t.ctx.worker.briefsTick();
        const job = await db.prepare('SELECT * FROM trade_ai_brief_jobs WHERE instrument_id = ?').get(intc.id);
        answerBatch(job.run_id);
        assert.strictEqual((await t.ctx.worker.briefsTick()).briefs, 1);
        const count = async () => Number((await db.prepare('SELECT COUNT(*) AS n FROM trade_ai_briefs WHERE instrument_id = ?').get(intc.id)).n);
        assert.strictEqual(await count(), 1);
        // The same work item and answer come round again (a retried pass): the run id refuses the second write.
        await db.prepare("UPDATE trade_ai_brief_jobs SET status = 'pending' WHERE instrument_id = ?").run(intc.id);
        const again = await t.ctx.briefs.collect(6);
        assert.strictEqual(again.briefs, 0, 'the answer was already kept');
        assert.strictEqual(await count(), 1);
        assert.strictEqual((await db.prepare('SELECT status FROM trade_ai_brief_jobs WHERE instrument_id = ?').get(intc.id)).status, 'done');
        t.clock.advance(3600_000 + 1);
    });

    await check('a batch refused at the door falls back to background once', async () => {
        await resetBriefs();
        const ba = await t.instrument({ symbol: 'BA', name: 'The Boeing Company', cik: '12927' });
        await t.ctx.facts.record(ba);
        aiStartError = Object.assign(new Error('batch disabled'), { code: 'ai.http_422', status: 422 });
        const before = backgroundCalls;
        const tick = await t.ctx.worker.briefsTick();
        assert.strictEqual(backgroundCalls, before + 1, 'the refused batch answered in the background');
        assert.strictEqual(tick.briefs, 1);
        assert.strictEqual(Number((await db.prepare('SELECT COUNT(*) AS n FROM trade_ai_brief_jobs WHERE instrument_id = ?').get(ba.id)).n), 0, 'no batch is left open');
        const b = await t.ctx.briefs.latest(ba);
        assert.ok(b && /^run_bg_/.test(b.authorship.run_id));
    });

    await check('the client sends the batch class and its deadline to OpenVibe.AI', async () => {
        const calls = [];
        const fakeFetch = async (url, opts) => {
            calls.push({ url: String(url), body: opts && opts.body ? String(opts.body) : null });
            if (String(url).includes('/oauth/token')) {
                return { ok: true, status: 200, json: async () => ({ access_token: 'test-token', token_type: 'Bearer', expires_in: 3600 }) };
            }
            if (String(url).includes('wait=0')) {
                return { ok: true, status: 202, json: async () => ({ run: { id: 'run_batch_client', status: 'queued' } }) };
            }
            return { ok: true, status: 201, json: async () => ({ run: { id: 'run_bg_client', status: 'succeeded', output: { summary: 'ok' }, provenance: { model: 'm' } } }) };
        };
        const client = createAi({
            config: { ai: { internalUrl: 'http://ai.test', waitMs: 1000 }, oauth: { clientId: 'trade', clientSecret: 'secret' }, networkInternalUrl: 'http://network.test' },
            fetchImpl: fakeFetch,
        });
        const started = await client.start({ sources: [] }, { deadlineHours: 6, idempotencyKey: 'trade-brief:ins_test:hash:batch:1' });
        assert.strictEqual(started.runId, 'run_batch_client');
        assert.strictEqual(started.done, false);
        const batchCall = calls.find((c) => c.url.includes('wait=0'));
        const batchBody = JSON.parse(batchCall.body);
        assert.deepStrictEqual(batchBody.options, { latency: 'batch', deadline_hours: 6 });
        assert.strictEqual(batchBody.idempotency_key, 'trade-brief:ins_test:hash:batch:1');
        const bg = await client.run({ sources: [] }, { latency: 'background', idempotencyKey: 'trade-brief:ins_test:hash:bg:2' });
        assert.strictEqual(bg.runId, 'run_bg_client');
        const bgBody = JSON.parse(calls[calls.length - 1].body);
        assert.deepStrictEqual(bgBody.options, { latency: 'background' });
        assert.strictEqual(bgBody.idempotency_key, 'trade-brief:ins_test:hash:bg:2');
    });

    await check('a figure the model garbled is never shown as an amount (UI note #259)', async () => {
        const amzn = await t.instrument({ symbol: 'ARXS', name: 'Arxis', cik: '1001001' });
        await t.ctx.facts.record(amzn);
        const keep = aiOutput;
        aiOutput = (input) => ({
            summary: 'Total assets rose to 8,053,245,000 USD from 6,326,? (2024-12-31). Total assets were 383,266,000,000 USD.',
            observations: [{ text: 'Assets were 6,326,? at the end of 2024.', citations: [0] }, { text: 'Total assets were 383,266,000,000 USD.', citations: [input.sources.findIndex((x) => /Total assets/.test(x.title))] }],
            citations: [0], gaps: [],
        });
        try {
            const made = await t.ctx.briefs.make(amzn, { trigger: 'reader' });
            const brief = made.brief || await t.ctx.briefs.latest(amzn);
            assert.strictEqual(brief.summary, 'Total assets were 383,266,000,000 USD.', 'the garbled sentence is left out');
            assert.deepStrictEqual(brief.points.map((p) => p.text), ['Total assets were 383,266,000,000 USD.'], 'and the garbled point');
            assert.ok(brief.gaps.some((g) => /did not come through whole/.test(g)), 'said in the gaps');
        } finally { aiOutput = keep; }
        const { withoutGarbled, GARBLED } = require('../server/domain/briefs');
        assert.strictEqual(withoutGarbled('Revenue was $5.2 billion (2025-12-31).'), 'Revenue was $5.2 billion (2025-12-31).', 'a whole figure stays');
        assert.ok(!GARBLED.test('How much did it earn in 2025?'), 'a question is not a garbled figure');
        // A figure grouped wrongly, a digit added or lost (UI note #1418: Alcoa's 12,831,000,000 USD as 12,8310,000,000).
        assert.ok(GARBLED.test('Revenue (year) for 12 months to 2025-12-31 is 12,8310,000,000 USD.'), 'a four-digit group');
        assert.ok(GARBLED.test('up from 11,8950,000,000 USD'), 'the year before too');
        assert.ok(GARBLED.test('Cash was 1283,100,000 USD.'), 'a four-digit first group');
        assert.ok(GARBLED.test('Cash was 1,283,10 USD.'), 'a short last group');
        for (const whole of ['Revenue was 12,831,000,000 USD (2025-12-31).', 'Diluted EPS was 1.81 USD per share.', 'In 2025, 1,157,000,000 USD of net income.', 'Shares: 258,000,000 at 2026-09-30.', 'It rose 12.5% to 3,200.50 USD.'])
            assert.ok(!GARBLED.test(whole), `a whole figure stays: ${whole}`);
        assert.strictEqual(withoutGarbled('Revenue was 12,8310,000,000 USD. Net income was 1,157,000,000 USD.'), 'Net income was 1,157,000,000 USD.', 'only the wrong sentence goes');
    });

    await check('an amount its sources do not state is left out: annual revenue with a zero added (UI note #1418)', async () => {
        const z = await t.instrument({ symbol: 'ZERO', name: 'Zero Added Inc.', cik: '1001002' });
        await t.ctx.facts.record(z);
        await resetBriefs();
        const fy = (input) => input.sources.findIndex((s) => /Revenue \(year\)/.test(s.title));
        const assets = (input) => input.sources.findIndex((s) => /Total assets/.test(s.title));
        const TYPED = 'Revenue for the 12 months to 2025-09-27 was 416,161,000,000 USD.';
        const ROUNDED = 'Revenue for the year was $416.2 billion.';
        const keepOutput = aiOutput;

        // A brief kept by the release before this one (its hash has no format version), with a zero added.
        const { sources } = await t.ctx.briefs.inputsFor(z);
        const oldHash = require('crypto').createHash('sha256').update(JSON.stringify(sources.map((s) => [s.source_id, s.content || s.snippet]))).digest('hex');
        await db.prepare(`INSERT INTO trade_ai_briefs (id, instrument_id, summary, points, cites, gaps, as_of, inputs_hash, run_id, model, trigger, created_at)
            VALUES (?, ?, ?, ?, '[]', '[]', ?, ?, 'run_before_guard', 'old-model', 'report', ?)`)
            .run('tbr_before_guard', z.id, 'Annual revenue was 4,161,610,000,000 USD. Total assets were 383,266,000,000 USD.',
                JSON.stringify([{ text: 'Revenue was 4,161,610,000,000 USD.', cites: [] }, { text: TYPED, cites: [] }]), t.clock.now(), oldHash, t.clock.now());
        const shown = await t.ctx.briefs.latest(z);
        assert.strictEqual(shown.summary, 'Total assets were 383,266,000,000 USD.', 'an old brief shows no amount Trade does not hold');
        assert.deepStrictEqual(shown.points.map((p) => p.text), [TYPED]);
        const card = (await t.ctx.briefs.recent(50)).find((b) => b.symbol === 'ZERO');
        assert.strictEqual(card.summary, 'Total assets were 383,266,000,000 USD.', 'nor its card on the home');
        assert.ok(!(await t.get('/i/ZERO/brief')).text.includes('4,161,610,000,000'), 'nor its page');

        aiOutput = (input) => ({
            summary: 'Annual revenue for the 12 months to 2025-09-27 was 4,161,610,000,000 USD. Total assets were 383,266,000,000 USD.',
            observations: [
                { text: 'Revenue for the 12 months to 2025-09-27 was 4,161,610,000,000 USD.', citations: [fy(input)] },
                { text: TYPED, citations: [fy(input)] },
                { text: ROUNDED, citations: [fy(input)] },
                { text: 'Revenue for the year was 416,161,000,000 USD.', citations: [assets(input)] },   // the right number, cited to another figure
            ],
            citations: [fy(input)], gaps: [],
        });
        t.clock.advance(1000);
        try {
            // The same inputs, but read by the old release: a reader's ask writes the brief again under the new rule.
            const made = await t.ctx.briefs.make(z, { trigger: 'reader' });
            assert.strictEqual(made.created, true, 'a brief kept before the guard is rewritten once');
            const b = await t.ctx.briefs.latest(z);
            assert.strictEqual(b.summary, 'Total assets were 383,266,000,000 USD.', 'the sentence with the zero added is left out');
            assert.deepStrictEqual(b.points.map((p) => p.text), [TYPED, ROUNDED], `the typed and the rounded value stay; the added zero and the wrong source go: ${JSON.stringify(b.gaps)}`);
            assert.strictEqual(b.gaps.filter((g) => /an amount its sources do not state/.test(g)).length, 2, JSON.stringify(b.gaps));
            assert.ok(b.gaps.some((g) => /^Left out of the summary \(an amount no source states\): Annual revenue/.test(g)));
            const row = await db.prepare('SELECT summary, points FROM trade_ai_briefs WHERE instrument_id = ? ORDER BY created_at DESC, id DESC LIMIT 1').get(z.id);
            assert.ok(!row.summary.includes('4,161,610') && !String(row.points).includes('4,161,610'), 'never stored either');
            assert.strictEqual((await t.ctx.briefs.make(z, { trigger: 'reader' })).created, false, 'and only once');
        } finally { aiOutput = keepOutput; }
    });

    await check('a small or scaled amount is checked too: "$4.16 trillion" for 416,161,000,000, "$0.20" for an EPS of 2.02', async () => {
        const s = await t.instrument({ symbol: 'SCAL', name: 'Scale Words Inc.', cik: '1001003' });
        await t.ctx.facts.record(s);
        await resetBriefs();
        const fy = (input) => input.sources.findIndex((x) => /Revenue \(year\)/.test(x.title));
        const eps = (input) => input.sources.findIndex((x) => /Diluted EPS/.test(x.title));
        const EPS = 'Diluted EPS for the quarter was $2.02.';
        const WRONG = ['Annual revenue was $4.16 trillion.', 'Annual revenue was $4.2tn.', 'Annual revenue was $4.16T.', 'Annual revenue was a $4.2-billion figure.',
            'Diluted EPS for the quarter was $0.20.', 'Diluted EPS for the quarter was 0.2 USD a share.'];
        const keepOutput = aiOutput;

        // A brief kept by the release before this one: what it shows is read again with the same rule.
        await db.prepare(`INSERT INTO trade_ai_briefs (id, instrument_id, summary, points, cites, gaps, as_of, inputs_hash, run_id, model, trigger, created_at)
            VALUES (?, ?, ?, ?, '[]', '[]', ?, 'old', 'run_scale_before', 'old-model', 'report', ?)`)
            .run('tbr_scale_before', s.id, `${WRONG[0]} ${EPS}`, JSON.stringify(WRONG.concat(EPS).map((text) => ({ text, cites: [] }))), t.clock.now(), t.clock.now());
        const shown = await t.ctx.briefs.latest(s);
        assert.strictEqual(shown.summary, EPS, 'an old brief shows no trillion Trade does not hold');
        assert.deepStrictEqual(shown.points.map((p) => p.text), [EPS], 'nor a scaled or small amount Trade does not hold');
        assert.strictEqual((await t.ctx.briefs.recent(50)).find((b) => b.symbol === 'SCAL').summary, EPS, 'nor its card on the home');
        const page = (await t.get('/i/SCAL/brief')).text;
        assert.ok(!page.includes('trillion') && !page.includes('$0.20') && page.includes(EPS), 'nor its page');

        aiOutput = (input) => ({
            summary: `${WRONG[0]} ${EPS}`,
            observations: WRONG.map((text) => ({ text, citations: [/EPS/.test(text) ? eps(input) : fy(input)] })).concat({ text: EPS, citations: [eps(input)] }),
            citations: [fy(input)], gaps: [],
        });
        t.clock.advance(1000);
        try {
            assert.strictEqual((await t.ctx.briefs.make(s, { trigger: 'reader' })).created, true);
            const b = await t.ctx.briefs.latest(s);
            assert.strictEqual(b.summary, EPS, 'the sentence with a trillion no source states is left out when kept');
            assert.deepStrictEqual(b.points.map((p) => p.text), [EPS], `only the stated EPS stays: ${JSON.stringify(b.gaps)}`);
            assert.strictEqual(b.gaps.filter((g) => /an amount its sources do not state/.test(g)).length, WRONG.length, JSON.stringify(b.gaps));
            const row = await db.prepare('SELECT summary, points FROM trade_ai_briefs WHERE instrument_id = ? ORDER BY created_at DESC, id DESC LIMIT 1').get(s.id);
            assert.ok(!/trillion|tn\.|\$0\.20/.test(`${row.summary} ${row.points}`), 'never stored either');
        } finally { aiOutput = keepOutput; }
    });

    await check('dollar-amount-in-year-range: "$2000" is an amount, not a year: "Cash was $2000" for a source\'s $50 is left out', async () => {
        const { grounded, amounts } = require('../server/domain/grounding');
        assert.strictEqual(grounded('Cash was $2000.', 'Cash was $50'), false, 'a dollar amount from 1900 to 2100 is checked');
        for (const text of ['Cash was 2000 USD.', 'Cash was USD 2000.', 'Cash was 2000 dollars.', 'Cash was $ 2024.']) assert.strictEqual(grounded(text, 'Cash was $50'), false, text);
        assert.strictEqual(grounded('Cash was 5 USD.', 'Cash was $50'), false, 'a small amount with its currency named is checked too');
        // The dotted and spaced U.S. forms (review of 12-25: "2000 U.S. dollars" was read as the year 2000, amounts=[]).
        for (const text of ['Cash was 2000 U.S. dollars.', 'Cash was 2000 U. S. dollars.', 'Cash was 2000 U.S.D.', 'Cash was U.S.D. 2000.', 'Cash was 2000 US$.', 'A 2000-dollar fee.', 'Cash was US$  2000.', 'Cash was 5 U.S. dollars.']) {
            assert.strictEqual(grounded(text, 'Cash was $50'), false, text);
        }
        assert.deepStrictEqual(amounts('Cash was 2000 U.S. dollars.'), [2000]);
        assert.strictEqual(grounded('Cash was 2000 U.S. dollars.', 'Cash was $2,000'), true, 'the dotted amount a source states stays');
        assert.strictEqual(grounded('In 2024 U.S. companies paid $50.', 'Cash was $50'), true, 'a year before "U.S." that names no currency is still a year');
        // A summary is checked sentence by sentence: "2000 U.S. Dollars." stays one sentence, not "2000 U.S." and "Dollars.".
        assert.deepStrictEqual(require('../server/domain/grounding').sentences('EPS was $2.02. Cash was 2000 U.S. Dollars. The U.S. Treasury rose.'),
            ['EPS was $2.02.', 'Cash was 2000 U.S. Dollars.', 'The U.S. Treasury rose.']);
        // Nor inside a spaced or lower-case U.S. (review of 12-25: "Cash was 2000 U. S. dollars." split into "Cash was 2000 U."
        // and "S. dollars.", each passed against $50 and both were kept).
        for (const one of ['Cash was 2000 U. S. dollars.', 'Cash was 2000 u.s. Dollars.', 'Cash was 2000 U. s. Dollars.', 'Cash was 2000 U.S.A. Dollars.', 'Cash was 2000 U.  S.  Dollars.']) {
            assert.deepStrictEqual(require('../server/domain/grounding').sentences(`EPS was $2.02. ${one} The U.S. Treasury rose.`), ['EPS was $2.02.', one, 'The U.S. Treasury rose.'], one);
            assert.strictEqual(grounded(one, 'Cash was $50'), false, one);
        }
        assert.deepStrictEqual(require('../server/domain/grounding').sentences('It sold in the U. Shares rose.'), ['It sold in the U.', 'Shares rose.'], 'a lone "U." still ends a sentence');
        // "U.S.A." names the currency too; a "$" that belongs to a later number does not make a year an amount.
        assert.deepStrictEqual(amounts('Cash was 2000 U.S.A. dollars.'), [2000]);
        assert.deepStrictEqual(amounts('In 2024 $50 was paid.'), [50]);
        assert.strictEqual(grounded('In 2024 $50 was paid.', 'Cash was $50'), true, 'the year before a stated "$50" is not checked as money');
        assert.deepStrictEqual(amounts('Cash was 2000 $.'), [2000], 'a "$" after the number with none following is still its currency');
        assert.strictEqual(grounded('Cash was $2000.', 'Cash was $2,000'), true, 'the amount a source states stays');
        assert.strictEqual(grounded('In 2024 cash was $50.', 'Cash was $50'), true, 'a bare year is still not an amount');
        assert.deepStrictEqual(amounts('In fiscal 2025 cash was $2000.'), [2000]);

        const y = await t.instrument({ symbol: 'YEAR', name: 'Year Range Inc.', cik: '1001004' });
        await t.ctx.facts.record(y);
        await resetBriefs();
        const eps = (input) => input.sources.findIndex((x) => /Diluted EPS/.test(x.title));
        const EPS = 'Diluted EPS for the quarter was $2.02.';
        const WRONG = ['Diluted EPS for the quarter was $2000.', 'Cash was $2025.', 'Cash was 1999 USD.', 'Cash was 2000 U.S. Dollars.', 'Cash was 2000 U. S. dollars.', 'Cash was 2000 u.s. Dollars.'];
        const keepOutput = aiOutput;

        // A brief kept before this rule, shown again: the dollar amount in the year range is left out too.
        await db.prepare(`INSERT INTO trade_ai_briefs (id, instrument_id, summary, points, cites, gaps, as_of, inputs_hash, run_id, model, trigger, created_at)
            VALUES (?, ?, ?, ?, '[]', '[]', ?, 'old', 'run_year_before', 'old-model', 'report', ?)`)
            .run('tbr_year_before', y.id, `${EPS} ${WRONG[1]} ${WRONG[3]} ${WRONG[4]} ${WRONG[5]}`, JSON.stringify(WRONG.concat(EPS).map((text) => ({ text, cites: [] }))), t.clock.now(), t.clock.now());
        const shown = await t.ctx.briefs.latest(y);
        assert.strictEqual(shown.summary, EPS, 'an old brief shows no "$2025" Trade does not hold');
        assert.deepStrictEqual(shown.points.map((p) => p.text), [EPS]);
        assert.strictEqual((await t.ctx.briefs.recent(50)).find((b) => b.symbol === 'YEAR').summary, EPS, 'nor its card on the home');
        const page = (await t.get('/i/YEAR/brief')).text;
        assert.ok(!page.includes('$2025') && !page.includes('$2000') && !page.includes('U.S. Dollars') && !/S\. dollars|u\.s\. Dollars|2000 U\./.test(page) && page.includes(EPS), 'nor its page');

        aiOutput = (input) => ({
            summary: `${EPS} ${WRONG[1]} ${WRONG[3]} ${WRONG[4]} ${WRONG[5]}`,
            observations: WRONG.map((text) => ({ text, citations: [eps(input)] })).concat({ text: EPS, citations: [eps(input)] }),
            citations: [eps(input)], gaps: [],
        });
        t.clock.advance(1000);
        try {
            assert.strictEqual((await t.ctx.briefs.make(y, { trigger: 'reader' })).created, true);
            const b = await t.ctx.briefs.latest(y);
            assert.strictEqual(b.summary, EPS, 'the sentence with "$2025" is left out when kept');
            assert.deepStrictEqual(b.points.map((p) => p.text), [EPS], `only the stated EPS stays: ${JSON.stringify(b.gaps)}`);
            assert.strictEqual(b.gaps.filter((g) => /an amount its sources do not state/.test(g)).length, WRONG.length, JSON.stringify(b.gaps));
            assert.ok(b.gaps.some((g) => /^Left out of the summary \(an amount no source states\): Cash was \$2025/.test(g)), JSON.stringify(b.gaps));
            const row = await db.prepare('SELECT summary, points FROM trade_ai_briefs WHERE instrument_id = ? ORDER BY created_at DESC, id DESC LIMIT 1').get(y.id);
            assert.ok(b.gaps.some((g) => /^Left out of the summary \(an amount no source states\): Cash was 2000 U\.S\. Dollars/.test(g)), JSON.stringify(b.gaps));
            assert.ok(b.gaps.some((g) => /^Left out of the summary \(an amount no source states\): Cash was 2000 U\. S\. dollars\./.test(g)), JSON.stringify(b.gaps));
            assert.ok(b.gaps.some((g) => /^Left out of the summary \(an amount no source states\): Cash was 2000 u\.s\. Dollars\./.test(g)), JSON.stringify(b.gaps));
            assert.ok(!/\$2000|\$2025|1999 USD|U\.S\. Dollars|S\. dollars|u\.s\. Dollars|2000 U\./.test(`${row.summary} ${row.points}`), 'never stored either');
        } finally { aiOutput = keepOutput; }
    });

    await check('signed-amount: a minus is part of the amount: "Cash was -$50" for a source\'s "$50" is left out', async () => {
        const { grounded, amounts } = require('../server/domain/grounding');
        // Review of 12-25: the sign was dropped, so -$50 read as 50 and was "grounded" by a source's $50.
        assert.deepStrictEqual(amounts('Cash was -$50'), [-50]);
        assert.strictEqual(grounded('Cash was -$50', 'Cash was $50'), false, 'a negative amount is not stated by a positive one');
        for (const text of ['Cash was $-50.', 'Cash was \u2212$50.', 'Cash was \u2013$50.', 'Cash was USD -50.', 'Cash was -US$50.', 'Cash was -50 USD.', 'Cash was minus $50.', 'Cash was negative $50.', 'Cash was -$50.00.', 'Cash was -$7.95M.']) {
            assert.strictEqual(grounded(text, 'Cash was $50 and $7,950,000'), false, text);
        }
        assert.strictEqual(grounded('Cash was -5.', 'Cash was 5'), false, 'a signed small number is no count: it is checked');
        assert.strictEqual(grounded('Cash was -2000.', 'Cash was 2000'), false, 'a signed number is no year either');
        assert.strictEqual(grounded('Net income was -$50.', 'Net income: -50 USD'), true, 'the negative amount a source states stays');
        assert.strictEqual(grounded('Net income was -$12.8 billion.', 'Net income: -12831000000 USD'), true, 'rounded, with its sign');
        assert.strictEqual(grounded('A net loss of $50.', 'Net income: -50 USD'), true, 'an amount written without a sign is its size');
        // A dash between numbers, after a letter, or as a list dash is no sign.
        assert.deepStrictEqual(amounts('Shares were $40-$50, 10-50 a day, in SC-03.'), [40, 50, 10, 50, 3]);
        assert.deepStrictEqual(amounts('- 50 shares'), [50]);
        assert.deepStrictEqual(amounts('From 40 - 50 shares.'), [40, 50]);
        assert.deepStrictEqual(amounts('Filing 0000320193-26-000090.'), [320193, 26, 90]);

        const y = await t.instrument({ symbol: 'SIGN', name: 'Signed Amount Inc.', cik: '1001005' });
        await t.ctx.facts.record(y);
        await resetBriefs();
        const eps = (input) => input.sources.findIndex((x) => /Diluted EPS/.test(x.title));
        const EPS = 'Diluted EPS for the quarter was $2.02.';
        const WRONG = ['Diluted EPS for the quarter was -$2.02.', 'Diluted EPS for the quarter was $-2.02.', 'Diluted EPS for the quarter was minus $2.02.'];
        const keepOutput = aiOutput;

        // A brief kept before this rule, shown again: the negative amount no source states is left out too.
        await db.prepare(`INSERT INTO trade_ai_briefs (id, instrument_id, summary, points, cites, gaps, as_of, inputs_hash, run_id, model, trigger, created_at)
            VALUES (?, ?, ?, ?, '[]', '[]', ?, 'old', 'run_sign_before', 'old-model', 'report', ?)`)
            .run('tbr_sign_before', y.id, `${EPS} ${WRONG.join(' ')}`, JSON.stringify(WRONG.concat(EPS).map((text) => ({ text, cites: [] }))), t.clock.now(), t.clock.now());
        const shown = await t.ctx.briefs.latest(y);
        assert.strictEqual(shown.summary, EPS, 'an old brief shows no -$2.02 Trade does not hold');
        assert.deepStrictEqual(shown.points.map((p) => p.text), [EPS]);
        assert.ok(!(await t.get('/i/SIGN/brief')).text.includes('-$2.02'), 'nor its page');

        aiOutput = (input) => ({
            summary: `${EPS} ${WRONG.join(' ')}`,
            observations: WRONG.map((text) => ({ text, citations: [eps(input)] })).concat({ text: EPS, citations: [eps(input)] }),
            citations: [eps(input)], gaps: [],
        });
        t.clock.advance(1000);
        try {
            assert.strictEqual((await t.ctx.briefs.make(y, { trigger: 'reader' })).created, true);
            const b = await t.ctx.briefs.latest(y);
            assert.strictEqual(b.summary, EPS, 'the sentences with a negative EPS are left out when kept');
            assert.deepStrictEqual(b.points.map((p) => p.text), [EPS], `only the stated EPS stays: ${JSON.stringify(b.gaps)}`);
            assert.strictEqual(b.gaps.filter((g) => /an amount its sources do not state/.test(g)).length, WRONG.length, JSON.stringify(b.gaps));
            assert.ok(b.gaps.some((g) => /^Left out of the summary \(an amount no source states\): Diluted EPS for the quarter was -\$2\.02/.test(g)), JSON.stringify(b.gaps));
            const row = await db.prepare('SELECT summary, points FROM trade_ai_briefs WHERE instrument_id = ? ORDER BY created_at DESC, id DESC LIMIT 1').get(y.id);
            assert.ok(!/-\$2\.02|\$-2\.02|minus \$2\.02/.test(`${row.summary} ${row.points}`), 'never stored either');
        } finally { aiOutput = keepOutput; }
    });

    await check('leading-dot: "$.50" is fifty cents: only a source\'s 0.50 states it, never a $50', async () => {
        const { grounded, amounts } = require('../server/domain/grounding');
        // Review of 12-26: the reader wanted a digit before the dot, so "$.50" read as 50, grounded by a $50 and not by a $0.50.
        assert.deepStrictEqual(amounts('EPS was $.50.'), [0.5]);
        assert.strictEqual(grounded('EPS was $.50.', 'EPS was $50'), false, 'a $50 does not state fifty cents');
        assert.strictEqual(grounded('EPS was $.50.', 'EPS was $0.50'), true, 'a $0.50 does');
        assert.deepStrictEqual(amounts('EPS was -$.50, then $-.25, then .5 million.'), [-0.5, -0.25, 500000]);
        assert.strictEqual(grounded('EPS was -$.50.', 'EPS was $0.50'), false, 'with its sign');
        assert.deepStrictEqual(amounts('Item 3.2.1 of v.2, 1,250.5 shares.'), [3.2, 1, 2, 1250.5], 'a dot after a word or digit leads no decimal');

        const y = await t.instrument({ symbol: 'DOTS', name: 'Leading Dot Inc.', cik: String(DOT_CIK) });
        await t.ctx.facts.record(y);
        await resetBriefs();
        const eps = (input) => input.sources.findIndex((x) => /Diluted EPS/.test(x.title));
        const RIGHT = 'Diluted EPS for the quarter was $.50.';
        const WRONG = 'Diluted EPS for the quarter was $.05.';
        const keepOutput = aiOutput;

        // A brief kept before this rule, shown again: the right "$.50" stays, the "$.05" no source states does not.
        await db.prepare(`INSERT INTO trade_ai_briefs (id, instrument_id, summary, points, cites, gaps, as_of, inputs_hash, run_id, model, trigger, created_at)
            VALUES (?, ?, ?, ?, '[]', '[]', ?, 'old', 'run_dot_before', 'old-model', 'report', ?)`)
            .run('tbr_dot_before', y.id, `${RIGHT} ${WRONG}`, JSON.stringify([RIGHT, WRONG].map((text) => ({ text, cites: [] }))), t.clock.now(), t.clock.now());
        const shown = await t.ctx.briefs.latest(y);
        assert.strictEqual(shown.summary, RIGHT, 'an old brief shows the fifty cents Trade holds');
        assert.deepStrictEqual(shown.points.map((p) => p.text), [RIGHT]);
        const page = (await t.get('/i/DOTS/brief')).text;
        assert.ok(page.includes(RIGHT) && !page.includes('$.05'), 'and so does its page');

        aiOutput = (input) => ({
            summary: `${RIGHT} ${WRONG}`,
            observations: [RIGHT, WRONG].map((text) => ({ text, citations: [eps(input)] })),
            citations: [eps(input)], gaps: [],
        });
        t.clock.advance(1000);
        try {
            assert.strictEqual((await t.ctx.briefs.make(y, { trigger: 'reader' })).created, true);
            const b = await t.ctx.briefs.latest(y);
            assert.strictEqual(b.summary, RIGHT, 'the stated "$.50" is kept, the "$.05" left out');
            assert.deepStrictEqual(b.points.map((p) => p.text), [RIGHT], `only the stated EPS stays: ${JSON.stringify(b.gaps)}`);
            assert.strictEqual(b.gaps.filter((g) => /an amount its sources do not state/.test(g)).length, 1, JSON.stringify(b.gaps));
            const row = await db.prepare('SELECT summary, points FROM trade_ai_briefs WHERE instrument_id = ? ORDER BY created_at DESC, id DESC LIMIT 1').get(y.id);
            assert.ok(`${row.summary} ${row.points}`.includes('$.50') && !`${row.summary} ${row.points}`.includes('$.05'), 'stored as kept');
        } finally { aiOutput = keepOutput; }
    });

    await check('sentence-dot: "Cash was 2000 US. Dollars rose." is one sentence, its 2000 dollars checked', async () => {
        const { grounded, sentences } = require('../server/domain/grounding');
        // Review of 12-26: the summary was split after "US.", "Cash was 2000 US." read as a year and "Dollars rose." had no
        // amount, so both were kept for a source's $50.
        for (const one of ['Cash was 2000 US. Dollars rose.', 'Cash was 2000 USA. Dollars rose.', 'Cash was 2000 us. Dollars rose.', 'Cash was 2000 US. D was paid.']) {
            assert.deepStrictEqual(sentences(`EPS was $2.02. ${one} The U.S. Treasury rose.`), ['EPS was $2.02.', one, 'The U.S. Treasury rose.'], one);
            assert.strictEqual(sentences(one).every((s) => grounded(s, 'Cash was $50')), false, one);
        }
        assert.deepStrictEqual(sentences('In 2024 US. Companies rose.'), ['In 2024 US.', 'Companies rose.'], 'a "US." with no currency after it still ends a sentence');
        assert.deepStrictEqual(sentences('Cash was 2000. Dollars rose.'), ['Cash was 2000.', 'Dollars rose.']);

        const y = await t.instrument({ symbol: 'USDT', name: 'Sentence Dot Inc.', cik: '1001007' });
        await t.ctx.facts.record(y);
        await resetBriefs();
        const eps = (input) => input.sources.findIndex((x) => /Diluted EPS/.test(x.title));
        const EPS = 'Diluted EPS for the quarter was $2.02.';
        const WRONG = ['Cash was 2000 US. Dollars rose.', 'Cash was 2000 USA. Dollars rose.'];
        const keepOutput = aiOutput;

        await db.prepare(`INSERT INTO trade_ai_briefs (id, instrument_id, summary, points, cites, gaps, as_of, inputs_hash, run_id, model, trigger, created_at)
            VALUES (?, ?, ?, ?, '[]', '[]', ?, 'old', 'run_usdot_before', 'old-model', 'report', ?)`)
            .run('tbr_usdot_before', y.id, `${EPS} ${WRONG.join(' ')}`, JSON.stringify([{ text: EPS, cites: [] }]), t.clock.now(), t.clock.now());
        const shown = await t.ctx.briefs.latest(y);
        assert.strictEqual(shown.summary, EPS, 'an old brief shows no 2000 dollars Trade does not hold');
        assert.strictEqual((await t.ctx.briefs.recent(50)).find((b) => b.symbol === 'USDT').summary, EPS, 'nor its card on the home');
        const page = (await t.get('/i/USDT/brief')).text;
        assert.ok(!/2000 USA?\.|Dollars rose/.test(page) && page.includes(EPS), 'nor its page');

        aiOutput = (input) => ({ summary: `${EPS} ${WRONG.join(' ')}`, observations: [{ text: EPS, citations: [eps(input)] }], citations: [eps(input)], gaps: [] });
        t.clock.advance(1000);
        try {
            assert.strictEqual((await t.ctx.briefs.make(y, { trigger: 'reader' })).created, true);
            const b = await t.ctx.briefs.latest(y);
            assert.strictEqual(b.summary, EPS, 'the sentences with 2000 dollars are left out when kept');
            for (const one of WRONG) assert.ok(b.gaps.includes(`Left out of the summary (an amount no source states): ${one}`), JSON.stringify(b.gaps));
            const row = await db.prepare('SELECT summary FROM trade_ai_briefs WHERE instrument_id = ? ORDER BY created_at DESC, id DESC LIMIT 1').get(y.id);
            assert.ok(!/2000 USA?\.|Dollars rose/.test(row.summary), 'never stored either');
        } finally { aiOutput = keepOutput; }
    });

    await check('explicit-positive-sign: "Cash was +$50" for a source\'s "-$50" is left out', async () => {
        const { grounded, amounts } = require('../server/domain/grounding');
        // Review of 12-26: a "+" was read as no sign, so +$50 was the size 50 and "grounded" by a source's -$50.
        assert.strictEqual(grounded('Cash was +$50', 'Cash was -$50'), false, 'an explicitly positive amount is not stated by a negative one');
        for (const text of ['Cash was $+50.', 'Cash was +US$50.', 'Cash was USD +50.', 'Cash was +50 USD.', 'Cash was positive $50.', 'Cash was +$50.00.', 'Cash was +$7.95M.', 'Cash was +5.']) {
            assert.strictEqual(grounded(text, 'Cash was -$50, -$7,950,000 and -5'), false, text);
            assert.strictEqual(grounded(text, 'Cash was $50, $7,950,000 and 5'), true, `a positive source states it: ${text}`);
        }
        assert.strictEqual(grounded('Cash was +$50.', 'Cash was +$50'), true);
        assert.strictEqual(grounded('A net loss of $50.', 'Cash was -$50'), true, 'an amount written without a sign is still its size');
        assert.strictEqual(grounded('Cash was +2000.', 'Cash was 2025'), false, 'a signed number is no year');
        assert.deepStrictEqual(amounts('Rows 10+50, grade C+ 50, ++50.'), [10, 50, 50, 50], 'a plus after a digit, letter or plus is no sign');

        const y = await t.instrument({ symbol: 'PLUS', name: 'Plus Sign Inc.', cik: String(LOSS_CIK) });
        await t.ctx.facts.record(y);
        await resetBriefs();
        const eps = (input) => input.sources.findIndex((x) => /Diluted EPS/.test(x.title));
        const RIGHT = ['Diluted EPS for the quarter was -$2.02.', 'Diluted EPS for the quarter was a loss of $2.02.'];
        const WRONG = ['Diluted EPS for the quarter was +$2.02.', 'Diluted EPS for the quarter was $+2.02.', 'Diluted EPS for the quarter was positive $2.02.'];
        const keepOutput = aiOutput;

        // A brief kept before this rule, shown again: the "+$2.02" no source states is left out, the loss stays.
        await db.prepare(`INSERT INTO trade_ai_briefs (id, instrument_id, summary, points, cites, gaps, as_of, inputs_hash, run_id, model, trigger, created_at)
            VALUES (?, ?, ?, ?, '[]', '[]', ?, 'old', 'run_plus_before', 'old-model', 'report', ?)`)
            .run('tbr_plus_before', y.id, [...RIGHT, ...WRONG].join(' '), JSON.stringify([...WRONG, ...RIGHT].map((text) => ({ text, cites: [] }))), t.clock.now(), t.clock.now());
        const shown = await t.ctx.briefs.latest(y);
        assert.strictEqual(shown.summary, RIGHT.join(' '), 'an old brief shows no +$2.02 Trade does not hold');
        assert.deepStrictEqual(shown.points.map((p) => p.text), RIGHT);
        const page = (await t.get('/i/PLUS/brief')).text;
        assert.ok(!/\+\$2\.02|\$\+2\.02|positive \$2\.02/.test(page) && page.includes(RIGHT[1]), 'nor its page');

        aiOutput = (input) => ({
            summary: [...RIGHT, ...WRONG].join(' '),
            observations: [...WRONG, ...RIGHT].map((text) => ({ text, citations: [eps(input)] })),
            citations: [eps(input)], gaps: [],
        });
        t.clock.advance(1000);
        try {
            assert.strictEqual((await t.ctx.briefs.make(y, { trigger: 'reader' })).created, true);
            const b = await t.ctx.briefs.latest(y);
            assert.strictEqual(b.summary, RIGHT.join(' '), 'the sentences with a positive EPS are left out when kept');
            assert.deepStrictEqual(b.points.map((p) => p.text), RIGHT, `only the stated loss stays: ${JSON.stringify(b.gaps)}`);
            assert.strictEqual(b.gaps.filter((g) => /an amount its sources do not state/.test(g)).length, WRONG.length, JSON.stringify(b.gaps));
            for (const one of WRONG) assert.ok(b.gaps.includes(`Left out of the summary (an amount no source states): ${one}`), JSON.stringify(b.gaps));
            const row = await db.prepare('SELECT summary, points FROM trade_ai_briefs WHERE instrument_id = ? ORDER BY created_at DESC, id DESC LIMIT 1').get(y.id);
            assert.ok(!/\+\$2\.02|\$\+2\.02|positive \$2\.02/.test(`${row.summary} ${row.points}`), 'never stored either');
        } finally { aiOutput = keepOutput; }
    });

    await t.close();
    done();
})();
