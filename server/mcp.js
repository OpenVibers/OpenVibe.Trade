'use strict';
/**
 * Trade's MCP server, POST /mcp (12-04, the owner: "SDK and API enabled, so we can interconnect that with our agents"):
 * everything Trade shows, as tools an agent calls. All of it is public information (SEC filings, market quotes, news
 * found by search), so no sign-in is needed; every tool only reads (ADR-025: nothing here trades).
 *
 * Both MCP eras on one endpoint (openvibe-sdk/mcp): 2026-07-28 (stateless, _meta version) and the handshake era.
 */
const mcp = require('openvibe-sdk/mcp');
const { explained, SHAPES } = require('./http/empty-reason');
const { nothing } = require('./domain/news-rights');

const SERVER_INFO = { name: 'openvibe-trade', title: 'OpenVibe Trade', version: require('../package.json').version };
const INSTRUCTIONS = 'Read the markets and the people moving them, from OpenVibe Trade: insiders from SEC Form 4 filings (who they are, '
    + 'what they hold, every buy and sale, their portfolio), sell-off signals (a big sale, most of a stake sold, several insiders selling, '
    + 'a buy with their own money), crypto, gold and silver prices with their history, and news about the people and companies with '
    + 'fresh signals. Every number says its source and date. Information only: nothing here places a trade or gives advice. '
    + 'Quotes and their price history are not given to programs where the price source\'s terms do not allow it. '
    + 'An empty list says why in empty_reason (none_found, withheld, not_collected or stale) and empty_note.';
// Tools whose plain call is already a question (a window of days, one company, who chose to show).
const ASKS = new Set(['movers', 'congress_members', 'fund_holders', 'portfolio_leaderboard']);
const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const DAY = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'A day, YYYY-MM-DD.' };
const SYMBOL = { type: 'string', pattern: '^[A-Za-z0-9.-]{1,16}$', description: 'A symbol: a ticker (AAPL), a coin (BTC-USD) or a metal (XAU-USD).' };
const CIK = { type: 'string', pattern: '^\\d{1,10}$', description: 'An SEC CIK (a person\'s or a company\'s).' };
const LIMIT = (max, def) => ({ type: 'integer', minimum: 1, maximum: max, description: `At most this many (${def} by default).` });
const tool = (name, title, description, properties = {}, required = []) => ({
    name, title, description, inputSchema: { type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false }, annotations: { title, ...READ },
});
const SIGNAL_KINDS = ['big_sale', 'stake_sold', 'first_sale', 'cluster_selling', 'own_money_buy'];

