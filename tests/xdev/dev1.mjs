import { chromium, devices } from '@playwright/test';
const base = process.argv[2] || 'http://127.0.0.1:8124';
const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist'] });
const ctx = await b.newContext({ ...devices['Pixel 7'] });
const p = await ctx.newPage();
p.on('pageerror', e => console.log('PAGEERR', e.message));
p.on('console', m => { if (m.type()==='error'||m.type()==='warning') console.log('CON', m.type(), m.text().slice(0,160), m.location().url); });
const t0=Date.now();
await p.goto(base+'/index.html?spot=oldpoint&mode=sunset');
const F = () => p.frames().find(f=>/app\.html/.test(f.url()));
for (let i=0;i<14;i++){ await p.waitForTimeout(4000);
  const f = F(); if(!f){console.log('noframe');continue;}
  const info = await Promise.race([f.evaluate(()=>({
    ld: document.getElementById('loading')?.className, txt: document.body.innerText.slice(0,40).replace(/\n/g,' '),
    bodyCls: document.body.className, spot: window.__agSpot,
    map: window.__agMap && [window.__agMap.getCenter(), window.__agMap.getZoom()],
    rows: document.querySelectorAll('li.item[data-id]').length,
    mapRect: JSON.stringify(document.getElementById('map').getBoundingClientRect()),
    det: JSON.stringify(document.getElementById('detail').getBoundingClientRect()),
    pv: JSON.stringify(document.getElementById('pv')?.getBoundingClientRect()),
    surf: window.PhotoStage && JSON.stringify({s: PhotoStage.last && PhotoStage.last.surf, w: PhotoStage.last&&PhotoStage.last.water}),
    sc: document.querySelector('.d-score .ring.big b')?.textContent,
  })), new Promise(r=>setTimeout(()=>r('BLOCKED'),20000))]);
  console.log((Date.now()-t0)/1000, JSON.stringify(info));
  if (info.sc) break;
}
await p.screenshot({path:'/tmp/probe.png'});
await b.close();
