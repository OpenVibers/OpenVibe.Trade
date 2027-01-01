'use strict';

/**
 * The front page (/): what OpenVibe.Trade is, a company search and the site's numbers, then the latest AI briefs, the
 * euro reference rates, the newest annual and quarterly reports, this week's filings by form, the newest filings,
 * companies with new numbers, what is here and the questions people ask. Every section is built from rows the page
 * passes; one with nothing to show renders nothing.
 *
 * The honesty rules of views.js hold: a number appears only with when it was observed and its source; a stale one
 * says so; AI text is labelled; nothing here is advice.
 */
const { html, raw, breadcrumbsHtml } = require('openvibe-publishing/ssr');
const { day } = require('./dates');
const showcase = require('openvibe-shared/showcase');
const glyphs = require('openvibe-shared/glyphs');
const kit = require('openvibe-shared/kit');
const { filingClock, filingClockScript } = require('./filing-clock');
const { when, staleBadge, grouped, clip, formLabel, instrumentsTable, viewAttr, viewCount } = require('./views');
const { pickBlock, foldBlock } = require('./short');
const { hasPage } = require('./tickers');
const { personRef, memberRef, gameItemRef, cardAttr, label: entityLabel } = require('./entity-views');

const count = (n) => Number(n).toLocaleString('en-US');

// Each section is a block of the home's fold (data-ov-fold, openvibe-shared docs/fold.md; the root is in homePage): on a
// fresh visit it is drawn as the reader comes near it. Its HTML is always whole.
function section({ id, title, lede, more, body, note }) {
    if (!body) return '';
    return html`<section class="tr-sec" data-ov-fold="${id}" aria-labelledby="${id}-h">
<div class="tr-head"><h2 id="${id}-h">${title}</h2>${more ? html`<a class="tr-more" href="${more.href}"><span class="tr-link-label">${more.label}</span><span aria-hidden="true">${raw(glyphs.svg('arrow-right', { size: 14 }))}</span></a>` : ''}</div>
${lede ? html`<p class="tr-lede">${lede}</p>` : ''}
${raw(String(body))}
${note ? html`<p class="muted">${note}</p>` : ''}
</section>`;
}

/** The numbers beside the hero, each a link; zero counts are left out. */
function stats(items) {
    const shown = items.filter((x) => x.n > 0);
    if (!shown.length) return '';
    return html`<ul class="tr-stats" aria-label="OpenVibe.Trade in numbers">${shown.map((x) => html`<li><a href="${x.href}"><b>${count(x.n)}</b><span>${x.label}</span></a></li>`)}</ul>`;
}

/** The newest AI briefs as cards. */
function briefCards(briefs, urls) {
    if (!briefs.length) return '';
    return html`<ul class="tr-cards">${briefs.map((b) => html`<li class="tr-card">
<p class="tr-card-top"><a href="${urls.path.instrument({ symbol: b.symbol })}#ai-brief"><strong>${b.symbol}</strong></a> <span class="muted">${b.name}</span></p>
<p>${clip(b.summary, 200)}</p>
<p class="muted tr-small">AI brief, ${when(b.created_at)}${b.as_of ? html` · figures to ${when(b.as_of)}` : ''}</p>
</li>`)}</ul>`;
}

/** "+0.04%" between two stated rates of the same source (null when either is missing or zero). */
function change(latest, previous) {
    if (!latest || !previous) return null;
    const a = Number(previous.value);
    const b = Number(latest.value);
    if (!Number.isFinite(a) || !Number.isFinite(b) || a === 0) return null;
    const pct = ((b - a) / a) * 100;
    return { pct, text: `${pct > 0 ? '+' : pct < 0 ? '−' : '±'}${Math.abs(pct).toFixed(2)}%` };
}

const SOURCE_NAME = { 'ecb-euro-reference-rates': 'European Central Bank', 'frankfurter-eur-rates': 'Frankfurter (ECB data)' };

// The currencies most people look for first; the rest of the euro reference rates fold away under them.
const MAJOR = ['USD', 'GBP', 'JPY', 'CHF', 'CNY', 'CAD', 'AUD', 'INR', 'KRW', 'MXN', 'BRL', 'SEK'];

