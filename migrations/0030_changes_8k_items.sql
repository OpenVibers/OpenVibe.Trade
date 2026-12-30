-- phase: expand
-- An 8-K's item numbers in /api/v1/changes, its as_of answers and the filing day files (12-28; domain/documents.js
-- enrich8k, domain/changes.js, domain/archive.js). Until now a filing's row in trade_changes never had its items: the
-- trigger of 0025 left them out, and the numbers are often read from SEC after the document is stored (in place, the
-- same Sources revision), which wrote no row at all.
--
-- From now on a filing's row carries the item numbers Trade had when it was stored. When they arrive later, the filing
-- gets one new row, a correction: first_seen_at is when they were read (the document's updated_at), it names the row it
-- corrects, and it stands in the day file of that day. One row per filing and Sources revision, not one per item: its
-- rev is -1 - the Sources revision (never a Sources revision, which is 0 or more), so UNIQUE (kind, ref, rev) keeps it to
-- one. Nothing is written when the numbers are the same as in the last row, when there is no earlier row to correct
-- (purged, or stored before 0025), or when they were there at once. Rows already written are not changed: a day file
-- written never changes, and as_of gives the same answer twice. Expand only: the filing trigger, redefined.
CREATE OR REPLACE FUNCTION trade_changes_filing() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    v_prev text;
    v_prev_items text[];
    v_items text[] := CASE WHEN cardinality(NEW.item_codes) > 0 THEN NEW.item_codes END;
    v_rev bigint := NEW.source_revision;
BEGIN
    IF NEW.kind <> 'filing' THEN RETURN NULL; END IF;
    IF TG_OP = 'UPDATE' THEN
        IF NEW.removed_at IS NOT NULL THEN
            UPDATE trade_changes SET retracted_at = NEW.removed_at WHERE kind = 'filing' AND ref = NEW.id AND retracted_at IS NULL;
            RETURN NULL;
        END IF;
        IF NEW.source_revision <= OLD.source_revision THEN
            -- Not a Sources revision: only item numbers read later make a row, and only when they say something new.
            IF v_items IS NULL OR v_items IS NOT DISTINCT FROM OLD.item_codes THEN RETURN NULL; END IF;
            v_rev := -1 - NEW.source_revision;
        END IF;
        -- The row this one corrects: the last one written for the filing (a Sources revision or an item correction).
        SELECT c.tx || '.' || c.id, c.items INTO v_prev, v_prev_items FROM trade_changes c
         WHERE c.kind = 'filing' AND c.ref = NEW.id ORDER BY c.tx DESC, c.id DESC LIMIT 1;
        IF v_rev < 0 AND (v_prev IS NULL OR v_items IS NOT DISTINCT FROM v_prev_items) THEN RETURN NULL; END IF;
    END IF;
    INSERT INTO trade_changes (kind, ref, rev, first_seen_at, published_at, symbol, cik, form, items, title, url, source, corrects)
    SELECT 'filing', NEW.id, v_rev, CASE WHEN TG_OP = 'UPDATE' THEN NEW.updated_at ELSE NEW.first_seen_at END, NEW.published_at,
           upper(trade_changes_clean(i.symbol)), trade_changes_clean(NEW.cik), trade_changes_clean(NEW.form_type), v_items,
           COALESCE(trade_changes_clean(NEW.title), trade_changes_clean(NEW.filer_name)), NEW.url, NEW.source_key,
           v_prev
    FROM (SELECT 1) one LEFT JOIN trade_instruments i ON i.id = NEW.instrument_id
    ON CONFLICT (kind, ref, rev) DO NOTHING;
    RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trade_changes_filing ON trade_source_documents;
CREATE TRIGGER trade_changes_filing AFTER INSERT OR UPDATE OF source_revision, removed_at, item_codes ON trade_source_documents
    FOR EACH ROW EXECUTE FUNCTION trade_changes_filing();
