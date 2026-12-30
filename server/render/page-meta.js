'use strict';
/**
 * What a public page says about itself beyond its own words (the owner, 12-27: pages say what they belong to): the
 * trail it shows, as a BreadcrumbList; the site's feeds, for the head; a person's page, as a ProfilePage. A page the
 * site keeps out of the index says none of it: it has nothing to tell a search engine.
 */
const seo = require('openvibe-publishing/seo');

/** The site's own feeds: named in the head of every public page. */
const FEEDS = [
    { type: 'rss', href: '/feed.xml', title: 'Recent documents (RSS)' },
    { type: 'atom', href: '/atom.xml', title: 'Recent documents (Atom)' },
    { type: 'json', href: '/feed.json', title: 'Recent documents (JSON Feed)' },
];

const indexable = (decision) => !/noindex/i.test(String((decision && decision.robots) || ''));

/**
 * The trail a page shows ([{ name, url }] as its view prints it) as a BreadcrumbList; a crumb without an address is
 * the page's own. Null for a page kept out of the index.
 */
function trail(decision, crumbs, abs, canonical) {
    if (!indexable(decision)) return null;
    return seo.structuredData.breadcrumbs(crumbs.map((c, i) => ({ name: c.name, url: c.url ? abs(c.url) : (i === crumbs.length - 1 ? canonical : null) })));
}

/** A person's page as a ProfilePage, from what the page shows: the name, and the SEC number they file under when it has one. */
function profilePage({ name, url, identifier = null, entity = false }) {
    return seo.compact({
        '@context': 'https://schema.org', '@type': 'ProfilePage', '@id': `${url}#page`, url, name,
        mainEntity: { '@type': entity ? 'Organization' : 'Person', name, ...(identifier ? { identifier } : {}) },
    });
}

module.exports = { FEEDS, indexable, trail, profilePage };