const TOOLS = [
    tool('find_people', 'Find people', 'Insiders by name as filed with the SEC (chief executives, directors, big owners): their CIK, name and companies.', { q: { type: 'string', minLength: 2, maxLength: 80 }, limit: LIMIT(50, 20) }, ['q']),
    tool('person', 'A person', 'One insider: roles at each company, their portfolio from what they filed (holdings priced by a market quote or the last price an insider reported, labelled), signals, holdings and their newest trades, and news about them.', { cik: CIK, trades: LIMIT(300, 50) }, ['cik']),
    tool('insider_trades', 'Insider trades', 'Insider buys and sells on the market as filed, newest first: who, which company, shares, price, value, what they held after, and the SEC filing.', {
        side: { type: 'string', enum: ['all', 'sales', 'buys'] }, min_usd: { type: 'number', minimum: 0 }, symbol: SYMBOL, before: DAY, limit: LIMIT(200, 50) }),
    tool('signals', 'Signals', `Signals read from insider filings, newest first: ${SIGNAL_KINDS.join(', ')}.`, { kind: { type: 'string', enum: SIGNAL_KINDS }, before: DAY, limit: LIMIT(200, 50) }),
    tool('movers', 'Who sold or bought most', 'The insiders who sold (or bought) the most on the market in the last N days, by value.', { side: { type: 'string', enum: ['sales', 'buys'] }, days: { type: 'integer', minimum: 1, maximum: 365 }, limit: LIMIT(100, 20) }),
    tool('company_insiders', 'A company\'s insiders', 'A company\'s insiders (by ticker or CIK): who they are, what they hold, the last 90 days of buying and selling, its signals and news.', { symbol: SYMBOL, cik: CIK }),
    tool('quotes', 'Prices', 'The latest prices of a kind (crypto by market cap; commodity: gold and silver; equity: US stocks at their last close, the most traded first): price, 24 h (a stock: the day) and 7 d change, market cap, volume, source and time; sort gainers or losers by the change. An empty list says why in empty_reason and empty_note: withheld (with the source\'s own sentence) when the price source\'s terms keep its prices from programs.', { kind: { type: 'string', enum: ['crypto', 'commodity', 'equity'] }, sort: { type: 'string', enum: ['gainers', 'losers'] }, limit: LIMIT(250, 100) }),
    tool('quote', 'A price', 'One instrument\'s latest price with its source and time, and its price history over a range. When the price source\'s terms keep it from programs, the answer has no price and says so: empty_reason withheld and the source\'s own sentence as empty_note.', { symbol: SYMBOL, range: { type: 'string', enum: ['1d', '7d', '30d', '1y', 'all'] } }, ['symbol']),
    tool('funds', 'Famous funds', 'Well-known investors\' and funds\' portfolios from SEC Form 13F (Berkshire Hathaway, Bridgewater, ARK …): each one\'s total, quarter and top holdings.'),
    tool('fund', 'A fund\'s portfolio', 'One fund\'s holdings from its newest 13F (value, weight, shares) and what changed from the quarter before: new, added, cut, sold out.', { cik: CIK }, ['cik']),
    tool('fund_holders', 'Funds holding a company', 'Which of the followed funds hold a company in their newest 13F, with shares, value and weight.', { symbol: SYMBOL }, ['symbol']),
    tool('game_market', 'A game\'s market', 'In-game prices in a game that publishes its market (osrs: Old School RuneScape\'s Grand Exchange; hypixel: Hypixel SkyBlock\'s bazaar), in its own coin.', {
        game: { type: 'string', enum: ['osrs', 'hypixel'] }, sort: { type: 'string', enum: ['traded', 'gainers', 'losers', 'price', 'name'] }, q: { type: 'string', maxLength: 60 }, limit: LIMIT(200, 50) }, ['game']),
    tool('game_item', 'A game item', 'One in-game item\'s price (instant buy and sell), 24 h change, daily volume and price history.', { game: { type: 'string', enum: ['osrs', 'hypixel'] }, id: { type: 'string', pattern: '^[A-Za-z0-9_:.]{1,80}$' }, range: { type: 'string', enum: ['1d', '7d', '30d', '1y'] } }, ['game', 'id']),
    tool('congress_trades', 'Congress trades', 'Stock trades members of the House and senators reported under the STOCK Act (within 45 days, amounts as ranges), the newest first; by ticker, member, chamber or side (P purchases, S sales).', {
        symbol: SYMBOL, member: { type: 'integer', minimum: 1 }, side: { type: 'string', enum: ['P', 'S'] }, chamber: { type: 'string', enum: ['house', 'senate'] }, sort: { type: 'string', enum: ['traded', 'filed'] }, limit: LIMIT(200, 50) }),
    tool('congress_members', 'Active members of Congress', 'The members of Congress (House and Senate) who reported the most trades in the last days (default 90): purchases, sales and the total range.', { days: { type: 'integer', minimum: 1, maximum: 730 }, chamber: { type: 'string', enum: ['house', 'senate'] } }),
    tool('congress_member', 'A member\'s trades', 'One member of the House or senator: every reported trade, their trades by company and their reports.', { id: { type: 'integer', minimum: 1 } }, ['id']),
    tool('portfolio_leaderboard', 'Paper portfolio leaderboard', 'Paper portfolios (paper money: nothing bought or held) their owners chose to show, by return since they started: worth, positions, since.', { limit: LIMIT(200, 50) }),
    tool('news', 'News', 'News about the people and companies with fresh signals, as OpenVibe Exchange search found it (title, link, source, date), newest first. Each site\'s terms decide what goes on: a row names its source and terms in rights; text is null with text_reason when only the title and link may go on (a site whose terms nobody has read yet); left_out counts the rows and texts held back.', { limit: LIMIT(200, 50) }),
];

