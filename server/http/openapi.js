'use strict';
/**
 * GET /openapi.json (SEO-3; 12-28 owner ask trading-1227): Trade's API as OpenAPI 3.1.
 *
 * The contracts' document for trade (openvibe-contracts, openapi.document('trade')) is the base and always wins:
 *   - operations it marks internal-only are left out;
 *   - each public list's query parameters are added from http/known-params.js (LISTS for the names, ABOUT for the
 *     words) where the contract's operation does not name them yet;
 *   - LOCAL: the public reads newer than the contract, with their parameters and an example answer, each marked
 *     x-openvibe-described-by: OpenVibe.Trade. One is added only while the contract has no GET at its path: once a
 *     release of openvibe-contracts carries it, the contract's operation is served and the one here is not.
 */
const { LISTS, ABOUT } = require('./known-params');

const METHODS = new Set(['get', 'put', 'post', 'delete', 'patch', 'head', 'options']);
const BY = { 'x-openvibe-described-by': 'OpenVibe.Trade' };
const EMPTY = { $ref: '#/components/schemas/common.empty-reason.v1' };
const PROBLEM = { $ref: '#/components/schemas/errors.problem.v1' };
const at = '2026-12-28T14:30:05Z';
const filing = { form: '8-K', items: ['2.02', '9.01'], title: 'Current report', url: 'https://www.sec.gov/Archives/edgar/data/320193/000032019326000105/', source: 'sec-edgar' };

const LOCAL = {
    '/api/v1/changes': {
        summary: 'Everything new, in the order Trade stored it: filings, insider rows, signals and Congress trades',
        description: 'One list with a cursor: keep `next` and send it back as `after`; nothing is skipped or repeated. `wait` holds the request until something arrives. `as_of` answers what Trade knew at a moment. No prices. An empty list says why in empty_reason and empty_note.',
        example: { changes: [{ cursor: '81234.1', first_seen_at: at, published_at: '2026-12-28T14:29:51Z', kind: 'filing', symbol: 'AAPL', cik: '0000320193', ...filing, corrects: null }], next: '81234.1' },
    },
    '/api/v1/documents': {
        summary: 'The newest SEC filings across companies, by form type and 8-K item number',
        description: 'Newest first by when Trade first saw them; an 8-K carries its item numbers and their names (items, item_names; null while not yet read). Pages with `cursor`. An empty list says why in empty_reason and empty_note.',
        example: { documents: [{ id: 'doc_1', kind: 'filing', form_type: '8-K', title: 'Current report', filer_name: 'Apple Inc.', cik: '0000320193', accession: '0000320193-26-000105', url: filing.url, items: ['2.02', '9.01'], item_names: ['Results of Operations and Financial Condition', 'Financial Statements and Exhibits'], published_at: '2026-12-28T14:29:51.000Z', retrieved_at: '2026-12-28T14:30:05.000Z', first_seen_at: '2026-12-28T14:30:05.000Z', symbol: 'AAPL' }], next: null },
    },
    '/api/v1/releases': {
        summary: 'US economic releases (jobs, CPI, JOLTS, weekly claims) with their planned and real time',
        description: 'In the order they are planned. `scheduled_at` is the official planned time in UTC; `published_at` and `value` are null until the release was read; `first_seen_at` is when Trade had it. Pages with `cursor` (keep from and to the same). `withheld` names sources whose terms keep them out.',
        example: { data: [{ id: 'claims:2026-12-26', series: 'claims', name: 'Initial unemployment insurance claims (SA)', reference_period: '2026-12-26', scheduled_at: '2026-12-31T13:30:00Z', published_at: null, first_seen_at: null, value: null, previous: null, revised: null, unit: 'claims', source_url: 'https://oui.doleta.gov/unemploy/archive.asp', source: 'dol-weekly-claims' }], withheld: [], recorded_schedule_checked: '2026-12-28', next: null },
    },
};

const oaPath = (list) => `/api/v1${list.replace(/:([a-z]+)/g, '{$1}')}`;
const query = (name) => ({ name, in: 'query', required: false, description: ABOUT[name] || name, schema: { type: 'string' }, ...BY });

function localOperation(p, { summary, description, example }) {
    const list = Object.keys(LISTS).find((l) => oaPath(l) === p);
    return {
        operationId: `get_${p.replace(/^\//, '').replace(/[^A-Za-z0-9]+/g, '_')}`, summary, description, ...BY,
        tags: ['trade.local'], 'x-openvibe-visibility': ['public'], security: [{}],
        parameters: list ? LISTS[list].map(query) : [],
        responses: {
            200: { description: 'Success', content: { 'application/json': { schema: { allOf: [EMPTY], type: 'object' }, example } } },
            default: { description: 'An error (RFC 9457 problem details)', content: { 'application/problem+json': { schema: PROBLEM } } },
        },
    };
}

/** The document /openapi.json serves, built from the contracts' document (null → null). Never changes its input. */
function served(contractDoc) {
    if (!contractDoc) return null;
    const doc = structuredClone(contractDoc);
    const paths = {};
    for (const [p, item] of Object.entries(doc.paths || {})) {
        const kept = {};
        for (const [k, op] of Object.entries(item || {})) {
            const vis = [].concat((op && op['x-openvibe-visibility']) || []);
            if (METHODS.has(k) && vis.length && vis.every((v) => v === 'internal')) continue;
            kept[k] = op;
        }
        if (Object.keys(kept).some((k) => METHODS.has(k))) paths[p] = kept;
    }
    for (const [p, local] of Object.entries(LOCAL)) {
        if (!(paths[p] && paths[p].get)) paths[p] = { ...(paths[p] || {}), get: localOperation(p, local) };
    }
    for (const [list, names] of Object.entries(LISTS)) {
        const item = paths[oaPath(list)];
        const op = item && item.get;
        if (!op) continue;
        const named = new Set([...(item.parameters || []), ...(op.parameters || [])].filter((x) => x && x.in === 'query').map((x) => x.name));
        const more = names.filter((n) => !named.has(n)).map(query);
        if (more.length) op.parameters = [...(op.parameters || []), ...more];
    }
    return { ...doc, paths };
}

module.exports = { served, LOCAL };
