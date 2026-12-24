'use strict';
/**
 * Paper portfolios (12-05; domain/portfolios.js): your portfolios with what they are worth today, one portfolio's
 * positions and moves with the forms to add, take out, rename, show or delete, and the leaderboard. Paper money only:
 * every page says so, and nothing on them can buy, sell or hold anything.
 */
const { html, raw, breadcrumbsHtml } = require('openvibe-publishing/ssr');

const usd = (v, d = 2) => (v == null ? '–' : `${v < 0 ? '−' : ''}$${Math.abs(Number(v)).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}`);
const pct = (v) => (v == null ? html`<span class="mk-flat">–</span>` : html`<span class="${v >= 0 ? 'mk-up' : 'mk-down'}">${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(2)}%</span>`);
const qty = (v) => Number(v).toLocaleString('en-US', { maximumFractionDigits: 8 });
const csrfField = (t) => html`<input type="hidden" name="_csrf" value="${t}">`;
const notice = (n) => (n ? html`<p class="notice ${n.error ? 'error' : ''}" role="status">${n.text}</p>` : '');
const PAPER = 'Paper money: practice and track ideas. Nothing is bought, sold or held, and nothing here is investment advice.';
const href = (p) => `/portfolios/${encodeURIComponent(p.id)}`;

function boardTable(board) {
    if (!board.length) return html`<p class="empty">No portfolio is on the leaderboard yet. Show one of yours from its page (a portfolio joins after a day).</p>`;
    return html`<div class="pp-scroll" role="region" tabindex="0" aria-label="Leaderboard"><table class="pp-table"><thead><tr><th scope="col" class="num">#</th><th scope="col">Portfolio</th><th scope="col" class="num">Return</th><th scope="col" class="num">Worth</th><th scope="col" class="num">Positions</th><th scope="col">Since</th></tr></thead>
<tbody>${board.map((r) => html`<tr><td class="num" data-label="#">${r.rank}</td><td data-label="Portfolio"><a href="${href(r)}">${r.name}</a> <small>by ${r.shown_as}</small></td><td class="num" data-label="Return">${pct(r.return_pct)}</td>
<td class="num" data-label="Worth">${usd(r.value, 0)} <small>of ${usd(r.cash_start, 0)}</small></td><td class="num" data-label="Positions">${r.positions}</td><td data-label="Since">${r.since.slice(0, 10)}</td></tr>`)}</tbody></table></div>`;
}

function portfoliosPage({ signedIn, mine, board, csrf, loginHref, notice: n, cashStart }) {
    return html`${raw(breadcrumbsHtml([{ name: 'Trade', url: '/' }, { name: 'Paper portfolios' }]))}
<h1>Paper portfolios</h1>
<p class="lede">Put paper money into stocks, coins and gold, and see how your picks do.</p>
<p class="muted">${PAPER}</p>
${notice(n)}
${signedIn ? html`<section aria-labelledby="pf-mine"><h2 id="pf-mine">Yours</h2>
${mine.length ? html`<ul class="pf-cards">${mine.map((s) => html`<li><a href="${href(s)}"><strong>${s.name}</strong><span class="mk-big">${usd(s.value, 0)}</span>${pct(s.return_pct)}</a><small>${s.positions.length} position${s.positions.length === 1 ? '' : 's'} · ${usd(s.cash, 0)} cash${s.value == null ? ' · worth not known' : ''}${s.public ? ' · on the leaderboard' : ' · only you'}</small></li>`)}</ul>` : html`<p class="empty">None yet. Start one below.</p>`}
<h3>Start one</h3>
<form method="post" action="/portfolios" class="pf-form">${csrfField(csrf)}
<label>Name <input name="name" maxlength="60" required placeholder="Big tech"></label>
<label>Paper dollars to start with <input name="cash" inputmode="decimal" value="${cashStart}"></label>
<button type="submit" class="btn">Start a portfolio</button></form></section>`
        : html`<p><a class="btn" href="${loginHref}">Sign in</a> to start a paper portfolio. Your portfolios are private unless you show one on the leaderboard.</p>`}
<section aria-labelledby="pf-board"><h2 id="pf-board">Leaderboard</h2>${boardTable(board)}
<p class="muted">Portfolios their owners chose to show, by return since they started. As JSON: <a href="/api/v1/portfolios/leaderboard">/api/v1/portfolios/leaderboard</a></p></section>`;
}

