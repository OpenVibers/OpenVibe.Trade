'use strict';
/**
 * What of a news result may go out, by its site's terms (openvibe-sdk/data-rights). Showing it on our pages ('show') and
 * passing it on through the API, MCP and files ('pass_on') are two questions, each answered on its own:
 *
 *   full     title, link and the text Trade holds (the search's excerpt): the site's entry allows the use
 *   summary  the same, where the entry says `news: 'summary'` (title, link and a short excerpt, never a whole article)
 *   link     title and link only: nobody has read the site's terms yet, or its entry says `news: 'link'`
 *   none     not at all: its entry says no, or to ask first
 *
 *   siteRightsId(rights, host)       the entry that names the host (www. or not), else the host itself (the day files ask the same)
 *   level(rights, host, use)         one of the above
 *   gate(rows, rights, use)          → { data, left_out }: the rows that may go, each naming its source and terms, and a count of the rest
 *   nothing()                        the same answer, empty
 */
const LEVELS = Object.freeze(['none', 'link', 'summary', 'full']);

function siteRightsId(rights, host) {
    const h = String(host || '').toLowerCase();
    const hit = Object.entries(rights.SOURCES || {}).find(([, s]) => (s.hosts || []).some((x) => x === h || x === `www.${h}`));
    return hit ? hit[0] : h;
}

const entryOf = (rights, id) => (id && Object.prototype.hasOwnProperty.call(rights.SOURCES || {}, id) ? rights.SOURCES[id] : null);

function level(rights, host, use) {
    const id = siteRightsId(rights, host), s = entryOf(rights, id);
    if (!s) return 'link';
    if (!rights.may(id, use)) return 'none';
    return s.news === 'link' || s.news === 'summary' ? s.news : 'full';
}

/** The source a row names: its rights id, the entry's name and terms, and how much of it goes out. */
function termsOf(rights, host, use) {
    const id = siteRightsId(rights, host), s = entryOf(rights, id);
    return { source: id || null, name: s ? s.name : null, terms: s ? s.terms : null, checked: s ? s.checked : null, level: level(rights, host, use) };
}

function gate(rows, rights, use = 'pass_on') {
    if (use !== 'show' && use !== 'pass_on') throw new TypeError(`news-rights: "${use}" is not show or pass_on`);
    const data = [], left = new Map();
    let texts = 0;
    for (const r of rows || []) {
        const t = termsOf(rights, r.source, use);
        if (t.level === 'none') {
            const k = t.source || '';
            if (!left.has(k)) left.set(k, { source: t.source, name: t.name, terms: t.terms, rows: 0, why: rights.why(t.source, use) });
            left.get(k).rows++;
            continue;
        }
        const held = r.snippet || null, text = t.level === 'link' ? null : held;
        let reason = null;
        if (held && !text) {
            texts++;
            reason = t.name ? `${t.name}: its terms let its title and link go on, not its text` : `${rights.why(t.source, use)}; until then its title and link only`;
        }
        data.push({ ...r, snippet: text, text, text_reason: reason, rights: t });
    }
    const sources = [...left.values()];
    return { data, left_out: { rows: sources.reduce((n, s) => n + s.rows, 0), text: texts, sources } };
}

/** The answer when there is no news to read: the same shape, nothing in it. */
const nothing = () => ({ data: [], left_out: { rows: 0, text: 0, sources: [] } });

module.exports = { LEVELS, siteRightsId, level, termsOf, gate, nothing };
