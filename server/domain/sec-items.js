'use strict';

/** Form 8-K metadata, not an interpretation of the filing. Source: SEC Form 8-K,
 * https://www.sec.gov/about/form8-k.pdf and EDGAR submissions/filing headers.
 * Unknown numbers are retained with a null name; unrecognised header words stay unknown. */
const NAMES = Object.freeze({
    '1.01': 'Entry into a Material Definitive Agreement',
    '1.02': 'Termination of a Material Definitive Agreement',
    '1.03': 'Bankruptcy or Receivership',
    '1.04': 'Mine Safety - Reporting of Shutdowns and Patterns of Violations',
    '1.05': 'Material Cybersecurity Incidents',
    '2.01': 'Completion of Acquisition or Disposition of Assets',
    '2.02': 'Results of Operations and Financial Condition',
    '2.03': 'Creation of a Direct Financial Obligation or an Obligation under an Off-Balance Sheet Arrangement of a Registrant',
    '2.04': 'Triggering Events That Accelerate or Increase a Direct Financial Obligation or an Obligation under an Off-Balance Sheet Arrangement',
    '2.05': 'Costs Associated with Exit or Disposal Activities',
    '2.06': 'Material Impairments',
    '3.01': 'Notice of Delisting or Failure to Satisfy a Continued Listing Rule or Standard; Transfer of Listing',
    '3.02': 'Unregistered Sales of Equity Securities',
    '3.03': 'Material Modification to Rights of Security Holders',
    '4.01': 'Changes in Registrant’s Certifying Accountant',
    '4.02': 'Non-Reliance on Previously Issued Financial Statements or a Related Audit Report or Completed Interim Review',
    '5.01': 'Changes in Control of Registrant',
    '5.02': 'Departure of Directors or Certain Officers; Election of Directors; Appointment of Certain Officers; Compensatory Arrangements of Certain Officers',
    '5.03': 'Amendments to Articles of Incorporation or Bylaws; Change in Fiscal Year',
    '5.04': 'Temporary Suspension of Trading Under Registrant’s Employee Benefit Plans',
    '5.05': 'Amendments to the Registrant’s Code of Ethics, or Waiver of a Provision of the Code of Ethics',
    '5.06': 'Change in Shell Company Status',
    '5.07': 'Submission of Matters to a Vote of Security Holders',
    '5.08': 'Shareholder Director Nominations',
    '6.01': 'ABS Informational and Computational Material',
    '6.02': 'Change of Servicer or Trustee',
    '6.03': 'Change in Credit Enhancement or Other External Support',
    '6.04': 'Failure to Make a Required Distribution',
    '6.05': 'Securities Act Updating Disclosure',
    '6.06': 'Static Pool',
    '7.01': 'Regulation FD Disclosure',
    '8.01': 'Other Events',
    '9.01': 'Financial Statements and Exhibits',
});
const PLAIN = Object.freeze({
    '1.03': 'Bankruptcy or receivership', '2.02': 'Results', '3.01': 'Delisting notice',
    '4.01': 'Auditor change', '5.02': 'Officer or director leaves or joins',
    '8.01': 'Other events', '9.01': 'Financial statements and exhibits',
});
const itemName = (number) => PLAIN[number] || NAMES[number] || null;
const ITEM = /^\d\.\d{2}$/;
const is8k = (form) => form === '8-K' || form === '8-K/A';
const tidy = (value) => String(value).toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const byName = new Map(Object.entries(NAMES).map(([number, title]) => [tidy(title), number]));
// EDGAR's shorter legacy heading for this item occurs in filing headers.
byName.set(tidy('Departure of Directors or Principal Officers; Election of Directors; Appointment of Principal Officers'), '5.02');
byName.set(tidy('Departure of Directors or Certain Officers; Election of Directors; Appointment of Certain Officers'), '5.02');
byName.set(tidy('Changes in Registrants Certifying Accountant'), '4.01');

function parseItemCodes(value) {
    const list = Array.isArray(value) ? value : typeof value === 'string' && value.trim() ? value.trim().split(/[,;\s]+/) : null;
    if (!list || !list.length || list.length > 100 || !list.every(x => typeof x === 'string' && ITEM.test(x.trim()))) return null;
    return [...new Set(list.map(x => x.trim()))].sort();
}
function parseHeaderItems(text, expectedAccession = null) {
    if (typeof text !== 'string') return null;
    const h = /<SEC-HEADER\b[^>]*>([\s\S]*?)<\/SEC-HEADER>/i.exec(text)?.[1];
    if (!h) return null; // Never infer items from the filing body, exhibits or company title.
    const type = /^\s*CONFORMED SUBMISSION TYPE:\s*([^\r\n]+)$/im.exec(h)?.[1]?.trim();
    const acc = /^\s*ACCESSION NUMBER:\s*([^\r\n]+)$/im.exec(h)?.[1]?.trim();
    if (!is8k(type) || (expectedAccession && acc !== expectedAccession)) return null;
    const rows = [...h.matchAll(/^\s*ITEM INFORMATION:\s*([^\r\n]+)$/gim)].map(m => m[1].trim());
    if (!rows.length) return null;
    const out = [];
    for (const row of rows) {
        const coded = parseItemCodes(row);
        if (coded) { out.push(...coded); continue; }
        const named = byName.get(tidy(row));
        if (!named) return null;
        out.push(named);
    }
    return parseItemCodes(out);
}
function itemDtos(codes) {
    if (codes == null) return null;
    return codes.map(number => ({ number, name: itemName(number) }));
}

module.exports = { ITEM, is8k, parseItemCodes, parseHeaderItems, itemDtos, itemName };
