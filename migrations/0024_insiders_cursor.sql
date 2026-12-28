-- phase: expand
-- no-transaction
-- The insiders list pages by a cursor over its whole sort key (server/domain/people.js feedPage): the day a row sorts
-- by (a trade dated after its own filing sorts by the filing day), the SEC acceptance time, accession, person, seq.
-- The old index on tx_date alone cannot serve that order, so each page would read and sort every market row; this one
-- holds exactly those expressions, newest first, for the rows the list shows. Expand only.
CREATE INDEX CONCURRENTLY IF NOT EXISTS trade_insider_rows_feed ON trade_insider_rows
    ((COALESCE(LEAST(tx_date, filed), '')) DESC, (COALESCE(accepted_at, 0)) DESC, accession DESC, person_id DESC, seq DESC)
    WHERE NOT derivative AND NOT holding;
