'use strict';
// Time-only on the reader's current day, month/day otherwise. The SSR fallback uses UTC; the browser upgrades only
// these labels, with the shared display clock if available. The full date/title always survives, including without JS.
function filingClock(value, now = Date.now(), zone = 'UTC', hour12, locale = 'en-US') {
    const date = new Date(value ?? NaN), today = new Date(now);
    if (!Number.isFinite(+date) || !Number.isFinite(+today)) return null;
    try {
        const key = d => new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).format(d);
        const clock = {timeZone:zone,...(hour12===undefined?{}:{hour12})};
        const fmt = options => new Intl.DateTimeFormat(locale,{...clock,...options}).format(date);
        return { text: fmt(key(date)===key(today)?{hour:'numeric',minute:'2-digit'}:{month:'short',day:'numeric'}),
            title: fmt({year:'numeric',month:'long',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'}), iso:date.toISOString() };
    } catch { return zone==='UTC'?null:filingClock(value,now,'UTC',hour12,locale); }
}
function filingClockScript(){
    return `<script>(()=>{if(window.__tradeFilingClock)return;window.__tradeFilingClock=true;const filingClock=${filingClock.toString()};function update(){const c=window.OpenVibeThemeLoader?.time;let zone;try{zone=c?.zone()||Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC'}catch{zone='UTC'}for(const n of document.querySelectorAll('time.filing-clock[datetime]')){const t=filingClock(n.dateTime,Date.now(),zone,c?.hour12(),navigator.language||'en-US');if(t){n.textContent=t.text;n.title=t.title}}}if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',update,{once:true});else update();document.addEventListener('ov:boost:load',update);window.addEventListener('ov:display',update);document.addEventListener('visibilitychange',()=>{if(!document.hidden)update()});})()</script>`;
}
module.exports={filingClock,filingClockScript};
