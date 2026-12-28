'use strict';
// A reader's timezone is local to their browser. No request, account, cookie or storage is needed.
(() => {
    if (window.__ovReleaseClock) return;
    window.__ovReleaseClock=true;
    function localize() {
        const fmt=new Intl.DateTimeFormat(undefined,{year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',second:'2-digit',timeZoneName:'short'});
        for(const node of document.querySelectorAll('time.release-clock-time[datetime]')) {
            const at=node.getAttribute('datetime'), d=new Date(at);
            if(Number.isFinite(d.getTime())) {node.title=at.replace('T',' ').replace('Z',' UTC');node.textContent=fmt.format(d);}
        }
    }
    if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',localize,{once:true});else localize();
    document.addEventListener('ov:boost:load',localize);
})();
