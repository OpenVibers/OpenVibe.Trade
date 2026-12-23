'use strict';
/**
 * Numbers grounded in their sources (12-05 for dossiers, 12-23 for AI briefs too): whatever a model writes, Trade keeps
 * an amount only when a source it was given states it. "$7.95M" is 7950000 and "1,250" is 1250; dates and years are not
 * amounts. An amount matches to a cent, or within 1% when it is large and rounded ("$12.8 billion" for 12,831,000,000);
 * a digit added or lost ("128,310,000,000" for 12,831,000,000, UI note #1418) or the wrong scale ("12.8 million") does not.
 * Small counts (10 or less) are not checked.
 *
 *   amounts(text)               the amounts a text states, as numbers
 *   grounded(text, sourceText)  every amount of text is one sourceText states
 */
const MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec';
const DATES = new RegExp(`\\b\\d{4}-\\d{2}-\\d{2}\\b|\\b(?:${MONTHS})\\.? \\d{1,2}(?:st|nd|rd|th)?(?:,? \\d{4})?\\b|\\b\\d{1,2} (?:${MONTHS}),? \\d{4}\\b|\\b(?:${MONTHS}),? \\d{4}\\b|\\b\\d{1,2}\\/\\d{1,2}\\/\\d{2,4}\\b`, 'g');
const SCALE = { thousand: 1e3, k: 1e3, million: 1e6, m: 1e6, mn: 1e6, billion: 1e9, b: 1e9, bn: 1e9 };

function amounts(text) {
    const out = [];
    const t = String(text || '').replace(DATES, ' ');
    for (const m of t.matchAll(/\$?\s?(\d[\d,]*(?:\.\d+)?)\s*(thousand|million|billion|mn|bn|[kmb])?\b/gi)) {
        const v = Number(m[1].replace(/,/g, ''));
        if (!Number.isFinite(v)) continue;
        if (!m[2] && Number.isInteger(v) && v >= 1900 && v <= 2100 && !/,/.test(m[1])) continue;   // a year
        out.push(m[2] ? v * SCALE[m[2].toLowerCase()] : v);
    }
    return out;
}

function grounded(text, sourceText) {
    const have = amounts(sourceText);
    return amounts(text).every((v) => v <= 10 || have.some((s) => Math.abs(v - s) <= 0.005 || (v >= 1000 && Math.abs(v - s) / Math.max(s, 1) <= 0.01)));
}

module.exports = { MONTHS, DATES, amounts, grounded };
