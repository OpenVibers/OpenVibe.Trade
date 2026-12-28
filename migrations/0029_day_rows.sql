-- phase: expand
-- Day files for news, releases and documents (12-28; server/domain/archive.js, GET /api/v1/archive/…). Their tables
-- are rewritten in place (a document's or a release's next revision, a removal), so a day file written from them later
-- would show a newer row than Trade had that day. Each new row and each revision is kept here as it read, by a trigger
-- in the same transaction, with that transaction's id (tx) like trade_changes: the day files read only below the oldest
-- transaction still running, so a row cannot arrive in a day already written. Expand only: a table, triggers, one state row.
--
-- first_seen_at is when Trade first had the row, never the source's time alone: a news result when the search kept it,
-- a document when it was stored (a revision: when the revision was stored), a release snapshot when it was stored.
-- text is what Trade holds of the row's text (a news snippet, a release's parsed snapshot); text_url says where it is.
CREATE TABLE IF NOT EXISTS trade_day_rows (
    id            bigserial PRIMARY KEY,
    tx            bigint NOT NULL DEFAULT (pg_current_xact_id()::text::bigint),
    kind          text COLLATE "C" NOT NULL CHECK (kind IN ('news', 'release', 'document')),
    ref           text COLLATE "C" NOT NULL,                     -- tnw_…, the release's Sources item id, doc_…
    rev           bigint NOT NULL DEFAULT 0,                     -- the Sources revision (documents, releases)
    first_seen_at bigint NOT NULL DEFAULT ((extract(epoch FROM clock_timestamp()) * 1000)::bigint),
    source        text COLLATE "C" NOT NULL,                     -- whose terms decide: a news site's host, a Sources key
    row           jsonb NOT NULL,                                -- the row as it read when stored
    text_url      text,
    text          jsonb,
    corrects      text COLLATE "C",                              -- tx.id of the row this revision replaces
    retracted_at  bigint,                                        -- Sources removed the item
    stored_at     bigint NOT NULL DEFAULT ((extract(epoch FROM clock_timestamp()) * 1000)::bigint),
    UNIQUE (kind, ref, rev)
);
CREATE INDEX IF NOT EXISTS trade_day_rows_stored ON trade_day_rows (kind, stored_at);

-- A news result: written once (trade_news is insert only), so every one kept before this migration is copied below.
CREATE OR REPLACE FUNCTION trade_day_rows_news() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO trade_day_rows (kind, ref, first_seen_at, source, row, text_url, text)
    VALUES ('news', NEW.id, NEW.found_at, COALESCE(NEW.source_host, ''),
        jsonb_build_object('title', NEW.title, 'url', NEW.url, 'site', NEW.source_host, 'published', NEW.published,
            'subject', jsonb_build_object('kind', NEW.subject_kind, 'key', NEW.subject_key), 'query', NEW.query, 'found_at', NEW.found_at),
        NEW.url, to_jsonb(NEW.snippet))
    ON CONFLICT (kind, ref, rev) DO NOTHING;
    RETURN NULL;
END $$;

-- A document (a filing, an article, a record): when stored, when Sources revises it (a row that corrects the last),
-- and when Sources removes it (the rows not yet in a day file are left out). Trade keeps no document text: text_url only.
CREATE OR REPLACE FUNCTION trade_day_rows_document() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE prev text;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF NEW.removed_at IS NOT NULL THEN
            UPDATE trade_day_rows SET retracted_at = NEW.removed_at WHERE kind = 'document' AND ref = NEW.id AND retracted_at IS NULL;
            RETURN NULL;
        END IF;
        IF NEW.source_revision <= OLD.source_revision THEN RETURN NULL; END IF;
        SELECT c.tx || '.' || c.id INTO prev FROM trade_day_rows c WHERE c.kind = 'document' AND c.ref = NEW.id ORDER BY c.rev DESC LIMIT 1;
    END IF;
    INSERT INTO trade_day_rows (kind, ref, rev, first_seen_at, source, row, text_url, corrects)
    SELECT 'document', NEW.id, NEW.source_revision, CASE WHEN TG_OP = 'UPDATE' THEN NEW.updated_at ELSE NEW.recorded_at END, NEW.source_key,
        jsonb_build_object('id', NEW.id, 'kind', NEW.kind, 'symbol', i.symbol, 'form_type', NEW.form_type, 'title', NEW.title,
            'filer_name', NEW.filer_name, 'cik', NEW.cik, 'accession', NEW.accession, 'items', to_jsonb(NEW.item_codes),
            'published_at', NEW.published_at, 'retrieved_at', NEW.retrieved_at,
            'source_item', jsonb_build_object('id', NEW.source_item_id, 'revision', NEW.source_revision, 'license_note', NEW.license_note, 'terms_note', NEW.terms_note)),
        NEW.url, prev
    FROM (SELECT 1) one LEFT JOIN trade_instruments i ON i.id = NEW.instrument_id
    ON CONFLICT (kind, ref, rev) DO NOTHING;
    RETURN NULL;
