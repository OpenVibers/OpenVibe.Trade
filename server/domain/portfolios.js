'use strict';
/**
 * Paper portfolios (12-05; migration 0018; the owner: "a portfolio for each … people in general trading"): a person's
 * practice portfolios in paper dollars. Nothing is bought, sold or held anywhere: a portfolio is its paper cash and a
 * list of moves, each a quantity of an instrument added or taken out at the quote Trade shows (its price, time and
 * source kept with the move). Its value is the cash left plus every position at today's quote. Private to its owner,
 * who may show one on the leaderboard under a name they choose, ranked by its return (a portfolio a day old or more).
 *
 *   create(subject, { name, cash }), rename(p, name), remove(p), show(p, { on, as })
 *   add(p, instrument, { quantity | amount }), take(p, instrument, { quantity | amount | all })
 *   view(viewer, id)       { portfolio, mine } for the owner, or anyone for a shown one; null otherwise
 *   summary(p)             positions (quantity, average cost, price, value, gain), cash, value, return, the moves
 *   leaderboard({ limit }) shown portfolios by return
 *
 * A position is worth what a quote Trade may show today says (ctx.rights 'show'). Without one (the source's terms
 * withdrawn, its copy deleted) its worth, the portfolio's worth and its return are null, "not known", and never the
 * price it last moved at; `unpriced` names those positions, and the leaderboard leaves such a portfolio out.
 *
 * A move needs a fresh quote: within two hours for coins and metals (read every few minutes), within five days for a
 * stock (each day's close). Cash never goes below zero and a position never below none.
 */
const { ApiError } = require('../http/errors');
const { newId, iso, str } = require('./helpers');

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const PER_PERSON = 10;
const MOVES_PER_PORTFOLIO = 2000;
const CASH = Object.freeze({ min: 1000, max: 10_000_000, start: 100_000 });
// What a sale leaves of a position taken all out is a rounding remainder, not a holding: quantities are summed as
// doubles here and as numerics in SQL, so taking 476.19047619047616 out of 333.3333333333333 + 142.85714285714286 can
// leave 1e-14 (or 2e-10 of a cheap coin bought by the million). Under a trillionth of what was put in (or of one) it
// is closed, the same in summary() and leaderboard(), so it neither hides the worth nor costs the rank.
const CLOSED = 1e-12;
const closed = (quantity, bought) => quantity <= CLOSED * Math.max(1, bought);
const fresh = (kind) => (kind === 'equity' || kind === 'fund' ? 5 * DAY : 2 * HOUR);
const n = (v) => (v == null ? null : Number(v));
const round = (v, d = 2) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);

/** A positive number from a form or an API body ("1,250.5" too); null when it is not one. */
function positive(v, max) {
    const x = Number(String(v == null ? '' : v).replace(/[,\s$]/g, ''));
    return Number.isFinite(x) && x > 0 && x <= max ? x : null;
}

