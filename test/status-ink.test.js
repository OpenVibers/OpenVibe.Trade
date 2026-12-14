'use strict';
// Rising and falling words wear the theme's status ink (12-13, UI note #937, Bright: market changes and "Bought on the
// market" were a fixed #30a46c, 2.97:1 on white, and the falling ones #e5484d, 3.9:1). The theme's --success-text and
// --danger-text read at 4.5:1 or better on every built-in theme's page and card; the old colours stay as fallbacks.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
for (const f of ['server/render/markets.js', 'server/render/people.js']) {
    const src = read(f);
    assert.ok(!/color:\s*#(30a46c|e5484d)\b/i.test(src), `${f}: no words in a fixed green or red`);
}
assert.match(read('server/render/markets.js'), /\.mk-up\{color:var\(--success-text,#30a46c\)/, 'a market that rose: the theme\'s success ink');
assert.match(read('server/render/markets.js'), /\.mk-down\{color:var\(--danger-text,#e5484d\)/, 'one that fell: the theme\'s danger ink');
assert.match(read('server/render/people.js'), /tr\.is-buy td:nth-child\(4\)\{color:var\(--success-text,#30a46c\)\}/, 'Bought on the market: the success ink');
assert.match(read('server/render/people.js'), /tr\.is-sell td:nth-child\(4\)\{color:var\(--danger-text,#e5484d\)\}/, 'Sold on the market: the danger ink');

// The theme's inks read on its page and its cards.
let themes = [];
try { themes = require('openvibe-shared/builtin-themes').BUILTIN_THEMES || []; } catch { themes = []; }
const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
const hex = (h) => { h = String(h || '').trim().replace('#', ''); if (!/^[0-9a-f]{6}$/i.test(h)) return null; return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); };
const Y = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
const low = [];
for (const t of themes) {
    const v = t.variables || {};
    for (const ink of ['--success-text', '--danger-text']) {
        for (const bg of ['--bg-primary', '--bg-card']) {
            const a = hex(v[ink]), b = hex(v[bg]);
            if (!a || !b) continue;
            const [x, y] = [Y(a), Y(b)].sort((m, n) => n - m);
            const r = (x + 0.05) / (y + 0.05);
            if (r < 4.5) low.push(`${t.id} ${ink} on ${bg} ${r.toFixed(2)}:1`);
        }
    }
}
assert.deepStrictEqual(low, [], `status ink under 4.5:1:\n${low.join('\n')}`);
console.log(`status ink: rising and falling words wear the theme's inks (${themes.length} built-in themes read at 4.5:1 or better)`);
