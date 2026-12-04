'use strict';
/**
 * Game markets (fixed hosts, public and keyless; 12-04, domain/games.js):
 *   osrs()      the RuneScape Wiki's real-time Grand Exchange prices (https://prices.runescape.wiki): the item list
 *               (once a day), the latest high and low prices and the last day's averages and volumes. The wiki asks
 *               for a User-Agent that says who is asking, with a contact: Trade's own (TRADE_SEC_USER_AGENT's).
 *   hypixel()   Hypixel SkyBlock's bazaar (https://api.hypixel.net/v2/skyblock/bazaar) and its item list (once a day).
 * One call per endpoint per read; reads are minutes apart.
 */
const DAY = 86_400_000;

function createGames({ config, fetchImpl = globalThis.fetch, now = () => Date.now() }) {
    const get = async (url, max = 16 * 1024 * 1024) => {
        const res = await fetchImpl(url, { headers: { 'User-Agent': config.sec.userAgent, Accept: 'application/json' }, signal: AbortSignal.timeout(30_000), redirect: 'error' });
        if (!res.ok) throw new Error(`${new URL(url).hostname} answered ${res.status}`);
        const text = await res.text();
        if (text.length > max) throw new Error('more than expected');
        return JSON.parse(text);
    };
    const cache = new Map();
    async function daily(key, url) {
        const hit = cache.get(key);
        if (hit && hit.at > now() - DAY) return hit.v;
        const v = await get(url);
        cache.set(key, { at: now(), v });
        return v;
    }

    /** → { items: [{ id, name, extra }], prices: { id: { buy, sell, volume, as_of, avg } } } */
    async function osrs() {
        const mapping = await daily('osrs-mapping', 'https://prices.runescape.wiki/api/v1/osrs/mapping');
        const latest = await get('https://prices.runescape.wiki/api/v1/osrs/latest');
        const day = await get('https://prices.runescape.wiki/api/v1/osrs/24h');
        const items = (Array.isArray(mapping) ? mapping : []).filter((m) => m && Number.isInteger(m.id) && m.name).map((m) => ({
            id: String(m.id), name: String(m.name).slice(0, 120),
            extra: { members: !!m.members, limit: m.limit || null, high_alch: m.highalch || null, icon: m.icon || null, examine: m.examine ? String(m.examine).slice(0, 200) : null },
        }));
        const prices = {};
        for (const [id, p] of Object.entries((latest && latest.data) || {})) {
            const d = (day && day.data && day.data[id]) || {};
            const buy = Number.isFinite(p.high) ? p.high : null;
            const sell = Number.isFinite(p.low) ? p.low : null;
            if (buy == null && sell == null) continue;
            prices[id] = { buy, sell, volume: (d.highPriceVolume || 0) + (d.lowPriceVolume || 0), as_of: Math.max(p.highTime || 0, p.lowTime || 0) * 1000 || now() };
        }
        return { items, prices };
    }

    async function hypixel() {
        const meta = await daily('hypixel-items', 'https://api.hypixel.net/v2/resources/skyblock/items');
        const bazaar = await get('https://api.hypixel.net/v2/skyblock/bazaar');
        if (!bazaar || bazaar.success !== true) throw new Error('the bazaar answered without success');
        const names = new Map(((meta && meta.items) || []).map((i) => [i.id, i]));
        const items = [];
        const prices = {};
        for (const [id, prod] of Object.entries(bazaar.products || {})) {
            const qs = prod && prod.quick_status;
            if (!qs) continue;
            const m = names.get(id);
            const name = m && m.name ? String(m.name).replace(/§./g, '') : id.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
            items.push({ id, name: name.slice(0, 120), extra: { tier: m ? m.tier || null : null, category: m ? m.category || null : null, npc_sell_price: m ? m.npc_sell_price || null : null } });
            // The bazaar's quick status: what an instant buy costs (buyPrice) and an instant sale gets (sellPrice);
            // its moving week, a seventh of it for a day.
            prices[id] = { buy: Number.isFinite(qs.buyPrice) && qs.buyPrice > 0 ? qs.buyPrice : null, sell: Number.isFinite(qs.sellPrice) && qs.sellPrice > 0 ? qs.sellPrice : null,
                volume: Math.round(((qs.buyMovingWeek || 0) + (qs.sellMovingWeek || 0)) / 7), as_of: Number(bazaar.lastUpdated) || now() };
        }
        return { items, prices };
    }

    return { osrs, hypixel };
}

module.exports = { createGames };