function createTradeMcp(ctx) {
    const asResult = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data && typeof data === 'object' && !Array.isArray(data) ? data : { data } });
    const asError = (message) => ({ content: [{ type: 'text', text: message }], isError: true });
    const issuerOf = async (a) => {
        if (a.cik) return String(a.cik).padStart(10, '0');
        const i = a.symbol ? await ctx.instruments.bySymbol(a.symbol) : null;
        return i && i.cik ? i.cik : null;
    };
    // What a game's terms keep us from giving on to other programs (openvibe-sdk/data-rights).
    const gameHeld = (game) => { const g = ctx.gameMarkets && ctx.gameMarkets.GAMES && Object.hasOwn(ctx.gameMarkets.GAMES, game) ? ctx.gameMarkets.GAMES[game] : null; return g ? ctx.rights.why(g.rights, 'pass_on') : ''; };
    const RUN = {
        find_people: async (a) => ({ data: await ctx.people.search(a.q, a.limit || 20) }),
        person: async (a) => {
            const p = await ctx.people.person(a.cik);
            if (!p) return null;
            const n = ctx.news ? await ctx.news.forPerson(p.id) : nothing();
            return { ...p, rows: p.rows.slice(0, a.trades || 50), news: n.data, news_left_out: n.left_out };
        },
        insider_trades: async (a) => ({ data: await ctx.people.feed({ codes: a.side === 'sales' ? ['S'] : a.side === 'buys' ? ['P'] : ['P', 'S'], symbol: a.symbol || null, minUsd: a.min_usd || 0, before: a.before || null, limit: a.limit || 50 }) }),
        signals: async (a) => ({ data: await ctx.people.recentSignals({ kinds: a.kind ? [a.kind] : [], before: a.before || null, limit: a.limit || 50 }) }),
        movers: async (a) => ({ side: a.side === 'buys' ? 'buys' : 'sales', days: a.days || 30, data: await ctx.people.movers({ side: a.side === 'buys' ? 'P' : 'S', days: a.days || 30, limit: a.limit || 20 }) }),
        company_insiders: async (a) => {
            const cik = await issuerOf(a);
            if (!cik) return null;
            const x = await ctx.people.issuer(cik);
            const n = ctx.news ? await ctx.news.forIssuer(cik) : nothing();
            return { ...x, news: n.data, news_left_out: n.left_out };
        },
        quotes: async (a) => {
            const kind = a.kind || 'crypto', withheld = await ctx.markets.withheld({ kind });
            const out = { kind, data: await ctx.markets.list({ kind, sort: a.sort || '', limit: a.limit || 100, use: 'pass_on' }), ...(withheld.length ? { withheld } : {}) };
            return withheld.length ? explained(out, { reason: 'withheld', note: withheld[0] }) : out;
        },
        quote: async (a) => {
            const i = await ctx.instruments.bySymbol(a.symbol);
            const qd = i ? await ctx.markets.quote(i.id, { use: 'pass_on' }) : null;
            const withheld = i && !qd ? await ctx.markets.withheld({ instrumentId: i.id }) : [];
            if (withheld.length) return { symbol: i.symbol, range: a.range || '7d', price: null, history: [], withheld, empty_reason: 'withheld', empty_note: withheld[0] };
            if (!qd) return null;
            return { ...qd, range: a.range || '7d', history: await ctx.markets.history(i.id, a.range || '7d', { use: 'pass_on' }) };
        },
        funds: async () => ({ data: ctx.funds ? await ctx.funds.list() : [] }),
        fund: async (a) => (ctx.funds ? ctx.funds.fund(a.cik) : null),
        fund_holders: async (a) => ({ symbol: a.symbol.toUpperCase(), data: ctx.funds ? await ctx.funds.holders(a.symbol) : [] }),
        game_market: async (a) => { const no = gameHeld(a.game); if (no) return { game: a.game, data: [], withheld: [no], empty_reason: 'withheld', empty_note: no }; const list = ctx.gameMarkets ? await ctx.gameMarkets.list(a.game, { sort: a.sort || 'traded', q: a.q || '', limit: a.limit || 50 }) : null; return list ? { game: a.game, data: list } : null; },
        game_item: async (a) => (ctx.gameMarkets && !gameHeld(a.game) ? ctx.gameMarkets.item(a.game, a.id, { range: a.range || '7d' }) : null),
        congress_trades: async (a) => ({ data: ctx.congress ? await ctx.congress.recent({ symbol: a.symbol || '', member: a.member || null, side: a.side || '', chamber: a.chamber || '', sort: a.sort || 'traded', limit: a.limit || 50 }) : [] }),
        congress_members: async (a) => ({ days: a.days || 90, data: ctx.congress ? await ctx.congress.members({ days: a.days || 90, limit: 50, chamber: a.chamber || '' }) : [] }),
        portfolio_leaderboard: async (a) => ({ paper_money: true, data: ctx.portfolios ? await ctx.portfolios.leaderboard({ limit: a.limit || 50 }) : [] }),
        congress_member: async (a) => (ctx.congress ? ctx.congress.member(String(a.id)) : null),
        news: async (a) => {
            const out = ctx.news ? await ctx.news.recent({ limit: a.limit || 50 }) : nothing();
            return !out.data.length && out.left_out.rows ? explained(out, { reason: 'withheld', note: out.left_out.sources[0].why }) : out;
        },
    };

    function badArgs(def, args) {
        if (!args || typeof args !== 'object' || Array.isArray(args)) return 'arguments must be an object';
        const props = def.inputSchema.properties;
        for (const k of Object.keys(args)) if (!props[k]) return `${def.name} takes no "${k}"`;
        for (const k of def.inputSchema.required || []) if (args[k] == null || args[k] === '') return `${def.name} needs ${k}`;
        for (const [k, v] of Object.entries(args)) {
            const s = props[k];
            if (s.enum && !s.enum.includes(v)) return `${k} must be one of ${s.enum.join(', ')}`;
            if (s.type === 'string' && (typeof v !== 'string' || (s.pattern && !new RegExp(s.pattern).test(v)) || (s.maxLength && v.length > s.maxLength) || (s.minLength && v.length < s.minLength))) return `${k} is not a valid ${s.description || k}`;
            if ((s.type === 'integer' && !Number.isInteger(v)) || ((s.type === 'integer' || s.type === 'number') && (typeof v !== 'number' || (s.minimum != null && v < s.minimum) || (s.maximum != null && v > s.maximum)))) return `${k} must be a number${s.minimum != null ? ` from ${s.minimum}` : ''}${s.maximum != null ? ` to ${s.maximum}` : ''}`;
        }
        return null;
    }

    async function call(params) {
        const def = TOOLS.find((t) => t.name === String(params && params.name));
        if (!def) return { error: { code: mcp.ERRORS.invalidParams, message: `No tool named ${String(params && params.name)}.` } };
        const args = params.arguments == null ? {} : params.arguments;
        const bad = badArgs(def, args);
        if (bad) return { result: asError(bad) };
        // An empty list says why, as on /api/v1 (http/empty-reason.js): none_found when the call asked for something narrower.
        const out = explained(await RUN[def.name](args), { asked: ASKS.has(def.name) || Object.keys(args).some((k) => !SHAPES.has(k) && k !== 'game') });
        return { result: out == null ? asError('Nothing found for that.') : asResult(out) };
    }

    async function handler(req, res) {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const id = Object.prototype.hasOwnProperty.call(body, 'id') ? body.id : null;
        const method = body.method;
        const params = body.params && typeof body.params === 'object' ? body.params : {};
        const reply = (result, status = 200) => res.status(status).json({ jsonrpc: '2.0', id, result });
        const fail = (status, error) => res.status(status).json({ jsonrpc: '2.0', id, error });
        if (body.jsonrpc !== '2.0' || typeof method !== 'string') return fail(400, { code: mcp.ERRORS.invalidRequest, message: 'A JSON-RPC 2.0 request.' });
        const modern = mcp.requestVersion(params);
        if (modern) {
            const bad = mcp.checkRequest({ header: (n) => req.get(n), method, params });
            if (bad) return fail(bad.status, bad.error);
        }
        if (!Object.prototype.hasOwnProperty.call(body, 'id') || method.startsWith('notifications/')) return res.status(202).end();
        switch (method) {
            case 'initialize':
                return reply({ protocolVersion: mcp.legacyVersion(params.protocolVersion), capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS });
            case 'server/discover':
                return reply(mcp.discoverResult({ serverInfo: SERVER_INFO, capabilities: { tools: { listChanged: false } }, instructions: INSTRUCTIONS }));
            case 'ping':
                return reply(modern ? mcp.complete({}) : {});
            case 'tools/list':
                return reply(modern ? mcp.listResult('tools', TOOLS, { cacheScope: 'public' }) : { tools: TOOLS });
            case 'tools/call': {
                const out = await call(params);
                if (out.error) return fail(200, out.error);
                return reply(modern ? mcp.complete(out.result) : out.result);
            }
            default: {
                const nf = mcp.methodNotFound(method);
                return fail(nf.status, nf.error);
            }
        }
    }
    return { tools: TOOLS, handler };
}

module.exports = { createTradeMcp, TOOLS };
