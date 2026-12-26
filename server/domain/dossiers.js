'use strict';
/**
 * Dossiers (12-05; migration 0020; the owner: "track … people … track news on that … uses the AI features"): a short
 * profile of an insider or a member of Congress, written by OpenVibe.AI (trade.summarize_person) only from what Trade
 * holds about them: their roles and trades from their SEC filings, or their Congress reports, the signals read from
 * them, and the news Exchange's search found. Every fact keeps the sources it rests on (a fact without one is dropped
 * and listed as a gap); text that reads as advice, a placeholder run or an empty answer is never kept. A person's page
 * shows the newest, labelled AI-written.
 *
 *   due(limit)          people with a signal, and members with a report, in the last 14 days, with no dossier from the
 *                       last week (the newest activity first)
 *   make(subject)       one run; nothing is asked when the inputs are what the last dossier was written from
 *   tick({ perTick, perDay })  due() then make() each, at most perDay dossiers a day for the whole site
 *   latest(kind, key)   the newest: { summary, facts: [{ text, date, sources: [{ title, url }] }], gaps, model, created_at },
 *                       its amounts checked again when shown (12-25): a fact against its own sources while the inputs are
 *                       the ones it was written from, else against every source Trade holds for the person now; a
 *                       sentence of the summary against them all. What fails is not shown, so a dossier kept by an
 *                       older guard ("$2000" read as a year, "U.S. dollars" unread) shows no amount Trade does not hold.
 */
const crypto = require('crypto');
const { ADVICE_RE } = require('./context');
const { newId, iso } = require('./helpers');
const { MONTHS, amounts, grounded, sentences } = require('./grounding');

const WORKFLOW = 'trade.summarize_person';
const DAY = 86_400_000;
const EVERY_MS = 7 * DAY;
// Dossiers written before this time are redone at once (12-05: rounded prices, then the guard).
const REDO_BEFORE = Date.parse('2026-12-05T04:30:00Z');
// Part of each dossier's inputs hash: a new way of reading the answer (the guard, 12-05; amounts marked as money in the
// year range and "U.S. dollars", 12-25) redoes the dossiers once.
const FORMAT = 'dossier-4';
const CODES = { P: 'bought on the market', S: 'sold on the market', A: 'was granted', M: 'exercised options for', F: 'gave up shares for tax on', G: 'gave as a gift', D: 'returned to the company', C: 'converted', X: 'exercised', J: 'other' };
const KINDS = { P: 'purchase', S: 'sale', SP: 'partial sale', E: 'exchange' };
const SIGNALS = { big_sale: 'a big sale', stake_sold: 'sold a large share of their stake', first_sale: 'a first sale in years', cluster_selling: 'insiders selling together', own_money_buy: 'a purchase with their own money' };
const money = (v) => (v == null ? '' : `$${Math.round(Number(v)).toLocaleString('en-US')}`);
// A price per share keeps its cents (four places under a dollar): "$2" for $2.10 made totals that did not add up.
const price = (v) => (v == null ? '' : `$${Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: Number(v) < 1 ? 4 : 2 })}`);
const num = (v) => (v == null ? '' : Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 }));


// ── The guard (12-05, from reading the first live dossiers): whatever model writes the text, Trade keeps only what its
// sources carry. A number in a fact must be in that fact's own sources (a sentence of the summary: in any source);
// the date shown beside a fact is not repeated at its start; a pronoun guessed from a name becomes the surname; a
// fact that repeats an earlier one is left out. Amounts are read and matched by ./grounding.js (shared with AI briefs).
const PRONOUNS = [[/\bhimself\b|\bherself\b/g, (n) => n], [/\bhis\b|\bhers\b/g, (n) => `${n}'s`], [/\bHis\b|\bHers\b/g, (n) => `${n}'s`],
    [/\b[Hh]e\b|\b[Ss]he\b|\bhim\b/g, (n) => n], [/\b[Hh]er\b/g, (n) => `${n}'s`]];
