-- phase: expand
-- Public SEC Form 8-K item metadata. Unknown is NULL, never a guessed item or a completed read.
ALTER TABLE trade_source_documents ADD COLUMN item_codes text[];
ALTER TABLE trade_source_documents ADD COLUMN items_checked_at bigint;
CREATE INDEX trade_docs_first_seen ON trade_source_documents (first_seen_at DESC, id DESC)
    WHERE removed_at IS NULL AND kind = 'filing';
