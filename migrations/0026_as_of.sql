-- phase: expand
-- What was known at a moment (12-28; server/http/as-of.js, as_of= on /api/v1/insiders, /signals, /congress/trades and
-- /changes). An answer for a past moment shows each row as it read then, so a row rewritten in place keeps the value
-- it had: from now on every update of an insider row, a signal or a Congress trade writes the row as it was, with the
-- moment it stopped being true (until, the database's clock), here. Nothing reads this table but as_of answers.
--
-- What came before is not kept: a signal that sums a run of sales (stake_sold, cluster_selling, first_sale) was
-- rewritten as sales arrived, and migration 0023 corrected the acceptance time of insider rows once. versions.since
-- (trade_sync_state) is this moment; a row known before it, asked about at a moment before it, says changed_since:
-- true where it may have been rewritten. Expand only: a table, a function, triggers and one state row.
CREATE TABLE IF NOT EXISTS trade_row_versions (
    id      bigserial PRIMARY KEY,
    kind    text COLLATE "C" NOT NULL CHECK (kind IN ('insider', 'signal', 'congress')),
    ref     text COLLATE "C" NOT NULL,                         -- accession:person:seq, tsg_…, doc_id:row_no (as trade_changes)
    until   bigint NOT NULL DEFAULT ((extract(epoch FROM clock_timestamp()) * 1000)::bigint),
    old     jsonb NOT NULL                                     -- the whole row as it was before the update
);
CREATE INDEX IF NOT EXISTS trade_row_versions_ref ON trade_row_versions (kind, ref, until, id);

CREATE OR REPLACE FUNCTION trade_row_versions_keep() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE j jsonb := to_jsonb(OLD);
BEGIN
    INSERT INTO trade_row_versions (kind, ref, old) VALUES (TG_ARGV[0], CASE TG_ARGV[0]
        WHEN 'insider' THEN (j->>'accession') || ':' || (j->>'person_id') || ':' || (j->>'seq')
        WHEN 'signal' THEN j->>'id'
        ELSE (j->>'doc_id') || ':' || (j->>'row_no') END, j);
    RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trade_row_versions_insider ON trade_insider_rows;
CREATE TRIGGER trade_row_versions_insider AFTER UPDATE ON trade_insider_rows
    FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION trade_row_versions_keep('insider');
DROP TRIGGER IF EXISTS trade_row_versions_signal ON trade_insider_signals;
CREATE TRIGGER trade_row_versions_signal AFTER UPDATE ON trade_insider_signals
    FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION trade_row_versions_keep('signal');
DROP TRIGGER IF EXISTS trade_row_versions_congress ON trade_congress_trades;
CREATE TRIGGER trade_row_versions_congress AFTER UPDATE ON trade_congress_trades
    FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION trade_row_versions_keep('congress');

INSERT INTO trade_sync_state (name, cursor, last_ok_at)
VALUES ('versions.since', (extract(epoch FROM clock_timestamp()) * 1000)::bigint, (extract(epoch FROM clock_timestamp()) * 1000)::bigint)
ON CONFLICT (name) DO NOTHING;
