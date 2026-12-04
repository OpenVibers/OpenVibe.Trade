-- phase: expand
-- News (12-04; server/domain/news.js): what OpenVibe.Exchange's search (OpenVibe.AI /v1/search, category news, free
-- engines) found about the people and companies the filings make interesting, each with its source, date and the words
-- it was found by. Nothing here is written by a model. Expand only.
CREATE TABLE IF NOT EXISTS trade_news (
    id            text COLLATE "C" PRIMARY KEY,                  -- tnw_<ULID>
    subject_kind  text COLLATE "C" NOT NULL CHECK (subject_kind IN ('person', 'issuer')),
    subject_key   text COLLATE "C" NOT NULL,                     -- ppl_<CIK> or an issuer CIK
    url           text COLLATE "C" NOT NULL,
    title         text NOT NULL,
    source_host   text COLLATE "C",
    snippet       text,
    published     text COLLATE "C",                              -- YYYY-MM-DD when the source says
    query         text NOT NULL,
    found_at      bigint NOT NULL,
    UNIQUE (subject_kind, subject_key, url)
);
CREATE INDEX IF NOT EXISTS trade_news_subject ON trade_news (subject_kind, subject_key, published DESC);
CREATE INDEX IF NOT EXISTS trade_news_recent ON trade_news (found_at DESC);
CREATE TABLE IF NOT EXISTS trade_news_state (
    subject_kind  text COLLATE "C" NOT NULL,
    subject_key   text COLLATE "C" NOT NULL,
    searched_at   bigint NOT NULL,
    results       integer NOT NULL DEFAULT 0,
    PRIMARY KEY (subject_kind, subject_key)
);
