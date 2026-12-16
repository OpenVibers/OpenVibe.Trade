'use strict';
// A market table's names are easy to tap on a phone (12-16, Codex's UI note #1331: on /crypto, Bitcoin, Tether and the
// rest were 24 px tall links). On a touch screen each name's tap reaches 10 px above and below it; nothing in the row
// moves (checked in Chrome at 390 px: a tap 8 px above or below a name now lands on it).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'trade.css'), 'utf8');
const coarse = css.slice(css.indexOf('@media (pointer: coarse)'));
assert.match(coarse, /\.mk-table td a \{ position: relative; \}/);
assert.match(coarse, /\.mk-table td a::after \{ content: ''; position: absolute; left: 0; right: 0; top: -10px; bottom: -10px; \}/);
console.log('market-table-taps: a market table\'s names reach 44 px of tap on a phone');
