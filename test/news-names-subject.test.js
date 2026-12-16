'use strict';
// A news result is kept and shown only when it names the subject its search was about (12-16, Codex's UI note #1373:
// SEVN's first six results were the 1995 film Seven and the Wikipedia article on the number 7).
const assert = require('assert');
const { namesSubject } = require('../server/domain/news');

const sevn = 'Seven Hills Realty (SEVN) stock insiders';
assert.strictEqual(namesSubject(sevn, 'Se7en (1995) - IMDb', 'A film by David Fincher about two detectives'), false, 'the film');
assert.strictEqual(namesSubject(sevn, '7 - Wikipedia', 'Seven is the natural number following 6'), false, 'the number');
assert.strictEqual(namesSubject(sevn, 'Seven Hills Realty Trust declares quarterly dividend', ''), true, 'the company by name');
assert.strictEqual(namesSubject(sevn, 'Insider buys 10,000 shares', 'SEVN shares rose after the filing'), true, 'the company by its ticker');

// A one-letter ticker counts only after a market, $ or "(".
assert.strictEqual(namesSubject('Agilent Technologies (A) stock insiders', 'A guide to the alphabet', 'A is the first letter'), false);
assert.strictEqual(namesSubject('Agilent Technologies (A) stock insiders', 'NYSE: A director sells shares', ''), true);

// A name with one distinctive word must appear whole (UI note #1429: PORCH Communities, a nonprofit, read as PRCH).
const prch = 'Porch Group (PRCH) stock insiders';
assert.strictEqual(namesSubject(prch, 'Home | PORCH Communities', 'Hunger relief in our community'), false, 'a namesake');
assert.strictEqual(namesSubject(prch, 'Porch Group reports third quarter results', ''), true, 'the whole name');
assert.strictEqual(namesSubject(prch, 'Insurer shares jump', 'PRCH rose 12%'), true, 'the ticker');
assert.strictEqual(namesSubject('The Porch Group (PRCH) stock insiders', 'Porch Group earnings', ''), true, 'the distinctive word with its neighbour');
assert.strictEqual(namesSubject('Alcoa (AA) stock insiders', 'Alcoa Corp raises guidance', ''), true, 'a one-word name with a company word');
assert.strictEqual(namesSubject('Alcoa (AA) stock insiders', 'Visiting Alcoa, Tennessee', ''), false, 'a one-word name alone is a place');

// A person by their last name.
assert.strictEqual(namesSubject('"Jane Doe" Acme shares', 'Doe buys more Acme', ''), true);
assert.strictEqual(namesSubject('"Jane Doe" Acme shares', 'Acme quarterly results', ''), false);

// A query of another shape is not judged.
assert.strictEqual(namesSubject('some other query', 'anything', ''), true);
console.log('news-names-subject: only results that name their subject are kept and shown');
