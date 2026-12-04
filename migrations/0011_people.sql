-- phase: expand
-- People (12-04, the owner: "keeps track of people's big CEO stocks … how many stocks they have … see when people sell
-- … automatically create a portfolio for each"; server/domain/people.js): every insider SEC's ownership filings (Forms
-- 3, 4 and 5) name, what they reported, what they hold after each, and the signals read from them. Names, CIKs and
-- roles only: the filings' addresses are never kept. Everything here comes from SEC and says which filing.
CREATE TABLE IF NOT EXISTS trade_people (
    id            text COLLATE "C" PRIMARY KEY,                  -- ppl_<CIK 10 digits>: one per SEC reporting owner
    cik           text COLLATE "C" NOT NULL UNIQUE,
    raw_name      text COLLATE "C" NOT NULL,                     -- as SEC writes it (LAST FIRST MIDDLE)
    name          text COLLATE "C" NOT NULL,                     -- for reading
    slug          text COLLATE "C" NOT NULL,
    kind          text COLLATE "C" NOT NULL CHECK (kind IN ('person', 'entity')),
    first_seen    bigint NOT NULL,
    last_filed    text COLLATE "C",                              -- YYYY-MM-DD of their newest filing
    updated_at    bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS trade_people_name ON trade_people (lower(name));
CREATE INDEX IF NOT EXISTS trade_people_recent ON trade_people (last_filed DESC);

-- What a person is to a company, as their newest filing about it says.
CREATE TABLE IF NOT EXISTS trade_person_roles (
    person_id     text COLLATE "C" NOT NULL REFERENCES trade_people(id) ON DELETE CASCADE,
    issuer_cik    text COLLATE "C" NOT NULL,
    instrument_id text COLLATE "C" REFERENCES trade_instruments(id),
    issuer_name   text COLLATE "C" NOT NULL,
    issuer_symbol text COLLATE "C",
    director      boolean NOT NULL DEFAULT false,
    officer       boolean NOT NULL DEFAULT false,
    title         text COLLATE "C",
    ten_percent   boolean NOT NULL DEFAULT false,
    other         text COLLATE "C",
    last_filed    text COLLATE "C",
    PRIMARY KEY (person_id, issuer_cik)
);
CREATE INDEX IF NOT EXISTS trade_person_roles_issuer ON trade_person_roles (issuer_cik);

-- Each reported row of each filing, as filed (one filing may name several owners: each gets the rows).
CREATE TABLE IF NOT EXISTS trade_insider_rows (
    accession     text COLLATE "C" NOT NULL,
    person_id     text COLLATE "C" NOT NULL REFERENCES trade_people(id) ON DELETE CASCADE,
    seq           integer NOT NULL,
    form          text COLLATE "C" NOT NULL,
    filed         text COLLATE "C",                              -- YYYY-MM-DD
    accepted_at   bigint,
    issuer_cik    text COLLATE "C" NOT NULL,
    instrument_id text COLLATE "C" REFERENCES trade_instruments(id),
    issuer_symbol text COLLATE "C",
    derivative    boolean NOT NULL,
    holding       boolean NOT NULL,                              -- a holding reported without a transaction
    security      text COLLATE "C",
    tx_date       text COLLATE "C",
    code          text COLLATE "C",                              -- SEC transaction code: P, S, A, M, F, G …
    shares        numeric,
    price         numeric,
    acquired      text COLLATE "C" CHECK (acquired IN ('A', 'D')),
    shares_after  numeric,
    direct        text COLLATE "C" NOT NULL CHECK (direct IN ('D', 'I')),
    nature        text COLLATE "C",
    plan_10b5_1   boolean NOT NULL DEFAULT false,
    detail        jsonb NOT NULL DEFAULT '{}',                   -- underlying, exercise price, expiry
    recorded_at   bigint NOT NULL,
    PRIMARY KEY (accession, person_id, seq)
);
CREATE INDEX IF NOT EXISTS trade_insider_rows_person ON trade_insider_rows (person_id, tx_date DESC);
CREATE INDEX IF NOT EXISTS trade_insider_rows_issuer ON trade_insider_rows (issuer_cik, tx_date DESC);
CREATE INDEX IF NOT EXISTS trade_insider_rows_recent ON trade_insider_rows (filed DESC, accepted_at DESC);
CREATE INDEX IF NOT EXISTS trade_insider_rows_market ON trade_insider_rows (tx_date DESC) WHERE code IN ('P', 'S') AND NOT derivative;

-- What each person holds of each security, from their newest row about it (direct and each indirect nature apart).
CREATE TABLE IF NOT EXISTS trade_person_holdings (
    person_id     text COLLATE "C" NOT NULL REFERENCES trade_people(id) ON DELETE CASCADE,
    issuer_cik    text COLLATE "C" NOT NULL,
    security_key  text COLLATE "C" NOT NULL,                     -- security title + direct/indirect + nature, normalised
    instrument_id text COLLATE "C" REFERENCES trade_instruments(id),
    issuer_symbol text COLLATE "C",
    security      text COLLATE "C",
    derivative    boolean NOT NULL,
    direct        text COLLATE "C" NOT NULL,
    nature        text COLLATE "C",
    shares        numeric NOT NULL,
    as_of         text COLLATE "C" NOT NULL,                     -- the transaction (or report) date
    accession     text COLLATE "C" NOT NULL,
    last_price    numeric,                                       -- the last price SEC was told for this security (a hint, not a quote)
    last_price_on text COLLATE "C",
    PRIMARY KEY (person_id, issuer_cik, security_key)
);

-- Signals read from the rows: a big sale of a stake, a first sale in years, several insiders selling at once, a buy
-- with their own money. One per (kind, key): the key makes them idempotent.
CREATE TABLE IF NOT EXISTS trade_insider_signals (
    id            text COLLATE "C" PRIMARY KEY,                  -- tsg_<ULID>
    kind          text COLLATE "C" NOT NULL CHECK (kind IN ('stake_sold', 'first_sale', 'cluster_selling', 'own_money_buy', 'big_sale')),
    key           text COLLATE "C" NOT NULL UNIQUE,
    person_id     text COLLATE "C" REFERENCES trade_people(id) ON DELETE CASCADE,
    issuer_cik    text COLLATE "C" NOT NULL,
    instrument_id text COLLATE "C" REFERENCES trade_instruments(id),
    issuer_symbol text COLLATE "C",
    value_usd     numeric,
    data          jsonb NOT NULL DEFAULT '{}',
    on_date       text COLLATE "C" NOT NULL,
    created_at    bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS trade_insider_signals_recent ON trade_insider_signals (on_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS trade_insider_signals_person ON trade_insider_signals (person_id, on_date DESC);

-- Which filings were read (or failed), and how far back the daily indexes have been walked.
CREATE TABLE IF NOT EXISTS trade_insider_filings (
    accession     text COLLATE "C" PRIMARY KEY,
    path_cik      text COLLATE "C" NOT NULL,
    form          text COLLATE "C",
    status        text COLLATE "C" NOT NULL CHECK (status IN ('queued', 'read', 'skipped', 'failed')),
    live          boolean NOT NULL DEFAULT false,                -- from the live feed: read before the backfill
    tries         integer NOT NULL DEFAULT 0,
    error         text,
    seen_at       bigint NOT NULL,
    read_at       bigint
);
CREATE INDEX IF NOT EXISTS trade_insider_filings_queue ON trade_insider_filings (live DESC, seen_at) WHERE status = 'queued';
CREATE TABLE IF NOT EXISTS trade_insider_state (
    id            text COLLATE "C" PRIMARY KEY,                  -- 'backfill'
    value         jsonb NOT NULL,
    updated_at    bigint NOT NULL
);
