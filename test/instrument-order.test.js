'use strict';
// The instrument page leads with its price (UI note #151, Codex 12-08 on BTC-USD at 390: the page opened on an empty
// Observations list and a sign-in prompt, the price and chart below the fold).
//   - the price comes before the sourced figures and the watch prompt;
//   - an instrument with no sourced figures keeps that section lower, after the watch prompt;
//   - with sourced figures, they come right after the price, before the watch prompt.
//   node test/instrument-order.test.js
const assert = require('assert');
const { instrumentPage } = require('../server/render/views');

const urls = { path: { instrumentJson: (i) => `/i/${i.symbol}.json`, instrument: (i) => `/i/${i.symbol}`, documentsFeed: (i) => `/i/${i.symbol}/documents.atom` } };
const base = (observations) => ({
    instrument: { symbol: 'ACME', name: 'Acme Corp', kind: 'equity', currency: 'USD', status: 'active' },
    aliases: [], observations, sources: [], documents: [], context: null, urls,
    price: { quote: null, points: [], range: '1d', symbol: 'ACME', kind: 'equity' },
});
const at = (page, needle) => { const i = page.indexOf(needle); assert.ok(i >= 0, `the page has ${needle}`); return i; };

const empty = String(instrumentPage(base([])));
assert.ok(at(empty, 'id="price-h"') < at(empty, 'id="personal-h"'), 'the price before the watch prompt');
assert.ok(at(empty, 'id="personal-h"') < at(empty, 'id="obs-h"'), 'no sourced figures: that section after the watch prompt');

const obs = [{ id: 'obs_1', metric: 'shares.outstanding', value: '1000', unit: 'shares', observed_at: '2026-12-09T00:00:00Z', retrieved_at: '2026-12-09T00:01:00Z',
    source: { key: 'test-feed', ref: 'a', url: null }, freshness: { stale: false } }];
const full = String(instrumentPage(base(obs)));
assert.ok(at(full, 'id="price-h"') < at(full, 'id="obs-h"'), 'the price before the sourced figures');
assert.ok(at(full, 'id="obs-h"') < at(full, 'id="personal-h"'), 'sourced figures right after the price, before the watch prompt');
// The one-tap buttons are kit.action forms: in a div, never a p, which a form would close early (12-16).
const signedIn = String(instrumentPage({ ...base(obs), viewer: { kind: 'user', subject: 'usr_1' }, watchlists: [], csrf: 'tok' }));
assert.ok(signedIn.includes('<div class="personal-actions">'), 'the watch and alert buttons sit in a div');
assert.ok(!/<p[^>]*>[^<]*<form/.test(signedIn), 'no form inside a p');
console.log('instrument-order: price first; sourced figures after it and before the watch prompt; an empty list lower down: passed');
