'use strict';
/**
 * Game economies (12-04; the owner: "virtual currencies in games … where it's allowed"): Old School RuneScape's Grand
 * Exchange (the RuneScape Wiki's prices) and Hypixel SkyBlock's bazaar are read in each game's own coin: every item's
 * latest price, the most traded first, hourly history for the most traded, the change from a day before (and a thin
 * market never leads the movers), the pages and the API. Real-shaped answers through a fake fetch.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { createGames } = require('../server/clients/games');

const quiet = { log() {}, warn() {}, error() {} };
const json = (v) => new Response(JSON.stringify(v));

(async () => {
    let tbowHigh = 1_450_000_000, diamond = 1380.59;
    const asked = [];
    const fake = async (url, init) => {
        asked.push([url, init.headers['User-Agent']]);
        const t = 1796422312;
        if (url.endsWith('/osrs/mapping')) return json([{ id: 20997, name: 'Twisted bow', members: true, limit: 8, highalch: 2400000, icon: 'Twisted bow.png', examine: 'A mystical bow carved from the twisted remains of the Great Olm.' },
            { id: 2, name: 'Cannonball', members: true, limit: 11000, highalch: 3 }, { id: 9999, name: 'Rare thing', members: true }]);
        if (url.endsWith('/osrs/latest')) return json({ data: { 20997: { high: tbowHigh, highTime: t, low: 1_440_000_000, lowTime: t }, 2: { high: 225, highTime: t, low: 213, lowTime: t }, 9999: { high: 1000, highTime: t, low: 900, lowTime: t }, 555: { high: 5, low: 4 } } });
        if (url.endsWith('/osrs/24h')) return json({ data: { 20997: { highPriceVolume: 6, lowPriceVolume: 4 }, 2: { highPriceVolume: 19_483_918, lowPriceVolume: 15_330_876 }, 9999: { highPriceVolume: 1, lowPriceVolume: 0 } } });
        if (url.endsWith('/resources/skyblock/items')) return json({ success: true, items: [{ id: 'ENCHANTED_DIAMOND', name: 'Enchanted Diamond', tier: 'UNCOMMON', category: 'ORE', npc_sell_price: 1280 }] });
        if (url.endsWith('/skyblock/bazaar')) return json({ success: true, lastUpdated: t * 1000, products: { ENCHANTED_DIAMOND: { quick_status: { productId: 'ENCHANTED_DIAMOND', sellPrice: 1246.98, sellVolume: 5_481_454, sellMovingWeek: 20_663_552, buyPrice: diamond, buyMovingWeek: 6_419_005 } },
            NO_NAME_ITEM: { quick_status: { sellPrice: 10, buyPrice: 12, sellMovingWeek: 7, buyMovingWeek: 7 } } } });
        return new Response('{}', { status: 404 });
    };
    const clients = createGames({ config: { sec: { userAgent: 'test agent' } }, fetchImpl: fake });

    await check('the clients read each game\'s items and prices, as a player would trade them', async () => {
        const o = await clients.osrs();
        assert.deepStrictEqual(o.items.map((i) => i.name), ['Twisted bow', 'Cannonball', 'Rare thing']);
        assert.deepStrictEqual(o.prices['20997'], { buy: 1_450_000_000, sell: 1_440_000_000, volume: 10, as_of: 1796422312000 });
        const h = await clients.hypixel();
        assert.deepStrictEqual(h.items.map((i) => [i.id, i.name]), [['ENCHANTED_DIAMOND', 'Enchanted Diamond'], ['NO_NAME_ITEM', 'No Name Item']]);
        assert.deepStrictEqual([h.prices.ENCHANTED_DIAMOND.buy, h.prices.ENCHANTED_DIAMOND.volume], [1380.59, Math.round((20_663_552 + 6_419_005) / 7)]);
        assert.ok(asked.every(([u, ua]) => ua === 'test agent' && /^https:\/\/(prices\.runescape\.wiki|api\.hypixel\.net)\//.test(u)), 'each request says who is asking');
        const n = asked.filter(([u]) => u.endsWith('/osrs/mapping')).length;
        await clients.osrs();
        assert.strictEqual(asked.filter(([u]) => u.endsWith('/osrs/mapping')).length, n, 'the item list once a day');
    });

    const t = await boot({ log: quiet, games: clients });
    const g = t.ctx.gameMarkets;
    await check('a tick: every item\'s price, the most traded first, the change from a day before', async () => {
        const r = await g.tick();
        assert.deepStrictEqual([r.priced, r.failed], [5, 0], JSON.stringify(r));
        const list = await g.list('osrs');
        assert.deepStrictEqual(list.map((x) => x.name), ['Twisted bow', 'Cannonball', 'Rare thing'], 'by gold traded a day');
        assert.deepStrictEqual([list[0].buy, list[0].sell, list[0].price, list[0].change_24h_pct], [1_450_000_000, 1_440_000_000, 1_445_000_000, null]);
        tbowHigh = 1_620_000_000; diamond = 1500;
        t.clock.advance(24 * 3_600_000);
        await g.tick();
        const bow = (await g.list('osrs'))[0];
        assert.strictEqual(bow.change_24h_pct, 5.88, 'from 1.445B to 1.53B');
        assert.deepStrictEqual((await g.list('osrs', { sort: 'gainers' })).map((x) => x.name), ['Twisted bow'], 'a thin market never leads the movers');
        assert.deepStrictEqual((await g.list('osrs', { q: 'cannon' })).map((x) => x.name), ['Cannonball']);
    });

    await check('the pages and the API: game economies, a game\'s market, an item with its chart', async () => {
        const all = await t.get('/games');
        assert.strictEqual(all.status, 200);
        assert.match(all.text, /Old School RuneScape: the Grand Exchange/);
        assert.match(all.text, /nothing here sells game items for money/);
        const osrs = await t.get('/games/osrs?sort=gainers');
        assert.match(osrs.text, /<a href="\/games\/osrs\/20997-twisted-bow">Twisted bow<\/a>/);
        assert.match(osrs.text, /<span class="mk-up">\+5\.9%<\/span>/);
        assert.strictEqual((await t.get('/games/osrs/20997')).headers.get('location'), '/games/osrs/20997-twisted-bow');
        const bow = await t.get('/games/osrs/20997-twisted-bow?range=7d');
        assert.match(bow.text, /1\.53B gp/);
        assert.match(bow.text, /<svg viewBox="0 0 640 160"/);
        assert.match(bow.text, /Buy limit<\/dt><dd>8 every 4 hours/);
        const dia = await t.get('/games/hypixel/ENCHANTED_DIAMOND-enchanted-diamond');
        assert.match(dia.text, /Sells to an NPC for/);
        // An item's page has its Markdown twin: this router used to take "20997-twisted-bow.md" for an item and answer 404, 10,727 times on 2026-12-06.
        const twin = await t.get('/games/osrs/20997-twisted-bow.md');
        assert.strictEqual(twin.status, 200); assert.match(twin.headers.get('content-type'), /^text\/markdown/); assert.ok(twin.text.includes('Twisted bow'));
        assert.strictEqual((await t.get('/games/wow')).status, 404);
        // Hypixel lets us show its market and not give it on (openvibe-sdk/data-rights); its pages say who they are not.
        assert.match(dia.text, /Not affiliated with or endorsed by Hypixel/); assert.ok(!dia.text.includes('/api/v1/games/hypixel'));
        assert.deepStrictEqual((await t.get('/api/v1/games')).json().data.map((x) => x.game), ['osrs']);
        const held = await t.get('/api/v1/games/hypixel'); assert.strictEqual(held.status, 404); assert.match(held.json().detail, /proxying the Public API/);
        assert.strictEqual((await t.get('/api/v1/games/hypixel/ENCHANTED_DIAMOND')).status, 404);
        assert.strictEqual((await t.get('/api/v1/games/osrs')).json().data[0].game, 'osrs');
        assert.strictEqual((await t.get('/api/v1/games/osrs/20997?range=7d')).json().points.length, 2);
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