/** The euro reference rates as cards: what one euro bought in each currency, the change, when, and from which source. */
function ratesTable(rates, urls) {
    if (!rates.length) return '';
    const rank = (r) => (MAJOR.includes(r.symbol) ? MAJOR.indexOf(r.symbol) : MAJOR.length);
    const sorted = [...rates].sort((a, b) => rank(a) - rank(b) || a.symbol.localeCompare(b.symbol));
    const major = sorted.filter((r) => MAJOR.includes(r.symbol));
    const rest = sorted.filter((r) => !MAJOR.includes(r.symbol));
    const grid = (list) => html`<ul class="tr-rates">${list.map((r) => rateCard(r, urls))}</ul>`;
    if (!major.length || !rest.length) return grid(sorted);
    return html`${grid(major)}<details class="tr-more-rates"><summary>All ${rates.length} currencies</summary>${grid(rest)}</details>`;
}

/** One currency: its rate per euro, the change from the same source's previous rate, the rate date and the source. */
function rateCard(r, urls) {
    const c = change(r.latest, r.previous);
    // The database holds a rate's observed_at as epoch milliseconds (trade_market_observations.observed_at); the shared
    // day prints the day and never throws on a value that is not a moment.
    const rateDay = (v) => day(typeof v === 'number' ? new Date(v) : v);
    // The rate producer already contains the id and lists only active currencies.
    const instrument = { id: r.latest.instrument_id, status: 'active' };
    return html`<li class="tr-rate"${viewAttr(instrument)}>
<p class="tr-rate-top"><a href="${urls.path.instrument({ symbol: r.symbol })}"><strong>${r.symbol}</strong></a> <span class="muted">${r.name}</span></p>
<p class="tr-rate-value"><data value="${r.latest.value}">${grouped(r.latest.value)}</data> <span class="muted">per euro</span></p>
<p class="tr-small">${c ? html`<span class="${c.pct > 0 ? 'tr-up' : c.pct < 0 ? 'tr-down' : ''}">${c.text}</span> <span class="muted">since ${rateDay(r.previous.observed_at)}</span>` : html`<span class="muted">no earlier rate</span>`}</p>
<p class="muted tr-small">Rate of ${rateDay(r.latest.observed_at)} · ${SOURCE_NAME[r.latest.source_key] || r.latest.source_key}${r.dto && r.dto.freshness && r.dto.freshness.stale ? html` ${staleBadge(r.dto.freshness)}` : ''}${viewCount(instrument, 'tr-rate-views')}</p>
</li>`;
}

/** The newest annual and quarterly reports as cards. */
function reportCards(list, urls) {
    if (!list.length) return '';
    return html`<ul class="tr-cards">${list.map((r) => html`<li class="tr-card">
<p class="tr-card-top"><a href="${urls.path.instrument(r.instrument)}#${r.document.id}"><strong>${r.instrument.symbol}</strong></a> <span class="badge">${r.document.form_type}</span></p>
<p>${r.instrument.name}</p>
<p class="muted tr-small">${formLabel(r.document.form_type) || 'Filing'}, ${r.document.published_at ? html`published ${when(r.document.published_at)}` : html`retrieved ${when(r.document.retrieved_at)}`}</p>
</li>`)}</ul>`;
}

