'use strict';
/**
 * Markets pages (12-04; domain/markets.js): crypto by market cap, gold and silver, and the price section of an
 * instrument page with its chart. Every price says where it came from and when. Charts are inline SVG (no script).
 */
const { html, raw, breadcrumbsHtml } = require('openvibe-publishing/ssr');

const money = (v, { cents = true } = {}) => {
    if (v == null || !Number.isFinite(Number(v))) return '–';
    const x = Number(v);
    const a = Math.abs(x);
    if (a >= 1e12) return `$${(x / 1e12).toFixed(2)}T`;
    if (a >= 1e9) return `$${(x / 1e9).toFixed(2)}B`;
    if (a >= 1e6) return `$${(x / 1e6).toFixed(2)}M`;
    const digits = a >= 1000 ? 0 : a >= 1 ? 2 : a >= 0.01 ? 4 : 8;
    return `$${x.toLocaleString('en-US', { minimumFractionDigits: cents ? Math.min(2, digits) : 0, maximumFractionDigits: digits })}`;
};
const change = (v) => (v == null ? html`<span class="mk-flat">–</span>` : html`<span class="${Number(v) >= 0 ? 'mk-up' : 'mk-down'}">${Number(v) >= 0 ? '+' : ''}${Number(v).toFixed(2)}%</span>`);
const when = (iso) => html`<time datetime="${iso}" data-ov-time>${iso.slice(0, 16).replace('T', ' ')} UTC</time>`;

/** A price line over time as an inline SVG (min and max named), or nothing with fewer than two points. */
function chart(points, { width = 640, height = 160, label = 'Price' } = {}) {
    if (!points || points.length < 2) return '';
    const xs = points.map((p) => p.at);
    const ys = points.map((p) => p.price);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const sx = (x) => ((x - x0) / Math.max(1, x1 - x0)) * (width - 8) + 4;
    const sy = (y) => height - 6 - ((y - y0) / Math.max(1e-12, y1 - y0)) * (height - 12);
    const d = points.map((p, i) => `${i ? 'L' : 'M'}${sx(p.at).toFixed(1)},${sy(p.price).toFixed(1)}`).join('');
    const up = ys[ys.length - 1] >= ys[0];
    return html`<figure class="mk-chart"><svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="${label}: from ${money(ys[0])} to ${money(ys[ys.length - 1])}, between ${money(y0)} and ${money(y1)}">
<path d="${d}" fill="none" stroke="${up ? '#30a46c' : '#e5484d'}" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>
<figcaption>High ${money(y1)} · low ${money(y0)}</figcaption></figure>`;
}

function rangeTabs(base, range) {
    return html`<ul class="tr-chips" aria-label="Range">${['1d', '7d', '30d', '1y'].map((r) => html`<li>${r === range ? html`<span aria-current="true">${r}</span>` : html`<a href="${base}?range=${r}">${r}</a>`}</li>`)}</ul>`;
}

function quotesTable(list) {
    if (!list.length) return html`<p class="empty">No prices read yet.</p>`;
    return html`<div class="pp-scroll" role="region" tabindex="0" aria-label="Prices"><table class="pp-table mk-table"><thead><tr><th scope="col" class="num">#</th><th scope="col">Name</th><th scope="col" class="num">Price</th><th scope="col" class="num">24 h</th><th scope="col" class="num">7 d</th><th scope="col" class="num">Market cap</th><th scope="col" class="num">Volume 24 h</th></tr></thead>
<tbody>${list.map((x) => html`<tr><td class="num" data-label="#">${x.rank || '–'}</td><td data-label="Name"><a href="/i/${encodeURIComponent(x.symbol)}">${x.name}</a> <small>${x.symbol.replace(/-USD$/, '')}</small></td>
<td class="num" data-label="Price">${money(x.price)}</td><td class="num" data-label="24 h">${change(x.change_24h_pct)}</td><td class="num" data-label="7 d">${change(x.change_7d_pct)}</td><td class="num" data-label="Market cap">${money(x.market_cap)}</td><td class="num" data-label="Volume 24 h">${money(x.volume_24h)}</td></tr>`)}</tbody></table></div>`;
}

function marketsPage({ crypto, metals, movers, stats }) {
    const newest = stats.newest;
    return html`${raw(breadcrumbsHtml([{ name: 'Trade', url: '/' }, { name: 'Markets' }]))}
<h1>Markets</h1>
<p class="lede">Crypto, gold and silver as their sources price them, every few minutes, and the people moving stocks. Information only; not investment advice.</p>
${newest ? html`<p class="muted">Prices read ${when(newest)} from CoinGecko. Stock prices come when a stock price source is set up.</p>` : ''}
<section aria-labelledby="mk-metals"><h2 id="mk-metals">Gold and silver</h2>
${metals.length ? html`<ul class="mk-cards">${metals.map((m) => html`<li><a href="/i/${encodeURIComponent(m.symbol)}"><strong>${m.name}</strong><span class="mk-big">${money(m.price)}</span>${change(m.change_24h_pct)}</a><small>${m.extra.note || ''}</small></li>`)}</ul>` : html`<p class="empty">Not read yet.</p>`}</section>
<section aria-labelledby="mk-crypto"><h2 id="mk-crypto">Crypto by market cap</h2>${quotesTable(crypto.slice(0, 15))}<p><a href="/crypto">All ${crypto.length} coins</a></p></section>
${movers && movers.length ? html`<section aria-labelledby="mk-people"><h2 id="mk-people">Insiders selling the most this month</h2><ol class="pp-movers">${movers.map((m) => html`<li><a href="/p/${Number(m.person.cik)}-${m.person.slug}">${m.person.name}</a> <span>${m.symbol || ''}</span> <strong>${money(m.value_usd, { cents: false })}</strong></li>`)}</ol><p><a href="/people">People</a> · <a href="/signals">Signals</a> · <a href="/funds">Funds</a> · <a href="/games">Game economies</a> · <a href="/congress">Congress</a></p></section>` : ''}`;
}

