-- phase: expand
-- Dossiers (12-05; server/domain/dossiers.js): a short profile of an insider or a member of Congress written by
-- OpenVibe.AI (trade.summarize_person) only from what Trade holds about them (their filings or Congress reports, the
-- signals read from them, the news Exchange found), every fact tied to its sources. AI-written and labelled so; a
-- person's page shows the newest. Expand only.
CREATE TABLE IF NOT EXISTS trade_dossiers (
    id            text COLLATE "C" PRIMARY KEY,                  -- tds_<ULID>
    subject_kind  text COLLATE "C" NOT NULL CHECK (subject_kind IN ('person', 'congress')),
    subject_key   text COLLATE "C" NOT NULL,                     -- ppl_<CIK>, or a trade_congress_members id
    summary       text NOT NULL,
    facts         jsonb NOT NULL DEFAULT '[]',                   -- [{ text, date, sources: [n…] }]
    sources       jsonb NOT NULL DEFAULT '[]',                   -- [{ title, url }] the facts' numbers point into
    gaps          jsonb NOT NULL DEFAULT '[]',
    inputs_hash   text COLLATE "C" NOT NULL,
    run_id        text COLLATE "C" UNIQUE,
    model         text,
    created_at    bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS trade_dossiers_subject ON trade_dossiers (subject_kind, subject_key, created_at DESC);
