'use strict';
/**
 * Funds (12-04; migration 0014): well-known managers' quarterly holdings from SEC Form 13F, read from EDGAR
 * (clients/edgar.js filings/files/file), each report as filed with the rows of one security added together, what changed
 * from the quarter before, and each CUSIP's ticker from OpenFIGI (clients/openfigi.js).
 *
 *   tick(n)              up to n funds not checked in 12 hours: their two newest 13F-HR reports read if new
 *   readReport(fund, f)  one report: its cover (period, total) and its information table
 *   list(), fund(ref), holders(ticker), parseInfoTable(xml), parseCover(xml)
 *
 * Values are the dollars each report states at its quarter's end (reports filed before 2023 stated thousands).
 */
const { parseXml } = require('./form4');

// Verified against SEC's submissions record on 2026-12-04 (each CIK's own name there).
const FUNDS = Object.freeze([
    ['1067983', 'Berkshire Hathaway', 'Warren Buffett'], ['1350694', 'Bridgewater Associates', 'Ray Dalio'], ['1697748', 'ARK Investment Management', 'Cathie Wood'],
    ['1336528', 'Pershing Square', 'Bill Ackman'], ['1649339', 'Scion Asset Management', 'Michael Burry'], ['1037389', 'Renaissance Technologies', 'founded by Jim Simons'],
    ['1423053', 'Citadel Advisors', 'Ken Griffin'], ['1029160', 'Soros Fund Management', 'George Soros'], ['1167483', 'Tiger Global Management', 'Chase Coleman'],
    ['1536411', 'Duquesne Family Office', 'Stanley Druckenmiller'], ['1656456', 'Appaloosa', 'David Tepper'], ['1040273', 'Third Point', 'Dan Loeb'],
    ['1079114', 'Greenlight Capital', 'David Einhorn'], ['1061768', 'Baupost Group', 'Seth Klarman'], ['921669', 'Icahn', 'Carl Icahn'],
    ['1709323', 'Himalaya Capital', 'Li Lu'], ['1549575', 'Dalal Street', 'Mohnish Pabrai'], ['1569205', 'Fundsmith', 'Terry Smith'],
    ['1135730', 'Coatue Management', 'Philippe Laffont'], ['1061165', 'Lone Pine Capital', 'Stephen Mandel'], ['1103804', 'Viking Global Investors', 'Andreas Halvorsen'],
    ['1179392', 'Two Sigma Investments', 'John Overdeck and David Siegel'], ['1009207', 'D. E. Shaw', 'David Shaw'], ['1791786', 'Elliott Investment Management', 'Paul Singer'],
    ['1517137', 'Starboard Value', 'Jeff Smith'], ['1418814', 'ValueAct', 'Mason Morfit'], ['1166559', 'Gates Foundation Trust', 'the Gates Foundation'],
    ['1096343', 'Markel Group', 'Tom Gayner'], ['949509', 'Oaktree Capital', 'Howard Marks'], ['1112520', 'Akre Capital', 'Chuck Akre'],
    ['1358706', 'Abrams Capital', 'David Abrams'], ['934639', 'Maverick Capital', 'Lee Ainslie'], ['1345471', 'Trian Fund Management', 'Nelson Peltz'],
    ['1035674', 'Paulson & Co', 'John Paulson'], ['1138995', 'Glenview Capital', 'Larry Robbins'], ['1581811', 'Egerton Capital', 'John Armitage'],
    ['1034524', 'Polen Capital', 'Dan Davidowitz'],
].map(([cik, label, manager]) => ({ cik: cik.padStart(10, '0'), label, manager })));
const EVERY_MS = 12 * 3_600_000;
const slugOf = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'fund';
const local = (n) => String(n || '').split(':').pop();
const kidL = (n, name) => (n ? n.kids.find((k) => local(k.name) === name) : null) || null;
const textL = (n, name) => { const k = kidL(n, name); return k ? k.text.trim() : ''; };
const num = (v) => { const x = Number(String(v || '').replace(/,/g, '')); return Number.isFinite(x) ? x : null; };
const mdY = (v) => { const m = String(v || '').match(/^(\d{2})-(\d{2})-(\d{4})$/); return m ? `${m[3]}-${m[1]}-${m[2]}` : (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : null); };

