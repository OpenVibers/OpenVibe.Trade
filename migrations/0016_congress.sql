-- phase: expand
-- Congress (12-04; server/domain/congress.js; the owner: "track … people in general trading"): members of the House and
-- their stock trades from the periodic transaction reports they file with the Clerk under the STOCK Act (within 45 days
-- of a trade, the amount as a range). Each report as filed: its rows as read from the PDF, never guessed; a scanned paper
-- report is recorded as scanned and links to its PDF. Expand only.
CREATE TABLE IF NOT EXISTS trade_congress_members (
    id            bigserial PRIMARY KEY,
    chamber       text COLLATE "C" NOT NULL,                     -- house
    first_name    text NOT NULL,
    last_name     text NOT NULL,
    suffix        text NOT NULL DEFAULT '',
    state_dst     text COLLATE "C" NOT NULL DEFAULT '',          -- SC03; AK00 is at large
    name          text NOT NULL,                                 -- for reading: "Sheri Biggs"
    slug          text COLLATE "C" NOT NULL,
    updated_at    bigint NOT NULL,
    UNIQUE (chamber, last_name, first_name, state_dst)
);
CREATE TABLE IF NOT EXISTS trade_congress_filings (
    doc_id        text COLLATE "C" PRIMARY KEY,                  -- house:20036879
    chamber       text COLLATE "C" NOT NULL,
    member_id     bigint NOT NULL REFERENCES trade_congress_members(id),
    year          integer NOT NULL,
    filed         text COLLATE "C" NOT NULL,                     -- YYYY-MM-DD
    url           text NOT NULL,                                 -- the report's PDF at the Clerk
    status        text COLLATE "C" NOT NULL DEFAULT 'due',       -- due, read, scanned, failed
    tries         integer NOT NULL DEFAULT 0,
    row_count     integer NOT NULL DEFAULT 0,
    read_at       bigint
);
CREATE INDEX IF NOT EXISTS trade_congress_filings_due ON trade_congress_filings (status, filed DESC, doc_id DESC);
CREATE INDEX IF NOT EXISTS trade_congress_filings_member ON trade_congress_filings (member_id, filed DESC);
CREATE TABLE IF NOT EXISTS trade_congress_trades (
    doc_id        text COLLATE "C" NOT NULL REFERENCES trade_congress_filings(doc_id) ON DELETE CASCADE,
    row_no        integer NOT NULL,
    member_id     bigint NOT NULL REFERENCES trade_congress_members(id),
    held_by       text COLLATE "C" NOT NULL DEFAULT '',          -- who held it, the Clerk's code: '' the member, SP spouse, JT joint, DC dependent child
    asset         text NOT NULL,                                 -- as written, without its ticker and type
    symbol        text COLLATE "C",                              -- the ticker in brackets, when the report gives one
    asset_type    text COLLATE "C",                              -- the Clerk's code: ST stock, OP options, GS …
    kind          text COLLATE "C" NOT NULL,                     -- P purchase, S sale, SP partial sale, E exchange
    traded_on     text COLLATE "C",                              -- YYYY-MM-DD
    notified_on   text COLLATE "C",
    amount_low    bigint,                                        -- dollars, the range as reported
    amount_high   bigint,                                        -- null when "Over …"
    amount_text   text NOT NULL DEFAULT '',
    PRIMARY KEY (doc_id, row_no)
);
CREATE INDEX IF NOT EXISTS trade_congress_trades_date ON trade_congress_trades (traded_on DESC);
CREATE INDEX IF NOT EXISTS trade_congress_trades_symbol ON trade_congress_trades (symbol, traded_on DESC);
CREATE INDEX IF NOT EXISTS trade_congress_trades_member ON trade_congress_trades (member_id, traded_on DESC);
