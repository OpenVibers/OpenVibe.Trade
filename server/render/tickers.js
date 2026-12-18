'use strict';
/**
 * Ticker links that answer (12-17). The crawl baseline of 12-16 (seven days of production nginx logs) found
 * /i/<SYMBOL> answering 404 for tickers Trade has no page for: fund holdings, Congress trades and insider rows carry
 * them, and the pages linked them anyway.
 *
 * A handler asks instruments.existing(symbolsOf(rows)) and passes the Set as `known` to the page. The page links
 * /i/<SYMBOL> only for a symbol in it and writes any other ticker as plain text. A page given no `known` links no
 * ticker at all: a caller that forgets it loses links, it does not send readers to a 404.
 */
const { normSymbol } = require('../domain/instruments');

/** Whether /i/<symbol> answers, as far as the page was told (`known` is the Set from instruments.existing()). */
const hasPage = (known, symbol) => Boolean(known) && known.has(normSymbol(symbol));

/** The tickers the rows in these lists name (`symbol`, or a fund holding's `ticker`), for instruments.existing(). */
const symbolsOf = (...lists) => lists.flat().map((x) => (x ? (x.symbol ?? x.ticker) : null)).filter(Boolean);

module.exports = { hasPage, symbolsOf };