/** All infoTable rows, added together per security (CUSIP, class, put/call): shares and dollars. */
function parseInfoTable(xml, { thousands = false } = {}) {
    const root = parseXml(String(xml || '').replace(/^﻿/, ''));
    const table = root.kids.find((k) => local(k.name) === 'informationTable');
    if (!table) throw new Error('no information table');
    const by = new Map();
    for (const row of table.kids.filter((k) => local(k.name) === 'infoTable')) {
        const cusip = textL(row, 'cusip').toUpperCase();
        if (!/^[0-9A-Z]{9}$/.test(cusip)) continue;
        const amt = kidL(row, 'shrsOrPrnAmt');
        const key = `${cusip}|${textL(row, 'titleOfClass').toUpperCase().slice(0, 60)}|${textL(row, 'putCall').toUpperCase()}`;
        const value = (num(textL(row, 'value')) || 0) * (thousands ? 1000 : 1);
        const shares = num(textL(amt, 'sshPrnamt'));
        const g = by.get(key) || { cusip, title_class: textL(row, 'titleOfClass').toUpperCase().slice(0, 60), put_call: textL(row, 'putCall').toUpperCase(), issuer_name: textL(row, 'nameOfIssuer').slice(0, 200), shares: 0, share_type: textL(amt, 'sshPrnamtType') || null, value: 0 };
        g.value += value; g.shares += shares || 0;
        by.set(key, g);
    }
    return [...by.values()].sort((a, b) => b.value - a.value);
}
/** The cover page: the quarter's end, the total and the count it states. */
function parseCover(xml) {
    const s = String(xml || '');
    const pick = (tag) => (s.match(new RegExp(`<(?:\\w+:)?${tag}>([^<]*)<`)) || [])[1] || null;
    return { period: mdY(pick('periodOfReport') || pick('reportCalendarOrQuarter')), value_total: num(pick('tableValueTotal')), entries: num(pick('tableEntryTotal')) };
}

