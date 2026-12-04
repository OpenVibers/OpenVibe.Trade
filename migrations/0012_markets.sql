-- phase: expand
-- Markets (12-04, the owner: "stock tracking … full metrics … gold … crypto"; server/domain/markets.js): each priced
-- instrument's latest quote (where and when it came from) and its price history. Quotes arrive every few minutes, too
-- often for the immutable observation rows: they live here, and the history is thinned as it ages (every five minutes
-- for a day, hourly for a month, daily after). Trade still shows no price it did not read from a named source.
CREATE TABLE IF NOT EXISTS trade_quotes (
    instrument_id   text COLLATE "C" PRIMARY KEY REFERENCES trade_instruments(id),
    source          text COLLATE "C" NOT NULL,                   -- coingecko, coingecko:pax-gold …
    price           numeric NOT NULL,
    currency        text COLLATE "C" NOT NULL DEFAULT 'USD',
    change_24h_pct  numeric,
    change_7d_pct   numeric,
    market_cap      numeric,
    volume_24h      numeric,
    high_24h        numeric,
    low_24h         numeric,
    rank            integer,
    extra           jsonb NOT NULL DEFAULT '{}',                 -- ath, supply …, and what the price stands for
    as_of           bigint NOT NULL,                             -- when the source says the price was true
    retrieved_at    bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS trade_quotes_rank ON trade_quotes (rank) WHERE rank IS NOT NULL;

CREATE TABLE IF NOT EXISTS trade_price_points (
    instrument_id   text COLLATE "C" NOT NULL REFERENCES trade_instruments(id),
    at              bigint NOT NULL,                             -- the bucket's start (5 min, an hour or a day)
    price           numeric NOT NULL,
    source          text COLLATE "C" NOT NULL,
    PRIMARY KEY (instrument_id, at)
);
