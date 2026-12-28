'use strict';
/**
 * Dates as a page prints them: every one inside a <time datetime="…"> a program can read (the owner, 12-27: easy to
 * read for a program). A day a source stated stays that day; a moment is said in UTC, to the minute.
 */
const { html } = require('openvibe-publishing/ssr');

const ISO_DAY = /\b((?:19|20)\d{2}-\d{2}-\d{2})\b/;

/** The day in `v` ("2026-12-16", or a moment that starts with it) as a <time>; `fallback` when there is none. */
function day(v, fallback = '–') {
    const m = ISO_DAY.exec(v == null ? '' : String(v));
    return m ? html`<time datetime="${m[1]}">${m[1]}</time>` : fallback;
}

/** The moment `v` as a <time>: its ISO string for the machine, UTC words to the minute for the reader. */
function stamp(v, fallback = '–') {
    const s = v == null ? '' : String(v);
    if (Number.isNaN(Date.parse(s))) return fallback;
    return html`<time datetime="${s}">${s.slice(0, 16).replace('T', ' ')} UTC</time>`;
}

/** Words that carry a day inside them ("3 months to 2026-06-27"): the day becomes a <time>, the words stay. */
function withDate(words) {
    const s = words == null ? '' : String(words);
    const m = ISO_DAY.exec(s);
    return m ? html`${s.slice(0, m.index)}${day(m[1])}${s.slice(m.index + m[1].length)}` : s;
}

module.exports = { day, stamp, withDate };
