'use strict';
/**
 * Game economies pages (12-04; domain/games.js): each game's market in its own coin, the most traded items, the biggest
 * moves, and one item's prices with a chart. Every price says where it came from and when.
 */
const { html, raw, breadcrumbsHtml } = require('openvibe-publishing/ssr');
const { chart } = require('./markets');
const { stamp } = require('./dates');
const { gameItemRef, cardAttr, pageCount, label } = require('./entity-views');

const coin = (v, unit) => {
    if (v == null || !Number.isFinite(Number(v))) return '–';
    const x = Number(v), a = Math.abs(x);
    const s = a >= 1e9 ? `${(x / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(x / 1e6).toFixed(2)}M` : a >= 1e4 ? `${(x / 1e3).toFixed(1)}k` : x.toLocaleString('en-US', { maximumFractionDigits: a < 10 ? 2 : 0 });
    return `${s} ${unit}`;
};
const change = (v) => (v == null ? html`<span class="mk-flat">–</span>` : html`<span class="${Number(v) >= 0 ? 'mk-up' : 'mk-down'}">${Number(v) >= 0 ? '+' : ''}${Number(v).toFixed(1)}%</span>`);
const itemHref = (x) => `/games/${x.game}/${encodeURIComponent(x.id)}-${x.slug}`;
const NOTE = 'Prices inside the game, in its own coin. Information only: nothing here sells game items for money.';

function itemsTable(list, g) {
    if (!list || !list.length) return html`<p class="empty">Nothing read yet.</p>`;
    return html`<div class="pp-scroll" role="region" tabindex="0" aria-label="Items"><table class="pp-table"><thead><tr><th scope="col">Item</th><th scope="col" class="num">Price</th><th scope="col" class="num">24 h</th><th scope="col" class="num">Traded a day</th></tr></thead>
<tbody>${list.map((x) => html`<tr${cardAttr(gameItemRef(x))}><td data-label="Item">${label(gameItemRef(x), itemHref(x), x.name)}</td><td class="num" data-label="Price">${coin(x.price, g.coin)}</td><td class="num" data-label="24 h">${change(x.change_24h_pct)}</td><td class="num" data-label="Traded a day">${coin(x.value_24h, g.coin)}</td></tr>`)}</tbody></table></div>`;
}

/** What the game's terms want said beside its prices (openvibe-sdk/data-rights). */
const rights = require('openvibe-sdk/data-rights');
const credit = (g) => { const c = rights.credit(g.rights); return c ? html`<p class="muted"><a href="${c.href}" rel="noopener">${c.text}</a></p>` : ''; };

function gamesPage({ overviews }) {
    return html`${raw(breadcrumbsHtml([{ name: 'Trade', url: '/' }, { name: 'Game economies' }]))}
<h1>Game economies</h1>
<p class="lede">What players pay for items inside games that publish their markets: the most traded, and what rose and fell today. ${NOTE}</p>
${overviews.map((o) => html`<section aria-labelledby="g-${o.game}"><h2 id="g-${o.game}"><a href="/games/${o.game}">${o.name}: the ${o.market}</a></h2>
<p class="muted">${o.items.toLocaleString('en-US')} items${o.value_24h ? ` · ${coin(o.value_24h, o.coin)} traded a day` : ''}${o.as_of ? html` · read ${stamp(o.as_of)} from ${o.source}` : ''}</p>
<div class="pp-grid"><div><h3>Most traded</h3>${itemsTable(o.traded.slice(0, 6), o)}</div><div><h3>Rising</h3>${itemsTable(o.gainers, o)}<h3>Falling</h3>${itemsTable(o.losers, o)}</div></div></section>`)}`;
}

