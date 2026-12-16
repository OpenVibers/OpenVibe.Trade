'use strict';
// A quote or research page is not news (12-16, Codex's UI note #1488: /news listed an OKLO options chain, a stock grade
// and "Stock Price, Quote, News & Analysis" pages; about 1,380 such titles were stored). A headline that mentions a
// stock price is still news.
const assert = require('assert');
const { quotePage, newsworthy } = require('../server/domain/news');
const pages = [
    'CDNA Stock Price and Chart — NASDAQ:CDNA — TradingView',
    'OKLO - Oklo Inc. Stock Options Chain - Historical Calls & Puts',
    'Oklo Inc. (OKLO) Stock Price, Quote, News & Analysis | Seeking Alpha',
    'Magnite, Inc. (MGNI) Stock Price, News, Quote & History - Yahoo Finance',
    'Vogenx - VOGX - Stock Price & News | The Motley Fool',
    'CORT Stock Price | Corcept Therapeutics Inc. Stock Quote (U.S.:...',
];
pages.forEach((t) => assert.strictEqual(quotePage(t), true, t));
const news = ['Oklo shares jump after Meta power deal', 'Corcept CEO sells 10,000 shares, filing shows', 'Tesla stock price falls after deliveries miss estimates', 'Why Oklo stock price soared this week'];
news.forEach((t) => assert.strictEqual(quotePage(t), false, t));
assert.strictEqual(newsworthy('Oklo (OKLO) stock insiders', 'Oklo Inc. (OKLO) Stock Price, Quote, News & Analysis', ''), false, 'named, but a quote page');
assert.strictEqual(newsworthy('Oklo (OKLO) stock insiders', 'Oklo Inc shares jump after Meta power deal', ''), true);
console.log('news-not-quote-pages: quote and research pages are not news');
