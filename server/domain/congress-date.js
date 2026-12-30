'use strict';
// Public read-time metadata only: keep the reported date as written. UTC calendar days are compared, never corrected.
const dayOf = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10);
function validDay(value) {
    if (typeof value !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) || value.startsWith('0000-')) return false;
    const ms = Date.parse(value + 'T00:00:00Z');
    return Number.isFinite(ms) && dayOf(ms) === value;
}
function dateFields({ traded_on: trade, filed }, today = dayOf()) {
    const valid = validDay(trade), reported = validDay(filed);
    const status = !trade ? null : !valid ? 'invalid' : reported && trade > filed ? 'after_report'
        // A trade no later than its report is not in the future, whatever this machine's clock says: only a row without a report day asks it.
        : !reported && trade > today ? 'future' : null;
    const reason = { invalid: 'not a calendar date', after_report: 'after the report', future: 'in the future' }[status];
    return {
        trade_date_status: status,
        trade_date_note: status ? `trade date filed as ${trade}, ${reason}` : null,
        trade_date_order: status ? (reported ? filed : null) : trade || null,
        days_to_file: !status && valid && reported ? (Date.parse(filed) - Date.parse(trade)) / 86_400_000 : null,
    };
}
// The same calendar test for read-only ordering before a LIMIT. Numeric parts are read only from YYYY-MM-DD strings.
function validSql(col) {
    const y = `substring(${col},1,4)::int`, m = `substring(${col},6,2)::int`, d = `substring(${col},9,2)::int`;
    return `(CASE WHEN ${col} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN ${y}>0 AND ${m} BETWEEN 1 AND 12 AND ${d} BETWEEN 1 AND CASE ${m} WHEN 2 THEN CASE WHEN ${y}%4=0 AND (${y}%100<>0 OR ${y}%400=0) THEN 29 ELSE 28 END WHEN 4 THEN 30 WHEN 6 THEN 30 WHEN 9 THEN 30 WHEN 11 THEN 30 ELSE 31 END ELSE FALSE END)`;
}
function orderSql(today) {
    if (!validDay(today)) throw new Error('Invalid calendar day');
    return `(CASE WHEN t.traded_on IS NULL OR t.traded_on = '' THEN NULL WHEN NOT ${validSql('t.traded_on')} OR (${validSql('f.filed')} AND t.traded_on > f.filed) OR (NOT ${validSql('f.filed')} AND t.traded_on > '${today}') THEN f.filed ELSE t.traded_on END)`;
}
/** Read-time annotation of an already-public historical change; other change kinds are unchanged. */
function annotateCongressChange(out, date, today) {
    if (out.kind !== 'congress' || !date) return out;
    const fields = dateFields(date, today);
    if (!fields.trade_date_status) return out;   // an ordinary trade's row is what it always was
    return { ...out, traded_on: date.traded_on, filed: date.filed, ...fields,
        ...(fields.trade_date_note ? { title: `${out.title || 'Congress trade'} — ${fields.trade_date_note}` } : {}) };
}
module.exports = { dayOf, validDay, dateFields, orderSql, validSql, annotateCongressChange };
