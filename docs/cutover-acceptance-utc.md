# Cutover: SEC acceptance times stored in UTC (branch `claude/acceptance-utc`)

The `<ACCEPTANCE-DATETIME>` in an EDGAR submission header is New York time without a zone. Until this release,
`server/domain/form4.js` stored it in `trade_insider_rows.accepted_at` as if it were UTC, so every stored value is
5 hours early (EST, winter) or 4 hours early (EDT, summer). SEC's submissions record on data.sec.gov gives the same
filings in UTC and agrees with the New York reading (`test/acceptance-time.test.js`). This PR has one data change:

- `migrations/0022_accepted_zone.sql` (phase: expand): adds the nullable column `trade_insider_rows.accepted_zone`.
  The new release writes `'America/New_York'` in it whenever it writes an `accepted_at`.
- `migrations/0023_accepted_at_new_york.sql` (phase: migrate): for every row with an `accepted_at` and no
  `accepted_zone`, it reads the stored value's UTC wall clock back as New York time (PostgreSQL's zone rules) and sets
  `accepted_zone` in the same statement.

No other table, column or row is touched. `filed` stays as it is: it comes from the header's `FILED AS OF DATE`,
not from the acceptance time.

## How it knows a value was already moved

A row is moved only while `accepted_zone IS NULL`, and the same `UPDATE` marks it. The migrator applies `0023`
once and records it in `ov_migrations`. Running the statement again by hand moves only rows that are not marked
yet. These are the rows the previous release wrote during a rollback. No value is moved twice.

## Order of operations

1. **Back up** the values (below) and note the current release for the way back.
2. **Deploy** through the pipeline. At boot, the SDK migrator applies `0022` and `0023` as the owner
   (`DATABASE_DIRECT_URL`), each in its own transaction. Trade is a single process: the old release is stopped before
   the new one migrates, so the old reader writes no unmarked row after `0023` has run. A second boot applies
   nothing.
3. **Verify** (below).
4. **Way back**, only if verification fails (below).

## Backup

Before the deploy, as the owner on a direct connection:

```bash
psql "$DATABASE_DIRECT_URL" -c "\copy (SELECT accession, person_id, seq, accepted_at FROM trade_insider_rows WHERE accepted_at IS NOT NULL) TO '/var/backups/openvibe-trade-accepted-at-pre-0023.csv' CSV HEADER"
wc -l /var/backups/openvibe-trade-accepted-at-pre-0023.csv
```

## Verification

1. **Both migrations applied.** `SELECT id, phase FROM ov_migrations WHERE id IN ('0022', '0023') ORDER BY id;`
   returns `0022 | expand` and `0023 | migrate`.
2. **Nothing is left unmarked.**
   `SELECT count(*) FROM trade_insider_rows WHERE accepted_at IS NOT NULL AND accepted_zone IS NULL;` returns `0`.
3. **Each row moved by 4 or 5 hours, and only once.** Load the backup into a temporary table and compare:
   `SELECT (r.accepted_at - b.accepted_at) / 3600000 AS hours, count(*) FROM trade_insider_rows r JOIN backup b
   USING (accession, person_id, seq) GROUP BY 1;` lists only 4 and 5.
4. **One filing against SEC.** For `0001628280-26-077419`, if it is stored,
   `SELECT DISTINCT accepted_at FROM trade_insider_rows WHERE accession = '0001628280-26-077419';` returns
   `1796416332000` (2026-12-04T20:32:12Z, as data.sec.gov's submissions record for CIK 76282 states). Before the
   change it was `1796398332000`.
5. **Readiness.** `/api/ready` reports ready, and `/insiders` and `/api/v1/insiders` answer.

## Way back

The previous release never reads `accepted_zone`, and it handles a corrected `accepted_at` as it handled the old one
(it uses it only to sort rows that share a day). So a release rollback alone is safe, and the corrected values stay.
While the previous release runs, it writes new rows the old way, unmarked. After rolling forward again, run
`0023`'s statement once by hand as the owner. It corrects exactly those rows:

```bash
psql "$DATABASE_DIRECT_URL" -f migrations/0023_accepted_at_new_york.sql
```

Restore the old values only if the correction itself turns out wrong. Load the backup into `backup`, then:

```sql
UPDATE trade_insider_rows r SET accepted_at = b.accepted_at, accepted_zone = NULL
  FROM backup b WHERE (r.accession, r.person_id, r.seq) = (b.accession, b.person_id, b.seq);
```

Leave `0023` recorded in `ov_migrations`. If the fix is wanted again later, run its statement by hand.
