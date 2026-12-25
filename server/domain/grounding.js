'use strict';
/**
 * Numbers grounded in their sources (12-05 for dossiers, 12-23 for AI briefs too): whatever a model writes, Trade keeps
 * an amount only when a source it was given states it. "$7.95M" is 7950000 and "1,250" is 1250; dates and years are not
 * amounts. An amount matches to a cent, or within 1% when it is large and rounded ("$12.8 billion" for 12,831,000,000);
 * a digit added or lost ("128,310,000,000" for 12,831,000,000, UI note #1418) or the wrong scale ("12.8 million") does not.
 * Small counts are not checked: a bare whole number of 10 or less ("3 filings"). A small amount is: one with a dollar
 * sign, a fraction or a scale ("$0.20" for 2.02 lost a digit, "$4.16 trillion" for 416,161,000,000 has a zero added).
 * A whole number from 1900 to 2100 is a year only when nothing marks it as money: "$2000", "2000 USD", "USD 2000",
 * "2000 dollars" and the dotted "2000 U.S. dollars", "2000 U.S.A. dollars", "U.S.D. 2000" are amounts and are checked
 * ("Cash was $2000" for a source's $50 is left out, reviews of 12-24 and 12-25); the "$" of a later number is not
 * ("In 2024 $50 was paid" states 50 only).
 *
 *   amounts(text)               the amounts a text states, as numbers
 *   grounded(text, sourceText)  every amount of text is one sourceText states
 *   sentences(text)             the text's sentences, each checked on its own; "2000 U.S. Dollars.", "2000 U. S. dollars."
 *                               and "2000 u.s. Dollars." are each one sentence (split inside the "U.S.", each half
 *                               passed: "2000 U." read as a year, "S. dollars." with no amount)
 */
const MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec';
const DATES = new RegExp(`\\b\\d{4}-\\d{2}-\\d{2}\\b|\\b(?:${MONTHS})\\.? \\d{1,2}(?:st|nd|rd|th)?(?:,? \\d{4})?\\b|\\b\\d{1,2} (?:${MONTHS}),? \\d{4}\\b|\\b(?:${MONTHS}),? \\d{4}\\b|\\b\\d{1,2}\\/\\d{1,2}\\/\\d{2,4}\\b`, 'g');
const SCALE = { thousand: 1e3, k: 1e3, million: 1e6, m: 1e6, mn: 1e6, billion: 1e9, b: 1e9, bn: 1e9, trillion: 1e12, t: 1e12, tn: 1e12, trn: 1e12 };
const WORDS = 'thousand|million|billion|trillion';
// A currency named after or before the number: "2000 USD", "5 US dollars", "2000 U.S. dollars", "2000 US$", "a 2000-dollar
// fee", "USD 2000", "U.S.D. 2000", "US$  2000". The U.S. may be dotted or spaced (any spacing); "2000 U.S. companies" is no currency.
// "U.S.A." counts too ("2000 U.S.A. dollars"). A "$" after the number is its currency ("2000 US$", "2000 $") only when no
// number follows it: in "In 2024 $50 was paid" the "$" is the 50's, and 2024 stays a year.
const US = 'U\\.?\\s*S\\.?\\s*(?:A\\.?\\s*)?';
const CURRENCY_AFTER = new RegExp(`^[\\s-]*(?:(?:${US})?(?:dollars?\\b|\\$(?!\\s*\\d))|U\\.?\\s*S\\.?\\s*D\\b)`, 'i');
const CURRENCY_BEFORE = new RegExp(`(?:\\bU\\.?\\s*S\\.?\\s*D\\.?|\\$)\\s*$`, 'i');
// "$7.95M", "4.2 billion", "4.2 billions", "$4.2-billion", "1.2tn"; "10-K" is a form, not ten thousand.
const AMOUNT = new RegExp(`(\\$)?\\s?(\\d[\\d,]*(?:\\.\\d+)?)(?:\\s*((?:${WORDS})s?|mn|bn|tn|trn|[kmbt])|-((?:${WORDS})s?))?\\b`, 'gi');

/** The amounts of a text, each with whether it is a small count (a bare whole number of 10 or less, never checked). */
function read(text) {
    const out = [];
    const t = String(text || '').replace(DATES, ' ');
    for (const m of t.matchAll(AMOUNT)) {
        const v = Number(m[2].replace(/,/g, ''));
        if (!Number.isFinite(v)) continue;
        const scale = m[3] || m[4];
        const money = Boolean(m[1]) || CURRENCY_AFTER.test(t.slice(m.index + m[0].length)) || CURRENCY_BEFORE.test(t.slice(0, m.index));
        if (!scale && !money && Number.isInteger(v) && v >= 1900 && v <= 2100 && !/,/.test(m[2])) continue;   // a year
        const value = scale ? v * SCALE[scale.toLowerCase().replace(/(?<=[a-z]{4})s$/, '')] : v;
        out.push({ value, count: !scale && !money && Number.isInteger(v) && v <= 10 });
    }
    return out;
}

// A sentence ends at . ! or ? before a capital, but never inside a "U.S." of a currency or a name, however it is spaced
// or cased: not after "U.S."/"u.s."/"U. S.", nor between its "U." and "S." ("2000 U. S. dollars." split there left
// "2000 U." read as a year and "S. dollars." with no amount, review of 12-25).
const SENTENCE_END = /(?<=[.!?])(?<!\b[Uu]\.\s*[Ss]\.)(?<!\b[Uu]\.\s*[Ss]\.\s*[Aa]\.)(?!(?<=\b[Uu]\.)\s+[Ss]\.)\s+(?=[A-Z])/;
const sentences = (text) => String(text || '').split(SENTENCE_END);

function amounts(text) {
    return read(text).map((a) => a.value);
}

function grounded(text, sourceText) {
    const have = amounts(sourceText);
    return read(text).every(({ value: v, count }) => count || have.some((s) => Math.abs(v - s) <= 0.005 || (v >= 1000 && Math.abs(v - s) / Math.max(s, 1) <= 0.01)));
}

module.exports = { MONTHS, DATES, amounts, grounded, sentences };
