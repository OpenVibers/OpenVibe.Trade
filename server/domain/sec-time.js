'use strict';
/**
 * SEC's own clock. EDGAR writes times without a zone in New York time (EST in winter, EDT in summer): the submission
 * header's <ACCEPTANCE-DATETIME>20260112190408 is 19:04:08 New York time, which data.sec.gov's submissions record
 * gives as 2026-01-13T00:04:08.000Z. Reading those 14 digits as UTC puts the time 5 hours early in winter and 4 in
 * summer (and on the wrong day for an evening filing).
 *
 *   newYorkTime('YYYYMMDDhhmmss') → epoch ms, or null when it is not a real date and time
 *   newYorkDay(ms)                → 'YYYY-MM-DD' in New York
 *
 * The zone rules come from the runtime's time zone data (Intl), so the 2007 change of the summer-time dates is right
 * for old filings too. In the hour repeated when summer time ends, the first (summer) reading is used; EDGAR is shut
 * then, so no filing carries such a time.
 */
const ZONE = 'America/New_York';
const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: ZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

/** New York's wall clock minus UTC at the instant ms, in ms (-5 h in winter, -4 h in summer). */
function offset(ms) {
    const p = {};
    for (const x of parts.formatToParts(new Date(ms))) p[x.type] = x.value;
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
}

function newYorkTime(stamp) {
    const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(String(stamp || ''));
    if (!m) return null;
    const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
    const wall = Date.UTC(y, mo - 1, d, h, mi, s);
    const w = new Date(wall);
    if (w.getUTCFullYear() !== y || w.getUTCMonth() !== mo - 1 || w.getUTCDate() !== d || w.getUTCHours() !== h || w.getUTCMinutes() !== mi || w.getUTCSeconds() !== s) return null;
    // Guess with the offset at the wall time read as UTC, then correct with the offset at the guess.
    return wall - offset(wall - offset(wall));
}

const days = new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
const newYorkDay = (ms) => days.format(new Date(ms));

module.exports = { newYorkTime, newYorkDay, ZONE };
