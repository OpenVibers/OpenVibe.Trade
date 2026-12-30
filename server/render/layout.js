'use strict';

/**
 * Page shell. Every page is server-rendered through this and is complete without JavaScript:
 *   - the document is openvibe-publishing/layout's (openvibe-shared/shell page())
 *   - <head>: title, description, canonical and robots from the indexability gate's decision
 *     (there is no default that makes a page indexable), Open Graph/Twitter, JSON-LD from real
 *     fields only, feed links, the shared app icon, the site stylesheet and the boost marker
 *   - the persistent disclaimer, above the content on every page:
 *     "Information only — not investment advice; no trading here."
 *   - the OpenVibe Frame: theme-loader, web runtime, navbar and footer from the Network (progressive), a
 *     <noscript> navigation bar and the server-rendered shared footer (openvibe-shared)
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const layout = require('openvibe-publishing/layout');
const { escapeHtml: esc } = require('openvibe-publishing/ssr');
const frame = require('openvibe-shared/frame');
const { foldBlock } = require('./short');

const NETWORK_URL = 'https://openvibe.network';
const SITE_NAME = 'OpenVibe.Trade';
const DISCLAIMER = 'Information only — not investment advice; no trading here.';
// The site's one-line AI summary: /llms.txt, /llms-full.txt and the home page's ai-summary all use it.
const SITE_SUMMARY = 'Insider trades, Congress stock trades, gold, silver and crypto prices, and SEC filings with the key numbers in them for about 8,000 US-listed companies — every figure with its period and source, plus AI briefs that cite their sources. Information only — not investment advice; no trading here.';
const PUBLIC_DIR = path.join(__dirname, '..', '..', 'public');

// The home draws its market sections when the reader comes near them (openvibe-shared ov-fold-first.js, docs/fold.md;
// the blocks are in render/home.js). 12-29, openvibe.trade at 390 px with the processor 4x slower: those 11 sections,
// a screen and more below the hero, cost 227 of the 594 ms the page blocked in its first 8 s. The head line itself comes
// from openvibe-shared shell.page on every page (Shared 4.583.0, after the site's stylesheets), so Boost still swaps between
// the home and the rest (it swaps only pages with the same scripts); a second copy here would load it twice. A page with no
// block ends the fold at once. A swap brings a fresh <main> the fold does not watch: it opens all of it.
const FOLD_HEAD = `<script>document.addEventListener('ov:boost:load',function(){if(window.OVFold)OVFold.openAll()});</script>`;

const hashes = new Map();
function assetVersion(rel) {
    if (hashes.has(rel)) return hashes.get(rel);
    let v = 'dev';
    try { v = crypto.createHash('sha256').update(fs.readFileSync(path.join(PUBLIC_DIR, rel))).digest('hex').slice(0, 10); } catch { /* missing asset */ }
    hashes.set(rel, v);
    return v;
}
const asset = (rel) => `/${rel}?v=${assetVersion(rel)}`;

// The deployed release (app.js sets it from openvibe-shared/release): openvibe-shared/boost swaps a page in place only
// between pages of the same release, and does a normal load across a deploy.
let RELEASE = 'dev';
function setRelease(id) { if (id) RELEASE = String(id); }

// The markets and the people first (12-05: stocks, Congress, funds and paper portfolios joined them).
const NAV_LINKS = [
    { label: 'Markets', href: '/markets' },
    { label: 'Releases', href: '/releases' },
    { label: 'People', href: '/people' },
    { label: 'Congress', href: '/congress' },
    { label: 'Funds', href: '/funds' },
    { label: 'Portfolios', href: '/portfolios' },
    { label: 'Companies', href: '/instruments' },
    { label: 'Filings', href: '/filings' },
    { label: 'Watchlists', href: '/watchlists' },
    { label: 'Sources', href: '/sources' },
];

/**
 * o: title, description, decision (required), viewOpen (the one item the page shows), canonical, type, jsonLd [], feeds [{ type, href, title }],
 *    body (HTML), viewer, config, path, bodyClass, summary (one-line AI summary; with facts, updated
 *    and url it becomes the ai-summary meta and WebPage JSON-LD via openvibe-publishing/layout)
 */
