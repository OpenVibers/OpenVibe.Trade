-- phase: expand
-- Stock prices (12-04; server/domain/stocks.js, server/clients/stocks.js): the trading days read from the stock price
-- provider (one end-of-day summary per day for every US stock), so each day is asked once: read, closed (the market
-- was shut: a weekend is never asked) or failed (asked again an hour later). Prices themselves go to trade_quotes and
-- trade_price_points like every other source's. Expand only.
CREATE TABLE IF NOT EXISTS trade_stock_days (
    day           text COLLATE "C" PRIMARY KEY,                  -- YYYY-MM-DD, the trading day in New York
    status        text COLLATE "C" NOT NULL,                     -- read, closed, failed
    source        text COLLATE "C" NOT NULL,                     -- massive
    symbols       integer NOT NULL DEFAULT 0,                    -- stocks in the provider's answer
    priced        integer NOT NULL DEFAULT 0,                    -- of them, the ones Trade knows (its equity instruments)
    tries         integer NOT NULL DEFAULT 0,
    error         text,
    read_at       bigint NOT NULL
);
