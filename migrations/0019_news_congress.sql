-- phase: expand
-- News about members of Congress (12-05; server/domain/news.js): the members who reported trades lately are searched
-- through OpenVibe.Exchange like the insiders and companies already are, so a member's page shows their news. A news
-- row's subject may now be a member (subject_key is their trade_congress_members id). Expand only: the check grows.
ALTER TABLE trade_news DROP CONSTRAINT IF EXISTS trade_news_subject_kind_check;
ALTER TABLE trade_news ADD CONSTRAINT trade_news_subject_kind_check CHECK (subject_kind IN ('person', 'issuer', 'congress'));