// The Markdown twin of this page (openvibe-shared/agent-layer): the head names it, so a reader that
// already has the HTML finds the twin from it. The twin's address is this page's own address + '.md'.
const agentHeadTags = (o) => {
    const rawPath = String(o.path || '/');
    const canonical = o.canonical || (o.config && o.config.baseUrl ? `${o.config.baseUrl}${rawPath.split('?')[0]}` : null);
    if (!canonical) return '';
    // The twin is this page's own address plus its query (?form=8-K stays filtered in the twin),
    // exactly what the agent layer's own Link header names; this head link mirrors it.
    const search = rawPath.includes('?') ? rawPath.slice(rawPath.indexOf('?')) : '';
    return require('openvibe-shared/agent-layer').linkHeaderTags(String(canonical).split('?')[0] + search, '/llms.txt').head;
};
function renderPage(o) {
    if (!o.decision) throw new TypeError('renderPage needs the gate decision');
    const viewer = o.viewer || { kind: 'anonymous' };
    const signedIn = viewer.kind === 'user';
    const loginNext = encodeURIComponent(o.path || '/');
    const nav = {
        service: 'trade',
        apiBase: NETWORK_URL,
        links: NAV_LINKS,
        history: { type: 'page', title: o.title || SITE_NAME },
        silentLogin: `${o.config.baseUrl}/auth/login?silent=1&next={url}`,
        sessionUrl: '/auth/me',
        loginUrl: '/auth/login?next={path}',           // filled from the current page (boost moves between pages)
        logoutUrl: '/auth/logout?next={path}',   // Sign out in the shared navbar ends this site's session too
        notificationsRealtime: true,   // the bell hears new notifications over OpenVibe.Events (Shared 1.22.0)
    };
    // This site's own account links live in the shared navbar's account menu (the page's account
    // bar below is only for visitors without JavaScript).
    if (signedIn) nav.menu = { before: [...(viewer.editor ? [{ label: 'Editor', href: '/editor', icon: 'pencil' }] : []), { label: 'Your watchlists', href: '/watchlists', icon: 'list' }, { label: 'Your paper portfolios', href: '/portfolios', icon: 'chart-line' }] };
    const footer = { service: 'trade', variant: 'auto', path: o.path, mount: '#ov-footer', brandName: SITE_NAME, updates: '/updates' };   // full on the front page only (Shared 4.19)
    const account = signedIn
        ? `${viewer.editor ? '<a href="/editor">Editor</a> · ' : ''}<a href="/watchlists">Your watchlists</a> · <a href="/portfolios">Your paper portfolios</a> · <a href="/auth/logout?next=${loginNext}">Sign out</a>`
        : `<a href="/auth/login?next=${loginNext}">Sign in with OpenVibe</a>`;
    const page = layout.renderDocument({
        site: 'trade',
        siteName: SITE_NAME,
        lang: o.lang,
        // The site suffix is appended only when the whole title fits the 60-char budget the shared head
        // enforces: a long instrument or person name keeps its full name instead of a clipped "·…" suffix.
        title: o.title ? (o.title.length + SITE_NAME.length + 3 <= 60 ? `${o.title} · ${SITE_NAME}` : o.title) : 'Insider Trades, SEC Filings & Market Prices',
        description: o.description || `Insider trades, Congress trades, SEC filings and the numbers in them for US-listed companies — every figure with its period and source. ${DISCLAIMER}`,
        canonical: o.canonical,
        // The head names the page's own Markdown twin (openvibe-shared/agent-layer).
        // The rules that show the picked pane of a pick block are written for the page, because there is one per pane.
        head: [o.head, FOLD_HEAD, agentHeadTags(o), ...(o.inlineStyles || []).map((css) => `<style>${css}</style>`), signedIn ? '' : `<script src="${asset('js/passkey-signin.js')}" defer></script>`].filter(Boolean).join('\n'),
        decision: o.decision,
        type: o.type || 'website',
        image: o.image,
        jsonLd: o.jsonLd,
        feeds: o.feeds,
        // openvibe-publishing v1.3.0: the AI summary, its facts and its date reach shell.page's
        // seo.pageSummary (ai-summary meta + WebPage JSON-LD); without one, nothing is emitted.
        summary: o.summary,
        facts: o.facts,
        updated: o.updated,
        url: o.url,
        navbar: nav,
        footer,
        navLinks: NAV_LINKS,
        home: '/',
        css: asset('css/trade.css'),
        // openvibe-shared stylesheet names: showcase.css on every page, since inner pages use its buttons (2026-11-01).
        styles: [...new Set(['showcase.css', ...(o.styles || [])])],
        release: RELEASE,
        account,
        header: `<p class="disclaimer" role="note"><strong>${esc(DISCLAIMER)}</strong> Every number shows when it was observed and where it came from; stale sources are labelled as stale.</p>`,
        body: o.body,
        shipped: [
            // The shipped list is a part a reader rarely needs: a fold on a phone, the section it was where there is room.
            o.path === '/' ? foldBlock({
                id: 'shipped',
                head: `<h2 id="h-shipped">Recently shipped on ${SITE_NAME}</h2>`,
                html: frame.shipped({ service: 'trade', title: `Recently shipped on ${SITE_NAME}` }),
            }) : '',
            `<p class="disclaimer disclaimer-foot" role="note">${esc(DISCLAIMER)} OpenVibe.Trade holds no money or assets, takes no orders and gives no personal recommendations.</p>`,
        ].filter(Boolean).join('\n'),
        bodyClass: o.bodyClass,
    });
    // o.viewOpen ("trade:instrument:<id>"): the page shows that one public item, said on <main> where Shared's ov-views.js
    // (4.532.0) opens it once, also after a Boost move, and stops it when the page is left. The renderer has no option for
    // an attribute of its <main>, so it is written into the one tag it made.
    return o.viewOpen ? page.replace(/<main id="main"(?=[\s>])/, `<main id="main" data-ov-view-open="${esc(o.viewOpen)}"`) : page;
}

module.exports = { renderPage, asset, assetVersion, setRelease, SITE_NAME, NETWORK_URL, DISCLAIMER, SITE_SUMMARY };