function cryptoPage({ list }) {
    return html`${raw(breadcrumbsHtml([{ name: 'Trade', url: '/' }, { name: 'Markets', url: '/markets' }, { name: 'Crypto' }]))}
<h1>Crypto by market cap</h1>
<p class="lede">The largest coins as CoinGecko prices them, every few minutes. Information only; not investment advice.</p>
${quotesTable(list)}
<p>As JSON: <a href="/api/v1/quotes?kind=crypto">/api/v1/quotes?kind=crypto</a></p>`;
}

/** The instrument page's price section: the quote, where it came from, the chart and its range. */
function priceSection({ quote, points, range, symbol }) {
    if (!quote) return '';
    const e = quote.extra || {};
    return html`<section aria-labelledby="price-h" class="mk-price"><h2 id="price-h">Price</h2>
<p class="mk-now"><span class="mk-big">${money(quote.price)}</span> ${change(quote.change_24h_pct)} <small>24 h</small> ${quote.change_7d_pct != null ? html`${change(quote.change_7d_pct)} <small>7 d</small>` : ''}</p>
<p class="muted">As of ${when(quote.as_of)}, read from ${quote.source.startsWith('coingecko') ? 'CoinGecko' : quote.source}${e.note ? `, ${e.note}` : ''}.</p>
${rangeTabs(`/i/${encodeURIComponent(symbol)}`, range)}${raw(String(chart(points, { label: `${symbol} price` })))}
<dl class="mk-facts">${quote.market_cap != null ? html`<dt>Market cap</dt><dd>${money(quote.market_cap)}</dd>` : ''}${quote.volume_24h != null ? html`<dt>Volume, 24 h</dt><dd>${money(quote.volume_24h)}</dd>` : ''}${quote.high_24h != null ? html`<dt>24 h range</dt><dd>${money(quote.low_24h)} – ${money(quote.high_24h)}</dd>` : ''}${e.ath ? html`<dt>All-time high</dt><dd>${money(e.ath)}${e.ath_date ? ` (${String(e.ath_date).slice(0, 10)})` : ''}</dd>` : ''}${e.circulating_supply ? html`<dt>In circulation</dt><dd>${Number(e.circulating_supply).toLocaleString('en-US', { maximumFractionDigits: 0 })}${e.max_supply ? ` of ${Number(e.max_supply).toLocaleString('en-US', { maximumFractionDigits: 0 })}` : ''}</dd>` : ''}${quote.rank ? html`<dt>Rank by market cap</dt><dd>${quote.rank}</dd>` : ''}</dl>
<p class="muted">History: <a href="/api/v1/history/${encodeURIComponent(symbol)}?range=${range}">/api/v1/history/${symbol}?range=${range}</a></p></section>`;
}

const STYLES = `
.mk-up{color:#30a46c;font-variant-numeric:tabular-nums}.mk-down{color:#e5484d;font-variant-numeric:tabular-nums}.mk-flat{color:var(--muted,#6b7280)}
.mk-big{font-size:1.6rem;font-weight:700;font-variant-numeric:tabular-nums;margin-right:.4rem}.mk-now{display:flex;flex-wrap:wrap;align-items:baseline;gap:.35rem .6rem;margin:.2rem 0}
.mk-cards{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,16rem),1fr));gap:.8rem}
.mk-cards li{border:1px solid var(--line,rgba(127,127,127,.25));border-radius:.8rem;padding:.8rem 1rem;display:grid;gap:.3rem}.mk-cards a{display:flex;flex-wrap:wrap;align-items:baseline;gap:.2rem .6rem;text-decoration:none;color:inherit}
.mk-cards a strong{flex:1 1 100%}.mk-cards small{color:var(--muted,#6b7280)}
.mk-chart{margin:.6rem 0}.mk-chart svg{width:100%;height:10rem;display:block;border-radius:.6rem;background:color-mix(in srgb,currentColor 4%,transparent)}.mk-chart figcaption{font-size:.85rem;color:var(--muted,#6b7280)}
.mk-facts{display:grid;grid-template-columns:max-content 1fr;gap:.3rem 1rem}.mk-facts dt{color:var(--muted,#6b7280)}.mk-facts dd{margin:0;font-variant-numeric:tabular-nums}
.mk-table td:nth-child(2) small{color:var(--muted,#6b7280)}
`;

module.exports = { marketsPage, cryptoPage, priceSection, chart, money, STYLES };
