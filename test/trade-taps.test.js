'use strict';
// Trade's links are easy to tap on a phone (12-16, UI notes #504, #771, #818, #1115, #1116, #1187, #1492, #1540-#1544,
// #1566, #1567: links under 28 px tall on 390 px phones): on a touch screen the Congress and insider table links, the
// Congress filter chips and the pagination links reach 44 px of tap through an invisible ::after, and nothing moves.
// UI note #1585: a euro rate card never runs past its column at 768 px.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'trade.css'), 'utf8');
const coarse = [...css.matchAll(/@media \(pointer: coarse\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]).join('\n');

assert.match(coarse, /\.pp-table td a \{ position: relative; \}/);
assert.match(coarse, /\.pp-table td a::after \{ content: ''; position: absolute; left: 0; right: 0; top: -10px; bottom: -10px; \}/);
assert.match(coarse, /\.cg-chip \{ position: relative; \}/);
assert.match(coarse, /\.cg-chip::after \{ content: ''; position: absolute; left: 0; right: 0; top: -4px; bottom: -4px; \}/);
assert.match(coarse, /\.ov-pagination a \{ position: relative; \}/);
assert.match(coarse, /\.ov-pagination a::after \{ content: ''; position: absolute; left: 0; right: 0; top: -10px; bottom: -10px; \}/);
// The existing rules still stand (a.tr-more, p.tr-card-top a, table.data a, .mk-table td a, a.cite).
assert.match(coarse, /\.tr-more::after \{[^}]*top: -10px; bottom: -10px; \}/);
assert.match(coarse, /\.tr-card-top a::after \{[^}]*top: -9px; bottom: -9px; \}/);
assert.match(coarse, /table\.data a \{ display: inline-block; min-height: 44px; \}/);
assert.match(coarse, /\.mk-table td a::after \{[^}]*top: -10px; bottom: -10px; \}/);
assert.match(coarse, /a\.cite::after \{[^}]*top: -13px; bottom: -13px; \}/);
// UI note #1585: the rate grid and its cards stay inside their column, and closed details lay nothing out.
assert.match(css, /\.tr-rates \{ min-width: 0; max-width: 100%; \}/);
assert.match(css, /\.tr-rate \{ max-width: 100%; overflow-wrap: anywhere; \}/);
assert.match(css, /\.tr-more-rates:not\(\[open\]\) > \.tr-rates \{ display: none; \}/);
console.log('trade-taps: table links, chips, pagination and rate cards are easy on a phone and stay inside the page');
