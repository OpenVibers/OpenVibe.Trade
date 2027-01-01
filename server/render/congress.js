'use strict';
/**
 * Congress pages (12-04; domain/congress.js): the House's and the Senate's trades from their members' periodic
 * transaction reports, the most traded companies, the most active members, one member's trades by company, and a
 * company page's section. Every amount is the range the member reported; every row links its report.
 */
const { html, raw, breadcrumbsHtml } = require('openvibe-publishing/ssr');
const { usd, newsList, dossierSection } = require('./people');
const { hasPage } = require('./tickers');
const { day } = require('./dates');
const { dateFields } = require('../domain/congress-date');
const { memberRef, cardAttr, pageCount, label } = require('./entity-views');

const memberHref = (m) => `/congress/${Number(m.id)}-${m.slug || 'member'}`;
const seat = (m) => {
    const s = String(m.state_dst || '');
    if (m.chamber === 'senate') return s ? `Senate, ${s}` : 'Senate';
    if (!/^[A-Z]{2}\d{2}$/.test(s)) return s;
    return s.slice(2) === '00' ? `${s.slice(0, 2)}, at large` : `${s.slice(0, 2)}-${s.slice(2)}`;
};
const range = (low, high) => (low == null ? '–' : high == null ? `over ${usd(low - 1)}` : `${usd(low)}–${usd(high)}`);
const LATE_DAYS = 45;
const TONE = { P: 'is-buy', S: 'is-sell', SP: 'is-sell' };
const DISCLAIMER = 'From the periodic transaction reports members file under the STOCK Act, with the House Clerk or the Secretary of the Senate: due within 45 days of a trade, each amount as a range. Information only; not investment advice.';
const CHAMBER_WORDS = { house: 'House', senate: 'Senate' };
const where = (m) => (m.chamber === 'senate' ? (m.state_dst ? `Senator for ${m.state_dst}` : 'Senator') : `Member of the House for ${seat(m)}`);
const source = (m) => (m.chamber === 'senate' ? 'the Senate\'s eFD' : 'the Clerk');
// A ticker is a link only when Trade has a page for it (render/tickers.js); otherwise it is written as it stands.
const company = (t, known) => (t.symbol
    ? html`${hasPage(known, t.symbol) ? html`<a href="/i/${encodeURIComponent(t.symbol)}">${t.symbol}</a>` : t.symbol} <small>${t.asset}</small>`
    : html`${t.asset}${t.asset_type_label ? html` <small>${t.asset_type_label}</small>` : ''}`);
// A checked date stays as filed, and the warning is plain text (also present in Markdown).
const noted = (t) => !!(t.trade_date_note || dateFields(t).trade_date_note);
const tradeDateWords = (t, prefix = '') => {
    const note = t.trade_date_note || dateFields(t).trade_date_note;
    return note ? html`<span class="cg-date-note">${note}</span>` : html`${prefix}${day(t.traded_on)}`;
};
const tradeDateWithSource = (t, prefix = '') => {
    const note = t.trade_date_note || dateFields(t).trade_date_note;
    return note && t.report_url ? html`<a class="cg-date-note" href="${t.report_url}" rel="noopener nofollow">${note}</a>` : tradeDateWords(t, prefix);
};
const filedWords = (t) => (t.days_to_file == null ? day(t.filed) : t.days_to_file > LATE_DAYS ? html`${day(t.filed)} <small class="cg-late">${t.days_to_file} days after</small>` : day(t.filed));

function tradesTable(trades, { who = true, known = null } = {}) {
    if (!trades.length) return html`<p class="empty">No trades read yet.</p>`;
    return html`<div class="pp-scroll" role="region" tabindex="0" aria-label="Trades"><table class="pp-table"><thead><tr><th scope="col">Traded</th>${who ? html`<th scope="col">Member</th>` : html`<th scope="col">Owner</th>`}<th scope="col">Asset</th><th scope="col">Type</th><th scope="col" class="num">Amount</th><th scope="col">Reported</th></tr></thead>
<tbody>${trades.map((t) => html`<tr class="${TONE[t.kind] || ''}"${cardAttr(who ? memberRef(t.member) : null)}><td data-label="Traded">${tradeDateWords(t)}</td>
${who ? html`<td data-label="Member">${label(memberRef(t.member), memberHref(t.member), t.member.name, html` <small>${seat(t.member)}${t.owner ? ` · ${t.owner_label.toLowerCase()}` : ''}</small>`)}</td>` : html`<td data-label="Owner">${t.owner_label}</td>`}
<td data-label="Asset">${company(t, known)}</td><td data-label="Type">${t.kind_label}</td><td class="num" data-label="Amount">${range(t.amount_low, t.amount_high)}</td>
<td data-label="Reported"><a href="${t.report_url}" rel="noopener nofollow">${filedWords(t)}</a></td></tr>`)}</tbody></table></div>`;
}

