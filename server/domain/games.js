'use strict';
/**
 * Game economies (12-04; migration 0015): in-game prices from the games that publish them, in each game's own coin.
 *
 *   tick()                       read every game: its items (names once a day), the latest prices, an hourly point
 *                                for the most traded (HISTORY_TOP a game), and the change from a day before
 *   overview(game), list(game, { sort, q, limit, offset }), item(game, id, { range }), games()
 *
 * Information only: in-game prices; nothing here sells game items for money (real-money trading breaks these games'
 * rules, and Trade has no orders anyway).
 */
const GAMES = Object.freeze({
    osrs: { name: 'Old School RuneScape', market: 'Grand Exchange', coin: 'gp', source: 'the RuneScape Wiki\'s real-time prices', source_url: 'https://prices.runescape.wiki', rights: 'runescape-wiki', buyWord: 'Instant buy', sellWord: 'Instant sell' },
    hypixel: { name: 'Hypixel SkyBlock', market: 'Bazaar', coin: 'coins', source: 'Hypixel\'s public API', source_url: 'https://api.hypixel.net', rights: 'hypixel', buyWord: 'Instant buy', sellWord: 'Instant sell' },
});
const HISTORY_TOP = 400;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const RANGES = { '1d': DAY, '7d': 7 * DAY, '30d': 30 * DAY, '1y': 365 * DAY };
const slugOf = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'item';
const mid = (p) => (p.buy != null && p.sell != null ? (p.buy + p.sell) / 2 : p.buy != null ? p.buy : p.sell);
const n = (v) => (v == null ? null : Number(v));

