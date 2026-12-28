'use strict';
/**
 * What else OpenVibe has on a page's subject, printed by the server so the links are in the HTML a crawler reads
 * (openvibe-shared/related: the same cards ov-related.js draws after the page loads). It never waits long, never
 * throws, and prints nothing for a page that is not public. ctx.relatedFetch is a test's stand-in for the network.
 */
const related = require('openvibe-shared/related');
const ovServe = require('openvibe-shared/serve');

const SITE = 'openvibe.trade';

async function elsewhere(ctx, { q, decision, here }) {
    if (!q || /noindex/i.test(String((decision && decision.robots) || ''))) return '';
    const items = await related.search(q, { site: SITE, here, limit: 6, ...(ctx.relatedFetch ? { fetch: ctx.relatedFetch } : {}) });
    return related.render({ items, q, site: SITE, css: ovServe.url('ov-related.css') });
}

module.exports = { elsewhere };