/** A pronoun guessed from the name, as the surname (the page never guesses who someone is). */
function byName(text, surname) {
    let t = String(text || '');
    for (const [re, to] of PRONOUNS) t = t.replace(re, to(surname));
    return t;
}
/** A fact's text without the date it carries beside it ("2026-12-04: On 2026-12-04, Vlcek sold …" → "Vlcek sold …"). */
function withoutLeadDate(text) {
    let t = String(text || '').trim();
    for (let k = 0; k < 2; k++) t = t.replace(new RegExp(`^(?:on\\s+|as of\\s+)?(?:\\d{4}-\\d{2}-\\d{2}|(?:${MONTHS})\\.? \\d{1,2}(?:st|nd|rd|th)?,? \\d{4})\\s*[:,\\-–]?\\s*`, 'i'), '');
    return t ? t[0].toUpperCase() + t.slice(1) : t;
}
/** "from 29,091,749 shares to 29,091,749 shares": a change to the same number is a miscopy, never a fact. */
function changesToItself(text) {
    for (const m of String(text || '').matchAll(/\bfrom\s+\$?(\d[\d,]*(?:\.\d+)?)[^\d]{0,24}?\bto\s+\$?(\d[\d,]*(?:\.\d+)?)/gi)) {
        if (m[1].replace(/,/g, '') === m[2].replace(/,/g, '')) return true;
    }
    return false;
}
/**
 * A fact that says again what an earlier one said: the same numbers from the same sources on the same day; the same
 * trade told by another source (its two largest numbers, or its one large number, within three days: a Form 4 and the
 * news story about it); or Trade's own signal restating a filing fact of that day.
 */
const DAY_MS = 86_400_000;
function repeats(f, g) {
    const shared = [...f.nums].filter((v) => g.nums.has(v));
    if (f.date === g.date && g.sources.some((n) => f.cites.includes(n)) && f.nums.size && shared.length >= Math.min(2, f.nums.size)) return true;
    const near = f.date && g.date && Math.abs(Date.parse(f.date) - Date.parse(g.date)) <= 3 * DAY_MS;
    if (near && f.nums.size && (shared.length >= 2 || (f.nums.size === 1 && shared.length === 1 && shared[0] >= 1000))) return true;
    if (f.date && f.date === g.date && f.kinds.length && f.kinds.every((k) => k === 'trade.signal') && g.kinds.includes('trade.sec_filing')) return true;
    return false;
}
const surnameOf = (name) => String(name || '').replace(/,?\s+(?:Jr\.?|Sr\.?|II|III|IV)$/i, '').trim().split(/\s+/).pop() || 'They';

