'use strict';
// /filings on a phone (12-22, UI note #1117): the form counts wrapped into a wall of chip rows before the first
// filing. Now the filter is a labelled nav and one sideways strip at phone width, so the newest filings stay
// one row below the heading while every form and count is still reachable.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const views = require('../server/render/views');
const urls = { path: { instrument: (i) => `/i/${i.symbol}` } };
const counts = ['10-K', '10-Q', '8-K', '424B2', 'S-1', 'DEF 14A', '4', '3', '5', '13F-HR'].map((form, i) => ({ form_type: form, count: 50 - i }));
const html = String(views.filingsPage({
    docs: [{ instrument: { symbol: 'ACME' }, document: { id: 'doc_1', form_type: '8-K', title: 'ACME CORP', published_at: '2026-12-21T10:00:00Z', retrieved_at: '2026-12-21T10:01:00Z' } }],
    pager: { page: 1, pages: 1 }, form: null, counts, urls,
}));
assert.match(html, /<nav class="tr-form-filter" aria-label="Filings by form"><p class="muted">By form, the last 7 days:<\/p><ul class="tr-chips">/);
assert.ok(html.indexOf('class="tr-form-filter"') < html.indexOf('<ul class="docs">'), 'the filter stays above the filings');
for (const c of counts) assert.ok(html.includes(`${c.form_type}<span class="tr-n"><span class="sr-only">: </span>${c.count}</span></a>`), `${c.form_type} count stays reachable`);
const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'trade.css'), 'utf8');
const phone = [...css.matchAll(/@media \(max-width: 600px\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]).join('\n');
assert.match(phone, /\.tr-form-filter \.tr-chips \{[^}]*flex-wrap: nowrap; overflow-x: auto;/);
assert.match(phone, /\.tr-form-filter \.tr-chips li \{ flex: none; scroll-snap-align: start; \}/);
assert.match(css, /\.tr-form-filter > p \{ margin: 8px 0 0; \}/);
console.log('filings-phone: form filters are one compact strip above the filings at phone width');
