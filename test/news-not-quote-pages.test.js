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
// 12-16, UI notes #1519 and #1534: the evergreen pages that still came in, and headlines about the same words.
const evergreen = [
    'OKLO Stock Growth Grade & Rates', 'OKLO Latest Stock Analysis', 'BSM Latest News & Price', 'Watsco Business Units',
    'Business Units | Watsco, Inc.', 'Flagstar Bank Login', 'Online Banking Login | Flagstar Bank', 'Personal Loans: Rates & Terms | Flagstar',
    'Flagstar Bank Login Page', 'Black Stone Minerals Price Overview',
];
evergreen.forEach((t) => assert.strictEqual(quotePage(t), true, t));
const stillNews = ['Flagstar fixes login outage after customers locked out of accounts', 'Watsco to split into two business units, CEO says',
    'Oklo gets an analyst upgrade as growth outlook improves', 'Mortgage rates rise for a third week', 'Hackers stole bank login details from 4,000 customers'];
stillNews.forEach((t) => assert.strictEqual(quotePage(t), false, t));
console.log('news-not-quote-pages: quote and research pages are not news');
