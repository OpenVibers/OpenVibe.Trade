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
    '/api/v1/archive/index.json': {
        summary: 'Day files for back-testing: which days are written, per kind',
        description: '`days`: per kind and finished UTC day, rows, bytes, sha256, the first and last first_seen_at, and how many rows were withheld (their source may not be passed on) or removed by their source. A day with nothing has 0 rows; days before Trade kept rows are not listed. `begins` and `through`: the first and last day of the /api/v1/changes kinds (their rows go after 90 days: begins is the first whole day still complete). `kinds`: the same for news, release and document (`from`: news from its first row, releases and documents from the first whole day after Trade began keeping each revision). `stopped` says why the writing stopped (size cap, disk short).',
        example: { format: 1, file: '/api/v1/archive/<kind>/<YYYY-MM-DD>.ndjson.gz', begins: '2026-12-28', through: '2026-12-28', stopped: null, kinds: { news: { from: '2026-12-04', through: '2026-12-28' }, release: { from: '2026-12-29', through: null }, document: { from: '2026-12-29', through: null } }, days: [{ kind: 'filing', day: '2026-12-28', rows: 412, bytes: 30911, sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', first: '2026-12-28T00:00:41Z', last: '2026-12-28T23:59:02Z', withheld: 0, removed: 1 }] },
    },
    '/api/v1/archive/{kind}/{file}': {
        summary: 'One finished UTC day of one kind (filing, insider, signal, congress, news, release, document) as gzipped NDJSON',
        description: 'file is <YYYY-MM-DD>.ndjson.gz. One row per line, in the order first seen (when Trade first had the row, never the source\'s time alone). filing, insider, signal, congress: the /api/v1/changes fields and stored_at. news, release, document: cursor, first_seen_at, kind, ref, rev, source, corrects, row (a news result; a release or schedule snapshot of /api/v1/releases; a document of /api/v1/documents, any source), text_url (where its text is), text (what Trade holds: a news snippet, a release\'s parsed snapshot; only when it is under 64 KB, else null and text_left_out says why), stored_at. Only rows whose source may be passed on (a news site, an agency, a document source: each by its own terms); the rest are counted in the index. A row is in the day Trade knew it (the later of first_seen_at and stored_at); a correction stands in its own day and names the row it corrects. Never changes once written: ETag is its sha256, cached immutable, Range requests work. Read a day: curl -s https://openvibe.trade/api/v1/archive/filing/2026-12-28.ndjson.gz | gunzip',
        type: 'application/gzip',
        params: ['kind', 'file'],
        example: { changes: [{ cursor: '81234.1', first_seen_at: at, published_at: '2026-12-28T14:29:51Z', kind: 'filing', symbol: 'AAPL', cik: '0000320193', ...filing, corrects: null, stored_at: at }],
            release: [{ cursor: '81240.7', first_seen_at: at, kind: 'release', ref: 'itm_01JH0000000000000000000000', rev: 2, source: 'dol-weekly-claims', corrects: '81201.3', row: { series: 'claims', kind: 'release', retrieved_at: at },
                text_url: 'https://oui.doleta.gov/press/2026/122426.pdf', text: { id: 'claims:2026-12-20', value: 214000, previous: 224000, revised: 225000 }, stored_at: at }] },
    },
    '/api/v1/changes': {
        summary: 'Everything new, in the order Trade stored it: filings, insider rows, signals and Congress trades',
        description: 'One list with a cursor: keep `next` and send it back as `after`; nothing is skipped or repeated. `wait` holds the request until something arrives. `as_of` answers what Trade knew at a moment. An 8-K whose item numbers are read after it is stored gets one new row with them, whose `corrects` names the earlier row. No prices. An empty list says why in empty_reason and empty_note.',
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

// A local operation that answers a file (type) describes its body as bytes; its example is the rows a line holds.
function localOperation(p, { summary, description, example, type = null, params = [] }) {
    const list = Object.keys(LISTS).find((l) => oaPath(l) === p);
    const body = type ? { [type]: { schema: { type: 'string', format: 'binary' }, 'x-openvibe-lines-example': example } } : { 'application/json': { schema: { allOf: [EMPTY], type: 'object' }, example } };
    return {
        operationId: `get_${p.replace(/^\//, '').replace(/[^A-Za-z0-9]+/g, '_')}`, summary, description, ...BY,
        tags: ['trade.local'], 'x-openvibe-visibility': ['public'], security: [{}],
        parameters: [...params.map((name) => ({ name, in: 'path', required: true, description: ABOUT[name] || name, schema: { type: 'string' }, ...BY })), ...(list ? LISTS[list].map(query) : [])],
        responses: {
            200: { description: 'Success', content: body },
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