function createPortfolios({ store, ctx }) {
    const { db } = store;
    const q = {
        byId: db.prepare('SELECT * FROM trade_portfolios WHERE id = ?'),
        forOwner: db.prepare('SELECT * FROM trade_portfolios WHERE owner_subject = ? ORDER BY created_at'),
        count: db.prepare('SELECT count(*)::int AS n FROM trade_portfolios WHERE owner_subject = ?'),
        insert: db.prepare('INSERT INTO trade_portfolios (id, owner_subject, name, cash_start, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'),
        rename: db.prepare('UPDATE trade_portfolios SET name = ?, updated_at = ? WHERE id = ?'),
        show: db.prepare('UPDATE trade_portfolios SET public = ?, public_name = ?, updated_at = ? WHERE id = ?'),
        remove: db.prepare('DELETE FROM trade_portfolios WHERE id = ?'),
        touch: db.prepare('UPDATE trade_portfolios SET updated_at = ? WHERE id = ?'),
        moves: db.prepare(`SELECT m.*, i.symbol, i.name, i.kind FROM trade_portfolio_moves m JOIN trade_instruments i ON i.id = m.instrument_id
            WHERE m.portfolio_id = ? ORDER BY m.seq`),
        moveCount: db.prepare('SELECT count(*)::int AS n FROM trade_portfolio_moves WHERE portfolio_id = ?'),
        spent: db.prepare('SELECT COALESCE(sum(quantity * price), 0) AS spent FROM trade_portfolio_moves WHERE portfolio_id = ?'),
        held: db.prepare('SELECT COALESCE(sum(quantity), 0) AS qty FROM trade_portfolio_moves WHERE portfolio_id = ? AND instrument_id = ?'),
        move: db.prepare(`INSERT INTO trade_portfolio_moves (id, portfolio_id, instrument_id, quantity, price, price_as_of, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
        quotes: db.prepare(`SELECT instrument_id, price, as_of, source FROM trade_quotes WHERE instrument_id = ANY(?::text[]) AND split_part(source, ':', 1) = ANY(?::text[])`),
    };

    const unique = async (fn) => {
        try { return await fn(); } catch (err) {
            if (err && err.code === '23505' && err.table === 'trade_portfolios') throw new ApiError(409, 'portfolio.name_taken', 'You already have a portfolio with this name');
            throw err;
        }
    };

    /** The quote a move is made at: the instrument's latest, if it is fresh enough for its kind. */
    async function quoteFor(instrument) {
        if (!instrument) throw new ApiError(404, 'instrument.not_found', 'No such instrument');
        const qd = await ctx.markets.quote(instrument.id);
        if (!qd) throw new ApiError(422, 'portfolio.no_price', instrument.kind === 'equity' ? `Stocks cannot go in a paper portfolio right now: Trade has no price for ${instrument.symbol} that it may use. Coins, gold and silver can.` : `Trade has no price for ${instrument.symbol} yet, so it cannot go in a paper portfolio`);
        if (store.now() - Date.parse(qd.as_of) > fresh(instrument.kind)) throw new ApiError(422, 'portfolio.stale_price', `${instrument.symbol}'s price is from ${qd.as_of.slice(0, 16).replace('T', ' ')} UTC, too old to move at`);
        return qd;
    }

    async function cashLeft(p) { return Number(p.cash_start) - Number((await q.spent.get(p.id)).spent); }

    async function record(p, instrument, quantity, qd) {
        if ((await q.moveCount.get(p.id)).n >= MOVES_PER_PORTFOLIO) throw new ApiError(429, 'portfolio.full', `At most ${MOVES_PER_PORTFOLIO} moves in a portfolio`);
        await store.tx(async () => {
            await q.move.run(newId('tpm', store.now()), p.id, instrument.id, quantity, qd.price, Date.parse(qd.as_of), qd.source, store.now());
            await q.touch.run(store.now(), p.id);
        });
    }

    const api = {
        CASH,
        async mustOwn(subject, id) {
            const p = await q.byId.get(String(id || ''));
            if (!p || !subject || p.owner_subject !== subject) throw new ApiError(404, 'portfolio.not_found', 'No such portfolio');
            return p;
        },
        /** The owner's portfolio, or a shown one for anyone (read only); null when it is neither. */
        async view(viewer, id) {
            const p = await q.byId.get(String(id || ''));
            if (!p) return null;
            const subject = viewer && viewer.kind === 'user' ? viewer.subject : null;
            if (subject && p.owner_subject === subject) return { portfolio: p, mine: true };
            return p.public ? { portfolio: p, mine: false } : null;
        },
        forOwner: async (subject) => (subject ? await q.forOwner.all(subject) : []),

        async create(subject, input = {}) {
            if (!subject) throw new ApiError(403, 'subject.required', 'Portfolios belong to a person');
            const name = str(input.name, 60, 'name', { required: true });
            const cash = input.cash == null || input.cash === '' ? CASH.start : positive(input.cash, CASH.max);
            if (cash == null || cash < CASH.min) throw new ApiError(422, 'portfolio.cash', `Start with between $${CASH.min.toLocaleString('en-US')} and $${CASH.max.toLocaleString('en-US')} in paper money`);
            if ((await q.count.get(subject)).n >= PER_PERSON) throw new ApiError(429, 'portfolio.limit', `At most ${PER_PERSON} portfolios`);
            const id = newId('tpf', store.now());
            await unique(async () => await q.insert.run(id, subject, name, cash, store.now(), store.now()));
            return await q.byId.get(id);
        },
        async rename(p, name) {
            await unique(async () => await q.rename.run(str(name, 60, 'name', { required: true }), store.now(), p.id));
            return await q.byId.get(p.id);
        },
        async remove(p) { return (await q.remove.run(p.id)).changes > 0; },
        /** Show it on the leaderboard under a name (the owner's choice), or take it off. */
        async show(p, { on, as } = {}) {
            const name = on ? str(as, 40, 'name', { required: true }) : null;
            await q.show.run(Boolean(on), name, store.now(), p.id);
            return await q.byId.get(p.id);
        },

        /** Add a quantity (or a dollar amount) of an instrument at its quote, from the paper cash. */
        async add(p, instrument, { quantity, amount } = {}) {
            const qd = await quoteFor(instrument);
            const price = Number(qd.price);
            let qty = positive(quantity, 1e12);
            if (qty == null) {
                const dollars = positive(amount, CASH.max * 10);
                if (dollars == null) throw new ApiError(422, 'portfolio.quantity', 'Say how many, or how many dollars\' worth');
                qty = dollars / price;
            }
            const cost = qty * price;
            const cash = await cashLeft(p);
            if (cost > cash + 1e-6) throw new ApiError(422, 'portfolio.cash_short', `That is $${round(cost).toLocaleString('en-US')}; the portfolio has $${round(cash).toLocaleString('en-US')} in paper cash`);
            await record(p, instrument, qty, qd);
            return { quantity: qty, price, cost: round(cost) };
        },
        /** Take out a quantity, a dollar amount or all of a position at its quote, back to the paper cash. */
        async take(p, instrument, { quantity, amount, all } = {}) {
            if (!instrument) throw new ApiError(404, 'instrument.not_found', 'No such instrument');
            const held = Number((await q.held.get(p.id, instrument.id)).qty);
            if (!(held > 0)) throw new ApiError(422, 'portfolio.not_held', `This portfolio holds no ${instrument.symbol}`);
            const qd = await quoteFor(instrument);
            const dollars = positive(amount, CASH.max * 10);
            const qty = all ? held : positive(quantity, 1e12) ?? (dollars != null ? dollars / Number(qd.price) : null);
            if (qty == null) throw new ApiError(422, 'portfolio.quantity', 'Say how many to take out, or how many dollars\' worth');
            if (qty > held * (1 + 1e-9)) throw new ApiError(422, 'portfolio.too_many', `It holds ${held.toLocaleString('en-US', { maximumFractionDigits: 8 })} ${instrument.symbol}`);
            await record(p, instrument, -Math.min(qty, held), qd);
            return { quantity: Math.min(qty, held), price: Number(qd.price), proceeds: round(Math.min(qty, held) * Number(qd.price)) };
        },

        /** Positions at today's quotes (average cost, gain), the cash left, the value and the return, and the moves. */
        async summary(p) {
            const moves = await q.moves.all(p.id);
            const by = new Map();
            let cash = Number(p.cash_start);
            for (const m of moves) {
                const qty = Number(m.quantity);
                const price = Number(m.price);
                cash -= qty * price;
                const pos = by.get(m.instrument_id) || { instrument_id: m.instrument_id, symbol: m.symbol, name: m.name, kind: m.kind, quantity: 0, bought: 0, cost: 0, realized: 0 };
                if (qty > 0) { pos.quantity += qty; pos.bought += qty; pos.cost += qty * price; } else {
                    const avg = pos.quantity > 0 ? pos.cost / pos.quantity : price;
                    pos.realized += -qty * (price - avg);
                    pos.cost -= -qty * avg;
                    pos.quantity += qty;
                    if (closed(pos.quantity, pos.bought)) { pos.quantity = 0; pos.cost = 0; }
                }
                by.set(m.instrument_id, pos);
            }
            const quotes = new Map((await q.quotes.all([...by.keys()], ctx.rights.allowed('show'))).map((r) => [r.instrument_id, r]));
            const positions = [];
            const unpriced = [];
            let held = 0;
            for (const pos of by.values()) {
                if (pos.quantity <= 0) continue;
                const qd = quotes.get(pos.instrument_id);
                const price = qd ? Number(qd.price) : null;
                const value = qd ? pos.quantity * price : null;
                if (qd) held += value; else unpriced.push(pos.symbol);
                positions.push({ symbol: pos.symbol, name: pos.name, kind: pos.kind, quantity: pos.quantity, average_cost: round(pos.cost / pos.quantity, 6), price,
                    price_as_of: qd ? new Date(Number(qd.as_of)).toISOString() : null, source: qd ? qd.source : null, value: round(value), gain: qd ? round(value - pos.cost) : null,
                    gain_pct: qd && pos.cost > 0 ? round((value / pos.cost - 1) * 100) : null });
            }
            positions.sort((a, b) => (b.value ?? -Infinity) - (a.value ?? -Infinity) || (a.symbol < b.symbol ? -1 : 1));
            const value = unpriced.length ? null : cash + held;
            const start = Number(p.cash_start);
            return {
                id: p.id, name: p.name, public: Boolean(p.public), public_name: p.public ? p.public_name : null, created_at: iso(p.created_at), updated_at: iso(p.updated_at),
                cash_start: start, cash: round(cash), held: unpriced.length ? null : round(held), value: round(value), return_pct: value == null ? null : round((value / start - 1) * 100), unpriced,
                realized: round([...by.values()].reduce((a, x) => a + x.realized, 0)), positions,
                moves: moves.slice(-200).reverse().map((m) => ({ symbol: m.symbol, quantity: Number(m.quantity), price: Number(m.price), price_as_of: new Date(Number(m.price_as_of)).toISOString(), source: m.source, at: iso(m.created_at) })),
            };
        },

        /** Shown portfolios a day old or more, with at least one move and every position priced by a quote it may show, by return. */
        async leaderboard({ limit = 50 } = {}) {
            const rows = await db.prepare(`WITH pos AS (
                    SELECT m.portfolio_id, m.instrument_id, sum(m.quantity) AS qty, sum(m.quantity * m.price) AS spent,
                           sum(m.quantity) > ${CLOSED} * GREATEST(1, COALESCE(sum(m.quantity) FILTER (WHERE m.quantity > 0), 0)) AS open
                      FROM trade_portfolio_moves m JOIN trade_portfolios p ON p.id = m.portfolio_id WHERE p.public GROUP BY 1, 2),
                v AS (
                    SELECT p.id, p.name, p.public_name, p.cash_start, p.created_at,
                           p.cash_start - COALESCE(sum(pos.spent), 0) AS cash,
                           COALESCE(sum(CASE WHEN pos.open THEN pos.qty * qt.price ELSE 0 END), 0) AS held,
                           count(*) FILTER (WHERE pos.open)::int AS positions,
                           count(*) FILTER (WHERE pos.open AND qt.price IS NULL)::int AS unpriced
                      FROM trade_portfolios p JOIN pos ON pos.portfolio_id = p.id LEFT JOIN trade_quotes qt ON qt.instrument_id = pos.instrument_id AND split_part(qt.source, ':', 1) = ANY(?::text[])
                     WHERE p.public AND p.created_at <= ? GROUP BY p.id)
                SELECT *, (cash + held) AS value, ((cash + held) / cash_start - 1) * 100 AS return_pct FROM v WHERE unpriced = 0 ORDER BY return_pct DESC, created_at, id LIMIT ?`)
                .all(ctx.rights.allowed('show'), store.now() - DAY, Math.min(Math.max(Number(limit) || 50, 1), 200));
            return rows.map((r, k) => ({ rank: k + 1, id: r.id, name: r.name, shown_as: r.public_name, since: iso(r.created_at), positions: r.positions,
                cash_start: n(r.cash_start), value: round(n(r.value)), return_pct: round(n(r.return_pct)) }));
        },
    };
    return api;
}

module.exports = { createPortfolios, CASH, PER_PERSON };
