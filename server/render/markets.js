'use strict';
/**
 * Markets pages (12-04; domain/markets.js): crypto by market cap, gold and silver, and the price section of an
 * instrument page with its chart. Every price says where it came from and when. Charts are inline SVG (no script).
 */
const { html, raw, breadcrumbsHtml } = require('openvibe-publishing/ssr');
const rights = require('openvibe-sdk/data-rights');
const tradingview = require('./tradingview');
const { day } = require('./dates');
const { viewAttr, viewCount } = require('./views');

/** The words and link a source wants beside its data (openvibe-sdk/data-rights). */
const creditLine = (id) => { const c = rights.credit(id); return c ? html`<a href="${c.href}" rel="noopener">${c.text}</a>` : ''; };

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
const when = (v) => {
    const d = v instanceof Date ? v : typeof v === 'number' ? new Date(v) : v == null ? null : new Date(String(v));
    if (!d || Number.isNaN(d.getTime())) return html`<span class="muted">not stated by the source</span>`;
    const iso = d.toISOString();
    return html`<time datetime="${iso}" data-ov-time>${iso.slice(0, 16).replace('T', ' ')} UTC</time>`;
};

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

// The page-only list rows are active instruments. A missing id remains an ordinary uncounted row.
const instrumentOf = (x) => ({ id: x.instrument_id, status: 'active' });
function quotesTable(list) {
    if (!list.length) return html`<p class="empty">No prices read yet.</p>`;
    return html`<div class="pp-scroll" role="region" tabindex="0" aria-label="Prices"><table class="pp-table mk-table"><thead><tr><th scope="col" class="num">#</th><th scope="col">Name</th><th scope="col" class="num">Price</th><th scope="col" class="num">24 h</th><th scope="col" class="num">7 d</th><th scope="col" class="num">Market cap</th><th scope="col" class="num">Volume 24 h</th></tr></thead>
<tbody>${list.map((x) => html`<tr${viewAttr(instrumentOf(x))}><td class="num" data-label="#">${x.rank || '–'}</td><td data-label="Name"><span class="mk-name"><a href="/i/${encodeURIComponent(x.symbol)}">${x.name}</a> <small>${x.symbol.replace(/-USD$/, '')}</small>${viewCount(instrumentOf(x), 'mk-views')}</span></td>
<td class="num" data-label="Price">${money(x.price)}</td><td class="num" data-label="24 h">${change(x.change_24h_pct)}</td><td class="num" data-label="7 d">${change(x.change_7d_pct)}</td><td class="num" data-label="Market cap">${money(x.market_cap)}</td><td class="num" data-label="Volume 24 h">${money(x.volume_24h)}</td></tr>`)}</tbody></table></div>`;
}

/** Stocks at their last close: name, close, the day's change, 7 days, the dollars traded. */
function stocksTable(list) {
    if (!list.length) return html`<p class="empty">No stock prices read yet.</p>`;
    return html`<div class="pp-scroll" role="region" tabindex="0" aria-label="Stocks"><table class="pp-table mk-table"><thead><tr><th scope="col">Company</th><th scope="col" class="num">Close</th><th scope="col" class="num">Day</th><th scope="col" class="num">7 d</th><th scope="col" class="num">Traded</th></tr></thead>
<tbody>${list.map((x) => html`<tr${viewAttr(instrumentOf(x))}><td data-label="Company"><span class="mk-name"><a href="/i/${encodeURIComponent(x.symbol)}">${x.name}</a> <small>${x.symbol}</small>${viewCount(instrumentOf(x), 'mk-views')}</span></td>
<td class="num" data-label="Close">${money(x.price)}</td><td class="num" data-label="Day">${change(x.change_24h_pct)}</td><td class="num" data-label="7 d">${change(x.change_7d_pct)}</td><td class="num" data-label="Traded">${money(x.volume_24h, { cents: false })}</td></tr>`)}</tbody></table></div>`;
}
const stockWords = (s) => (s && s.on ? (s.newest ? html`Stock prices are each trading day's close from ${s.source}, read after the market shuts; the newest is ${day(s.newest)}.` : `Stock prices come from ${s.source} at each day's close; the first day is being read.`) : '');