/** Newest filings on the home, by company and UTC day. Keep raw filing rows inside their disclosure. */
function filingGroups(rows, limit = 8) {
    const stamp = r => Date.parse(r.document.published_at ?? r.document.first_seen_at ?? r.document.retrieved_at ?? '');
    const sorted = [...rows].sort((a,b) => (stamp(b) || 0) - (stamp(a) || 0) || String(b.document.id).localeCompare(String(a.document.id)));
    const groups = new Map();
    for (const r of sorted) {
        const time = stamp(r), company = r.instrument.id ?? r.instrument.symbol;
        const day = Number.isFinite(time) ? new Date(time).toISOString().slice(0,10) : null;
        // Missing identity/time must never merge unrelated records.
        const key = company && day ? JSON.stringify([company, day]) : Symbol();
        if (!groups.has(key)) groups.set(key, { rows: [], newest: r.document.published_at ?? r.document.first_seen_at ?? r.document.retrieved_at });
        groups.get(key).rows.push(r);
    }
    return [...groups.values()].slice(0, limit);
}
function filingTime(value) {
    const t = filingClock(value);
    return t ? html`<time class="filing-clock" datetime="${t.iso}" title="${t.title}">${t.text}</time>` : html`<span class="muted">Time not stated</span>`;
}
function filingTarget(r, urls) { return r.document.url || `${urls.path.instrument(r.instrument)}#${r.document.id}`; }
function filingMember(r, urls) {
    const d = r.document;
    return html`<li><span class="badge">${d.form_type || 'Document'}</span> ${filingTime(d.published_at ?? d.first_seen_at ?? d.retrieved_at)} <a href="${filingTarget(r, urls)}" rel="noopener nofollow">${d.url ? 'SEC filing' : 'Filing'}</a> <small class="muted">${(d.cik || r.instrument.cik) ? html`CIK ${d.cik || r.instrument.cik} · ` : ''}retrieved ${when(d.retrieved_at)}</small></li>`;
}
function homeFilingLine(g, urls) {
    const forms = new Map();
    for (const r of g.rows) { const f = r.document.form_type || 'Document'; forms.set(f, (forms.get(f) || 0) + 1); }
    const first = g.rows[0], group = g.rows.length > 1;
    const symbol = html`<a class="filing-symbol" href="${urls.path.instrument(first.instrument)}"><strong>${first.instrument.symbol}</strong></a>`;
    const words = html`<span class="filing-name" title="${first.instrument.name || ''}">${first.instrument.name || ''}</span><span class="filing-forms">${[...forms].map(([f,n]) => html`<span class="badge">${f}${n > 1 ? ` × ${n}` : ''}</span>`)}</span><span class="filing-time">${filingTime(g.newest)}</span>${group ? raw(kit.icon('chevron', { size: 16, cls: 'filing-chevron' })) : ''}`;
    return group ? html`<li class="filing-group"><details><summary class="filing-row">${symbol}<span class="filing-main">${words}</span></summary><ul class="docs filing-members">${g.rows.map(r=>filingMember(r,urls))}</ul></details></li>`
        : html`<li class="filing-row">${symbol}<a class="filing-main" href="${filingTarget(first, urls)}" rel="noopener nofollow">${words}</a></li>`;
}

/** This week's filings by form: chips with the plain name, the code and the count, each to /filings?form=. */
function formChips(counts) {
    if (!counts.length) return '';
    return html`<ul class="tr-chips">${counts.slice(0, 8).map((c) => html`<li><a href="/filings?form=${encodeURIComponent(c.form_type)}">${formLabel(c.form_type) ? html`${formLabel(c.form_type)} <span class="muted">(${c.form_type})</span>` : c.form_type}<span class="tr-n"><span class="sr-only">: </span>${count(c.count)}</span></a></li>`)}</ul>`;
}

/** Questions people ask, answered from how the site works (also the page's FAQPage JSON-LD). */
function faqItems() {
    return [
        { q: 'Is this investment advice?', a: 'No. OpenVibe.Trade shows public information with its sources: SEC filings, the numbers in them and euro reference rates. There is no order entry, no brokerage, no custody of money and no personal recommendation here.' },
        { q: 'Where does the data come from?', a: 'Filings come from the SEC\'s EDGAR feed and company list, read by OpenVibe.Sources. Company figures such as revenue, net income and cash come from the SEC\'s XBRL company facts, exactly as each company filed them. Currency rates come from the European Central Bank\'s reference rates, directly and through Frankfurter.' },
        { q: 'How fresh is it?', a: 'Every value shows when it was observed and when it was retrieved. The SEC\'s filing feed is read every 15 minutes and the rates every day. When a source falls behind, its values are marked stale with the time they went stale, and nothing is filled in by guessing.' },
        { q: 'What is an AI brief?', a: 'A short summary OpenVibe.AI writes from the numbers and filings on a company\'s page. Every point links to the figure it rests on. Briefs are labelled as AI-written, are not reviewed by a person and are not advice.' },
        { q: 'Can I get alerts?', a: 'Yes. Sign in with your free OpenVibe account to keep watchlists and set alert rules for a new filing, a kind of form, or a number crossing a line. Alerts arrive as OpenVibe notifications.' },
        { q: 'How do I find a company?', a: 'Search by ticker, SEC CIK number or company name. One match takes you straight to its page; when several match, they are listed and none is guessed.' },
    ];
}

