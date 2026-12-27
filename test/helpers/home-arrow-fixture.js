'use strict';
const express = require('express');
const path = require('path');
const home = require('../../server/render/home');
const people = require('../../server/render/people');
const markets = require('../../server/render/markets');
const urls = require('../../server/domain/urls').createUrls({ baseUrl: 'https://openvibe.trade' });
const person = (cik, name) => ({ cik, slug: name.toLowerCase().replace(/[^a-z]+/g, '-'), name });
const data = {
    stats: { people: 3, insiderRows: 4, coins: 0, congressTrades: 1, companies: 2, filingsDay: 1, filings: 1, figureCompanies: 0, briefs: 0, currencies: 0, instruments: 2 },
    v2: {
        sellers: [
            { person: person(1, 'Kevin Hern'), symbol: 'KO', value_usd: 1000, trades: 2, last: '2026-12-20' },
            { person: person(2, 'Arcline Double Eagle Master Fund LP'), symbol: 'C', value_usd: 5000, trades: 1, last: '2026-12-19' },
        ],
        buyers: [{ person: person(4, 'Felix Baker'), symbol: 'KO', value_usd: 9000, trades: 1, last: '2026-12-18' }],
        signals: [{ on: '2026-12-20', kind: 'big_sale', person: person(3, 'Jay Sugarman'), symbol: 'KO', value_usd: 200000, data: {} }],
        crypto: [], metals: [], hypixel: [],
        osrs: [{ id: 20997, name: 'Twisted bow', price: 1200000000 }],
        congress: [{ member: { id: 7, slug: 'kevin-hern', name: 'Kevin Hern' }, symbol: 'C', kind_label: 'Sale', amount_low: 1001, amount_high: 15000, traded_on: '2026-12-01', filed: '2026-12-10' }],
    },
    marketBriefPending: { date: '2026-12-20' }, briefs: [], rates: [], reports: [], forms: [],
    recent: [{ instrument: { symbol: 'C' }, document: { id: 'doc_1', form_type: '8-K', title: 'Citigroup Inc', published_at: '2026-12-20T10:00:00Z', retrieved_at: '2026-12-20T10:05:00Z' } }],
    movers: { instruments: [], latest: new Map(), latestDocs: new Map() }, sync: null, faq: home.faqItems(),
};

async function start({ serve = require('openvibe-shared/serve') } = {}) {
    const app = express();
    app.use('/shared', serve.handler());
    app.use(express.static(path.join(__dirname, '../../public')));
    const body = String(home.homePage(data, urls, new Set(['KO', 'C'])));
    app.get('/', (req, res) => res.type('html').send(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="${serve.url('showcase.css')}"><link rel="stylesheet" href="/css/trade.css"><style>${people.STYLES}${markets.STYLES}</style>
<script src="${serve.url('theme-loader.js')}"></script></head><body class="home"><main id="main" class="page">${body}</main><script src="${serve.url('ov-glyphs.js')}"></script></body></html>`));
    const server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
    return { url: 'http://127.0.0.1:' + server.address().port + '/', close: () => new Promise(resolve => server.close(resolve)) };
}
module.exports = { start };
