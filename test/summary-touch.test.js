'use strict';
// The observation summaries are 44 px on a touch screen (12-09, UI note #399: How to read this hit at 328 x 33).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'trade.css'), 'utf8');
const touch = css.slice(css.lastIndexOf('@media (pointer: coarse)'));
assert.match(touch, /\.obs-how > summary \{[^}]*min-height: 44px;/, 'How to read this');
assert.match(touch, /\.obs-details > summary \{ min-height: 44px; \}/, 'the observation details');
console.log('summary-touch: the observation summaries are 44 px on a touch screen: passed');
