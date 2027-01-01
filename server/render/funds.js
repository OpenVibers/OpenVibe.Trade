'use strict';
/**
 * Funds pages (12-04; domain/funds.js): well-known managers' 13F portfolios, what changed from the quarter before, and
 * which funds hold a company. Every number is the report's own, with its quarter and a link to the filing.
 */
const { html, raw, breadcrumbsHtml } = require('openvibe-publishing/ssr');
const { usd } = require('./people');
const { hasPage } = require('./tickers');
const { day, withDate } = require('./dates');
const { fundRef, cardAttr, pageCount, label } = require('./entity-views');

const fundHref = (f) => `/f/${Number(f.cik)}-${f.slug}`;
const pct = (v) => `${(Number(v) * 100).toFixed(Number(v) >= 0.1 ? 1 : 2)}%`;
const shares = (v) => (v == null ? '–' : Number(v).toLocaleString('en-US', { maximumFractionDigits: 0 }));
// A ticker is a link only when Trade has a page for it (render/tickers.js); otherwise it is written as it stands.
const security = (p, known) => (p.ticker
    ? html`${hasPage(known, p.ticker) ? html`<a href="/i/${encodeURIComponent(p.ticker)}">${p.ticker}</a>` : p.ticker} <small>${p.name}</small>`
    : html`${p.name}`);
const CHANGE = { new: ['New', 'is-buy'], added: ['Added', 'is-buy'], reduced: ['Cut', 'is-sell'], same: ['Same', ''] };
const DISCLAIMER = 'From SEC Form 13F as filed: holdings at the quarter\'s end, reported up to 45 days later. Information only; not investment advice.';

function fundsPage({ list }) {
    return html`${raw(breadcrumbsHtml([{ name: 'Trade', url: '/' }, { name: 'Funds' }]))}
<h1>What the famous funds own</h1>
<p class="lede">The portfolios of well-known investors and funds, from their quarterly SEC filings: what they hold and what they bought and sold since the quarter before. ${DISCLAIMER}</p>
${list.length ? html`<ul class="fd-list">${list.map((f) => html`<li${cardAttr(fundRef(f))}>${label(fundRef(f), fundHref(f), html`<strong>${f.label}</strong>`, html` <span class="muted">${f.manager}</span>`)}
<span class="fd-v">${f.value_usd != null ? usd(f.value_usd) : 'not read yet'}</span>${f.period ? html` <small>${f.positions} holdings · quarter to ${withDate(f.period)}</small>` : ''}
${f.top.length ? html`<small class="fd-top">${raw(f.top.map((t) => html`${t.ticker || t.name}`.toString()).join(' · '))}</small>` : ''}</li>`)}</ul>` : html`<p class="empty">No reports read yet.</p>`}
<p>As JSON: <a href="/api/v1/funds">/api/v1/funds</a></p>`;
}

function fundPage({ f, known = null }) {
    const rep = f.report;
    return html`${raw(breadcrumbsHtml([{ name: 'Trade', url: '/' }, { name: 'Funds', url: '/funds' }, { name: f.label }]))}
<h1>${f.label}</h1>
${pageCount(fundRef(f))}
<p class="lede">${f.manager ? `${f.manager}. ` : ''}${DISCLAIMER}</p>
${rep ? html`<p class="pp-total"><strong>${usd(rep.value_usd)}</strong> <span>in ${rep.positions} holdings at the end of the quarter to ${withDate(rep.period)}${f.previous ? `, from ${usd(f.previous.value_usd)} the quarter before` : ''}</span></p>
<p class="muted">Filed ${day(rep.filed)} · <a href="${rep.sec_url}" rel="noopener nofollow">the filing on SEC EDGAR</a> · SEC CIK ${f.cik}</p>
<div class="pp-scroll" role="region" tabindex="0" aria-label="Holdings"><table class="pp-table"><thead><tr><th scope="col">Holding</th><th scope="col" class="num">Value</th><th scope="col" class="num">Weight</th><th scope="col" class="num">Shares</th><th scope="col">Since last quarter</th></tr></thead>
<tbody>${f.positions.map((p) => html`<tr class="${(CHANGE[p.change] || [])[1] || ''}"><td data-label="Holding">${security(p, known)}${p.put_call ? html` <small class="fd-opt">${p.put_call === 'PUT' ? 'put options' : 'call options'}</small>` : ''}${p.title_class && !/^(COM|CL A|COMMON|CL B)$/.test(p.title_class) && !p.put_call ? html` <small>${p.title_class}</small>` : ''}</td>
<td class="num" data-label="Value">${usd(p.value_usd)}</td><td class="num" data-label="Weight">${pct(p.weight)}</td><td class="num" data-label="Shares">${shares(p.shares)}${p.share_type === 'PRN' ? ' principal' : ''}</td>
<td data-label="Since last quarter">${p.change ? html`${CHANGE[p.change][0]}${p.shares_change_pct != null && p.change !== 'same' ? ` (${p.shares_change_pct > 0 ? '+' : ''}${p.shares_change_pct}%)` : ''}` : '–'}</td></tr>`)}</tbody></table></div>
${f.sold_out.length ? html`<h2>Sold out since the quarter before</h2><ul class="pp-holdings">${f.sold_out.map((s) => html`<li>${security(s, known)}: ${shares(s.shares_before)} shares, ${usd(s.value_before_usd)}</li>`)}</ul>` : ''}`
        : html`<p class="empty">Its report has not been read yet.</p>`}
<p><a href="${fundHref(f)}.json">This page as JSON</a></p>`;
}

/** A company page's section: the funds whose newest report holds it. */
function holdersSection(list) {
    if (!list || !list.length) return '';
    return html`<section aria-labelledby="fd-h"><h2 id="fd-h">Funds that hold it</h2><ul class="pp-people">${list.slice(0, 12).map((h) => html`<li${cardAttr(fundRef(h.fund))}>${label(fundRef(h.fund), fundHref(h.fund), h.fund.label, html` <small>${h.fund.manager || ''} · ${shares(h.shares)} shares · ${usd(h.value_usd)}${h.weight != null ? ` · ${pct(h.weight)} of the fund` : ''} · quarter to ${withDate(h.period)}</small>`)}</li>`)}</ul></section>`;
}

const STYLES = `
.fd-list{list-style:none;margin:0;padding:0;display:grid;gap:.6rem}.fd-list li{display:flex;flex-wrap:wrap;align-items:baseline;gap:.2rem .6rem;padding:.7rem .9rem;border:1px solid var(--line,rgba(127,127,127,.25));border-radius:.7rem}
.fd-v{margin-left:auto;font-weight:700;font-variant-numeric:tabular-nums}.fd-top{flex:1 1 100%;color:var(--muted,#6b7280)}.fd-opt{color:#d29922}
`;

module.exports = { fundsPage, fundPage, holdersSection, fundHref, STYLES };
