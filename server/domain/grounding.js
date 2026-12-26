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
 * ("In 2024 $50 was paid" states 50 only). A sign is part of the amount: "-$50", "$-50", "−50", "USD -50", "-US$50",
 * "minus $50" and "negative $50" are -50, and only a source that states -50 grounds them ("Cash was -$50" for a source's
 * "$50" is left out, review of 12-25). A minus is a sign only where no word, digit or "$" stands right before it ("$40-$50",
 * "10-50", "SC-03" and accession numbers are no negatives) and nothing but a currency stands between it and the number
 * ("- 50" is a list dash). A signed number is never a year or a small count. An amount written without a sign is its size:
 * "a net loss of $50" is what a filed -50 states, so it matches a source's 50 or -50. A decimal may lead with its dot:
 * "$.50" is 0.5, so only a source's 0.50 grounds it, never a $50 (review of 12-26). An explicit plus is a sign too:
 * "+$50", "$+50", "+US$50", "USD +50" and "positive $50" state a positive 50, so a source's -50 does not ground them
 * (only a source's 50 or +50 does; review of 12-26), read like a minus (where it is a sign, never a year or a count).
 *
 *   amounts(text)               the amounts a text states, as numbers (a negative one below zero)
 *   grounded(text, sourceText)  every amount of text is one sourceText states
 *   sentences(text)             the text's sentences, each checked on its own; "2000 U.S. Dollars.", "2000 U. S. dollars."
 *                               and "2000 u.s. Dollars." are each one sentence (split inside the "U.S.", each half
 *                               passed: "2000 U." read as a year, "S. dollars." with no amount); so are "2000 US. Dollars."
 *                               and "2000 USA. Dollars." (no "2000 US." read as a year, review of 12-26)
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
// "$7.95M", "4.2 billion", "4.2 billions", "$4.2-billion", "1.2tn"; "10-K" is a form, not ten thousand. A decimal may lead
// with its dot ("$.50" is 0.5, not 50: review of 12-26) where no word, digit, dot or comma stands right before it ("3.2.1"
// is no ".1", "v.2" no amount).
const AMOUNT = new RegExp(`(\\$)?\\s?(\\d[\\d,]*(?:\\.\\d+)?|(?<![\\w.,])\\.\\d+)(?:\\s*((?:${WORDS})s?|mn|bn|tn|trn|[kmbt])|-((?:${WORDS})s?))?\\b`, 'gi');
// The sign before an amount, read from the text right before it (its "$" included): a hyphen, minus sign (U+2212) or en
// dash with no word, digit, "$" or another dash just before it, then at most a currency ("-50", "-$50", "-USD 50",
// "-US$50"); a "$" then a minus ("$-50", "US$ -50"); or the words "minus"/"negative" ("minus $50", "negative USD 50").
const MINUS = '[-\\u2212\\u2013]';
const NEGATIVE = new RegExp(`(?:(?:^|[^\\w.,$\\u2212\\u2013-])${MINUS}(?:${US}D?\\.?\\s*)?|\\$\\s?${MINUS}|\\b(?:minus|negative)\\s+(?:${US}D?\\.?\\s*)?)$`, 'i');
// An explicit plus, read the same way: "+50", "+$50", "+US$50", "$+50", "USD +50", "positive $50" (review of 12-26: "+$50"
// was read as an unsigned 50 and grounded by a source's -50). "10+50", "C+" and "++50" are no sign.
const POSITIVE = new RegExp(`(?:(?:^|[^\\w.,$+\\u2212\\u2013-])\\+(?:${US}D?\\.?\\s*)?|\\$\\s?\\+|\\bpositive\\s+(?:${US}D?\\.?\\s*)?)$`, 'i');

/** The amounts of a text, each with whether it is a small count (a bare whole number of 10 or less, never checked). */
function read(text) {
    const out = [];
    const t = String(text || '').replace(DATES, ' ');
    for (const m of t.matchAll(AMOUNT)) {
        const v = Number(m[2].replace(/,/g, ''));
        if (!Number.isFinite(v)) continue;
        const scale = m[3] || m[4];
        const money = Boolean(m[1]) || CURRENCY_AFTER.test(t.slice(m.index + m[0].length)) || CURRENCY_BEFORE.test(t.slice(0, m.index));
        // From where the amount itself starts (its "$", else its first digit): a match may begin at the space before it.
        const before = t.slice(0, m.index + m[0].indexOf(m[1] ? '$' : m[2]));
        const negative = NEGATIVE.test(before);
        const positive = !negative && POSITIVE.test(before);
        const signed = negative || positive;
        if (!scale && !money && !signed && Number.isInteger(v) && v >= 1900 && v <= 2100 && !/,/.test(m[2])) continue;   // a year
        const size = scale ? v * SCALE[scale.toLowerCase().replace(/(?<=[a-z]{4})s$/, '')] : v;
        out.push({ value: negative && size !== 0 ? -size : size, positive, count: !scale && !money && !signed && Number.isInteger(v) && v <= 10 });
    }
    return out;
}

// A sentence ends at . ! or ? before a capital, but never inside a "U.S." of a currency or a name, however it is spaced
// or cased: not after "U.S."/"u.s."/"U. S.", nor between its "U." and "S." ("2000 U. S. dollars." split there left
// "2000 U." read as a year and "S. dollars." with no amount, review of 12-25).
// Nor inside the currency of a number however it is written: "2000 US. Dollars" and "2000 USA. Dollars" are one amount
// (split after "US." left "2000 US." read as a year and "Dollars rose." with no amount, review of 12-26). A boundary is
// passed over when the currency read after the last number before it (CURRENCY_AFTER, as read() reads it) runs past it.
const SENTENCE_END = /(?<=[.!?])(?<!\b[Uu]\.\s*[Ss]\.)(?<!\b[Uu]\.\s*[Ss]\.\s*[Aa]\.)(?!(?<=\b[Uu]\.)\s+[Ss]\.)\s+(?=[A-Z])/g;
function sentences(text) {
    const t = String(text || '');
    const out = [];
    let from = 0;
    for (const m of t.matchAll(SENTENCE_END)) {
        const head = t.slice(from, m.index);
        const last = head.search(/\d\D*$/);
        const currency = last < 0 ? null : CURRENCY_AFTER.exec(head.slice(last + 1) + t.slice(m.index));
        if (currency && last + 1 + currency[0].length > head.length) continue;
        out.push(head);
        from = m.index + m[0].length;
    }
    out.push(t.slice(from));
    return out;
}

function amounts(text) {
    return read(text).map((a) => a.value);
}

/** One amount of a text against one a source states: a negative one only by a negative one, an explicitly positive one
 *  never by a negative one; sizes as described above. */
function matches(v, positive, s) {
    if (v < 0 && s >= 0) return false;
    if (positive && s < 0) return false;
    const a = Math.abs(v);
    const b = Math.abs(s);
    return Math.abs(a - b) <= 0.005 || (a >= 1000 && Math.abs(a - b) / Math.max(b, 1) <= 0.01);
}

function grounded(text, sourceText) {
    const have = amounts(sourceText);
    return read(text).every(({ value: v, positive, count }) => count || have.some((s) => matches(v, positive, s)));
}

module.exports = { MONTHS, DATES, amounts, grounded, sentences };
