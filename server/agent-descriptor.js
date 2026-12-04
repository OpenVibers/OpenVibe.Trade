'use strict';
// What openvibe.trade tells an agent about itself (openvibe-shared/agent-layer): /.well-known/agent.json.
// Every field is something this site really serves: the bearer-token API, the pages that list what is
// known, llms.txt and the sitemap.
module.exports = {
    id: 'trade',
    name: 'OpenVibe.Trade',
    purpose: 'Markets and the people moving them, from public sources: insiders from SEC Form 4 (holdings, every buy and sale, portfolios, sell-off signals), famous funds from 13F, members of Congress and their STOCK Act trades, company figures and filings, crypto, gold and silver prices with history, game economies and news; every number keeps its date and source.',
    home: 'https://openvibe.trade',
    site: 'openvibe.trade',
    api: '/api/v1',
    openapi: '/openapi.json',
    // 12-04: the same as tools for agents (server/mcp.js): public, read only, no sign-in.
    mcp: { url: '/mcp' },
    policy: {
        auth: ['none', 'Network OIDC'],
    },
};