function createGamesDomain({ store, games = null, log = console }) {
    const { db } = store;
    const q = {
        item: db.prepare(`INSERT INTO trade_game_items (game, item_id, name, slug, extra, updated_at) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT (game, item_id) DO UPDATE SET name = EXCLUDED.name, slug = EXCLUDED.slug, extra = EXCLUDED.extra, updated_at = EXCLUDED.updated_at`),
        latest: db.prepare(`INSERT INTO trade_game_latest (game, item_id, buy, sell, volume_24h, value_24h, change_24h_pct, as_of) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (game, item_id) DO UPDATE SET buy = EXCLUDED.buy, sell = EXCLUDED.sell, volume_24h = EXCLUDED.volume_24h, value_24h = EXCLUDED.value_24h, change_24h_pct = EXCLUDED.change_24h_pct, as_of = EXCLUDED.as_of`),
        point: db.prepare(`INSERT INTO trade_game_points (game, item_id, at, price) VALUES (?, ?, ?, ?) ON CONFLICT (game, item_id, at) DO UPDATE SET price = EXCLUDED.price`),
        dayAgo: db.prepare('SELECT item_id, price FROM trade_game_points WHERE game = ? AND at = ?'),
        names: db.prepare('SELECT max(updated_at) AS at FROM trade_game_items WHERE game = ?'),
    };

    async function readGame(game) {
        const got = await games[game]();
        const at = store.now();
        const last = await q.names.get(game);
        if (!last || !last.at || last.at < at - DAY) for (const i of got.items) await q.item.run(game, i.id, i.name, slugOf(i.name), JSON.stringify(i.extra || {}), at);
        const known = new Set(got.items.map((i) => i.id));
        const hour = Math.floor(at / HOUR) * HOUR;
        const before = new Map((await q.dayAgo.all(game, hour - DAY)).map((r) => [r.item_id, Number(r.price)]));
        const rows = Object.entries(got.prices).filter(([id]) => known.has(id)).map(([id, p]) => ({ id, ...p, mid: mid(p) })).filter((p) => p.mid != null);
        for (const p of rows) p.value = p.volume ? p.volume * p.mid : 0;
        rows.sort((a, b) => b.value - a.value);
        await store.tx(async () => {
            for (const p of rows) {
                const b = before.get(p.id);
                await q.latest.run(game, p.id, p.buy, p.sell, p.volume || null, p.value || null, b ? Math.round(((p.mid - b) / b) * 10000) / 100 : null, p.as_of || at);
            }
            for (const p of rows.slice(0, HISTORY_TOP)) await q.point.run(game, p.id, hour, p.mid);
        });
        return rows.length;
    }

    async function tick() {
        const out = { priced: 0, failed: 0 };
        if (!games) return out;
        for (const game of Object.keys(GAMES)) {
            try { out.priced += await readGame(game); } catch (err) { out.failed++; log.warn(`[Trade] game prices (${game}): ${err.message}`); }
        }
        // History older than a year goes; an hour's points stay for the items that were most traded then.
        await db.prepare('DELETE FROM trade_game_points WHERE at < ?').run(store.now() - 366 * DAY);
        return out;
    }

    const view = (game, r) => ({ game, id: r.item_id, name: r.name, slug: r.slug, buy: n(r.buy), sell: n(r.sell), price: r.buy != null || r.sell != null ? mid({ buy: n(r.buy), sell: n(r.sell) }) : null,
        volume_24h: n(r.volume_24h), value_24h: n(r.value_24h), change_24h_pct: n(r.change_24h_pct), as_of: r.as_of ? new Date(Number(r.as_of)).toISOString() : null, extra: r.extra || {} });
    const SORTS = { traded: 'l.value_24h DESC NULLS LAST', gainers: 'l.change_24h_pct DESC NULLS LAST', losers: 'l.change_24h_pct ASC NULLS LAST', price: 'GREATEST(COALESCE(l.buy,0), COALESCE(l.sell,0)) DESC', name: 'i.name ASC' };
    async function list(game, { sort = 'traded', q: text = '', limit = 50, offset = 0, minValue = 0 } = {}) {
        if (!GAMES[game]) return null;
        const where = ['l.game = ?'];
        const args = [game];
        if (text) { where.push('lower(i.name) LIKE ?'); args.push(`%${String(text).toLowerCase().replace(/[%_\\]/g, (c) => `\\${c}`)}%`); }
        // A mover is one that trades: a big swing in a thin market says little.
        if (sort === 'gainers' || sort === 'losers') { where.push('l.value_24h >= ?', sort === 'gainers' ? 'l.change_24h_pct > 0' : 'l.change_24h_pct < 0'); args.push(Math.max(minValue, game === 'osrs' ? 50_000_000 : 5_000_000)); }
        const rows = await db.prepare(`SELECT l.*, i.name, i.slug, i.extra FROM trade_game_latest l JOIN trade_game_items i ON i.game = l.game AND i.item_id = l.item_id
            WHERE ${where.join(' AND ')} ORDER BY ${SORTS[sort] || SORTS.traded}, i.name LIMIT ? OFFSET ?`).all(...args, Math.min(200, limit), Math.max(0, offset));
        return rows.map((r) => view(game, r));
    }
    async function item(game, id, { range = '7d' } = {}) {
        if (!GAMES[game]) return null;
        const r = await db.prepare(`SELECT l.*, i.name, i.slug, i.extra FROM trade_game_items i LEFT JOIN trade_game_latest l ON l.game = i.game AND l.item_id = i.item_id WHERE i.game = ? AND i.item_id = ?`).get(game, String(id));
        if (!r) return null;
        const span = RANGES[range] || RANGES['7d'];
        const points = (await db.prepare('SELECT at, price FROM trade_game_points WHERE game = ? AND item_id = ? AND at >= ? ORDER BY at').all(game, String(id), store.now() - span)).map((p) => ({ at: Number(p.at), price: Number(p.price) }));
        return { ...view(game, r), range, points, market: GAMES[game] };
    }
    async function overview(game) {
        if (!GAMES[game]) return null;
        const [traded, gainers, losers] = await Promise.all([list(game, { sort: 'traded', limit: 10 }), list(game, { sort: 'gainers', limit: 5 }), list(game, { sort: 'losers', limit: 5 })]);
        const stats = await db.prepare('SELECT count(*) AS items, sum(value_24h) AS value, max(as_of) AS as_of FROM trade_game_latest WHERE game = ?').get(game);
        return { game, ...GAMES[game], items: Number(stats.items), value_24h: n(stats.value), as_of: stats.as_of ? new Date(Number(stats.as_of)).toISOString() : null, traded, gainers, losers };
    }
    return { tick, readGame, list, item, overview, GAMES, RANGES };
}

module.exports = { createGamesDomain, GAMES, RANGES };
