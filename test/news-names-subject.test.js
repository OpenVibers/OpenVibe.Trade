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

// A person by their last name.
assert.strictEqual(namesSubject('"Jane Doe" Acme shares', 'Doe buys more Acme', ''), true);
assert.strictEqual(namesSubject('"Jane Doe" Acme shares', 'Acme quarterly results', ''), false);

// A query of another shape is not judged.
assert.strictEqual(namesSubject('some other query', 'anything', ''), true);
console.log('news-names-subject: only results that name their subject are kept and shown');
