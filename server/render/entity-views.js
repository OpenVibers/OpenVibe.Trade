'use strict';
// Public item identity, not its mutable display name or URL slug. Only attach a place to a known item.
const { html } = require('openvibe-publishing/ssr');
const numberId = (v, digits) => {
    const s = String(v == null ? '' : v);
    return /^\d+$/.test(s) && s.length <= digits && Number(s) > 0 ? String(Number(s)) : null;
};
const cikOf = (v) => { const id = numberId(v, 10); return id ? id.padStart(10, '0') : null; };
const personRef = (p) => {
    const cik = p && cikOf(p.cik);
    return cik ? `trade:person:ppl_${cik}` : null;
};
const fundRef = (f) => { const cik = f && cikOf(f.cik); return cik ? `trade:fund:${cik}` : null; };
const memberRef = (m) => { const id = m && numberId(m.id, 12); return id ? `trade:congress_member:${id}` : null; };
const gameItemRef = (x) => (x && typeof x.game === 'string' && /^[a-z][a-z0-9_]{1,39}$/.test(x.game) && x.id != null && /^[A-Za-z0-9_:.]{1,80}$/.test(String(x.id)) ? `trade:game_item:${x.game}:${x.id}` : null);
const cardAttr = (ref) => (ref ? html` data-ov-view="${ref}"` : '');
// A count stays a sibling of its link, after the card's own words (as an instrument's does), so the link and the text
// beside it read as before: Shared may turn the count into a keyboard-operable button when details exist.
const cardCount = (ref) => (ref ? html`<span class="tr-entity-views" data-ov-view-count></span>` : '');
const pageCount = (ref) => (ref ? html`<p class="muted tr-entity-meta"><span class="tr-entity-views" data-ov-view-count="${ref}"></span></p>` : '');
const label = (ref, href, words, rest = '') => html`<span class="tr-entity-label"><a href="${href}">${words}</a>${rest}${cardCount(ref)}</span>`;
module.exports = { personRef, fundRef, memberRef, gameItemRef, cardAttr, pageCount, label };