END $$;

-- A release or schedule snapshot of the release clock: each revision Trade stored, and its removal.
CREATE OR REPLACE FUNCTION trade_day_rows_release() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE prev text;
BEGIN
    IF NEW.removed THEN
        UPDATE trade_day_rows SET retracted_at = (extract(epoch FROM clock_timestamp()) * 1000)::bigint
         WHERE kind = 'release' AND ref = NEW.item_id AND retracted_at IS NULL;
        RETURN NULL;
    END IF;
    IF TG_OP = 'UPDATE' THEN
        IF NEW.revision <= OLD.revision THEN RETURN NULL; END IF;
        SELECT c.tx || '.' || c.id INTO prev FROM trade_day_rows c WHERE c.kind = 'release' AND c.ref = NEW.item_id ORDER BY c.rev DESC LIMIT 1;
    END IF;
    INSERT INTO trade_day_rows (kind, ref, rev, source, row, text_url, text, corrects)
    VALUES ('release', NEW.item_id, NEW.revision, NEW.source,
        jsonb_build_object('series', NEW.series, 'kind', NEW.kind, 'retrieved_at', NEW.captured_at),
        COALESCE(NEW.payload->>'source_url', NEW.payload->0->>'source_url'), NEW.payload, prev)
    ON CONFLICT (kind, ref, rev) DO NOTHING;
    RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trade_day_rows_news ON trade_news;
CREATE TRIGGER trade_day_rows_news AFTER INSERT ON trade_news FOR EACH ROW EXECUTE FUNCTION trade_day_rows_news();
DROP TRIGGER IF EXISTS trade_day_rows_document ON trade_source_documents;
CREATE TRIGGER trade_day_rows_document AFTER INSERT OR UPDATE OF source_revision, removed_at ON trade_source_documents
    FOR EACH ROW EXECUTE FUNCTION trade_day_rows_document();
DROP TRIGGER IF EXISTS trade_day_rows_release ON trade_release_clock_items;
CREATE TRIGGER trade_day_rows_release AFTER INSERT OR UPDATE OF revision, removed ON trade_release_clock_items
    FOR EACH ROW EXECUTE FUNCTION trade_day_rows_release();

-- News kept before now, as it was kept (stored_at: when it was found). Documents and releases were rewritten in place,
-- so their day files start with the first whole UTC day after this moment (day_rows.since).
INSERT INTO trade_day_rows (kind, ref, first_seen_at, source, row, text_url, text, stored_at)
SELECT 'news', n.id, n.found_at, COALESCE(n.source_host, ''),
    jsonb_build_object('title', n.title, 'url', n.url, 'site', n.source_host, 'published', n.published,
        'subject', jsonb_build_object('kind', n.subject_kind, 'key', n.subject_key), 'query', n.query, 'found_at', n.found_at),
    n.url, to_jsonb(n.snippet), n.found_at
FROM trade_news n ORDER BY n.found_at, n.id
ON CONFLICT (kind, ref, rev) DO NOTHING;

INSERT INTO trade_sync_state (name, cursor, last_ok_at)
VALUES ('day_rows.since', (extract(epoch FROM clock_timestamp()) * 1000)::bigint, (extract(epoch FROM clock_timestamp()) * 1000)::bigint)
ON CONFLICT (name) DO NOTHING;