function createFunds({ store, edgar = null, figi = null, log = console, funds = FUNDS }) {
    const { db } = store;
    const q = {
        fund: db.prepare(`INSERT INTO trade_funds (cik, name, label, manager, slug, checked_at, updated_at) VALUES (@cik, @name, @label, @manager, @slug, @checked, @at)
            ON CONFLICT (cik) DO UPDATE SET name = COALESCE(NULLIF(@name, ''), trade_funds.name), label = @label, manager = @manager, slug = @slug, checked_at = COALESCE(@checked, trade_funds.checked_at), updated_at = @at`),
        report: db.prepare(`INSERT INTO trade_fund_reports (accession, cik, form, period, filed, value_total, positions, read_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (accession) DO NOTHING RETURNING accession`),
        position: db.prepare(`INSERT INTO trade_fund_positions (accession, cusip, title_class, put_call, issuer_name, shares, share_type, value) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`),
        have: db.prepare('SELECT 1 FROM trade_fund_reports WHERE accession = ?'),
        mapped: db.prepare('SELECT cusip FROM trade_cusip_map WHERE cusip = ?'),
        map: db.prepare(`INSERT INTO trade_cusip_map (cusip, ticker, name, source, looked_up_at) VALUES (?, ?, ?, 'openfigi', ?) ON CONFLICT (cusip) DO UPDATE SET ticker = EXCLUDED.ticker, name = EXCLUDED.name, looked_up_at = EXCLUDED.looked_up_at`),
    };
    const meta = (cik) => funds.find((f) => f.cik === cik);

    async function seed() {
        for (const f of funds) await q.fund.run({ cik: f.cik, name: '', label: f.label, manager: f.manager, slug: slugOf(f.label), checked: null, at: store.now() });
    }

    /** One report: the cover and the information table, written together; then its CUSIPs mapped. */
    async function readReport(fund, f) {
        if (await q.have.get(f.accession)) return { read: 0 };
        const names = await edgar.files(fund.cik, f.accession);
        const tableName = names.find((n) => /\.xml$/i.test(n) && !/^primary_doc\.xml$/i.test(n));
        if (!tableName) return { read: 0, skipped: 'no information table' };
        const cover = names.includes('primary_doc.xml') ? parseCover(await edgar.file(fund.cik, f.accession, 'primary_doc.xml')) : {};
        const rows = parseInfoTable(await edgar.file(fund.cik, f.accession, tableName), { thousands: String(f.filed) < '2023-01-03' });
        const period = cover.period || f.period || f.filed;
        await store.tx(async () => {
            const made = await q.report.get(f.accession, fund.cik, f.form, period, f.filed, cover.value_total != null ? cover.value_total * (String(f.filed) < '2023-01-03' ? 1000 : 1) : rows.reduce((a, r) => a + r.value, 0), rows.length, store.now());
            if (!made) return;
            for (const r of rows) await q.position.run(f.accession, r.cusip, r.title_class, r.put_call, r.issuer_name, r.shares, r.share_type, r.value);
        });
        await mapCusips(rows.filter((r) => !r.put_call).map((r) => r.cusip));
        return { read: 1, positions: rows.length };
    }
    async function mapCusips(cusips) {
        if (!figi) return 0;
        const fresh = [];
        for (const c of [...new Set(cusips)]) if (!await q.mapped.get(c)) fresh.push(c);
        if (!fresh.length) return 0;
        try {
            const got = await figi.map(fresh);
            for (const c of fresh) await q.map.run(c, got[c] ? got[c].ticker : null, got[c] ? got[c].name : null, store.now());
        } catch (err) { log.warn('[Trade] OpenFIGI:', err.message); }
        return fresh.length;
    }

    /** Up to n funds not checked in 12 hours: their two newest 13F-HR reports, read when new. */
    async function tick(n = 3) {
        const out = { checked: 0, read: 0, failed: 0 };
        if (!edgar) return out;
        await seed();
        const due = await db.prepare('SELECT * FROM trade_funds WHERE checked_at IS NULL OR checked_at < ? ORDER BY checked_at NULLS FIRST, cik LIMIT ?').all(store.now() - EVERY_MS, n);
        for (const fund of due) {
            try {
                const { name, recent } = await edgar.filings(fund.cik);
                const reports = recent.filter((f) => f.form === '13F-HR').slice(0, 2);
                for (const f of reports) out.read += (await readReport(fund, f)).read;
                const m = meta(fund.cik) || fund;
                await q.fund.run({ cik: fund.cik, name, label: m.label, manager: m.manager, slug: slugOf(m.label), checked: store.now(), at: store.now() });
                out.checked++;
            } catch (err) { out.failed++; log.warn(`[Trade] 13F for ${fund.cik}: ${err.message}`); await db.prepare('UPDATE trade_funds SET checked_at = ? WHERE cik = ?').run(store.now() - EVERY_MS + 3_600_000, fund.cik); }
        }
        return out;
    }

    // ── Reads ──
    const latestTwo = (cik) => db.prepare('SELECT * FROM trade_fund_reports WHERE cik = ? ORDER BY period DESC, filed DESC LIMIT 2').all(cik);
    async function list() {
        const rows = await db.prepare(`SELECT f.*, r.accession, r.period, r.filed, r.value_total, r.positions FROM trade_funds f
            LEFT JOIN LATERAL (SELECT * FROM trade_fund_reports r WHERE r.cik = f.cik ORDER BY period DESC, filed DESC LIMIT 1) r ON true
            ORDER BY r.value_total DESC NULLS LAST, f.label`).all();
        const out = [];
        for (const f of rows) {
            const top = f.accession ? await db.prepare(`SELECT p.issuer_name, p.value, m.ticker FROM trade_fund_positions p LEFT JOIN trade_cusip_map m ON m.cusip = p.cusip
                WHERE p.accession = ? AND p.put_call = '' ORDER BY p.value DESC LIMIT 3`).all(f.accession) : [];
            out.push({ cik: f.cik, label: f.label, manager: f.manager, slug: f.slug, name: f.name, period: f.period || null, filed: f.filed || null,
                value_usd: f.value_total == null ? null : Number(f.value_total), positions: f.positions || 0, top: top.map((t) => ({ name: t.issuer_name, ticker: t.ticker, value_usd: Number(t.value) })) });
        }
        return out;
    }

    async function fund(ref) {
        const r = String(ref || '');
        const cik = (r.match(/^(\d{1,10})(?:-|$)/) || [])[1];
        const f = cik ? await db.prepare('SELECT * FROM trade_funds WHERE cik = ?').get(cik.padStart(10, '0')) : null;
        if (!f) return null;
        const [latest, previous] = await latestTwo(f.cik);
        const rowsOf = async (rep) => (rep ? await db.prepare(`SELECT p.*, m.ticker FROM trade_fund_positions p LEFT JOIN trade_cusip_map m ON m.cusip = p.cusip WHERE p.accession = ? ORDER BY p.value DESC`).all(rep.accession) : []);
        const now = await rowsOf(latest);
        const before = await rowsOf(previous);
        const keyOf = (x) => `${x.cusip}|${x.title_class}|${x.put_call}`;
        const was = new Map(before.map((x) => [keyOf(x), x]));
        const total = now.reduce((a, x) => a + Number(x.value), 0);
        const positions = now.map((x) => {
            const b = was.get(keyOf(x));
            const shares = x.shares == null ? null : Number(x.shares);
            const prev = b && b.shares != null ? Number(b.shares) : null;
            const change = !previous ? null : !b ? 'new' : shares > prev ? 'added' : shares < prev ? 'reduced' : 'same';
            return { cusip: x.cusip, ticker: x.ticker || null, name: x.issuer_name, title_class: x.title_class, put_call: x.put_call || null, shares, share_type: x.share_type, value_usd: Number(x.value),
                weight: total ? Math.round((Number(x.value) / total) * 10000) / 10000 : 0, change, shares_before: prev, shares_change_pct: prev ? Math.round(((shares - prev) / prev) * 1000) / 10 : null };
        });
        const nowKeys = new Set(now.map(keyOf));
        const sold = before.filter((x) => !nowKeys.has(keyOf(x))).map((x) => ({ cusip: x.cusip, ticker: x.ticker || null, name: x.issuer_name, shares_before: x.shares == null ? null : Number(x.shares), value_before_usd: Number(x.value) }));
        return {
            cik: f.cik, label: f.label, manager: f.manager, slug: f.slug, name: f.name,
            report: latest ? { accession: latest.accession, period: latest.period, filed: latest.filed, value_usd: Number(latest.value_total), positions: latest.positions,
                sec_url: `https://www.sec.gov/Archives/edgar/data/${Number(f.cik)}/${latest.accession.replace(/-/g, '')}/${latest.accession}-index.htm` } : null,
            previous: previous ? { period: previous.period, value_usd: Number(previous.value_total) } : null,
            positions, sold_out: sold,
        };
    }

    /** Which funds' newest reports hold this ticker. */
    async function holders(ticker) {
        const t = String(ticker || '').toUpperCase();
        if (!t) return [];
        const rows = await db.prepare(`SELECT f.cik, f.label, f.manager, f.slug, r.period, r.value_total, p.shares, p.value, p.title_class FROM trade_cusip_map m
              JOIN trade_fund_positions p ON p.cusip = m.cusip AND p.put_call = ''
              JOIN trade_fund_reports r ON r.accession = p.accession
              JOIN trade_funds f ON f.cik = r.cik
             WHERE m.ticker = ? AND r.accession = (SELECT r2.accession FROM trade_fund_reports r2 WHERE r2.cik = r.cik ORDER BY r2.period DESC, r2.filed DESC LIMIT 1)
             ORDER BY p.value DESC`).all(t);
        return rows.map((x) => ({ fund: { cik: x.cik, label: x.label, manager: x.manager, slug: x.slug }, period: x.period, shares: Number(x.shares), value_usd: Number(x.value),
            weight: x.value_total ? Math.round((Number(x.value) / Number(x.value_total)) * 10000) / 10000 : null }));
    }

    return { tick, seed, readReport, mapCusips, list, fund, holders, FUNDS: funds };
}

module.exports = { createFunds, parseInfoTable, parseCover, FUNDS };
