-- phase: expand
-- One list of everything new (12-28; server/domain/changes.js, GET /api/v1/changes): filings, insider rows, signals and
-- Congress trades in the order Trade stored them, with a cursor that never skips and never doubles. Expand only.
--
-- How a row cannot be skipped. A row of trade_changes is written by a trigger in the same transaction as the row it
-- tells of, and carries that transaction's id (tx). The list is ordered by (tx, id) and read only below the oldest
-- transaction still running (pg_snapshot_xmin): every transaction below it has committed or rolled back, so nothing
-- can appear later behind a cursor that was already handed out. Neither the clock (two rows in one millisecond) nor
-- commit order (a transaction that began first and commits last) decides the order, so neither can skip a row.
CREATE TABLE IF NOT EXISTS trade_changes (
    id            bigserial PRIMARY KEY,
    tx            bigint NOT NULL DEFAULT (pg_current_xact_id()::text::bigint),   -- the writing transaction (top level)
    kind          text COLLATE "C" NOT NULL CHECK (kind IN ('filing', 'insider', 'signal', 'congress')),
    ref           text COLLATE "C" NOT NULL,                     -- doc_…, accession:person:seq, tsg_…, doc_id:row_no
    rev           bigint NOT NULL DEFAULT 0,                     -- a filing's Sources revision: a new one is a new row
    first_seen_at bigint NOT NULL,
    published_at  bigint,
    symbol        text COLLATE "C",
    cik           text COLLATE "C",
    form          text COLLATE "C",
    items         text[],                                        -- 8-K item numbers; NULL while not known
    title         text,
    url           text,                                          -- absolute, or a path on this site
    source        text COLLATE "C" NOT NULL,
    corrects      text COLLATE "C",                              -- the cursor of the row this one replaces
    retracted_at  bigint,                                        -- Sources removed the item: no longer listed
    stored_at     bigint NOT NULL DEFAULT ((extract(epoch FROM clock_timestamp()) * 1000)::bigint),
    UNIQUE (kind, ref, rev)
);
CREATE INDEX IF NOT EXISTS trade_changes_order ON trade_changes (tx, id);
CREATE INDEX IF NOT EXISTS trade_changes_symbol ON trade_changes (symbol, tx, id) WHERE symbol IS NOT NULL;
CREATE INDEX IF NOT EXISTS trade_changes_stored ON trade_changes (stored_at);

