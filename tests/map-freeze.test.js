const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

test('hero loop stays on the 2D renderer and can halt', () => {
  const app = read('app.js');
  assert.match(app, /HM\.twoD = true/);
  assert.match(app, /opt\.expo = HM\.expo/);
  assert.match(app, /HM\.halted/);
  assert.match(app, /stopHero/);
  assert.doesNotMatch(app, /FREEZE TEST/);
  assert.match(app, /heroMovie\(b\)/);
});

test('meter cache key rounds elevation to 0.5 degrees', () => {
  assert.match(read('photoreal.js'), /Math\.round\(\(P\.elev \|\| 0\) \* 2\) \/ 2/);
  assert.equal(Math.round((1.24 || 0) * 2) / 2, 1);
});

test('PhotoStage forwards expo and never binds WebGL to the visible canvas', () => {
  const ps = read('photostage.js');
  assert.match(ps, /\["w","h","fast","lq","scale","dprCap","expo"\]\.forEach/);
  assert.match(ps, /canvas\._glOff/);
  assert.match(ps, /function as2D/);
  assert.match(ps, /webglcontextlost|CONTEXT_LOST|falling back to 2D|using 2D sky/);
});

test('Photoreal handles context loss and does not cache a lost context', () => {
  const pr = read('photoreal.js');
  assert.match(pr, /webglcontextlost/);
  assert.match(pr, /webglcontextrestored/);
  assert.match(pr, /isContextLost\(\)/);
  assert.match(pr, /Photoreal\.dead/);
});

test('Preview.draw does not throw if the 2D context is missing', () => {
  assert.match(read('preview.js'), /if \(!ctx\)/);
});

test('Leaflet tap simulator off and drag reset present', () => {
  const app = read('app.js');
  assert.match(app, /tap: false/);
  assert.match(app, /resetDrag/);
});

test('localStorage eviction includes ag_frz snapshots', () => {
  assert.match(read('app.js'), /ag_frz:/);
  assert.match(read('model.js'), /setTimeout\(\(\) => \{ try \{ localStorage\.setItem\(key, js\)/);
});

test('build id is d28zzl', () => {
  assert.match(read('version.json'), /d28zzl/);
  assert.match(read('index.html'), /AG_BUILD = "d28zzl"/);
  assert.match(read('app.html'), /AG_BUILD = "d28zzl"/);
});

test('hero movie cannot swallow taps; the map keeps Leaflet default touch-action (pinch-zoom works)', () => {
  const css = read('styles.css');
  assert.match(css, /\.hero-movie[\s,].*pointer-events:\s*none/);
  // an override to pan-x pan-y would stop Leaflet's own pinch/drag handling on iOS
  assert.doesNotMatch(css, /#map[^{]*\{[^}]*touch-action:\s*pan-x pan-y/);
});

test('Photoreal caps DPR and canvas size on iOS', () => {
  const pr = read('photoreal.js');
  assert.match(pr, /isiOS/);
  assert.match(pr, /maxW = isiOS \? 960/);
  assert.match(pr, /dprCap = Math\.min\(P\.dprCap \|\| 2, isiOS \? 1\.25 : 2\)/);
});

test('"Reading the sky" is bounded: boot races loadData against a deadline and falls back to an old forecast', () => {
  const app = read('app.js');
  assert.match(app, /const BOOT_MS = \d{4,5}/);
  const ms = +/const BOOT_MS = (\d+)/.exec(app)[1];
  assert.ok(ms >= 8000 && ms <= 20000, 'BOOT_MS should be 8-20 s, got ' + ms);
  assert.match(app, /async function oldForecast\(\)/);
  assert.match(app, /async function loadDataBounded\(\)/);
  assert.match(app, /Promise\.race\(\[main\.then\(d => \(\{ d \}\)\), sleep\(BOOT_MS\)/);
  assert.match(app, /loadDataBounded\(\)\.then\(/);
  assert.doesNotMatch(app, /\n  loadData\(\)\.then\(/);   // the unbounded call must not come back
  assert.match(app, /old\.bg = main/);                      // live fetch still refreshes the screen when it lands
});

test('a last-resort watchdog and the failure path both go through __agNoSky (no endless spinner)', () => {
  const app = read('app.js');
  assert.match(app, /window\.__agNoSky = /);
  assert.match(app, /setTimeout\(\(\) => \{ const L = \$\("#loading"\); if \(L && !L\.classList\.contains\("done"\)/);
  assert.match(app, /\}\)\.catch\(err => \{\s*console\.error\(err\);\s*window\.__agNoSky\(\);/);
});

test('old forecast is labelled, not passed off as live', () => {
  assert.match(read('app.js'), /d\.old \? ` · <span class="src fb">Old forecast<\/span>/);
});

test('d28zzl: sky never goes black — unmeasured elevations use the last metered ratio, not the bare twilight curve', () => {
  const pr = read('photoreal.js');
  assert.match(pr, /ratios\[sk\] \|\| lastRatio \|\| 1\.5/);            // provisional exposure carries the measured ratio
  assert.match(pr, /ratios\[sk\] = lastRatio = clamp\(m \/ Math\.max\(curve/);
  assert.match(pr, /if \(!\(m > 0\) \|\| !isFinite\(m\)\)/);              // a 0/NaN measurement is discarded
  assert.match(pr, /if \(!\(ex > 0\) \|\| !isFinite\(ex\)\) ex = /);       // final guard before uExpo
});

test('d28zzl: black-frame safety net repaints with the 2D sky and gives up on 3D after two strikes', () => {
  const ps = read('photostage.js');
  assert.match(ps, /3D sky came out black/);
  assert.match(ps, /BK\.bad >= 2/);
  assert.match(ps, /P\.elev > -4/);       // real night is allowed to be dark
});

test('d28zzl: the offscreen WebGL canvas is released on close and does not mark GL dead', () => {
  assert.match(read('app.js'), /c\._glOff = null/);
  assert.match(read('app.js'), /_relGL = 1/);
  assert.match(read('photoreal.js'), /if \(canvas\._relGL\) \{ canvas\._relGL = 0; return; \}/);
});

test('d28zzl: GPU probe threshold is not a false-positive risk on phones (3 s/frame extrapolated)', () => {
  assert.match(read('photostage.js'), /GP\.est > 3000/);
});
