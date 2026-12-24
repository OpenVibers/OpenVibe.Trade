'use strict';
/**
 * Which theme each embedded frame asks for, beside the page's own (plan 230, #1085). A frame from another site is out
 * of reach of a colour check: its colours belong to that site, and `br colors` saw only the frame's box, so a navy
 * TradingView chart in a white Bright page went unflagged for a week. What a check can read is the frame's address,
 * and TradingView's widgets, like most embeds that offer a theme, name it there (colorTheme in the JSON after the '#').
 *
 *   PROBE     an expression to evaluate in a loaded page (DevTools Runtime.evaluate, `br eval`, the browser harness):
 *             { ready, theme, mode, frames: [{ title, host, asked }] }, every frame from another http(s) origin; ready is
 *             document.readyState, and while it is 'loading' the frames further down have not been read yet
 *   judge     the same frames, each with its verdict: 'match', 'mismatch' (flag it), 'unknown' (its address names no
 *             theme, so nobody can tell from outside) or 'no page mode' (no theme loader ran)
 *   format    one line per frame, for a person
 * scripts/frame-themes.js runs it in Chrome on /stocks and /i/AAPL in Bright.
 */

// Runs in the page too (PROBE carries its source), so it is plain ES5 and needs nothing around it.
function askedTheme(src) {
    // Each run of escapes on its own: one stray % elsewhere (label=100%) must not leave an encoded colorTheme unread. A run that
    // is not UTF-8 keeps its plain ASCII escapes decoded, so %E0%22 still gives the quote.
    var s = String(src || '').replace(/(?:%[0-9A-Fa-f]{2})+/g, function (run) {
        try { return decodeURIComponent(run); } catch (e) {
            return run.replace(/%([0-7][0-9A-Fa-f])/g, function (x, h) { return String.fromCharCode(parseInt(h, 16)); });
        }
    });
    var m = /(?:^|[?&#{,;"'\s])(?:color[-_]?)?(?:theme|scheme)["']?\s*[:=]\s*["']?(light|dark)(?![\w-])/i.exec(s);
    return m ? m[1].toLowerCase() : null;
}

const PROBE = `(function(){var askedTheme=${askedTheme.toString()};var d=document,h=d.documentElement,m=h.getAttribute('data-theme-mode');`
    + 'var frames=Array.prototype.map.call(d.querySelectorAll(\'iframe\'),function(f){var src=f.getAttribute(\'src\')||\'\',u;'
    + 'try{u=new URL(src,location.href)}catch(e){return null}if(!/^https?:$/.test(u.protocol)||u.origin===location.origin)return null;'
    + 'return{title:f.getAttribute(\'title\')||\'\',host:u.host,asked:askedTheme(src)}}).filter(Boolean);'
    + 'return{ready:d.readyState,theme:h.getAttribute(\'data-theme\')||\'\',mode:m===\'light\'||m===\'dark\'?m:null,frames:frames}})()';

function judge(seen) {
    const mode = seen && seen.mode;
    return ((seen && seen.frames) || []).map((f) => ({
        ...f,
        verdict: !mode ? 'no page mode' : !f.asked ? 'unknown' : f.asked === mode ? 'match' : 'mismatch',
    }));
}

const flagged = (rows) => rows.filter((r) => r.verdict === 'mismatch' || r.verdict === 'no page mode');

function format(where, seen, rows = judge(seen)) {
    const page = `${seen && seen.theme ? seen.theme : 'no theme'} (${(seen && seen.mode) || 'no mode'})`;
    if (!rows.length) return `${where}  ${page}  no frame from another site`;
    return rows.map((r) => `${where}  ${page}  ${r.host} asks ${r.asked || 'no theme'}  ${r.verdict === 'mismatch' ? 'MISMATCH' : r.verdict}  "${r.title}"`).join('\n');
}

module.exports = { askedTheme, PROBE, judge, flagged, format };
