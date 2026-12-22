'use strict';
/**
 * Stock prices as TradingView shows them (2026-12-07): its free widgets, in its own frame. The numbers are theirs and stay there, delayed as the
 * exchanges ask; we never read, keep or give them out. Its terms allow this while its name is clearly visible, so the credit line is part of
 * every one of these and is never left out (openvibe-sdk/data-rights, `tradingview-widget`).
 */
const { html, raw } = require('openvibe-publishing/ssr');
const rights = require('openvibe-sdk/data-rights');

const src = (kind, options, theme = 'dark') => `https://www.tradingview-widget.com/embed-widget/${kind}/?locale=en#${encodeURIComponent(JSON.stringify({ colorTheme: theme, isTransparent: true, width: '100%', height: '100%', ...options }))}`;
// Their frame cannot read our theme, so it gets both addresses: the dark one in src (the page's own default, and what a reader without
// JavaScript sees) and the light one beside it. THEMED picks the one that matches the html's data-theme-mode (Shared's theme loader sets it
// before the body, so a lazy frame loads the right one first) and follows a later change of theme (its window 'ov:theme' event).
// Bright showed a navy chart in a white page (#1085). The two addresses differ only after the '#', and a new src that differs only there
// is a fragment navigation: a loaded frame does not load again, and their widget, which reads its settings once, kept its first theme.
// So a frame whose theme changes is put back as a fresh copy with the other address, which loads it anew; one already right is left.
const THEMED = "(function(){var w=window,d=document;function p(){var m=d.documentElement.getAttribute('data-theme-mode')==='light'?'light':'dark';"
    + "d.querySelectorAll('iframe[data-tv-light]').forEach(function(f){var u=f.getAttribute('data-tv-'+m);if(!u||f.getAttribute('src')===u||!f.parentNode)return;"
    + "var n=f.cloneNode(false);n.setAttribute('src',u);f.parentNode.replaceChild(n,f)})}"
    + "p();if(!w.__ovTvTheme){w.__ovTvTheme=1;w.addEventListener('ov:theme',p)}})();";
const frame = ({ kind, options, title, tall, href, words }) => (rights.may('tradingview-widget', 'show') ? html`<figure class="tv"><iframe class="tv-frame${tall ? ' tv-tall' : ''}" src="${src(kind, options)}" data-tv-dark="${src(kind, options)}" data-tv-light="${src(kind, options, 'light')}" title="${title}" loading="lazy" referrerpolicy="origin" sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"></iframe>
<figcaption><a href="${href}" rel="noopener nofollow">${words}</a> by TradingView, delayed</figcaption></figure><script>${raw(THEMED)}</script>` : '');

/** The most traded, up and down the most on the US exchanges today. */
const hotlists = () => frame({ kind: 'hotlists', options: { exchange: 'US', dateRange: '1D', showChart: false, showSymbolLogo: true }, title: 'US stocks: most traded, gainers and losers, by TradingView', tall: true, href: 'https://www.tradingview.com/markets/stocks-usa/', words: 'Stocks' });

const METAL = { XAU: 'TVC:GOLD', GOLD: 'TVC:GOLD', XAG: 'TVC:SILVER', SILVER: 'TVC:SILVER' };
/** What TradingView calls it: BRK-B is BRK.B, BTC-USD is CRYPTO:BTCUSD, gold is TVC:GOLD; '' for what it may not know. */
function theirName(symbol, kind) {
    const s = String(symbol || '').toUpperCase();
    if (kind === 'equity') return /^[A-Z]{1,5}(-[A-Z])?$/.test(s) ? s.replace('-', '.') : '';
    if (kind === 'crypto') return /^[A-Z0-9]{2,10}-USD$/.test(s) ? `CRYPTO:${s.replace('-USD', 'USD')}` : '';
    if (kind === 'commodity') return METAL[s.replace(/-?USD$/, '')] || '';
    return '';
}
/** One price over a month. */
function priceOf(symbol, kind = 'equity') {
    const s = String(symbol || '').toUpperCase();
    const theirs = theirName(s, kind);
    if (!theirs) return '';
    return frame({ kind: 'mini-symbol-overview', options: { symbol: theirs, dateRange: '1M', autosize: true }, title: `${s} price over a month, by TradingView`, href: `https://www.tradingview.com/symbols/${encodeURIComponent(theirs.replace(':', '-'))}/`, words: `${s} price` });
}

// color-scheme: light on the frame in every theme: their page declares none, and a browser paints a frame whose scheme differs from its page's in
// solid white, with their pale text on it (seen 2026-12-07). With the same scheme it stays see-through and the theme's card shows through it.
const STYLES = `
.tv{margin:.6rem 0}.tv-frame{display:block;width:100%;height:15rem;border:0;border-radius:.8rem;background:var(--bg-card,#131c2e);color-scheme:light}.tv-tall{height:29rem}
.tv figcaption{font-size:.85rem;color:var(--muted,#6b7280);margin-top:.35rem}
`;

module.exports = { hotlists, priceOf, theirName, STYLES, THEMED };