function createDossiers({ store, ai = null, log = console }) {
    const { db } = store;
    const q = {
        latest: db.prepare('SELECT * FROM trade_dossiers WHERE subject_kind = ? AND subject_key = ? ORDER BY created_at DESC LIMIT 1'),
        today: db.prepare('SELECT count(*)::int AS n FROM trade_dossiers WHERE created_at > ?'),
        insert: db.prepare(`INSERT INTO trade_dossiers (id, subject_kind, subject_key, summary, facts, sources, gaps, inputs_hash, run_id, model, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (run_id) DO NOTHING`),
    };

    async function due(limit = 4) {
        const d14 = new Date(store.now() - 14 * DAY).toISOString().slice(0, 10);
        const fresh = Math.max(store.now() - EVERY_MS, REDO_BEFORE);
        const people = await db.prepare(`SELECT p.id AS key, p.name, max(s.on_date) AS latest FROM trade_people p JOIN trade_insider_signals s ON s.person_id = p.id AND s.on_date >= ?
             WHERE p.kind = 'person' AND NOT EXISTS (SELECT 1 FROM trade_dossiers d WHERE d.subject_kind = 'person' AND d.subject_key = p.id AND d.created_at > ?)
             GROUP BY p.id, p.name ORDER BY latest DESC LIMIT ?`).all(d14, fresh, limit);
        const members = await db.prepare(`SELECT m.id::text AS key, m.name, max(f.filed) AS latest FROM trade_congress_members m
              JOIN trade_congress_filings f ON f.member_id = m.id AND f.filed >= ? AND f.status = 'read'
             WHERE NOT EXISTS (SELECT 1 FROM trade_dossiers d WHERE d.subject_kind = 'congress' AND d.subject_key = m.id::text AND d.created_at > ?)
             GROUP BY m.id, m.name ORDER BY latest DESC LIMIT ?`).all(d14, fresh, limit);
        return [...people.map((p) => ({ kind: 'person', ...p })), ...members.map((m) => ({ kind: 'congress', ...m }))]
            .sort((a, b) => String(b.latest).localeCompare(String(a.latest))).slice(0, limit);
    }

    const news = async (kind, key) => db.prepare(`SELECT title, url, source_host, published, snippet FROM trade_news WHERE subject_kind = ? AND subject_key = ?
        ORDER BY published DESC NULLS LAST, found_at DESC LIMIT 6`).all(kind, key);

    /** The numbered sources for the model, and the reader's { title, url } for each. */
    async function inputsFor(subject) {
        const sources = [];
        const add = (s) => sources.push({ provenance: { service: 'trade' }, ...s });
        let person;
        if (subject.kind === 'person') {
            const p = await db.prepare('SELECT * FROM trade_people WHERE id = ?').get(subject.key);
            if (!p) return null;
            const cik = String(p.cik).replace(/^0+/, '');
            const roles = await db.prepare('SELECT * FROM trade_person_roles WHERE person_id = ? ORDER BY last_filed DESC NULLS LAST LIMIT 6').all(p.id);
            const roleText = (r) => [r.officer && (r.title || 'officer'), r.director && 'director', r.ten_percent && 'owner of 10% or more', r.other].filter(Boolean).join(', ');
            person = { name: p.name, kind: 'insider', role: roles.map((r) => `${roleText(r)} of ${r.issuer_name}`).join('; ').slice(0, 300) || undefined };
            add({ source_type: 'trade.sec_roles', source_id: `roles:${p.id}`, title: `${p.name}'s roles, as their SEC filings state them`, url: `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${cik}&type=4`,
                content: roles.map((r) => `${roleText(r) || 'reporting owner'} of ${r.issuer_name}${r.issuer_symbol ? ` (${r.issuer_symbol})` : ''}, last filed ${r.last_filed || 'unknown'}`).join('\n') || 'No role stated.' });
            const rows = await db.prepare(`SELECT * FROM trade_insider_rows WHERE person_id = ? AND NOT holding ORDER BY tx_date DESC NULLS LAST, accession DESC, seq LIMIT 15`).all(p.id);
            for (const r of rows) {
                add({ source_type: 'trade.sec_filing', source_id: `${r.accession}:${r.seq}`, title: `Form ${r.form} filed ${r.filed || ''}: ${r.issuer_symbol || r.issuer_cik} ${r.security || ''}`.trim(),
                    url: `https://www.sec.gov/Archives/edgar/data/${cik}/${String(r.accession).replace(/-/g, '')}/`, published_at: r.filed || undefined,
                    content: `On ${r.tx_date || 'an unstated date'} ${p.name} ${CODES[r.code] || `made a transaction (code ${r.code})`} ${num(r.shares)} ${r.security || 'shares'} of ${r.issuer_symbol || r.issuer_cik}${r.price ? ` at ${price(r.price)} a share (${money(Number(r.shares) * Number(r.price))})` : ''}${r.shares_after != null ? `; ${num(r.shares_after)} held after` : ''}${r.direct === 'I' ? `, held indirectly${r.nature ? ` (${r.nature})` : ''}` : ''}${r.plan_10b5_1 ? '; under a 10b5-1 trading plan' : ''}.` });
            }
            const signals = await db.prepare('SELECT * FROM trade_insider_signals WHERE person_id = ? ORDER BY on_date DESC LIMIT 5').all(p.id);
            for (const s of signals) {
                add({ source_type: 'trade.signal', source_id: s.id, title: `Trade's signal: ${SIGNALS[s.kind] || s.kind} (${s.issuer_symbol || s.issuer_cik}, ${s.on_date})`, url: `https://openvibe.trade/signals`,
                    published_at: s.on_date, content: `Read from the filings on ${s.on_date}: ${SIGNALS[s.kind] || s.kind} in ${s.issuer_symbol || s.issuer_cik}${s.value_usd != null ? `, ${money(s.value_usd)}` : ''}.` });
            }
        } else {
            const m = await db.prepare('SELECT * FROM trade_congress_members WHERE id = ?').get(Number(subject.key));
            if (!m) return null;
            const sd = String(m.state_dst || '');
            const district = /^[A-Z]{2}\d{2}$/.test(sd) ? (sd.slice(2) === '00' ? `${sd.slice(0, 2)}, at large` : `${sd.slice(0, 2)}-${sd.slice(2)}`) : sd;
            const seat = m.chamber === 'senate' ? `Senator${sd ? ` for ${sd}` : ''}` : `Member of the House for ${district}`;
            person = { name: m.name, kind: 'congress', role: seat };
            const trades = await db.prepare(`SELECT t.*, f.filed, f.url FROM trade_congress_trades t JOIN trade_congress_filings f ON f.doc_id = t.doc_id
                WHERE t.member_id = ? ORDER BY t.traded_on DESC NULLS LAST, t.doc_id DESC, t.row_no LIMIT 20`).all(m.id);
            for (const t of trades) {
                const late = t.traded_on && t.filed ? Math.round((Date.parse(t.filed) - Date.parse(t.traded_on)) / DAY) : null;
                add({ source_type: 'trade.congress_report', source_id: `${t.doc_id}:${t.row_no}`, title: `${m.name}'s periodic transaction report filed ${t.filed}`, url: t.url, published_at: t.filed,
                    content: `${m.name} (${seat}) reported a ${KINDS[t.kind] || t.kind} of ${t.asset}${t.symbol ? ` (${t.symbol})` : ''} on ${t.traded_on || 'an unstated date'}, ${t.amount_text || 'amount not stated'}${t.held_by ? `, held by ${({ SP: 'their spouse', JT: 'jointly', DC: 'a dependent child' })[t.held_by] || t.held_by}` : ''}; filed ${t.filed}${late != null && late > 45 ? `, ${late} days after the trade (the STOCK Act allows 45)` : ''}.` });
            }
        }
        for (const n of await news(subject.kind, subject.key)) {
            add({ source_type: 'trade.news', source_id: n.url, title: `${n.title} (${n.source_host || 'news'})`, url: n.url, published_at: n.published || undefined, content: n.snippet || n.title });
        }
        if (sources.length < 2) return null;
        const hash = crypto.createHash('sha256').update(JSON.stringify([FORMAT, person, sources.map((s) => [s.source_id, s.content])])).digest('hex');
        return { input: { person, sources }, refs: sources.map((s) => ({ title: String(s.title).slice(0, 200), url: s.url || null })), hash };
    }

    /** One dossier: asked only when the inputs changed. → { made, skipped?, reason? } */
    async function make(subject) {
        if (!ai || !ai.enabled) return { made: false, reason: 'ai off' };
        const prepared = await inputsFor(subject);
        if (!prepared) return { made: false, reason: 'too little' };
        const last = await q.latest.get(subject.kind, subject.key);
        if (last && last.inputs_hash === prepared.hash) return { made: false, reason: 'unchanged' };
        const r = await ai.run(prepared.input, { workflow: WORKFLOW, latency: 'background', idempotencyKey: `dossier:${subject.kind}:${subject.key}:${prepared.hash.slice(0, 24)}` });
        if (!r || r.stub || !r.output) return { made: false, reason: 'no answer' };
        const out = r.output;
        const gaps = Array.isArray(out.gaps) ? out.gaps.map((g) => String(g).slice(0, 300)).slice(0, 20) : [];
        const facts = [];
        const surname = surnameOf(prepared.input.person.name);
        const said = (n) => `${prepared.input.sources[n].title}\n${prepared.input.sources[n].content || ''}`;
        const everything = prepared.input.sources.map((s, n) => said(n)).join('\n');
        for (const f of Array.isArray(out.facts) ? out.facts : []) {
            const text = byName(withoutLeadDate(String((f && f.text) || '').slice(0, 500)), surname);
            const cites = [...new Set((Array.isArray(f && f.citations) ? f.citations : []).filter((n) => Number.isInteger(n) && n >= 0 && n < prepared.refs.length))];
            if (!text) continue;
            if (!cites.length) { gaps.push(`Left out (no source cited): ${text.slice(0, 200)}`); continue; }
            if (!grounded(text, cites.map(said).join('\n'))) { gaps.push(`Left out (a number its sources do not state): ${text.slice(0, 200)}`); continue; }
            if (changesToItself(text)) { gaps.push(`Left out (a change to the same number): ${text.slice(0, 200)}`); continue; }
            // Sizes: a negative amount (grounding.js reads its sign) is compared with earlier facts by its size, as before.
            const nums = new Set(amounts(text).map(Math.abs).filter((v) => v > 10));
            const date = f.date ? String(f.date).slice(0, 40) : null;
            const kinds = cites.map((n) => prepared.input.sources[n].source_type);
            if (facts.some((g) => repeats({ date, nums, cites, kinds }, g))) {
                gaps.push(`Left out (repeats an earlier fact): ${text.slice(0, 200)}`);
                continue;
            }
            facts.push({ text, date, sources: cites, nums, kinds });
        }
        for (const f of facts) { delete f.nums; delete f.kinds; }
        // The summary keeps the sentences whose amounts some source states.
        const summary = sentences(String(out.summary || '').trim().slice(0, 1500))
            .map((s) => byName(s, surname)).filter((s) => { if (grounded(s, everything) && !changesToItself(s)) return true; gaps.push(`Left out of the summary (a number no source states): ${s.slice(0, 200)}`); return false; })
            .join(' ').trim();
        if (!summary && !facts.length) return { made: false, reason: 'empty' };
        if (ADVICE_RE.test(summary) || facts.some((f) => ADVICE_RE.test(f.text))) {
            log.warn(`[Trade] dossier for ${subject.kind} ${subject.key} refused: it read as advice`);
            return { made: false, reason: 'advice' };
        }
        await q.insert.run(newId('tds', store.now()), subject.kind, subject.key, summary, JSON.stringify(facts), JSON.stringify(prepared.refs), JSON.stringify(gaps.slice(0, 20)),
            prepared.hash, r.runId || null, r.model || null, store.now());
        return { made: true };
    }

    async function tick({ perTick = 2, perDay = 40 } = {}) {
        const out = { made: 0, skipped: 0, failed: 0 };
        if (!ai || !ai.enabled) return out;
        const left = perDay - (await q.today.get(store.now() - DAY)).n;
        if (left <= 0) return out;
        for (const s of await due(Math.min(perTick, left))) {
            try {
                const r = await make(s);
                if (r.made) out.made++; else out.skipped++;
            } catch (err) { out.failed++; log.warn(`[Trade] dossier for ${s.kind} ${s.key}: ${err.message}`); }
        }
        return out;
    }

    const parse = (v, d) => { if (v == null) return d; if (typeof v !== 'string') return v; try { return JSON.parse(v); } catch { return d; } };
    /** The newest dossier, its amounts checked again against what Trade holds now (a failed read throws: nothing is shown). */
    async function latest(kind, key) {
        const r = await q.latest.get(kind, String(key));
        if (!r) return null;
        const refs = parse(r.sources, []);
        // No sources now (the person gone, too little left) grounds nothing: every amount is left out.
        const prepared = await inputsFor({ kind, key: String(key) });
        const given = prepared ? prepared.input.sources : [];
        const said = (n) => (given[n] ? `${given[n].title}\n${given[n].content || ''}` : '');
        const everything = given.map((s, n) => said(n)).join('\n');
        const same = Boolean(prepared) && r.inputs_hash === prepared.hash;
        const own = (f) => (same ? (Array.isArray(f.sources) ? f.sources : []).map(said).join('\n') : everything);
        const summary = sentences(r.summary).filter((s) => grounded(s, everything)).join(' ').trim();
        const facts = parse(r.facts, []).filter((f) => f && grounded(String(f.text || ''), own(f)))
            .map((f) => ({ text: f.text, date: f.date, sources: (f.sources || []).map((n) => refs[n]).filter(Boolean) }));
        if (!summary && !facts.length) return null;
        return { summary, gaps: parse(r.gaps, []), model: r.model, created_at: iso(r.created_at), ai_written: true, reviewed: false, facts };
    }

    return { due, inputsFor, make, tick, latest, WORKFLOW };
}

module.exports = { createDossiers, WORKFLOW };
