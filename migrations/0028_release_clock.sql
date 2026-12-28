-- phase: expand
-- Public agency schedule and release snapshots; only after SDK data-rights permit storage. Revisions/removals follow Sources.
CREATE TABLE IF NOT EXISTS trade_release_clock_items (
    item_id text COLLATE "C" PRIMARY KEY,
    revision bigint NOT NULL CHECK (revision > 0),
    source text COLLATE "C" NOT NULL CHECK (source IN ('bls-economic-releases','dol-weekly-claims')),
    series text COLLATE "C" NOT NULL CHECK (series IN ('jobs','cpi','claims','jolts')),
    kind text COLLATE "C" NOT NULL CHECK (kind IN ('schedule','release')),
    captured_at bigint NOT NULL,
    payload jsonb NOT NULL,
    removed boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS trade_release_clock_recent ON trade_release_clock_items (captured_at DESC, item_id);
