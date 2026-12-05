-- phase: expand
-- Paper portfolios (12-05; server/domain/portfolios.js; the owner: "a portfolio for each … people in general trading"):
-- a person's practice portfolios in paper dollars. Nothing is bought, sold or held: a portfolio is its paper cash and a
-- list of moves, each a quantity of an instrument added or taken out at the quote Trade showed then (its price, time
-- and source). Private to its owner unless the owner shows it on the leaderboard under their name. Expand only.
CREATE TABLE IF NOT EXISTS trade_portfolios (
    id            text COLLATE "C" PRIMARY KEY,                  -- tpf_…
    owner_subject text COLLATE "C" NOT NULL,                     -- usr_…
    name          text NOT NULL,
    cash_start    numeric NOT NULL,                              -- paper dollars it began with
    public        boolean NOT NULL DEFAULT false,                -- on the leaderboard
    public_name   text,                                          -- the name it shows there, set by the owner when they show it
    created_at    bigint NOT NULL,
    updated_at    bigint NOT NULL,
    UNIQUE (owner_subject, name)
);
CREATE INDEX IF NOT EXISTS trade_portfolios_public ON trade_portfolios (created_at) WHERE public;
CREATE TABLE IF NOT EXISTS trade_portfolio_moves (
    id            text COLLATE "C" PRIMARY KEY,                  -- tpm_…
    seq           bigint GENERATED ALWAYS AS IDENTITY,           -- the order the moves were made in
    portfolio_id  text COLLATE "C" NOT NULL REFERENCES trade_portfolios(id) ON DELETE CASCADE,
    instrument_id text COLLATE "C" NOT NULL REFERENCES trade_instruments(id),
    quantity      numeric NOT NULL,                              -- added (positive) or taken out (negative)
    price         numeric NOT NULL,                              -- the quote it moved at, in USD
    price_as_of   bigint NOT NULL,                               -- when that quote was true
    source        text COLLATE "C" NOT NULL,                     -- the quote's source (coingecko, massive …)
    created_at    bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS trade_portfolio_moves_portfolio ON trade_portfolio_moves (portfolio_id, seq);