function faqJsonLd(items) {
    return { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: items.map((x) => ({ '@type': 'Question', name: x.q, acceptedAnswer: { '@type': 'Answer', text: x.a } })) };
}

/**
 * The home's six kinds of market information, each one a pane of the pick block. A pane with nothing to show is left
 * out, so the chips and the rules that show them match the page.
 */
function homePanes(d, urls, known = null) {
    const s = d.stats;
    const v = d.v2 || {};
    const people = require('./people');
    const mk = require('./markets');
    const games = require('./games');
    const moverList = (list) => (list && list.length ? html`<ol class="pp-movers">${list.map((m) => html`<li${cardAttr(personRef(m.person))}>${entityLabel(personRef(m.person), people.personHref(m.person), m.person.name, html` ${m.symbol ? (hasPage(known, m.symbol) ? html`<a href="/i/${encodeURIComponent(m.symbol)}">${m.symbol}</a>` : m.symbol) : ''} <strong>${people.usd(m.value_usd)}</strong> <small>${m.trades} trade${m.trades === 1 ? '' : 's'} · last ${day(m.last)}</small>`)}</li>`)}</ol>` : '');
    const quoteRows = (list) => (list && list.length ? html`<ul class="mk-cards">${list.map((x) => html`<li><a href="/i/${encodeURIComponent(x.symbol)}"><strong>${x.name}</strong><span class="mk-big">${mk.money(x.price)}</span>${x.change_24h_pct == null ? '' : html`<span class="${x.change_24h_pct >= 0 ? 'mk-up' : 'mk-down'}">${x.change_24h_pct >= 0 ? '+' : ''}${Number(x.change_24h_pct).toFixed(2)}%</span>`}</a></li>`)}</ul>` : '');
    const gameRows = (list, unit) => (list && list.length ? html`<ol class="pp-movers">${list.map((x) => html`<li${cardAttr(gameItemRef(x))}>${entityLabel(gameItemRef(x), games.itemHref(x), x.name, html` <strong>${x.price == null ? '–' : `${Number(x.price).toLocaleString('en-US', { maximumFractionDigits: 1 })} ${unit}`}</strong>`)}</li>`)}</ol>` : '');
    return [
        { id: 'selling', label: 'Selling now', html: section({ id: 'selling', title: 'Insiders selling the most', lede: 'Chief executives, directors and big owners, by what they sold on the market in the last 30 days, from their SEC filings.', more: { href: '/people', label: 'People' }, body: (v.sellers && v.sellers.length) ? html`${moverList(v.sellers)}${v.buyers && v.buyers.length ? html`<h3>Buying with their own money</h3>${moverList(v.buyers)}` : ''}` : '' }) },
        { id: 'signals', label: 'Signals', html: section({ id: 'signals', title: 'Sell-off signals', lede: 'A big sale, most of a stake sold, several insiders selling one company, a buy with their own money.', more: { href: '/signals', label: 'Every signal' }, body: (v.signals && v.signals.length) ? html`<ul class="pp-signals">${v.signals.map((x) => html`<li>${day(x.on)} <span>${people.signalWords(x, known)}</span></li>`)}</ul>` : '' }) },
        { id: 'congress', label: 'Congress', html: section({ id: 'congress', title: 'What Congress is trading', lede: 'Members of the House, senators and the trades they report under the STOCK Act, the newest reported first; each amount is a range.', more: { href: '/congress', label: 'Congress' }, body: (v.congress && v.congress.length) ? html`<ol class="pp-movers">${v.congress.map((t) => html`<li${cardAttr(memberRef(t.member))}>${entityLabel(memberRef(t.member), `/congress/${Number(t.member.id)}-${t.member.slug}`, t.member.name, html` ${t.symbol ? (hasPage(known, t.symbol) ? html`<a href="/i/${encodeURIComponent(t.symbol)}">${t.symbol}</a>` : html`<span>${t.symbol}</span>`) : html`<span>${t.asset}</span>`} <strong>${t.kind_label.toLowerCase()}</strong> <small>${require('./congress').range(t.amount_low, t.amount_high)} · ${require('./congress').tradeDateWithSource(t, 'traded ')}, reported ${day(t.filed)}</small>`)}</li>`)}</ol>` : '' }) },
        { id: 'prices', label: 'Crypto and gold', html: section({ id: 'prices', title: 'Crypto, gold and silver', lede: html`Priced every few minutes. ${require('./markets').creditLine('coingecko')}.`, more: { href: '/markets', label: 'Markets' }, body: (v.crypto && v.crypto.length) || (v.metals && v.metals.length) ? html`${quoteRows([...(v.metals || []), ...(v.crypto || []).slice(0, 6)])}` : '' }) },
        { id: 'games', label: 'Game economies', html: section({ id: 'games', title: 'Game economies', lede: 'The most traded items inside games that publish their markets, in each game\'s own coin.', more: { href: '/games', label: 'Game economies' }, note: `${require('openvibe-sdk/data-rights').credit('hypixel').text}.`, body: (v.osrs && v.osrs.length) || (v.hypixel && v.hypixel.length) ? html`<div class="pp-grid"><div><h3>RuneScape Grand Exchange</h3>${gameRows(v.osrs, 'gp')}</div><div><h3>Hypixel SkyBlock bazaar</h3>${gameRows(v.hypixel, 'coins')}</div></div>` : '' }) },
        { id: 'briefs', label: 'AI briefs', html: section({ id: 'briefs', title: 'Latest AI briefs', lede: 'Short summaries of a company\'s latest numbers and filings, each point linked to the figure it rests on.', body: briefCards(d.briefs, urls), note: 'Written by OpenVibe.AI from SEC filings and the numbers in them, not reviewed by a person. Informational only; not investment advice.' }) },
        { id: 'rates', label: 'Euro rates', html: section({ id: 'rates', title: 'Euro reference rates', lede: 'What one euro was worth in each currency on the latest rate date, as each source stated it. A change compares the two newest rates of the same source.', body: ratesTable(d.rates, urls) }) },
        { id: 'reports', label: 'Reports', html: section({ id: 'reports', title: 'New annual and quarterly reports', lede: 'The latest 10-K and 10-Q filings, with the period figures read from them on each company\'s page.', more: { href: '/filings?form=10-Q', label: 'All quarterly reports' }, body: reportCards(d.reports, urls) }) },
        { id: 'forms', label: 'By form', html: section({ id: 'forms', title: 'Filed in the last 7 days', lede: 'Filings by form type, the most first.', more: { href: '/filings', label: 'Every filing' }, body: formChips(d.forms) }) },
        { id: 'recent', label: 'Filings', html: section({ id: 'recent', title: 'Newest filings', lede: 'As they arrive from the SEC.', more: { href: '/filings', label: 'More filings' }, body: d.recent.length ? html`<ul class="docs">${filingGroups(d.recent).map((g) => homeFilingLine(g, urls))}</ul>${raw(filingClockScript())}` : '' }) },
        { id: 'movers', label: 'Companies', html: section({ id: 'movers', title: 'Companies with something new', lede: 'The newest filing or figure first.', more: { href: '/instruments', label: `All ${count(s.instruments)} companies and currencies` }, body: d.movers.instruments.length ? instrumentsTable({ instruments: d.movers.instruments, latest: d.movers.latest, latestDocs: d.movers.latestDocs, urls }) : '' }) },
    ].filter((p) => p.html);
}