function stocksPage({ list, gainers, losers, stocks }) {
    // Without a source whose terms let us show its closes: TradingView's own list, and what Trade knows itself about the companies.
    if (!list.length) return html`${raw(breadcrumbsHtml([{ name: 'Trade', url: '/' }, { name: 'Markets', url: '/markets' }, { name: 'Stocks' }]))}
<h1>Stocks</h1>
<p class="lede">What trades the most on the US exchanges today, and what moves the most. Information only; not investment advice.</p>
${tradingview.hotlists()}
<section aria-labelledby="st-more"><h2 id="st-more">What the people inside are doing</h2>
<ul class="tr-chips"><li><a href="/insiders">Insider trades</a></li><li><a href="/signals">Signals</a></li><li><a href="/funds">Famous funds</a></li><li><a href="/congress">Congress</a></li><li><a href="/instruments">Every company</a></li></ul></section>`;
    return html`${raw(breadcrumbsHtml([{ name: 'Trade', url: '/' }, { name: 'Markets', url: '/markets' }, { name: 'Stocks' }]))}
<h1>Stocks</h1>
<p class="lede">US stocks at their last close, the most traded first. ${stockWords(stocks)} Information only; not investment advice.</p>
${gainers.length ? html`<div class="mk-two"><section aria-labelledby="st-up"><h2 id="st-up">Up the most</h2>${stocksTable(gainers)}</section><section aria-labelledby="st-down"><h2 id="st-down">Down the most</h2>${stocksTable(losers)}</section></div>` : ''}
<section aria-labelledby="st-all"><h2 id="st-all">The most traded</h2>${stocksTable(list)}</section>
<p>As JSON: <a href="/api/v1/quotes?kind=equity">/api/v1/quotes?kind=equity</a> (<code>&amp;sort=gainers</code> or <code>losers</code>)</p>`;
}

function marketsPage({ crypto, metals, movers, stats, equities = [], stocks = null }) {
    const newest = stats.newest;
    return html`${raw(breadcrumbsHtml([{ name: 'Trade', url: '/' }, { name: 'Markets' }]))}
<h1>Markets</h1>
<p class="lede">Crypto, gold and silver as their sources price them, every few minutes, and the people moving stocks. Information only; not investment advice.</p>
${newest ? html`<p class="muted">Crypto, gold and silver read ${when(newest)}. ${creditLine('coingecko')}. ${stockWords(stocks)}</p>` : ''}
<section aria-labelledby="mk-metals"><h2 id="mk-metals">Gold and silver</h2>
${metals.length ? html`<ul class="mk-cards">${metals.map((m) => html`<li><a href="/i/${encodeURIComponent(m.symbol)}"><strong>${m.name}</strong><span class="mk-big">${money(m.price)}</span>${change(m.change_24h_pct)}</a><small>${m.extra.note || ''}</small></li>`)}</ul>` : html`<p class="empty">Not read yet.</p>`}</section>
${equities.length ? html`<section aria-labelledby="mk-stocks"><h2 id="mk-stocks">Stocks, the most traded</h2>${stocksTable(equities)}<p><a href="/stocks">Stocks: the most traded, up and down the most</a></p></section>` : html`<section aria-labelledby="mk-stocks"><h2 id="mk-stocks">Stocks</h2>${tradingview.hotlists()}</section>`}
<section aria-labelledby="mk-crypto"><h2 id="mk-crypto">Crypto by market cap</h2>${quotesTable(crypto.slice(0, 15))}<p><a href="/crypto">All ${crypto.length} coins</a></p></section>
${movers && movers.length ? html`<section aria-labelledby="mk-people"><h2 id="mk-people">Insiders selling the most this month</h2><ol class="pp-movers">${movers.map((m) => html`<li><a href="/p/${Number(m.person.cik)}-${m.person.slug}">${m.person.name}</a> <span>${m.symbol || ''}</span> <strong>${money(m.value_usd, { cents: false })}</strong></li>`)}</ol><p><a href="/people">People</a> · <a href="/signals">Signals</a> · <a href="/funds">Funds</a> · <a href="/games">Game economies</a> · <a href="/congress">Congress</a> · <a href="/portfolios">Paper portfolios</a></p></section>` : ''}`;
}

function cryptoPage({ list }) {
    return html`${raw(breadcrumbsHtml([{ name: 'Trade', url: '/' }, { name: 'Markets', url: '/markets' }, { name: 'Crypto' }]))}
<h1>Crypto by market cap</h1>
<p class="lede">The largest coins as CoinGecko prices them, every few minutes. Information only; not investment advice.</p>
${quotesTable(list)}
<p class="muted">${creditLine('coingecko')}</p>
${rights.may('coingecko', 'pass_on') ? html`<p>As JSON: <a href="/api/v1/quotes?kind=crypto">/api/v1/quotes?kind=crypto</a></p>` : ''}`;
}

/**
 * No price of Trade's own (plan 104; #2148–2159: a ticker TradingView could not chart read as a delayed quote). The section says so in
 * words first, and why: none held, the read failed, or the instrument is archived. TradingView's chart comes after that line as theirs,
 * and never for an archived instrument: its old ticker may now name another company, or nothing.
 */
function noPrice({ symbol, kind, archived, failed }) {
    const theirs = archived ? '' : String(tradingview.priceOf(symbol, kind || 'equity'));
    const why = failed ? `Trade could not read its price for ${symbol} just now. Try again in a minute.`
        : archived ? `No price: ${symbol} is archived here, so Trade shows no chart for its ticker.`
            : `Trade has no price of its own for ${symbol}.`;
    return html`<section aria-labelledby="price-h" class="mk-price"><h2 id="price-h">Price</h2>
<p class="muted" data-price="${failed ? 'failed' : 'none'}">${why}${theirs ? ' The chart below is TradingView\'s, delayed, and not checked by Trade.' : ''}</p>${raw(theirs)}</section>`;
}