function gamePage({ o, list, sort, q, page }) {
    const SORT_WORDS = [['traded', 'Most traded'], ['gainers', 'Rising'], ['losers', 'Falling'], ['price', 'Priciest'], ['name', 'A to Z']];
    const href = (over) => { const u = new URLSearchParams({ ...(sort !== 'traded' ? { sort } : {}), ...(q ? { q } : {}), ...over }); for (const [k, v] of [...u]) if (!v) u.delete(k); const s = u.toString(); return `/games/${o.game}${s ? `?${s}` : ''}`; };
    return html`${raw(breadcrumbsHtml([{ name: 'Trade', url: '/' }, { name: 'Game economies', url: '/games' }, { name: o.name }]))}
<h1>${o.name}: the ${o.market}</h1>
<p class="lede">${o.items.toLocaleString('en-US')} items${o.value_24h ? `, ${coin(o.value_24h, o.coin)} traded a day` : ''}. Prices from <a href="${o.source_url}" rel="noopener">${o.source}</a>. ${NOTE}</p>
<form class="search" method="get" action="/games/${o.game}" role="search"><label for="gq">Find an item</label><input id="gq" name="q" type="search" maxlength="60" value="${q}" data-ov-trending="off">${sort !== 'traded' ? html`<input type="hidden" name="sort" value="${sort}">` : ''}<button type="submit">Find</button></form>
<ul class="tr-chips" aria-label="Order">${SORT_WORDS.map(([k, w]) => html`<li>${k === sort ? html`<span aria-current="true">${w}</span>` : html`<a href="${href({ sort: k === 'traded' ? '' : k, page: '' })}">${w}</a>`}</li>`)}</ul>
${itemsTable(list, o)}
${list.length === 50 ? html`<p><a href="${href({ page: String(page + 1) })}">More</a></p>` : ''}${credit(o)}`;
}

function itemPage({ it }) {
    const g = it.market, e = it.extra || {};
    return html`${raw(breadcrumbsHtml([{ name: 'Trade', url: '/' }, { name: 'Game economies', url: '/games' }, { name: g.name, url: `/games/${it.game}` }, { name: it.name }]))}
<h1>${it.name} <span class="name">${g.name}</span></h1>
${pageCount(gameItemRef(it))}
<p class="mk-now"><span class="mk-big">${coin(it.price, g.coin)}</span> ${change(it.change_24h_pct)} <small>24 h</small></p>
<p class="muted">${g.buyWord} ${coin(it.buy, g.coin)} · ${g.sellWord} ${coin(it.sell, g.coin)}${it.as_of ? html` · as of ${stamp(it.as_of)}` : ''}, from ${g.source}. ${NOTE}</p>
<ul class="tr-chips" aria-label="Range">${['1d', '7d', '30d', '1y'].map((r) => html`<li>${r === it.range ? html`<span aria-current="true">${r}</span>` : html`<a href="${itemHref(it)}?range=${r}">${r}</a>`}</li>`)}</ul>
${it.points.length >= 2 ? raw(String(chart(it.points, { label: `${it.name} price` }))) : html`<p class="muted">A chart comes as hourly prices are kept (for the ${400} most traded items of each game).</p>`}
<dl class="mk-facts">${it.volume_24h != null ? html`<dt>Traded a day</dt><dd>${Number(it.volume_24h).toLocaleString('en-US')} (${coin(it.value_24h, g.coin)})</dd>` : ''}${e.limit ? html`<dt>Buy limit</dt><dd>${e.limit} every 4 hours</dd>` : ''}${e.high_alch ? html`<dt>High alchemy</dt><dd>${coin(e.high_alch, g.coin)}</dd>` : ''}${e.members != null && it.game === 'osrs' ? html`<dt>Members only</dt><dd>${e.members ? 'Yes' : 'No'}</dd>` : ''}${e.tier ? html`<dt>Rarity</dt><dd>${String(e.tier).toLowerCase()}</dd>` : ''}${e.npc_sell_price ? html`<dt>Sells to an NPC for</dt><dd>${coin(e.npc_sell_price, g.coin)}</dd>` : ''}</dl>
${e.examine ? html`<p class="muted">“${e.examine}”</p>` : ''}
${credit(g)}${rights.may(g.rights, 'pass_on') ? html`<p class="muted">As JSON: <a href="/api/v1/games/${it.game}/${encodeURIComponent(it.id)}?range=${it.range}">/api/v1/games/${it.game}/${it.id}</a></p>` : ''}`;
}

module.exports = { gamesPage, gamePage, itemPage, itemHref };