-- NONE, N/A and empty text are not values.
CREATE OR REPLACE FUNCTION trade_changes_clean(v text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE WHEN v IS NULL OR btrim(v) = '' OR upper(btrim(v)) IN ('NONE', 'N/A', 'NA', 'NULL', '-') THEN NULL ELSE btrim(v) END
$$;

-- A filing: when it lands, when Sources revises it (a new row that corrects the last), and when Sources removes it.
CREATE OR REPLACE FUNCTION trade_changes_filing() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE prev text;
BEGIN
    IF NEW.kind <> 'filing' THEN RETURN NULL; END IF;
    IF TG_OP = 'UPDATE' THEN
        IF NEW.removed_at IS NOT NULL THEN
            UPDATE trade_changes SET retracted_at = NEW.removed_at WHERE kind = 'filing' AND ref = NEW.id AND retracted_at IS NULL;
            RETURN NULL;
        END IF;
        IF NEW.source_revision <= OLD.source_revision THEN RETURN NULL; END IF;
        SELECT c.tx || '.' || c.id INTO prev FROM trade_changes c WHERE c.kind = 'filing' AND c.ref = NEW.id ORDER BY c.rev DESC LIMIT 1;
    END IF;
    INSERT INTO trade_changes (kind, ref, rev, first_seen_at, published_at, symbol, cik, form, title, url, source, corrects)
    SELECT 'filing', NEW.id, NEW.source_revision, CASE WHEN TG_OP = 'UPDATE' THEN NEW.updated_at ELSE NEW.first_seen_at END, NEW.published_at,
           upper(trade_changes_clean(i.symbol)), trade_changes_clean(NEW.cik), trade_changes_clean(NEW.form_type),
           COALESCE(trade_changes_clean(NEW.title), trade_changes_clean(NEW.filer_name)), NEW.url, NEW.source_key,
           prev
    FROM (SELECT 1) one LEFT JOIN trade_instruments i ON i.id = NEW.instrument_id
    ON CONFLICT (kind, ref, rev) DO NOTHING;
    RETURN NULL;
END $$;

-- One reported row of an ownership filing (Forms 3, 4, 5): seen when the filing was first seen in SEC's indexes.
CREATE OR REPLACE FUNCTION trade_changes_insider() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO trade_changes (kind, ref, first_seen_at, published_at, symbol, cik, form, title, url, source)
    SELECT 'insider', NEW.accession || ':' || NEW.person_id || ':' || NEW.seq, COALESCE(f.seen_at, NEW.recorded_at), NEW.accepted_at,
           upper(trade_changes_clean(NEW.issuer_symbol)), NEW.issuer_cik, NEW.form,
           concat_ws(': ', p.name, concat_ws(', ', 'Form ' || NEW.form, 'code ' || NEW.code, trade_changes_clean(NEW.security))),
           'https://www.sec.gov/Archives/edgar/data/' || ltrim(NEW.issuer_cik, '0') || '/' || replace(NEW.accession, '-', '') || '/', 'sec-ownership'
    FROM (SELECT 1) one LEFT JOIN trade_people p ON p.id = NEW.person_id LEFT JOIN trade_insider_filings f ON f.accession = NEW.accession
    ON CONFLICT (kind, ref, rev) DO NOTHING;
    RETURN NULL;
END $$;

-- A signal Trade read from the rows (its own finding: published when made).
CREATE OR REPLACE FUNCTION trade_changes_signal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO trade_changes (kind, ref, first_seen_at, published_at, symbol, cik, title, url, source)
    SELECT 'signal', NEW.id, NEW.created_at, NEW.created_at, upper(trade_changes_clean(NEW.issuer_symbol)), NEW.issuer_cik,
           concat_ws(': ', CASE NEW.kind WHEN 'stake_sold' THEN 'Sold most of a stake' WHEN 'first_sale' THEN 'First sale in years'
               WHEN 'cluster_selling' THEN 'Several insiders selling' WHEN 'own_money_buy' THEN 'Bought with their own money'
               WHEN 'big_sale' THEN 'A big sale' ELSE NEW.kind END, p.name),
           CASE WHEN p.id IS NULL THEN '/signals' ELSE '/p/' || ltrim(p.cik, '0') || '-' || p.slug END, 'openvibe-signals'
    FROM (SELECT 1) one LEFT JOIN trade_people p ON p.id = NEW.person_id
    ON CONFLICT (kind, ref, rev) DO NOTHING;
    RETURN NULL;
END $$;

-- A Congress report's trades, once the report is read (its rows are written in the same transaction just before).
CREATE OR REPLACE FUNCTION trade_changes_congress() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO trade_changes (kind, ref, first_seen_at, symbol, title, url, source)
    SELECT 'congress', t.doc_id || ':' || t.row_no, COALESCE(NEW.read_at, (extract(epoch FROM clock_timestamp()) * 1000)::bigint),
           upper(trade_changes_clean(t.symbol)),
           m.name || ': ' || CASE t.kind WHEN 'P' THEN 'bought' WHEN 'S' THEN 'sold' WHEN 'SP' THEN 'sold part of' WHEN 'E' THEN 'exchanged' ELSE t.kind END
               || ' ' || t.asset || ' (filed ' || NEW.filed || ')',
           NEW.url, CASE NEW.chamber WHEN 'senate' THEN 'senate-efd' ELSE 'house-clerk' END
    FROM trade_congress_trades t JOIN trade_congress_members m ON m.id = t.member_id
    WHERE t.doc_id = NEW.doc_id ORDER BY t.row_no
    ON CONFLICT (kind, ref, rev) DO NOTHING;
    RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trade_changes_filing ON trade_source_documents;
CREATE TRIGGER trade_changes_filing AFTER INSERT OR UPDATE OF source_revision, removed_at ON trade_source_documents
    FOR EACH ROW EXECUTE FUNCTION trade_changes_filing();
DROP TRIGGER IF EXISTS trade_changes_insider ON trade_insider_rows;
CREATE TRIGGER trade_changes_insider AFTER INSERT ON trade_insider_rows FOR EACH ROW EXECUTE FUNCTION trade_changes_insider();
DROP TRIGGER IF EXISTS trade_changes_signal ON trade_insider_signals;
CREATE TRIGGER trade_changes_signal AFTER INSERT ON trade_insider_signals FOR EACH ROW EXECUTE FUNCTION trade_changes_signal();
DROP TRIGGER IF EXISTS trade_changes_congress ON trade_congress_filings;
CREATE TRIGGER trade_changes_congress AFTER UPDATE OF status ON trade_congress_filings
    FOR EACH ROW WHEN (NEW.status = 'read' AND OLD.status IS DISTINCT FROM 'read') EXECUTE FUNCTION trade_changes_congress();

-- The one-time fill: what was first seen since `since` (epoch ms), oldest first. Called below for the last 14 days,
-- after the triggers exist: CREATE TRIGGER locks each table until this commits, so a row written meanwhile waits and
-- then fires its trigger, and a row written before is already visible here. Nothing falls between the two.
CREATE OR REPLACE FUNCTION trade_changes_fill(since bigint) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE n bigint;
BEGIN
    INSERT INTO trade_changes (kind, ref, rev, first_seen_at, published_at, symbol, cik, form, title, url, source)
    SELECT kind, ref, rev, first_seen_at, published_at, symbol, cik, form, title, url, source FROM (
        SELECT 'filing' AS kind, d.id AS ref, d.source_revision AS rev, d.first_seen_at, d.published_at, upper(trade_changes_clean(i.symbol)) AS symbol,
               trade_changes_clean(d.cik) AS cik, trade_changes_clean(d.form_type) AS form,
               COALESCE(trade_changes_clean(d.title), trade_changes_clean(d.filer_name)) AS title, d.url, d.source_key AS source
        FROM trade_source_documents d LEFT JOIN trade_instruments i ON i.id = d.instrument_id
        WHERE d.kind = 'filing' AND d.removed_at IS NULL AND d.first_seen_at >= since
        UNION ALL
        SELECT 'insider', r.accession || ':' || r.person_id || ':' || r.seq, 0, COALESCE(f.seen_at, r.recorded_at), r.accepted_at,
               upper(trade_changes_clean(r.issuer_symbol)), r.issuer_cik, r.form,
               concat_ws(': ', p.name, concat_ws(', ', 'Form ' || r.form, 'code ' || r.code, trade_changes_clean(r.security))),
               'https://www.sec.gov/Archives/edgar/data/' || ltrim(r.issuer_cik, '0') || '/' || replace(r.accession, '-', '') || '/', 'sec-ownership'
        FROM trade_insider_rows r LEFT JOIN trade_people p ON p.id = r.person_id LEFT JOIN trade_insider_filings f ON f.accession = r.accession
        WHERE COALESCE(f.seen_at, r.recorded_at) >= since
        UNION ALL
        SELECT 'signal', s.id, 0, s.created_at, s.created_at, upper(trade_changes_clean(s.issuer_symbol)), s.issuer_cik, NULL,
               concat_ws(': ', CASE s.kind WHEN 'stake_sold' THEN 'Sold most of a stake' WHEN 'first_sale' THEN 'First sale in years'
                   WHEN 'cluster_selling' THEN 'Several insiders selling' WHEN 'own_money_buy' THEN 'Bought with their own money'
                   WHEN 'big_sale' THEN 'A big sale' ELSE s.kind END, p.name),
               CASE WHEN p.id IS NULL THEN '/signals' ELSE '/p/' || ltrim(p.cik, '0') || '-' || p.slug END, 'openvibe-signals'
        FROM trade_insider_signals s LEFT JOIN trade_people p ON p.id = s.person_id
        WHERE s.created_at >= since
        UNION ALL
        SELECT 'congress', t.doc_id || ':' || t.row_no, 0, f.read_at, NULL, upper(trade_changes_clean(t.symbol)), NULL, NULL,
               m.name || ': ' || CASE t.kind WHEN 'P' THEN 'bought' WHEN 'S' THEN 'sold' WHEN 'SP' THEN 'sold part of' WHEN 'E' THEN 'exchanged' ELSE t.kind END
                   || ' ' || t.asset || ' (filed ' || f.filed || ')',
               f.url, CASE f.chamber WHEN 'senate' THEN 'senate-efd' ELSE 'house-clerk' END
        FROM trade_congress_trades t JOIN trade_congress_filings f ON f.doc_id = t.doc_id JOIN trade_congress_members m ON m.id = t.member_id
        WHERE f.status = 'read' AND f.read_at >= since
    ) seen ORDER BY first_seen_at, kind, ref
    ON CONFLICT (kind, ref, rev) DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
END $$;
SELECT trade_changes_fill((extract(epoch FROM now()) * 1000)::bigint - 14 * 86400000);