/** The instrument page's price section: the quote, where it came from, the chart and its range. */
function priceSection({ quote, points, range, symbol, kind = null, keepMs = Infinity, archived = false, failed = false }) {
    if (!quote) return kind === 'equity' || failed ? noPrice({ symbol, kind, archived, failed }) : '';
    const e = quote.extra || {};
    // A source whose terms let us keep a day of its prices: our chart is that day, and the month is TradingView's.
    const longRun = keepMs >= 7 * 86_400_000;
    return html`<section aria-labelledby="price-h" class="mk-price"><h2 id="price-h">Price</h2>
<p class="mk-now"><span class="mk-big">${money(quote.price)}</span> ${change(quote.change_24h_pct)} <small>${e.day ? 'on the day' : '24 h'}</small> ${quote.change_7d_pct != null ? html`${change(quote.change_7d_pct)} <small>7 d</small>` : ''}</p>
<p class="muted">As of ${when(quote.as_of)}, ${creditLine(quote.source) || html`read from ${SOURCES[quote.source.split(':')[0]] || quote.source}`}${e.note ? `, ${e.note}` : ''}.</p>
${longRun ? html`${rangeTabs(`/i/${encodeURIComponent(symbol)}`, range)}${raw(String(chart(points, { label: `${symbol} price` })))}` : html`${raw(String(chart(points, { label: `${symbol} price, the last day` })))}${!archived && (!quote.rank || quote.rank <= 50) ? tradingview.priceOf(symbol, quote.kind) : ''}`}
<dl class="mk-facts">${quote.market_cap != null ? html`<dt>Market cap</dt><dd>${money(quote.market_cap)}</dd>` : ''}${quote.volume_24h != null ? html`<dt>Volume, 24 h</dt><dd>${money(quote.volume_24h)}</dd>` : ''}${quote.high_24h != null ? html`<dt>${e.day ? 'Day\'s range' : '24 h range'}</dt><dd>${money(quote.low_24h)} – ${money(quote.high_24h)}</dd>` : ''}${e.open != null ? html`<dt>Open</dt><dd>${money(e.open)}</dd>` : ''}${e.shares_volume != null ? html`<dt>Shares traded</dt><dd>${Number(e.shares_volume).toLocaleString('en-US', { maximumFractionDigits: 0 })}</dd>` : ''}${e.ath ? html`<dt>All-time high</dt><dd>${money(e.ath)}${e.ath_date ? html` (${day(e.ath_date)})` : ''}</dd>` : ''}${e.circulating_supply ? html`<dt>In circulation</dt><dd>${Number(e.circulating_supply).toLocaleString('en-US', { maximumFractionDigits: 0 })}${e.max_supply ? ` of ${Number(e.max_supply).toLocaleString('en-US', { maximumFractionDigits: 0 })}` : ''}</dd>` : ''}${quote.rank ? html`<dt>Rank by market cap</dt><dd>${quote.rank}</dd>` : ''}</dl>
${rights.may(quote.source, 'pass_on') ? html`<p class="muted">History: <a href="/api/v1/history/${encodeURIComponent(symbol)}?range=${range}">/api/v1/history/${symbol}?range=${range}</a></p>` : ''}</section>`;
}

const SOURCES = { coingecko: 'CoinGecko', massive: 'Massive, the day\'s close' };

const STYLES = `${tradingview.STYLES}.mk-two{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,22rem),1fr));gap:0 1.2rem}.mk-two>section{min-width:0}
.mk-up{color:var(--success-text,#30a46c);font-variant-numeric:tabular-nums}.mk-down{color:var(--danger-text,#e5484d);font-variant-numeric:tabular-nums}.mk-flat{color:var(--muted,#6b7280)}
.mk-big{font-size:1.6rem;font-weight:700;font-variant-numeric:tabular-nums;margin-right:.4rem}.mk-now{display:flex;flex-wrap:wrap;align-items:baseline;gap:.35rem .6rem;margin:.2rem 0}
.mk-cards{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,16rem),1fr));gap:.8rem}
.mk-cards li{border:1px solid var(--line,rgba(127,127,127,.25));border-radius:.8rem;padding:.8rem 1rem;display:grid;gap:.3rem}.mk-cards a{display:flex;flex-wrap:wrap;align-items:baseline;gap:.2rem .6rem;text-decoration:none;color:inherit}
.mk-cards a strong{flex:1 1 100%}.mk-cards small{color:var(--muted,#6b7280)}
.mk-chart{margin:.6rem 0}.mk-chart svg{width:100%;height:10rem;display:block;border-radius:.6rem;background:color-mix(in srgb,currentColor 4%,transparent)}.mk-chart figcaption{font-size:.85rem;color:var(--muted,#6b7280)}
.mk-facts{display:grid;grid-template-columns:max-content 1fr;gap:.3rem 1rem}.mk-facts dt{color:var(--muted,#6b7280)}.mk-facts dd{margin:0;font-variant-numeric:tabular-nums}
.mk-table td:nth-child(2) small{color:var(--muted,#6b7280)}
`;

module.exports = { creditLine, marketsPage, cryptoPage, stocksPage, priceSection, chart, money, STYLES };