/** The AI label a market brief carries: reviewed only after a person approved it in the queue. */
const marketBriefLabel = (b) => (b.reviewed ? 'AI-written, reviewed by a person' : 'AI-written, not yet reviewed by a person');

/** A brief's text, every point linked to the Trade page it rests on, its sources and its gaps. */
function marketBriefBody(b) {
    // Separated, so the links never run together into one unbreakable word (11-07: '10-Q filings8-K filings…').
    const cites = (list) => list.map((c, i) => html`${i ? ' · ' : ''}<a class="cite" href="${c.url}">${c.label}</a>`);
    return html`${b.summary ? html`<p>${b.summary}</p>` : ''}
${b.points.length ? html`<ul>${b.points.map((p) => html`<li>${p.text} ${cites(p.cites)}</li>`)}</ul>` : ''}
${b.cites.length ? html`<p class="muted tr-small">Sources: ${b.cites.map((c, i) => html`${i ? ', ' : ''}<a href="${c.url}">${c.label}</a>`)}</p>` : ''}
<p class="muted">${b.disclaimer}${b.model ? html` (${b.model})` : ''}</p>
${b.gaps.length ? html`<details><summary>What the sources did not support</summary><ul>${b.gaps.map((g) => html`<li>${g}</li>`)}</ul></details>` : ''}`;
}

