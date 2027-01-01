'use strict';
/**
 * People pages (12-04; domain/people.js): who the insiders are, what they hold, what they buy and sell, and the signals
 * read from it, every number next to the SEC filing it came from. Escaping goes through openvibe-publishing/ssr's html.
 */
const { html, raw, breadcrumbsHtml } = require('openvibe-publishing/ssr');
const { hasPage } = require('./tickers');
const { day } = require('./dates');
const { personRef, cardAttr, pageCount, label } = require('./entity-views');

const usd = (v) => {
    if (v == null || !Number.isFinite(Number(v))) return '–';
    const x = Number(v);
    const a = Math.abs(x);
    if (a >= 1e9) return `$${(x / 1e9).toFixed(a >= 1e10 ? 1 : 2)}B`;
    if (a >= 1e6) return `$${(x / 1e6).toFixed(a >= 1e7 ? 1 : 2)}M`;
    if (a >= 1e4) return `$${Math.round(x / 1e3)}k`;
    return `$${x.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
};
const shares = (v) => (v == null ? '–' : Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 }));
const pct = (v) => `${Math.round(Number(v) * 1000) / 10}%`;
const personHref = (p) => `/p/${Number(p.cik)}-${p.slug || 'person'}`;
// A ticker is a link only when Trade has a page for it (render/tickers.js); otherwise the name, or the ticker as written.
const companyHref = (symbol, known) => (hasPage(known, symbol) ? `/i/${encodeURIComponent(symbol)}` : null);
const company = (symbol, name, known) => (companyHref(symbol, known) ? html`<a href="${companyHref(symbol, known)}">${symbol}</a>` : html`${name || symbol || 'a company'}`);
const DISCLAIMER = 'From SEC filings as filed. Information only; not investment advice.';
// What was known at a moment (http/as-of.js): for testing an idea on the past without hindsight.
const AS_OF = raw('<p>To test an idea on the past: the lists as they stood at a moment, with <code>as_of=</code> on '
    + '<a href="/api/v1/insiders?as_of=2026-12-01T00:00:00Z">/api/v1/insiders</a> and <a href="/api/v1/signals?as_of=2026-12-01T00:00:00Z">/api/v1/signals</a>. '
    + 'Or each finished day in one file, with news, releases and documents too: <a href="/api/v1/archive/index.json">the day files</a>.</p>');

function roleWords(r) {
    const parts = [];
    if (r.officer) parts.push(r.title || 'Officer');
    if (r.director) parts.push('Director');
    if (r.ten_percent) parts.push('10% owner');
    if (r.other) parts.push(r.other);
    return parts.join(', ') || 'Insider';
}

/** A signal in words. */
function signalWords(s, known = null) {
    const who = s.person ? html`<a href="${personHref(s.person)}">${s.person.name}</a>` : '';
    const sym = company(s.symbol, null, known);
    const d = s.data || {};
    if (s.kind === 'big_sale') return html`${who} sold ${usd(s.value_usd)} of ${sym} in one trade${d.plan_10b5_1 ? ' (a planned sale, 10b5-1)' : ''}`;
    if (s.kind === 'stake_sold') return html`${who} sold ${pct(d.share)} of their ${sym} shares in ${d.days} days (${usd(s.value_usd)})`;
    if (s.kind === 'first_sale') return html`${who} sold ${sym} for the first time ${d.previous_sale ? html`since ${day(d.previous_sale)}` : html`in at least ${d.years} years`}`;
    if (s.kind === 'cluster_selling') return html`${(d.people || []).length} insiders sold ${sym} within ${d.days} days: ${raw((d.people || []).slice(0, 6).map((p) => html`<a href="${personHref({ cik: p.id.slice(4), slug: '' })}">${p.name}</a>`.toString()).join(', '))}`;
    if (s.kind === 'own_money_buy') return html`${who} bought ${usd(s.value_usd)} of ${sym} with their own money`;
    return html`${s.kind}`;
}
const SIGNAL_TONE = { big_sale: 'is-sell', stake_sold: 'is-sell', first_sale: 'is-sell', cluster_selling: 'is-sell', own_money_buy: 'is-buy' };

function signalList(list, known = null) {
    if (!list.length) return html`<p class="empty">No signals yet.</p>`;
    return html`<ul class="pp-signals">${list.map((s) => html`<li class="${SIGNAL_TONE[s.kind] || ''}">${day(s.on)} <span>${signalWords(s, known)}</span></li>`)}</ul>`;
}

function rowsTable(rows, { who = true, known = null } = {}) {
    if (!rows.length) return html`<p class="empty">Nothing recorded yet.</p>`;
    return html`<div class="pp-scroll" role="region" tabindex="0" aria-label="Insider transactions"><table class="pp-table">
<thead><tr><th scope="col">Date</th>${who ? html`<th scope="col">Who</th>` : ''}<th scope="col">Company</th><th scope="col">What</th><th scope="col" class="num">Shares</th><th scope="col" class="num">Price</th><th scope="col" class="num">Value</th><th scope="col" class="num">Held after</th><th scope="col">Filing</th></tr></thead>
<tbody>${rows.map((r) => html`<tr class="${r.code === 'S' ? 'is-sell' : r.code === 'P' ? 'is-buy' : ''}"${cardAttr(who ? personRef(r.person) : null)}>
<td data-label="Date">${day(r.date)}${r.date_suspect ? html` <small>Later than its filing on ${day(r.filed)}: likely a typo, listed by the filing date.</small>` : ''}</td>
${who ? html`<td data-label="Who">${r.person ? label(personRef(r.person), personHref(r.person), r.person.name) : '–'}</td>` : ''}
<td data-label="Company">${company(r.symbol, null, known)}</td>
<td data-label="What">${r.what || r.code || '–'}${r.derivative ? html` <small>(${r.security || 'derivative'})</small>` : ''}${r.plan_10b5_1 ? html` <small title="Made under a 10b5-1 trading plan set up in advance">plan</small>` : ''}${r.direct === 'I' ? html` <small title="${r.nature || 'Held indirectly'}">indirect</small>` : ''}</td>
<td class="num" data-label="Shares">${shares(r.shares)}</td><td class="num" data-label="Price">${r.price ? `$${Number(r.price).toLocaleString('en-US', { maximumFractionDigits: 4 })}` : '–'}</td><td class="num" data-label="Value">${r.price ? usd(r.value_usd) : '–'}</td><td class="num" data-label="Held after">${shares(r.shares_after)}</td>
<td data-label="Filing"><a href="${r.sec_url}" rel="noopener nofollow">Form ${r.form}</a></td></tr>`)}</tbody></table></div>`;
}

function peoplePage({ stats, sellers, buyers, signals, newest, q = '', found = null, known = null }) {
    // The box's examples are the people this page names (Shared's ov-trending would otherwise offer its headings).
    const examples = [...new Set([...sellers, ...buyers].map((m) => m.person.name))].slice(0, 6);
    return html`${raw(breadcrumbsHtml([{ name: 'Trade', url: '/' }, { name: 'People' }]))}
<h1>People and their stocks</h1>
<p class="lede">Every insider SEC filings name: chief executives, directors, big owners. What they hold, what they buy and sell, and when they sell off. ${DISCLAIMER}</p>
<form class="search" method="get" action="/people" role="search"><label for="pq">Find a person</label><input id="pq" name="q" type="search" maxlength="80" value="${q}" placeholder="Name, as filed with the SEC" data-ov-trending-items="${JSON.stringify(examples)}"><button type="submit">Find</button></form>
${found ? html`<section aria-labelledby="pp-found"><h2 id="pp-found">People named “${q}”</h2>${found.length ? html`<ul class="pp-people">${found.map((p) => html`<li${cardAttr(personRef(p))}>${label(personRef(p), personHref(p), p.name, html` <small>${p.companies || ''}${p.last_filed ? html` · last filed ${day(p.last_filed)}` : ''}</small>`)}</li>`)}</ul>` : html`<p class="empty">Nobody by that name has filed yet.</p>`}</section>` : ''}
<p class="muted">${shares(stats.people)} people · ${shares(stats.rows)} reported rows · newest filing ${day(stats.newest)}${stats.queued ? ` · ${shares(stats.queued)} filings still being read` : ''}</p>
<div class="pp-grid">
<section aria-labelledby="pp-sold"><h2 id="pp-sold">Sold the most, last 30 days</h2>${moversTable(sellers, known)}</section>
<section aria-labelledby="pp-bought"><h2 id="pp-bought">Bought with their own money, last 30 days</h2>${moversTable(buyers, known)}</section>
</div>
<section aria-labelledby="pp-sig"><h2 id="pp-sig">Signals</h2>${signalList(signals, known)}<p><a href="/signals">Every signal</a></p></section>
<section aria-labelledby="pp-new"><h2 id="pp-new">Newest trades</h2>${rowsTable(newest, { known })}<p><a href="/insiders">Every insider trade</a> · <a href="/insiders.json">as JSON</a></p></section>`;
}
function moversTable(list, known = null) {
    if (!list.length) return html`<p class="empty">None in the filings read so far.</p>`;
    return html`<ol class="pp-movers">${list.map((m) => html`<li${cardAttr(personRef(m.person))}>${label(personRef(m.person), personHref(m.person), m.person.name, html` <span>${company(m.symbol, null, known)}</span> <strong>${usd(m.value_usd)}</strong> <small>${shares(m.shares)} shares · ${m.trades} trade${m.trades === 1 ? '' : 's'} · ${day(m.last)}</small>`)}</li>`)}</ol>`;
}

/** An AI-written dossier (domain/dossiers.js): the summary, each fact with its date and its sources, labelled as such. */
function dossierSection(d) {
    if (!d) return '';
    return html`<section aria-labelledby="pp-brief" class="pp-dossier"><h2 id="pp-brief">In brief <small class="pp-ai">AI-written, not reviewed</small></h2>
<p>${d.summary}</p>
${d.facts.length ? html`<ul class="pp-facts">${d.facts.map((f) => html`<li>${f.text}${f.date ? html` <small>${day(f.date)}</small>` : ''} ${f.sources.map((s, i) => (s.url ? html`<a href="${s.url}" rel="noopener nofollow" title="${s.title}">[${i + 1}]</a>` : html`<span title="${s.title}">[${i + 1}]</span>`))}</li>`)}</ul>` : ''}
<p class="muted">Written by OpenVibe AI on ${day(d.created_at)} only from the filings, reports and news Trade holds; each line links the sources it rests on. Information only; not investment advice.</p></section>`;
}

function personPage({ p, known = null }) {
    const pf = p.portfolio;
    return html`${raw(breadcrumbsHtml([{ name: 'Trade', url: '/' }, { name: 'People', url: '/people' }, { name: p.name }]))}
<h1>${p.name}</h1>
${pageCount(personRef(p))}
<p class="lede">${p.roles.length ? raw(p.roles.slice(0, 4).map((r) => html`${roleWords(r)} of ${company(r.symbol, r.issuer, known)}`.toString()).join(' · ')) : (p.kind === 'entity' ? 'An entity that reports its holdings to the SEC.' : 'An insider who reports to the SEC.')}</p>
<p class="muted">SEC CIK ${p.cik} · last filed ${day(p.last_filed)} · ${DISCLAIMER}</p>
${dossierSection(p.dossier)}
<section aria-labelledby="pp-pf"><h2 id="pp-pf">Their portfolio, from what they filed</h2>
${pf.positions.length ? html`<p class="pp-total"><strong>${usd(pf.total_usd)}</strong> <span>in the companies they report on, priced by ${pf.priced_by}</span></p>
<div class="pp-scroll" role="region" tabindex="0" aria-label="Portfolio"><table class="pp-table"><thead><tr><th scope="col">Company</th><th scope="col" class="num">Shares</th><th scope="col" class="num">Price</th><th scope="col" class="num">Value</th><th scope="col" class="num">Weight</th></tr></thead>
<tbody>${pf.positions.map((x) => html`<tr><td data-label="Company">${company(x.symbol, x.name, known)}</td><td class="num" data-label="Shares">${shares(x.shares)}</td><td class="num" data-label="Price">$${Number(x.price).toLocaleString('en-US', { maximumFractionDigits: 2 })} <small>${day(x.price_on)}</small></td><td class="num" data-label="Value">${usd(x.value_usd)}</td><td class="num" data-label="Weight">${pct(x.weight)}</td></tr>`)}</tbody></table></div>
<p class="muted">Only what they report to the SEC as an insider: other investments, private companies and cash are not in it.</p>` : html`<p class="empty">No priced holdings yet: their filings name no common stock with a reported price.</p>`}
<p>Last 90 days: sold <strong>${usd(p.last_90_days.sold_usd)}</strong> · bought <strong>${usd(p.last_90_days.bought_usd)}</strong></p></section>
<section aria-labelledby="pp-sigs"><h2 id="pp-sigs">Signals</h2>${signalList(p.signals, known)}</section>
${p.news && (p.news.length || (p.news_left_out && p.news_left_out.rows)) ? html`<section aria-labelledby="pp-news"><h2 id="pp-news">In the news</h2>${newsList(p.news, { left: p.news_left_out ? p.news_left_out.rows : 0 })}</section>` : ''}
<section aria-labelledby="pp-hold"><h2 id="pp-hold">Everything they hold</h2>
${p.holdings.length ? html`<ul class="pp-holdings">${p.holdings.map((h) => html`<li>${company(h.symbol, null, known)} · ${h.security || 'security'}${h.direct === 'I' ? html` <small>(indirect${h.nature ? `: ${h.nature}` : ''})</small>` : ''}: <strong>${shares(h.shares)}</strong> <small>as of ${day(h.as_of)}</small></li>`)}</ul>` : html`<p class="empty">No holdings reported yet.</p>`}</section>
<section aria-labelledby="pp-tx"><h2 id="pp-tx">Every trade and grant they reported</h2>${rowsTable(p.rows, { who: false, known })}<p><a href="${personHref(p)}.json">This page as JSON</a></p></section>`;
}

function insidersPage({ rows, filter, next, known = null }) {
    const chip = (label, href, on) => html`<li>${on ? html`<span aria-current="true">${label}</span>` : html`<a href="${href}">${label}</a>`}</li>`;
    const q = (o) => { const u = new URLSearchParams({ ...(filter.side !== 'all' ? { side: filter.side } : {}), ...(filter.min ? { min: String(filter.min) } : {}), ...(filter.symbol ? { symbol: filter.symbol } : {}), ...o }); for (const [k, v] of [...u]) if (!v) u.delete(k); const s = u.toString(); return s ? `/insiders?${s}` : '/insiders'; };
    return html`${raw(breadcrumbsHtml([{ name: 'Trade', url: '/' }, { name: 'People', url: '/people' }, { name: 'Insider trades' }]))}
<h1>Insider trades as they are filed</h1>
<p class="lede">Buys and sells on the market by chief executives, directors and big owners, newest first. ${DISCLAIMER}</p>
<ul class="tr-chips" aria-label="Which trades">${chip('All', q({ side: '' }), filter.side === 'all')}${chip('Sales', q({ side: 'sales' }), filter.side === 'sales')}${chip('Buys', q({ side: 'buys' }), filter.side === 'buys')}</ul>
<ul class="tr-chips" aria-label="How big">${chip('Any size', q({ min: '' }), !filter.min)}${chip('$100k and up', q({ min: '100000' }), filter.min === 100000)}${chip('$1M and up', q({ min: '1000000' }), filter.min === 1000000)}</ul>
${filter.symbol ? html`<p>Only ${company(filter.symbol, null, known)} · <a href="${q({ symbol: '' })}">all companies</a></p>` : ''}
${rowsTable(rows, { known })}
${next ? html`<p><a href="${q({ cursor: next })}">Older trades</a></p>` : ''}
<p>Feeds: <a href="/insiders.json${filter.side !== 'all' || filter.min || filter.symbol ? q({}).replace('/insiders', '') : ''}">JSON</a></p>
${AS_OF}`;
}

function signalsPage({ list, kinds, next, known = null }) {
    const KIND_WORDS = [['', 'All'], ['stake_sold', 'Sold a big share'], ['big_sale', 'Sales over $1M'], ['cluster_selling', 'Several selling'], ['first_sale', 'First sale in years'], ['own_money_buy', 'Bought with own money']];
    return html`${raw(breadcrumbsHtml([{ name: 'Trade', url: '/' }, { name: 'People', url: '/people' }, { name: 'Signals' }]))}
<h1>Signals from insider filings</h1>
<p class="lede">When an insider sells a big share of their stake, sells for the first time in years, several sell the same company at once, or one buys with their own money. ${DISCLAIMER}</p>
<ul class="tr-chips">${KIND_WORDS.map(([k, w]) => html`<li>${(kinds[0] || '') === k ? html`<span aria-current="true">${w}</span>` : html`<a href="${k ? `/signals?kind=${k}` : '/signals'}">${w}</a>`}</li>`)}</ul>
${signalList(list, known)}
${next ? html`<p><a href="/signals?${kinds[0] ? `kind=${kinds[0]}&` : ''}cursor=${encodeURIComponent(next)}">Older</a></p>` : ''}
${AS_OF}`;
}

/** News items as found (title, source, date), each linking out; `left` counts the ones their sites' terms keep off our pages. */
function newsList(list, { who = false, known = null, left = 0 } = {}) {
    const held = left ? html`<p class="muted">${left} more not shown: ${left === 1 ? 'its site does' : 'their sites do'} not allow it.</p>` : '';
    if (!list.length) return html`<p class="empty">No news found yet.</p>${held}`;
    return html`<ul class="pp-news">${list.map((n) => html`<li><a href="${n.url}" rel="noopener nofollow ugc">${n.title}</a> <small>${n.source || ''}${n.published ? html` · ${day(n.published)}` : ''}${who && n.subject.name ? html` · about <a href="${n.subject.kind === 'congress' ? `/congress/${encodeURIComponent(n.subject.key)}-${n.subject.slug || 'member'}` : personHref({ cik: n.subject.key.slice(4), slug: n.subject.slug })}">${n.subject.name}</a>` : ''}${who && n.subject.kind === 'issuer' && hasPage(known, n.subject.symbol) ? html` · about <a href="/i/${encodeURIComponent(n.subject.symbol)}">${n.subject.symbol}</a>` : ''}</small>${n.snippet ? html`<p>${n.snippet}</p>` : ''}</li>`)}</ul>${held}`;
}

function newsPage({ list, left = { rows: 0 }, known = null }) {
    return html`${raw(breadcrumbsHtml([{ name: 'Trade', url: '/' }, { name: 'People', url: '/people' }, { name: 'News' }]))}
<h1>News about the people and companies moving</h1>
<p class="lede">What OpenVibe.Exchange's search finds about the insiders and companies with fresh signals, as the sources wrote it, newest first. ${DISCLAIMER}</p>
${newsList(list, { who: true, known, left: left.rows })}
<p>As JSON: <a href="/api/v1/news">/api/v1/news</a></p>`;
}

/** The instrument page's insider section. */
function issuerSection(x, known = null) {
    if (!x || (!x.insiders.length && !x.rows.length)) return '';
    const l = x.last_90_days;
    return html`<section aria-labelledby="ins-h" class="pp-issuer"><h2 id="ins-h">Insiders</h2>
<p>Last 90 days: <strong>${usd(l.sold_usd)}</strong> sold by ${l.sellers} · <strong>${usd(l.bought_usd)}</strong> bought by ${l.buyers}${x.price ? html` · last price an insider reported $${Number(x.price.price).toLocaleString('en-US', { maximumFractionDigits: 2 })} on ${day(x.price.on)}` : ''}</p>
${x.signals.length ? signalList(x.signals.slice(0, 5), known) : ''}
${x.insiders.length ? html`<ul class="pp-people">${x.insiders.slice(0, 12).map((i) => html`<li${cardAttr(personRef(i.person))}>${label(personRef(i.person), personHref(i.person), i.person.name, html` <small>${roleWords(i)}${i.shares ? ` · ${shares(i.shares)} shares` : ''}${i.value_usd ? ` · ${usd(i.value_usd)}` : ''}</small>`)}</li>`)}</ul>` : ''}
${rowsTable(x.rows.slice(0, 10), { known })}
${x.news && (x.news.length || (x.news_left_out && x.news_left_out.rows)) ? html`<h3>In the news</h3>${newsList(x.news, { left: x.news_left_out ? x.news_left_out.rows : 0 })}` : ''}</section>`;
}

const STYLES = `
.pp-dossier{border:1px solid var(--line,rgba(127,127,127,.25));border-radius:.8rem;padding:.4rem 1rem .6rem;margin:1rem 0}.pp-ai{font-size:.8rem;font-weight:500;color:var(--muted,#6b7280);margin-left:.4rem}.pp-facts{padding-left:1.1rem;display:grid;gap:.35rem}.pp-facts a{text-decoration:none;font-size:.85em}
.pp-news{list-style:none;margin:0;padding:0;display:grid;gap:.75rem}.pp-news li p{margin:.2rem 0 0;color:var(--muted,#6b7280);font-size:.9rem}.pp-news small{color:var(--muted,#6b7280)}
.pp-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,22rem),1fr));gap:1.25rem}
.pp-movers{margin:0;padding-left:1.25rem;display:grid;gap:.5rem}.pp-movers li{line-height:1.4}.pp-movers strong{margin-left:.35rem}.pp-movers small{display:block;color:var(--muted,#6b7280)}
.pp-signals{list-style:none;margin:0;padding:0;display:grid;gap:.5rem}.pp-signals li{display:flex;gap:.6rem;align-items:baseline;padding:.55rem .7rem;border-radius:.6rem;border:1px solid var(--line,rgba(127,127,127,.25))}
.pp-signals li.is-sell{border-left:4px solid #e5484d}.pp-signals li.is-buy{border-left:4px solid #30a46c}.pp-signals time{font-variant-numeric:tabular-nums;color:var(--muted,#6b7280);flex:none}
.pp-scroll{overflow-x:auto;overflow-y:hidden;max-width:100%}.pp-table{border-collapse:collapse;width:100%;font-size:.92rem}.pp-table th,.pp-table td{padding:.45rem .55rem;border-bottom:1px solid var(--line,rgba(127,127,127,.2));text-align:left;white-space:nowrap}
.pp-table .num{text-align:right;font-variant-numeric:tabular-nums}.pp-table tr.is-sell td:nth-child(4){color:var(--danger-text,#e5484d)}.pp-table tr.is-buy td:nth-child(4){color:var(--success-text,#30a46c)}.pp-table small{color:var(--muted,#6b7280)}
.pp-total{font-size:1.1rem}.pp-total strong{font-size:1.6rem;margin-right:.4rem}.pp-people,.pp-holdings{margin:0;padding-left:1.1rem;display:grid;gap:.35rem}.pp-people small,.pp-holdings small{color:var(--muted,#6b7280)}
@media (max-width:40rem){.pp-table thead{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
.pp-table,.pp-table tbody,.pp-table tr,.pp-table td{display:block}.pp-table tr{padding:.55rem 0;border-bottom:1px solid var(--line,rgba(127,127,127,.25))}
.pp-table td{display:flex;justify-content:space-between;align-items:baseline;gap:1rem;border:0;padding:.12rem 0;white-space:normal;text-align:right}
.pp-table td::before{content:attr(data-label);color:var(--muted,#6b7280);text-align:left;flex:none}.pp-table td:first-child{font-weight:600}.pp-scroll{overflow:visible}}
`;

module.exports = { STYLES, dossierSection, newsPage, newsList, peoplePage, personPage, insidersPage, signalsPage, issuerSection, signalWords, personHref, usd };
