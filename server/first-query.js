'use strict';
// The first value of a query parameter, however the address spelled it. Shared by the HTML
// handlers (server/http/pages.js) and the Markdown-twin request builder (server/agent-pages.js)
// so a filtered page and its twin can never disagree: scalar stays itself, repeated and
// bracket (?form[]=8-K) arrays take their first element, indexed objects (?form[0]=8-K) take
// the lowest numeric index. A blank value stays blank (''), exactly as a scalar blank would.
function firstQuery(v) {
    if (Array.isArray(v)) return v.length ? firstQuery(v[0]) : undefined;
    if (v && typeof v === 'object') {
        const keys = Object.keys(v).filter((k) => /^\d+$/.test(k)).sort((a, b) => Number(a) - Number(b));
        return keys.length ? firstQuery(v[keys[0]]) : undefined;
    }
    return v;
}

module.exports = { firstQuery };
