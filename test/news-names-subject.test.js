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

// An insider needs their company, a filing or an officer's title as well (12-16, UI note #1455: four pages about the
// astronaut John Glenn under IRADIMED's John Glenn).
const glenn = '"John Glenn" IRADIMED shares';
assert.strictEqual(namesSubject(glenn, 'John Glenn | PBS News', 'PBS NewsHour got the chance to fly with his boyhood hero, astronaut and pilot John Glenn'), false, 'the astronaut');
assert.strictEqual(namesSubject(glenn, 'John Glenn | Latest News, Photos & Videos | WIRED', ''), false, 'a topic page');
assert.strictEqual(namesSubject(glenn, 'IRADIMED reports results', 'CFO John Glenn said'), true, 'the company');
assert.strictEqual(namesSubject(glenn, 'Glenn sold 2,000 shares', ''), true, 'a sale of shares');
assert.strictEqual(namesSubject(glenn, 'John Glenn files Form 4', 'An SEC filing shows'), true, 'a filing');
assert.strictEqual(namesSubject('"Lourenco Goncalves" CLEVELAND-CLIFFS shares', 'Cleveland-Cliffs CEO Lourenco Goncalves on steel', ''), true, 'a hyphenated company');
assert.strictEqual(namesSubject('"Thomas M Siebel" C3.ai, shares', 'C3 AI - Wikipedia', 'Founded by Tom Siebel'), true, 'a company written apart');
assert.strictEqual(namesSubject('"Olivier Bron" Macy\'s, shares', "Bloomingdale's CEO Olivier Bron on the retailer", ''), true, 'an officer');
assert.strictEqual(namesSubject('"Charles C Miller III" BKV shares', 'Charles III - Wikipedia', 'King of the United Kingdom'), false, 'a namesake');
assert.strictEqual(namesSubject('"Nancy Pelosi" representative stock trades', 'Pelosi discloses new trades', ''), true, 'a member of Congress by the name');

// A query of another shape is not judged.
assert.strictEqual(namesSubject('some other query', 'anything', ''), true);
console.log('news-names-subject: only results that name their subject are kept and shown');
