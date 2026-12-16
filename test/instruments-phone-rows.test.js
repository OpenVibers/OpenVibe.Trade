'use strict';
// The instruments table fits a phone (12-16, Codex's UI note #1280: at 390 px the Latest column was a sliver past the
// screen's edge). Kind and Exchange fold under the name as one small line, and Latest's label goes under its figure.
// Measured on production's /instruments at 390 px with this markup and CSS: the table is 358 px wide (828 before).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const views = require('../server/render/views');
const urls = { path: { instrument: (i) => `/i/${i.symbol}` } };
const html = String(views.instrumentsTable({ instruments: [{ id: 1, symbol: 'ORKA', name: 'Oruka Therapeutics, Inc.', kind: 'equity', exchange: 'Nasdaq' }], urls }));
assert.match(html, /<table tabindex="0" class="data it-table">/);
assert.match(html, /<th scope="col" class="it-kind">Kind<\/th><th scope="col" class="it-exch">Exchange<\/th>/);
assert.match(html, /Oruka Therapeutics, Inc\.<span class="it-sub muted">equity · Nasdaq<\/span>/);
const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'trade.css'), 'utf8');
assert.match(css, /\.it-sub \{ display: none; \}/);
assert.match(css, /@media \(max-width: 600px\) \{\s*table\.data \.it-kind, table\.data \.it-exch \{ display: none; \}/);
assert.match(css, /table\.it-table td\.num \.muted \{ display: block; font-size: \.8rem; \}/);
console.log('instruments-phone-rows: the table fits a phone');