/**
 * The latest reviewed market brief on the home, in full. Only a person-approved brief is shown here; an unreviewed
 * one is a one-line link (below) and its own noindex page.
 */
function marketBriefSection(b) {
    if (!b) return '';
    return html`<section class="tr-sec ai-brief" id="market-brief" aria-labelledby="market-brief-h">
<div class="tr-head"><h2 id="market-brief-h">Market brief <span class="badge">${marketBriefLabel(b)}</span></h2><a class="tr-more" href="/market/${b.date}">Permalink</a></div>
<p class="tr-lede">What changed across the market in the last 24 hours, in plain words, from the filings, figures and euro reference rates on OpenVibe.Trade. ${day(b.date)}.</p>
${marketBriefBody(b)}
</section>`;
}

/** No reviewed brief yet: the home links to the unreviewed one's own (noindex) page, and shows no AI text. */
function marketBriefTeaser(b) {
    if (!b) return '';
    return html`<p class="tr-market-teaser"><a href="/market/${b.date}"><span class="tr-link-label">Today's market brief (AI-written, not yet reviewed)</span><span aria-hidden="true">${raw(glyphs.svg('arrow-right', { size: 14 }))}</span></a></p>`;
}

/** One brief's own page: /market/<YYYY-MM-DD>, with the gate's noindex until a person reviews it. */
function marketBriefPage(b) {
    return html`${raw(breadcrumbsHtml([{ name: 'Trade', url: '/' }, { name: 'Market brief' }]))}
<h1>Market brief, ${day(b.date)} <span class="badge">${marketBriefLabel(b)}</span></h1>
<p class="tr-lede">What changed across the market in the last 24 hours, in plain words, from the filings, figures and euro reference rates on OpenVibe.Trade.</p>
${marketBriefBody(b)}
<p class="muted"><a href="/">Back to OpenVibe.Trade</a></p>`;
}

/**
 * d: { stats: { companies, currencies, filings, filingsDay, filers, figures, figureCompanies, briefs },
 *      marketBrief, marketBriefPending, briefs, rates: [{ symbol, name, latest, previous, dto }], reports,
 *      recent: [{ document, instrument }], forms: [{ form_type, count }],
 *      movers: { instruments, latest, latestDocs }, sync, faq }
 */
