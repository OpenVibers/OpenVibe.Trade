'use strict';
// The AI brief's citations are 44 px tall to tap on a phone (12-16, Codex's UI note #1459: [1] was 16 x 18 px on
// /i/AAME). Measured in Chrome at 390 px with touch: a tap 15 px above or below a citation now lands on it.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'trade.css'), 'utf8');
const coarse = [...css.matchAll(/@media \(pointer: coarse\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]).join('\n');
assert.match(coarse, /a\.cite \{ position: relative; display: inline-block; \}/);
assert.match(coarse, /a\.cite::after \{ content: ''; position: absolute; left: -6px; right: -6px; top: -13px; bottom: -13px; \}/);
console.log('cite-taps: citations are easy to tap on a phone');
