-- phase: expand
-- SEC acceptance times (12-28): the submission header's <ACCEPTANCE-DATETIME> is New York time without a zone, and
-- until this release it was stored in trade_insider_rows.accepted_at as if it were UTC (4 or 5 hours early). From now
-- on a row records the zone its accepted_at was read in: 'America/New_York' (server/domain/sec-time.js). NULL with an
-- accepted_at is a row written the old way; migration 0023 corrects exactly those. Expand only: a nullable column the
-- previous release never names.
ALTER TABLE trade_insider_rows ADD COLUMN IF NOT EXISTS accepted_zone text COLLATE "C";