/** /congress's address for a side and a chamber (and a page). */
function listHref({ side = '', chamber = '', page = 1 } = {}) {
    const q = [side && `side=${side}`, chamber && `chamber=${chamber}`, page > 1 && `page=${page}`].filter(Boolean);
    return `/congress${q.length ? `?${q.join('&')}` : ''}`;
}

function congressPage({ trades, popular, members, stats, late = [], side = '', chamber = '', page = 1, more = false, known = null }) {
    const chip = (v, label) => html`<a class="cg-chip" href="${listHref({ side: v, chamber })}" aria-current="${side === v ? 'page' : 'false'}">${label}</a>`;
    const room = (v, label) => html`<a class="cg-chip" href="${listHref({ side, chamber: v })}" aria-current="${chamber === v ? 'page' : 'false'}">${label}</a>`;
    const s = stats || {};
    return html`${raw(breadcrumbsHtml([{ name: 'Trade', url: '/' }, { name: 'Congress' }]))}
<h1>Congress's stock trades</h1>
<p class="lede">What members of the House and senators bought and sold. ${DISCLAIMER}</p>
${s.trades ? html`<p class="pp-total"><strong>${Number(s.trades).toLocaleString('en-US')}</strong> <span>trades by ${s.members} members, from ${Number(s.read).toLocaleString('en-US')} reports${s.last_filed ? html`; the newest filed ${day(s.last_filed)}` : ''}${s.due ? ` (${s.due} more being read)` : ''}.</span></p>` : ''}
${page === 1 && popular.length ? html`<section aria-labelledby="cg-pop"><h2 id="cg-pop">Most traded in the last 30 days</h2><ol class="pp-movers">${popular.map((x) => html`<li>${hasPage(known, x.symbol) ? html`<a href="/i/${encodeURIComponent(x.symbol)}">${x.symbol}</a>` : x.symbol} <small>${x.asset} · ${x.members} member${x.members === 1 ? '' : 's'} · ${x.purchases} purchase${x.purchases === 1 ? '' : 's'}, ${x.sales} sale${x.sales === 1 ? '' : 's'}</small></li>`)}</ol></section>` : ''}
${page === 1 && late.length ? html`<section aria-labelledby="cg-late"><h2 id="cg-late">Reported late</h2><p class="muted">Members whose trades were disclosed more than ${LATE_DAYS} days after they were made (the STOCK Act's limit), among the trades of the last year.</p><ol class="pp-movers">${late.map((x) => html`<li${cardAttr(memberRef(x.member))}>${label(memberRef(x.member), memberHref(x.member), x.member.name, html` <small>${seat(x.member)} · ${x.late} of ${x.trades} trades late · the latest ${x.worst_days} days after</small>`)}</li>`)}</ol></section>` : ''}
${page === 1 && members.length ? html`<section aria-labelledby="cg-mem"><h2 id="cg-mem">The most active members, 90 days</h2><ol class="pp-movers">${members.map((x) => html`<li${cardAttr(memberRef(x.member))}>${label(memberRef(x.member), memberHref(x.member), x.member.name, html` <small>${seat(x.member)} · ${x.trades} trades: ${x.purchases} purchases, ${x.sales} sales · ${range(x.amount_low, x.amount_high)} in all</small>`)}</li>`)}</ol></section>` : ''}
<section aria-labelledby="cg-new"><h2 id="cg-new">${side === 'P' ? 'Purchases' : side === 'S' ? 'Sales' : 'Every trade'}${chamber ? ` in the ${CHAMBER_WORDS[chamber]}` : ''}, the newest reported first</h2>
<nav class="cg-chips" aria-label="Show">${chip('', 'All')}${chip('P', 'Purchases')}${chip('S', 'Sales')}<span class="cg-gap" aria-hidden="true"></span>${room('', 'Both chambers')}${room('house', 'House')}${room('senate', 'Senate')}</nav>
${tradesTable(trades, { known })}
<p>${page > 1 ? html`<a href="${listHref({ side, chamber, page: page - 1 })}">Newer</a> · ` : ''}${more ? html`<a href="${listHref({ side, chamber, page: page + 1 })}">Older</a> · ` : ''}As JSON: <a href="/api/v1/congress/trades${chamber ? `?chamber=${chamber}` : ''}">/api/v1/congress/trades</a></p></section>`;
}

function memberPage({ d, news = { data: [], left_out: { rows: 0 } }, dossier = null, known = null }) {
    const m = d.member;
    const p = d.trades.filter((t) => t.kind === 'P').length;
    const s = d.trades.filter((t) => t.kind === 'S' || t.kind === 'SP').length;
    const late = d.trades.filter((t) => t.days_to_file != null && t.days_to_file > LATE_DAYS).length;
    return html`${raw(breadcrumbsHtml([{ name: 'Trade', url: '/' }, { name: 'Congress', url: '/congress' }, { name: m.name }]))}
<h1>${m.name}</h1>
${pageCount(memberRef(m))}
<p class="lede">${where(m)}. ${DISCLAIMER}</p>
${dossierSection(dossier)}
<p class="pp-total"><strong>${d.trades.length}</strong> <span>trades reported: ${p} purchases, ${s} sales${late ? `; ${late} reported more than ${LATE_DAYS} days after the trade` : ''}.</span></p>
${d.by_ticker.length ? html`<section aria-labelledby="cg-by"><h2 id="cg-by">By company</h2><div class="pp-scroll" role="region" tabindex="0" aria-label="By company"><table class="pp-table"><thead><tr><th scope="col">Company</th><th scope="col" class="num">Trades</th><th scope="col" class="num">Bought</th><th scope="col" class="num">Sold</th><th scope="col">Last</th></tr></thead>
<tbody>${d.by_ticker.map((x) => html`<tr><td data-label="Company">${hasPage(known, x.symbol) ? html`<a href="/i/${encodeURIComponent(x.symbol)}">${x.symbol}</a>` : x.symbol} <small>${x.asset}</small></td><td class="num" data-label="Trades">${x.trades}</td>
<td class="num" data-label="Bought">${x.purchases ? range(x.purchased.low, x.purchased.high) : '–'}</td><td class="num" data-label="Sold">${x.sales ? range(x.sold.low, x.sold.high) : '–'}</td><td data-label="Last">${day(x.last)}</td></tr>`)}</tbody></table></div></section>` : ''}
${news.data.length || news.left_out.rows ? html`<section aria-labelledby="cg-news"><h2 id="cg-news">In the news</h2>${newsList(news.data, { left: news.left_out.rows })}<p class="muted">What OpenVibe Exchange's news search found about them, newest first.</p></section>` : ''}
<section aria-labelledby="cg-all"><h2 id="cg-all">Every trade</h2>${tradesTable(d.trades, { who: false, known })}</section>
${d.filings.length ? html`<section aria-labelledby="cg-rep"><h2 id="cg-rep">Reports</h2><ul class="pp-holdings">${d.filings.map((f) => html`<li><a href="${f.url}" rel="noopener nofollow">Filed ${day(f.filed)}</a> <small>${f.status === 'read' ? `${f.rows} row${f.rows === 1 ? '' : 's'}` : f.status === 'scanned' ? `a scanned paper report: read it at ${source(m)}` : f.status === 'due' ? 'not read yet' : 'could not be read'}</small></li>`)}</ul></section>` : ''}
<p><a href="${memberHref(m)}.json">This page as JSON</a></p>`;
}

/** A company page's section: members of Congress who reported trading it. */
function companySection(trades) {
    if (!trades || !trades.length) return '';
    return html`<section aria-labelledby="cg-co"><h2 id="cg-co">Congress trades in it</h2><ul class="pp-people">${trades.slice(0, 12).map((t) => html`<li${cardAttr(memberRef(t.member))}>${label(memberRef(t.member), memberHref(t.member), t.member.name, html` <small>${seat(t.member)} · ${t.kind_label.toLowerCase()} ${range(t.amount_low, t.amount_high)} ${noted(t) ? '· ' : 'on '}${tradeDateWithSource(t)}${t.owner ? ` (${t.owner_label.toLowerCase()})` : ''}</small>`)}</li>`)}</ul>
<p class="muted">${DISCLAIMER} <a href="/congress">Every Congress trade</a></p></section>`;
}

const STYLES = `
.cg-chips{display:flex;flex-wrap:wrap;gap:.4rem;margin:.25rem 0 .75rem}.cg-chip{display:inline-flex;align-items:center;min-height:2.25rem;padding:0 .9rem;border-radius:999px;border:1px solid var(--line,rgba(127,127,127,.3));text-decoration:none;color:inherit}
.cg-chip[aria-current="page"]{background:var(--accent,#2563eb);border-color:transparent;color:var(--on-accent,#fff)}.cg-late{color:#d29922}.cg-gap{flex:0 0 .6rem}
`;

module.exports = { congressPage, memberPage, companySection, memberHref, listHref, seat, range, tradeDateWithSource, STYLES };
