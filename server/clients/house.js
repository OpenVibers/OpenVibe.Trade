'use strict';
/**
 * The House Clerk's financial disclosures (12-04; domain/congress.js): the year's index of every disclosure (a zip with
 * one XML file) and each periodic transaction report as text (the PDF read by poppler's pdftotext, -layout keeps the
 * columns). Calls are spaced a second apart; the Clerk publishes no rate, so Trade stays slow.
 *
 *   index(year)        [{ doc_id, prefix, first, last, suffix, state_dst, type, filed }] (type P is a transaction report)
 *   report(year, id)   the report's text ('' for a scanned paper report)
 *   reportUrl(year, id)
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { execFile } = require('child_process');

const BASE = 'https://disclosures-clerk.house.gov/public_disc';

/** The files of a zip, by name (stored or deflated entries; sizes from the central directory). */
function unzip(buf) {
    const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (eocd < 0) throw new Error('not a zip');
    const count = buf.readUInt16LE(eocd + 10);
    let p = buf.readUInt32LE(eocd + 16);
    const out = {};
    for (let i = 0; i < count; i++) {
        if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad zip directory');
        const method = buf.readUInt16LE(p + 10);
        const csize = buf.readUInt32LE(p + 20);
        const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
        const local = buf.readUInt32LE(p + 42);
        const name = buf.subarray(p + 46, p + 46 + nlen).toString('utf8');
        const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
        const data = buf.subarray(start, start + csize);
        out[name] = method === 8 ? zlib.inflateRawSync(data) : method === 0 ? Buffer.from(data) : null;
        p += 46 + nlen + elen + clen;
    }
    return out;
}

const tag = (block, name) => { const m = block.match(new RegExp(`<${name}>([^<]*)</${name}>`)); return m ? m[1].trim() : ''; };
const ymd = (mdy) => { const m = String(mdy || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };

/** The index XML's members, every filing type. */
function parseIndex(xml) {
    const out = [];
    for (const m of String(xml || '').matchAll(/<Member>([\s\S]*?)<\/Member>/g)) {
        const b = m[1];
        const docId = tag(b, 'DocID');
        if (!/^\d{1,12}$/.test(docId)) continue;
        out.push({ doc_id: docId, prefix: tag(b, 'Prefix'), first: tag(b, 'First'), last: tag(b, 'Last'), suffix: tag(b, 'Suffix'),
            state_dst: tag(b, 'StateDst').toUpperCase(), type: tag(b, 'FilingType'), filed: ymd(tag(b, 'FilingDate')), year: Number(tag(b, 'Year')) || null });
    }
    return out;
}

/** poppler's pdftotext -layout over a temporary copy of the PDF. */
async function pdfText(buf, { bin = 'pdftotext', timeoutMs = 20_000 } = {}) {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'trade-ptr-'));
    const file = path.join(dir, 'report.pdf');
    try {
        await fs.promises.writeFile(file, buf);
        return await new Promise((resolve, reject) => {
            execFile(bin, ['-layout', '-enc', 'UTF-8', file, '-'], { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
        });
    } finally {
        await fs.promises.rm(dir, { recursive: true, force: true });
    }
}

function createHouse({ config, fetchImpl = fetch, toText = null, now = Date.now } = {}) {
    const ua = (config && config.sec && config.sec.userAgent) || 'OpenVibe.Trade';
    const bin = (config && config.congress && config.congress.pdftotext) || 'pdftotext';
    let last = 0;
    async function get(url) {
        const wait = last + 1000 - now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        last = now();
        const res = await fetchImpl(url, { headers: { 'User-Agent': ua, Accept: '*/*' }, signal: AbortSignal.timeout(30_000) });
        if (!res.ok) throw new Error(`House Clerk ${res.status} for ${url.replace(BASE, '')}`);
        return Buffer.from(await res.arrayBuffer());
    }
    const reportUrl = (year, id) => `${BASE}/ptr-pdfs/${Number(year)}/${encodeURIComponent(id)}.pdf`;
    return {
        reportUrl,
        async index(year) {
            const files = unzip(await get(`${BASE}/financial-pdfs/${Number(year)}FD.zip`));
            const name = Object.keys(files).find((n) => /\.xml$/i.test(n));
            if (!name || !files[name]) throw new Error('the index has no XML');
            return parseIndex(files[name].toString('utf8').replace(/^﻿/, ''));
        },
        async report(year, id) {
            const pdf = await get(reportUrl(year, id));
            return toText ? toText(pdf) : pdfText(pdf, { bin });
        },
    };
}

module.exports = { createHouse, parseIndex, unzip, pdfText, ymd };