function portfolioPage({ s, mine, csrf, notice: n, shownAsDefault = '' }) {
    const id = html`<input type="hidden" name="portfolio_id" value="${s.id}">`;
    return html`${raw(breadcrumbsHtml([{ name: 'Trade', url: '/' }, { name: 'Paper portfolios', url: '/portfolios' }, { name: s.name }]))}
<h1>${s.name}</h1>
<p class="lede">${mine ? (s.public ? `On the leaderboard as ${s.public_name}.` : 'Only you can see this portfolio.') : `${s.public_name}'s paper portfolio, shown on the leaderboard.`}</p>
<p class="muted">${PAPER}</p>
${notice(n)}
<p class="pf-total"><span class="mk-big">${usd(s.value)}</span> ${pct(s.return_pct)} <small>since ${s.created_at.slice(0, 10)}, from ${usd(s.cash_start, 0)}</small></p>
${s.unpriced && s.unpriced.length ? html`<p class="muted">Worth not known: Trade has no price it may show for ${s.unpriced.join(', ')} right now.${s.public ? ' It is not ranked until it has one.' : ''}</p>` : ''}
<dl class="mk-facts"><dt>Cash</dt><dd>${usd(s.cash)}</dd><dt>In positions</dt><dd>${usd(s.held)}</dd>${s.realized ? html`<dt>Gained on what was taken out</dt><dd>${usd(s.realized)}</dd>` : ''}</dl>
<section aria-labelledby="pf-pos"><h2 id="pf-pos">Positions</h2>
${s.positions.length ? html`<div class="pp-scroll" role="region" tabindex="0" aria-label="Positions"><table class="pp-table"><thead><tr><th scope="col">Holding</th><th scope="col" class="num">Quantity</th><th scope="col" class="num">Average cost</th><th scope="col" class="num">Price</th><th scope="col" class="num">Worth</th><th scope="col" class="num">Gain</th>${mine ? html`<th scope="col"><span class="sr-only">Take out</span></th>` : ''}</tr></thead>
<tbody>${s.positions.map((x) => html`<tr><td data-label="Holding"><span><a href="/i/${encodeURIComponent(x.symbol)}">${x.symbol}</a> <small>${x.name}</small></span></td><td class="num" data-label="Quantity">${qty(x.quantity)}</td>
<td class="num" data-label="Average cost">${usd(x.average_cost)}</td><td class="num" data-label="Price"><span>${usd(x.price)}${x.price_as_of ? html` <small>${x.price_as_of.slice(0, 10)}</small>` : ''}</span></td><td class="num" data-label="Worth">${usd(x.value)}</td>
<td class="num" data-label="Gain"><span>${usd(x.gain)} ${pct(x.gain_pct)}</span></td>${mine ? html`<td data-label="Take out"><form method="post" action="/portfolios/take" class="pf-inline">${csrfField(csrf)}${id}<input type="hidden" name="symbol" value="${x.symbol}"><input type="hidden" name="all" value="1"><button type="submit">Take all out</button></form></td>` : ''}</tr>`)}</tbody></table></div>`
        : html`<p class="empty">${mine ? 'Nothing in it yet: add something below.' : 'Nothing in it right now.'}</p>`}</section>
${mine ? html`<section aria-labelledby="pf-add"><h2 id="pf-add">Add or take out</h2>
<form method="post" action="/portfolios/add" class="pf-form">${csrfField(csrf)}${id}
<label>Ticker or coin <input name="symbol" maxlength="20" required placeholder="AAPL, BTC, XAU-USD" autocapitalize="characters"></label>
<label>Dollars' worth <input name="amount" inputmode="decimal" placeholder="1,000"></label>
<label>or how many <input name="quantity" inputmode="decimal" placeholder="10"></label>
<div class="pf-buttons"><button type="submit" class="btn">Add</button><button type="submit" formaction="/portfolios/take">Take out</button></div></form>
<p class="muted">Each move is at the latest price Trade shows (a stock's last close, a coin's from the last few minutes), kept with its time and source.</p></section>` : ''}
${s.moves.length ? html`<section aria-labelledby="pf-moves"><h2 id="pf-moves">Moves</h2><ul class="pp-holdings">${s.moves.map((m) => html`<li>${m.at.slice(0, 16).replace('T', ' ')} UTC: ${m.quantity > 0 ? 'added' : 'took out'} ${qty(Math.abs(m.quantity))} <a href="/i/${encodeURIComponent(m.symbol)}">${m.symbol}</a> at ${usd(m.price)} <small>(${m.source}, ${m.price_as_of.slice(0, 10)})</small></li>`)}</ul></section>` : ''}
${mine ? html`<section aria-labelledby="pf-set"><h2 id="pf-set">Settings</h2>
<form method="post" action="/portfolios/show" class="pf-form">${csrfField(csrf)}${id}
${s.public ? html`<input type="hidden" name="on" value="0"><button type="submit">Take it off the leaderboard</button>`
        : html`<label>Show on the leaderboard as <input name="as" maxlength="40" required value="${shownAsDefault}"></label><input type="hidden" name="on" value="1"><button type="submit">Show it</button>`}</form>
<form method="post" action="/portfolios/rename" class="pf-form">${csrfField(csrf)}${id}<label>Name <input name="name" maxlength="60" required value="${s.name}"></label><button type="submit">Rename</button></form>
<form method="post" action="/portfolios/delete" class="pf-form">${csrfField(csrf)}${id}<button type="submit" class="danger">Delete this portfolio</button></form></section>` : ''}
${s.public ? html`<p><a href="/api/v1/portfolios/${encodeURIComponent(s.id)}">This portfolio as JSON</a></p>` : ''}`;
}

const STYLES = `
.pf-cards{list-style:none;margin:0 0 1rem;padding:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr));gap:.8rem}
.pf-cards li{border:1px solid var(--line,rgba(127,127,127,.25));border-radius:.8rem;padding:.8rem 1rem;display:grid;gap:.3rem;min-width:0}.pf-cards a{display:flex;flex-wrap:wrap;align-items:baseline;gap:.2rem .6rem;text-decoration:none;color:inherit}
.pf-cards a strong{flex:1 1 100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.pf-cards small{color:var(--muted,#6b7280)}
.pf-form{display:flex;flex-wrap:wrap;align-items:flex-end;gap:.6rem 1rem;margin:.6rem 0 1rem}.pf-form label{display:grid;gap:.25rem;min-width:0;flex:1 1 11rem}
.pf-form input{width:100%;box-sizing:border-box;min-height:2.75rem;font:inherit}.pf-form button{min-height:2.75rem}.pf-buttons{display:flex;flex-wrap:wrap;gap:.6rem}
.pf-inline{margin:0}.pf-inline button{min-height:2.75rem}.pf-total{display:flex;flex-wrap:wrap;align-items:baseline;gap:.35rem .6rem}
`;

module.exports = { portfoliosPage, portfolioPage, STYLES, PAPER };