function homePage(d, urls, known = null) {
    const s = d.stats;
    const hero = html`<section class="sc-hero sc-split tr-hero"><div class="sc-hero-main">
<h1>The markets and the people<span class="sc-accent"> moving them</span></h1>
<p class="sc-hero-lede">Who is selling and buying: CEOs and insiders from their SEC filings, with their portfolios and sell-off signals. Crypto, gold and silver, game economies, every SEC filing and the figures in it. Every number shows its source.</p>
<form class="search tr-search" id="find" method="get" action="/resolve" role="search"><label class="sr-only" for="q">Find a company by company name, ticker or SEC company ID (CIK)</label><input id="q" name="q" type="search" maxlength="200" required placeholder="Company name, ticker or SEC company ID (CIK), like AAPL"><button type="submit">Find</button></form>
<div class="sc-actions"><a class="sc-btn sc-primary" href="/people">Who is selling</a><a class="sc-btn" href="/markets">Markets</a><a class="sc-btn" href="/filings">Latest filings</a></div>
</div>
<div class="sc-hero-aside">${stats([
        { n: s.people, label: 'insiders followed', href: '/people' },
        { n: s.insiderRows, label: 'insider trades and grants', href: '/insiders' },
        { n: s.coins, label: 'coins priced', href: '/crypto' },
        { n: s.congressTrades, label: 'Congress trades', href: '/congress' },
        { n: s.companies, label: 'companies on the SEC\'s list', href: '/instruments' },
        { n: s.filingsDay, label: 'filings in the last 24 hours', href: '/filings' },
        { n: s.filings, label: 'filings recorded', href: '/filings' },
        { n: s.figureCompanies, label: 'companies with figures from their filings', href: '/instruments' },
        { n: s.briefs, label: 'AI briefs written', href: '#briefs' },
        { n: s.currencies, label: 'currencies with euro rates', href: '#rates' },
    ])}</div></section>`;

    return html`${hero}
<p class="muted">What this site is not: there is no order entry, no brokerage, no custody of money or assets, no marketplace and no personal recommendation here.</p>
${raw(marketBriefSection(d.marketBrief) || marketBriefTeaser(d.marketBriefPending))}
<div data-ov-fold-root="/">${raw(pickBlock({
        key: 'data',
        label: 'The market, by kind',
        head: 'The market, by kind',
        panes: homePanes(d, urls, known),
    }))}</div>
<div class="tr-sec"><details class="tr-fold"><summary>What is here<span>companies, numbers, briefs, filings, alerts</span></summary>${raw(showcase.features({
        items: [
            { icon: 'ov:search', title: 'Find a company', text: 'By ticker, SEC CIK or company name. One match takes you straight there; several are listed, never guessed between.', href: '/instruments' },
            { icon: 'ov:history', title: 'The numbers from the filings', text: 'Revenue, net income, EPS, cash flow and the balance sheet, exactly as each company filed them with the SEC, each with its period and filing.' },
            { icon: 'ov:ai', title: 'AI briefs that cite', text: 'OpenVibe.AI reads only the numbers and filings on the page and writes a short brief; every point links to the figure it rests on. Labelled, never advice.', href: '#briefs' },
            { icon: 'ov:docs', title: 'Filings as they arrive', text: 'SEC filings with their publication and retrieval dates, by form, with feeds in RSS, Atom and JSON.', href: '/filings' },
            { icon: 'ov:bell', title: 'Watchlists and alert rules', text: 'Private to you when signed in: an alert for a new filing or a number crossing a line.', href: '/watchlists' },
            { icon: 'ov:check', title: 'Source freshness', text: 'Every source with when it last answered; a source that falls behind marks its values stale.', href: '/sources' },
        ],
    }))}</details></div>
${raw(foldBlock({
        id: 'faq',
        head: '<h2 id="faq-h">Questions and answers</h2>',
        html: html`<div class="tr-faq">${d.faq.map((x) => html`<details><summary>${x.q}</summary><p>${x.a}</p></details>`)}</div>`,
    }))}
<p class="feeds">Feeds of recent documents: <a href="/feed.xml">RSS</a> · <a href="/atom.xml">Atom</a> · <a href="/feed.json">JSON Feed</a>. Source freshness: <a href="/sources">sources</a>.${d.sync && d.sync.last_ok_at ? html` Last synchronised with OpenVibe.Sources ${when(d.sync.last_ok_at)}.` : ''}</p>`;
}

module.exports = { homePage, homePanes, filingGroups, marketBriefPage, faqItems, faqJsonLd, change };
