'use strict';
/**
 * Dates as a page prints them: every one inside a <time datetime="…"> a program can read (the owner, 12-27: easy to
 * read for a program). A day a source stated stays that day; a moment is said in UTC, to the minute.
 */
const { html } = require('openvibe-publishing/ssr');

// The day may open a moment ("2026-12-16T10:00:00Z"): no \b there, the T is a word character too.
const ISO_DAY = /(?<![\d-])((?:19|20)\d{2}-\d{2}-\d{2})(?![\d-])/;

/** "2026-12-16" names a day the calendar has: not "2026-13-45" or "2026-02-30", which Date would roll into another. */
function realDay(ymd) {
    const [y, m, d] = ymd.split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1, d));
    return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/**
 * The day in `v` ("2026-12-16", or a moment that starts with it) as a <time>. A value that is there but is not such a
 * day (a filer's "0202-03-15" for 2022, words) is written as it stands, as the page did before, with no <time> that
 * would tell a program it is a real date; `fallback` only when there is nothing.
 */
function day(v, fallback = '–') {
    const s = v instanceof Date ? (Number.isNaN(v.getTime()) ? '' : v.toISOString()) : v == null ? '' : String(v).trim();
    const m = ISO_DAY.exec(s);
    if (m && realDay(m[1])) return html`<time datetime="${m[1]}">${m[1]}</time>`;
    return s ? html`${s}` : fallback;
}

/**
 * The moment `v` as a <time>: its ISO string in UTC for the machine, UTC words to the minute for the reader. A moment
 * with another offset ("10:00+02:00") is said as the UTC it is (08:00); one whose day the calendar lacks, or that is
 * no moment at all, is `fallback`.
 */
function stamp(v, fallback = '–') {
    const d = v instanceof Date ? v : typeof v === 'number' ? new Date(v) : v == null || String(v).trim() === '' ? null : new Date(String(v));
    if (!d || Number.isNaN(d.getTime())) return fallback;
    const lead = typeof v === 'string' && /^\s*(\d{4}-\d{2}-\d{2})/.exec(v);
    if (lead && !realDay(lead[1])) return fallback;
    const iso = d.toISOString();
    return html`<time datetime="${iso}">${iso.slice(0, 16).replace('T', ' ')} UTC</time>`;
}

/** Words that carry a day inside them ("3 months to 2026-06-27"): the day becomes a <time>, the words stay. */
function withDate(words) {
    const s = words == null ? '' : String(words);
    const m = ISO_DAY.exec(s);
    return m ? html`${s.slice(0, m.index)}${day(m[1])}${s.slice(m.index + m[1].length)}` : s;
}

module.exports = { day, stamp, withDate };
