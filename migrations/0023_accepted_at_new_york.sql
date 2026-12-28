-- phase: migrate
-- SEC acceptance times (12-28), the one data move: every accepted_at written before 0022 holds the header's New York
-- wall clock read as UTC. Read that wall clock back out in UTC and take it as New York time (PostgreSQL's zone rules,
-- so summer time and the dates it changed on are right for each row), then mark the row. A row is moved only while
-- accepted_zone IS NULL and is marked in the same statement, so running this again (by hand, after a rollback let the
-- old release write more rows) moves only rows not moved yet: no value is moved twice. Rows without an accepted_at
-- are left as they are (nothing to correct, nothing to mark).
UPDATE trade_insider_rows
   SET accepted_at = round(extract(epoch FROM ((to_timestamp(accepted_at / 1000.0) AT TIME ZONE 'UTC') AT TIME ZONE 'America/New_York')) * 1000)::bigint,
       accepted_zone = 'America/New_York'
 WHERE accepted_at IS NOT NULL AND accepted_zone IS NULL;
