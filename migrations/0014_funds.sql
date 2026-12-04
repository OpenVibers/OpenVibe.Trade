-- phase: expand
-- Funds (12-04; server/domain/funds.js; the owner: "a portfolio for each rich person … people trading"): the quarterly
-- holdings well-known managers report to the SEC on Form 13F (Berkshire Hathaway, Bridgewater, ARK …), each report as
-- filed (rows of one security added together), what changed from the quarter before, and each security's CUSIP mapped
-- to a ticker (OpenFIGI) so a company page can say which funds hold it. Expand only.
CREATE TABLE IF NOT EXISTS trade_funds (
    cik           text COLLATE "C" PRIMARY KEY,                  -- 10 digits
    name          text NOT NULL,                                 -- as SEC records it
    label         text NOT NULL,                                 -- for reading: "Berkshire Hathaway"
    manager       text,                                          -- the person known for it: "Warren Buffett"
    slug          text COLLATE "C" NOT NULL,
    checked_at    bigint,
    updated_at    bigint NOT NULL
);
CREATE TABLE IF NOT EXISTS trade_fund_reports (
    accession     text COLLATE "C" PRIMARY KEY,
    cik           text COLLATE "C" NOT NULL REFERENCES trade_funds(cik),
    form          text COLLATE "C" NOT NULL,
    period        text COLLATE "C" NOT NULL,                     -- YYYY-MM-DD, the quarter's end
    filed         text COLLATE "C" NOT NULL,
    value_total   numeric,                                       -- dollars, as reported
    positions     integer NOT NULL DEFAULT 0,
    read_at       bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS trade_fund_reports_cik ON trade_fund_reports (cik, period DESC, filed DESC);
CREATE TABLE IF NOT EXISTS trade_fund_positions (
    accession     text COLLATE "C" NOT NULL REFERENCES trade_fund_reports(accession) ON DELETE CASCADE,
    cusip         text COLLATE "C" NOT NULL,
    title_class   text COLLATE "C" NOT NULL DEFAULT '',
    put_call      text COLLATE "C" NOT NULL DEFAULT '',          -- '', PUT or CALL
    issuer_name   text NOT NULL,
    shares        numeric,
    share_type    text COLLATE "C",                              -- SH (shares) or PRN (principal)
    value         numeric NOT NULL,                              -- dollars at the quarter's end, as reported
    PRIMARY KEY (accession, cusip, title_class, put_call)
);
CREATE INDEX IF NOT EXISTS trade_fund_positions_cusip ON trade_fund_positions (cusip);
CREATE TABLE IF NOT EXISTS trade_cusip_map (
    cusip         text COLLATE "C" PRIMARY KEY,
    ticker        text COLLATE "C",                              -- NULL: looked up, nothing found
    name          text,
    source        text COLLATE "C" NOT NULL,                     -- openfigi
    looked_up_at  bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS trade_cusip_map_ticker ON trade_cusip_map (ticker) WHERE ticker IS NOT NULL;
