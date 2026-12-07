'use strict';
/**
 * openvibe-sdk/data-rights as if we had a signed agreement with a source: its data may be kept, shown and passed on. For the tests of an engine whose
 * source is not cleared today (stock prices). test/data-rights.test.js proves what the real terms do.
 */
const real = require('openvibe-sdk/data-rights');
const agreedWith = (...ids) => {
    const ours = (id) => ids.includes(String(id == null ? '' : id).split(':')[0]);
    return { ...real, may: (id, use) => ours(id) || real.may(id, use), why: (id, use) => (ours(id) ? '' : real.why(id, use)), allowed: (use) => [...new Set([...real.allowed(use), ...ids])], keepMs: (id) => (ours(id) ? Infinity : real.keepMs(id)) };
};
module.exports = { agreedWith };
