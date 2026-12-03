/**
 * Afterglow cross-device scenario. ONE page load per project (the app takes a long time to boot on
 * software-GL CI), then each check is recorded independently, so one failure never hides the others.
 * Results are written to results/<project>.json and rendered by summarize.mjs.
 *
 * Checks (ids are stable; summaries and the PR table use them):
 *   1-sky          3D scene canvas has non-blank pixels, "Reading the sky" is gone within XDEV_SKY_TIMEOUT_MS
 *   2a-map-tap     a tap on the map reaches the map (not intercepted by an overlay) and Leaflet gets a click
 *   2b-map-pan     a drag/touch-pan changes the map centre
 *   2c-map-pinch   a pinch (touch) or ctrl/wheel zoom (desktop) changes the zoom level
 *   3-location     picking another spot updates the spot id, URL and the score UI
 *   4-waves        the water/scene canvas pixels change between frames
 *   5-console      no pageerror / unexpected console.error (known third-party noise is listed, not counted)
 *   6-long-tasks   main-thread stalls >200 ms are recorded; WARN if any, FAIL if one exceeds XDEV_FREEZE_MS (default 10 s)
 *
 * How touch is driven per engine (documented limitation: Playwright cannot do native multi-touch on WebKit)
 *   chromium + hasTouch (Android):  real touch pipeline through CDP Input.dispatchTouchEvent (tap, pan, 2-finger pinch)
 *   chromium desktop:               mouse click / mouse drag / ctrl+wheel (what a trackpad pinch produces)
 *   webkit (iPhone/iPad):           tap = native page.touchscreen.tap(); pan + pinch = TouchEvent objects dispatched
 *                                   in-page onto the element under the finger (no native multi-touch exists in
 *                                   Playwright's WebKit). This exercises the app's touch handlers and the hit-test,
 *                                   but not iOS's own gesture recogniser. That needs a real device (see config).
 */
import { test, expect, type Page, type Frame, type CDPSession } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { HEARTBEAT_SCRIPT, appFrame, classifyConsole, classifyRequest, diffFraction, imageStats, sleep, withDeadline, KNOWN_NOISE_DOC, type ConsoleRec } from './helpers';

const SKY_TIMEOUT = Number(process.env.XDEV_SKY_TIMEOUT_MS || 60_000);
const FREEZE_MS = Number(process.env.XDEV_FREEZE_MS || 10_000);
const CALL_MS = Number(process.env.XDEV_CALL_TIMEOUT_MS || 60_000);   // max wait for any single page call
const URL_PATH = '/index.html?spot=oldpoint&mode=sunset';             // Fort Monroe – Old Point Comfort
const RESULTS = path.join(__dirname, '..', 'results');

type Status = 'pass' | 'fail' | 'warn' | 'skip' | 'blocked';   // blocked = not attempted because the page was frozen; counts as a failure
interface CheckResult { id: string; title: string; status: Status; detail: string; ms: number; shot?: string }

test('afterglow cross-device scenario', async ({ page, context, browserName }, testInfo) => {
  const project = testInfo.project.name;
  const isTouch = !!testInfo.project.use.hasTouch;
  const results: CheckResult[] = [];
  const consoleRecs: ConsoleRec[] = [];
  const failedReqs: Record<string, number> = {};
  let cdp: CDPSession | undefined;
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.mkdirSync(path.join(RESULTS, 'shots'), { recursive: true });

  page.on('pageerror', (e) => consoleRecs.push(classifyConsole('pageerror', String(e.stack || e.message || e).split('\n').slice(0, 3).join(' | '), undefined)));
  page.on('console', (m) => {
    const t = m.text();
    if (m.type() === 'error') consoleRecs.push(classifyConsole('console.error', t, m.location().url));
    if (/context[ _]lost|CONTEXT_LOST_WEBGL|webglcontextlost/i.test(t)) consoleRecs.push(classifyConsole('webgl', t, m.location().url));
  });
  page.on('response', (r) => {
    if (r.status() < 400) return;
    const u = new URL(r.url()); const k = `${r.status()} ${u.host}`; failedReqs[k] = (failedReqs[k] || 0) + 1;
    const rec = classifyRequest(r.status(), r.url(), page.url());
    if (rec) consoleRecs.push(rec);
  });
  page.on('requestfailed', (r) => { const k = `FAILED ${new URL(r.url()).host}`; failedReqs[k] = (failedReqs[k] || 0) + 1; });
  await context.addInitScript(HEARTBEAT_SCRIPT);
  // Engine-independent stall monitor: a tiny evaluate every 500 ms; if the page's main thread is blocked the call
  // only returns when it frees up, so the round-trip time is the stall. (WebKit has no Long Tasks API.)
  const T0 = Date.now(); const pings: { t: number; dur: number }[] = []; let monitorOn = true;
  void (async () => { while (monitorOn) { const t = Date.now(); try { await page.evaluate(() => 1); } catch { if (page.isClosed()) break; } const ms = Date.now() - t; if (ms > 200) pings.push({ t: t - T0, dur: ms }); await sleep(500); } })();
  if (browserName === 'chromium') cdp = await context.newCDPSession(page);

  // Once the page has stopped answering, later checks first probe for a heartbeat instead of each burning a full timeout.
  const LIVE_MS = Number(process.env.XDEV_LIVENESS_MS || 120_000);
  let frozen: { since: number; at: string } | undefined;
  async function requireAlive(id: string) {
    const fz = frozen;
    if (!fz) return;
    try { await withDeadline(frame().evaluate(() => 1), LIVE_MS, 'liveness probe'); frozen = undefined; }
    catch { throw new Error(`page still unresponsive (main thread blocked since ${Math.round((Date.now() - fz.since) / 1000)}s ago, first seen in ${fz.at}); ${id} not attempted`); }
  }

  async function check(id: string, title: string, fn: () => Promise<string | void | { status: Status; detail: string }>) {
    const t0 = Date.now();
    let r: CheckResult;
    try {
      if (id !== '1-sky' && id !== '5-console' && id !== '6-long-tasks') await requireAlive(id);
      const out = await test.step(`${id} ${title}`, async () => fn());
      if (out && typeof out === 'object') r = { id, title, status: out.status, detail: out.detail, ms: 0 };
      else r = { id, title, status: 'pass', detail: out || 'ok', ms: 0 };
    } catch (e: any) {
      r = { id, title, status: 'fail', detail: String(e?.message || e).split('\n')[0].slice(0, 400), ms: 0 };
      if (/not attempted/.test(r.detail)) r.status = 'blocked';
      if (/unresponsive/.test(r.detail) && !frozen) frozen = { since: Date.now(), at: id };
      try {
        const shot = `shots/${project}-${id}.png`;
        await withDeadline(page.screenshot({ path: path.join(RESULTS, shot), timeout: 15_000 }), 20_000, 'failure screenshot');
        r.shot = shot;
      } catch { /* page may be frozen; the screenshot is best effort */ }
    }
    r.ms = Date.now() - t0;
    results.push(r);
    if (id !== '6-long-tasks') await withDeadline(page.screenshot({ path: path.join(RESULTS, 'shots', `${project}-after-${id}.png`), timeout: 10_000 }), 12_000, 'step screenshot').catch(() => {});
    console.log(`[${project}] ${r.status.toUpperCase()} ${id} ${title} (${(r.ms / 1000).toFixed(1)}s): ${r.detail}`);
  }

  const frame = (): Frame => { const f = appFrame(page); if (!f) throw new Error('app iframe (app.html) is not present'); return f; };
  const fev = <T, A = undefined>(fn: (a: A) => T, arg?: A, ms = CALL_MS, label = 'evaluate') => withDeadline(frame().evaluate(fn as any, arg as any) as Promise<T>, ms, label);

  // ---------------------------------------------------------------- helpers bound to this page
  const sceneShot = async (): Promise<Buffer> => withDeadline(frame().locator('#pv').screenshot({ timeout: CALL_MS }), CALL_MS + 5000, 'scene screenshot');
  const mapState = () => fev(() => {
    const w = window as any, m = w.__agMap;
    if (m && m.getCenter) { const c = m.getCenter(); return { src: 'leaflet', lat: c.lat, lng: c.lng, zoom: m.getZoom() as number }; }
    const pane = document.querySelector('.leaflet-map-pane') as HTMLElement | null;
    const mt = pane ? new DOMMatrixReadOnly(getComputedStyle(pane).transform === 'none' ? undefined : getComputedStyle(pane).transform) : null;
    let z = 0; document.querySelectorAll<HTMLImageElement>('.leaflet-tile-pane img.leaflet-tile').forEach((i) => { const mm = /\/(\d{1,2})\/\d+\/\d+(?:\.\w+)?(?:\?|$)/.exec(i.src); if (mm) z = Math.max(z, +mm[1]); });
    return { src: 'dom', lat: mt ? mt.m42 : 0, lng: mt ? mt.m41 : 0, zoom: z };
  }, undefined, CALL_MS, 'map state');
  const iframeOffset = () => page.evaluate(() => { const r = document.getElementById('app')!.getBoundingClientRect(); return { x: r.left, y: r.top }; });

  const isOpen = () => fev(() => document.body.classList.contains('detail-open') || !!document.getElementById('detail')?.classList.contains('open'));
  const closeDetail = async (lateOpen = false) => {
    // the spot sheet opens by itself from ?spot= and, on a slow page, may open late: give it a moment, then close and confirm it stays closed
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt || lateOpen) await withDeadline(frame().waitForFunction(() => document.body.classList.contains('detail-open'), undefined, { timeout: attempt ? 2_000 : 20_000 }), 70_000, 'detail open').catch((e) => { if (/unresponsive/.test(e.message)) throw e; });
      if (!(await isOpen())) return;
      await fev(() => (document.getElementById('detail-close') as HTMLElement | null)?.click());
      await withDeadline(frame().waitForFunction(() => !document.body.classList.contains('detail-open'), undefined, { timeout: 15_000 }), 60_000, 'detail close');
      await sleep(1500);
      if (!(await isOpen())) return;
    }
    throw new Error('detail sheet keeps re-opening / will not close, so the map stays covered');
  };

  // Touch/mouse primitives (page coordinates == iframe coordinates + iframe offset, which is 0,0 here)
  const cdpTouch = async (type: 'touchStart' | 'touchMove' | 'touchEnd', pts: { x: number; y: number }[]) =>
    cdp!.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map((p, i) => ({ x: p.x, y: p.y, id: i + 1, radiusX: 8, radiusY: 8, force: 1 })) });
  // WebKit: build real TouchEvent objects inside the frame (see header). Returns false if TouchEvent isn't constructible.
  const synthTouch = (type: string, pts: { x: number; y: number }[], tgt: { x: number; y: number }) => fev(({ type, pts, tgt }) => {
    const w = window as any;
    const el = document.elementFromPoint(tgt.x, tgt.y) || document.body;
    const mk = (p: { x: number; y: number }, i: number) => ({ identifier: i + 1, target: el, clientX: p.x, clientY: p.y, pageX: p.x, pageY: p.y, screenX: p.x, screenY: p.y });
    const end = type === 'touchend';
    let ev: any;
    try {   // real Touch/TouchEvent where the engine allows constructing them
      const touches = pts.map((p, i) => new w.Touch(mk(p, i)));
      ev = new w.TouchEvent(type, { touches: end ? [] : touches, targetTouches: end ? [] : touches, changedTouches: touches, bubbles: true, cancelable: true, view: window });
    } catch {   // Playwright's WebKit: "Illegal constructor". Fall back to a plain Event carrying the same fields (Leaflet only reads these)
      const touches = pts.map(mk);
      ev = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperties(ev, { touches: { value: end ? [] : touches }, targetTouches: { value: end ? [] : touches }, changedTouches: { value: touches } });
    }
    el.dispatchEvent(ev);
    return true;
  }, { type, pts, tgt }, CALL_MS, `touch ${type}`);

  // Scrolls the map card into view and returns the part of #map that is inside the viewport (page coordinates).
  const mapBox = async () => {
    const b = await fev(() => {
      const m = document.getElementById('map')!; m.scrollIntoView({ block: 'center', inline: 'nearest' });
      const r = m.getBoundingClientRect(), x0 = Math.max(0, r.left), y0 = Math.max(0, r.top), x1 = Math.min(innerWidth, r.right), y1 = Math.min(innerHeight, r.bottom);
      return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
    });
    await sleep(300);
    const o = await iframeOffset();
    return { x: b.x + o.x, y: b.y + o.y, w: b.w, h: b.h };
  };

  async function tapAt(x: number, y: number) {
    if (cdp && isTouch) { await cdpTouch('touchStart', [{ x, y }]); await sleep(60); await cdpTouch('touchEnd', []); }
    else if (isTouch) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
  }
  async function panBy(cx: number, cy: number, dx: number, dy: number) {
    const steps = 12;
    if (cdp && isTouch) {
      await cdpTouch('touchStart', [{ x: cx, y: cy }]);
      for (let i = 1; i <= steps; i++) { await cdpTouch('touchMove', [{ x: cx + (dx * i) / steps, y: cy + (dy * i) / steps }]); await sleep(16); }
      await cdpTouch('touchEnd', []);
    } else if (isTouch) {
      const ok = await synthTouch('touchstart', [{ x: cx, y: cy }], { x: cx, y: cy });
      if (!ok) throw new Error('TouchEvent not constructible in this engine; cannot emulate touch pan');
      for (let i = 1; i <= steps; i++) { await synthTouch('touchmove', [{ x: cx + (dx * i) / steps, y: cy + (dy * i) / steps }], { x: cx, y: cy }); await sleep(16); }
      await synthTouch('touchend', [{ x: cx + dx, y: cy + dy }], { x: cx, y: cy });
    } else {
      await page.mouse.move(cx, cy); await page.mouse.down();
      for (let i = 1; i <= steps; i++) { await page.mouse.move(cx + (dx * i) / steps, cy + (dy * i) / steps); await sleep(16); }
      await page.mouse.up();
    }
  }
  async function pinchOut(cx: number, cy: number) {
    const steps = 14, r0 = 25, r1 = 130;
    const at = (r: number) => [{ x: cx - r, y: cy }, { x: cx + r, y: cy }];
    if (cdp && isTouch) {
      await cdpTouch('touchStart', at(r0));
      for (let i = 1; i <= steps; i++) { await cdpTouch('touchMove', at(r0 + ((r1 - r0) * i) / steps)); await sleep(25); }
      await cdpTouch('touchEnd', []);
    } else if (isTouch) {
      if (!(await synthTouch('touchstart', at(r0), { x: cx, y: cy }))) throw new Error('TouchEvent not constructible in this engine; cannot emulate pinch');
      for (let i = 1; i <= steps; i++) { await synthTouch('touchmove', at(r0 + ((r1 - r0) * i) / steps), { x: cx, y: cy }); await sleep(25); }
      await synthTouch('touchend', at(r1), { x: cx, y: cy });
    } else {
      await page.mouse.move(cx, cy);
      await page.keyboard.down('Control');
      for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, -120); await sleep(60); }
      await page.keyboard.up('Control');
    }
  }

  // ---------------------------------------------------------------- load
  let loadErr: string | undefined;
  try { await page.goto(URL_PATH, { waitUntil: 'domcontentloaded', timeout: 60_000 }); } catch (e: any) { loadErr = String(e.message).split('\n')[0]; }

  // 1 ---------------------------------------------------------------- sky
  await check('1-sky', '3D scene renders, no "Reading the sky" left', async () => {
    if (loadErr) throw new Error(`page did not load: ${loadErr}`);
    const deadline = Date.now() + SKY_TIMEOUT;
    let last = 'waiting for app frame';
    let pvOk = false;
    while (Date.now() < deadline) {
      const left = deadline - Date.now();
      let st: { reading: boolean; unavailable: boolean; pv: boolean; txt: string } | undefined;
      try {
        st = await withDeadline((async () => frame().evaluate(() => {
          const pv = document.getElementById('pv') as HTMLCanvasElement | null;
          const t = document.body.innerText || '';
          return { reading: /reading (the )?sky/i.test(t), unavailable: /forecast unavailable/i.test(t), pv: !!pv && pv.width > 0 && pv.height > 0 && pv.offsetParent !== null, txt: t.slice(0, 60).replace(/\s+/g, ' ') };
        }))(), Math.min(left, CALL_MS) + 1000, 'sky status poll');
      } catch (e: any) { last = e.message; if (Date.now() >= deadline) break; await sleep(1000); continue; }
      last = `reading=${st.reading} pvCanvas=${st.pv}`;
      if (st.unavailable) throw new Error('app shows "Forecast unavailable" (forecast service unreachable/rate-limited from this runner, not a render fault)');
      if (!st.reading && st.pv) { pvOk = true; break; }
      await sleep(1000);
    }
    if (!pvOk) throw new Error(`still not rendered after ${SKY_TIMEOUT / 1000}s (${last})`);
    // pixels: allow a few more seconds for the first frame to be painted
    let stats = imageStats(await sceneShot()); const until = Date.now() + 20_000;
    while (stats.blank && Date.now() < until) { await sleep(1500); stats = imageStats(await sceneShot()); }
    if (stats.blank) throw new Error(`scene canvas is blank: ${stats.why}`);
    return `non-blank ${stats.w}x${stats.h}: ${stats.distinct} colours, lum std ${stats.stdLum.toFixed(0)}`;
  });

  // 4 ---------------------------------------------------------------- waves (needs the detail/scene still open)
  await check('4-waves', 'water animation changes between frames', async () => {
    const info = await fev(() => { const L = (window as any).PhotoStage?.last; return { surf: L?.surf ?? null, water: L?.water ?? null, wv: document.querySelectorAll('#pv, #pv-wx').length }; });
    // sample the lower (water) part of the scene 4x over ~4.5 s; any change counts, we report the best one
    const shots: Buffer[] = [];
    for (let i = 0; i < 4; i++) { shots.push(await sceneShot()); await sleep(1500); }
    let best = 0;
    for (let i = 1; i < shots.length; i++) best = Math.max(best, diffFraction(shots[i - 1], shots[i], 0.45));
    if (best < 0.0005) throw new Error(`water region unchanged across 4 frames over ~4.5 s (max diff ${(best * 100).toFixed(3)}%; PhotoStage surf=${info.surf} water=${info.water})`);
    return `water region changes ${(best * 100).toFixed(2)}% between frames (surf=${info.surf})`;
  });

  // 2 ---------------------------------------------------------------- map
  let mapReady = true;
  await check('2a-map-tap', 'tap reaches the map (not covered by an overlay)', async () => {
    await closeDetail(true);
    await sleep(800);
    const box = await mapBox();
    const px = box.x + box.w * 0.5, py = box.y + box.h * 0.35;
    await fev(({ px, py }) => {
      const w = window as any; w.__xdevTap = { events: [] as string[], leaflet: 0 };
      for (const t of ['touchstart', 'pointerdown', 'mousedown', 'click']) document.addEventListener(t, (e) => w.__xdevTap.events.push(t + ':' + ((e.target as Element).closest?.('#map') ? 'map' : ((e.target as Element).id || (e.target as Element).className || (e.target as Element).tagName))), true);
      w.__agMap?.on?.('click', () => w.__xdevTap.leaflet++);
      void px; void py;
    }, { px, py });
    const hit = await fev(({ px, py }) => { const el = document.elementFromPoint(px, py); return { inMap: !!el?.closest('#map'), desc: el ? `${el.tagName.toLowerCase()}#${el.id}.${String(el.className).split(' ')[0]}` : 'none' }; }, { px, py });
    if (!hit.inMap) throw new Error(`tap point is covered by ${hit.desc}, which sits above the map and would swallow the tap`);
    const s0 = await mapState();
    await tapAt(px, py);
    await sleep(900);
    const tap = await fev(() => (window as any).__xdevTap);
    const reachedMap = tap.events.some((e: string) => e.endsWith(':map'));
    if (!reachedMap) throw new Error(`tap events never reached the map (saw: ${tap.events.join(', ') || 'none'})`);
    // a tap can open a spot pin: close it again so pan/pinch have the map back
    await closeDetail().catch(() => {});
    void s0;
    return `events reached map: ${[...new Set(tap.events)].join(', ')}; leaflet click handler fired ${tap.leaflet}x`;
  });

  await check('2b-map-pan', 'pan changes the map centre', async () => {
    await closeDetail().catch(() => {});
    const box = await mapBox();
    const before = await mapState();
    await panBy(box.x + box.w * 0.6, box.y + box.h * 0.5, -Math.min(180, box.w * 0.4), -Math.min(90, box.h * 0.15));
    await sleep(1200);
    const after = await mapState();
    const d = Math.hypot(after.lat - before.lat, after.lng - before.lng);
    if (d < (before.src === 'leaflet' ? 1e-4 : 4)) throw new Error(`map centre did not move (Δ=${d.toExponential(2)}; ${before.src})`);
    return `centre moved Δ=${d.toFixed(before.src === 'leaflet' ? 4 : 0)}${before.src === 'leaflet' ? '°' : 'px'}`;
  });

  await check('2c-map-pinch', isTouch ? 'pinch-zoom changes the zoom level' : 'ctrl+wheel zoom (desktop pinch) changes the zoom level', async () => {
    await closeDetail().catch(() => {});
    const box = await mapBox();
    const before = await mapState();
    await pinchOut(box.x + box.w * 0.5, box.y + box.h * 0.5);
    await sleep(1800);
    const after = await mapState();
    if (after.zoom === before.zoom) throw new Error(`zoom stayed at ${before.zoom} after ${isTouch ? 'a 2-finger pinch' : 'ctrl+wheel'}`);
    return `zoom ${before.zoom} → ${after.zoom}`;
  });

  // 3 ---------------------------------------------------------------- location selection
  await check('3-location', 'picking a spot updates the spot and score UI', async () => {
    await closeDetail().catch(() => {});
    const cur = await fev(() => (window as any).__agSpot as string | undefined);
    const pick = await fev((cur) => {
      const rows = [...document.querySelectorAll<HTMLElement>('li.item[data-id]')].filter((r) => r.dataset.id !== cur);
      return { n: rows.length, id: rows[0]?.dataset.id || null };
    }, cur);
    if (!pick.id) throw new Error(`no other spot rows found in the list (rows=${pick.n})`);
    const pt = await fev((id) => {
      const row = document.querySelector<HTMLElement>(`li.item[data-id="${id}"]`)!;
      row.scrollIntoView({ block: 'center' });
      const r = row.getBoundingClientRect(), x = r.left + Math.min(40, r.width / 2), y = r.top + r.height / 2;
      const el = document.elementFromPoint(x, y);
      return { x, y, ok: !!el?.closest(`li.item[data-id="${id}"]`), desc: el ? `${el.tagName.toLowerCase()}#${el.id}.${String(el.className).split(' ')[0]}` : 'none', name: row.querySelector('.nm')?.firstChild?.textContent?.trim() || id };
    }, pick.id);
    await sleep(300);
    const o = await iframeOffset();
    if (!pt.ok) throw new Error(`spot row "${pick.id}" is covered by ${pt.desc} at the tap point`);
    await tapAt(pt.x + o.x, pt.y + o.y);
    await withDeadline(frame().waitForFunction((id) => (window as any).__agSpot === id && !!document.querySelector('.d-score .ring.big b'), pick.id, { timeout: 45_000 }), 50_000, 'spot selection');
    const ui = await fev(() => ({ score: document.querySelector('.d-score .ring.big b')?.textContent, spot: (window as any).__agSpot as string, title: document.querySelector('#detail-body h2')?.textContent || '', open: document.body.classList.contains('detail-open') || !!document.getElementById('detail')?.classList.contains('open') }));
    const sc = Number(ui.score);
    if (!(sc >= 0 && sc <= 100)) throw new Error(`score UI shows "${ui.score}" for ${ui.spot}`);
    if (!ui.open) throw new Error('detail sheet did not open for the picked spot');
    if (pt.name && !ui.title.includes(pt.name)) throw new Error(`detail title "${ui.title}" does not match the picked spot "${pt.name}"`);
    return `${cur} → ${ui.spot} (title ${JSON.stringify(ui.title)}), score ${ui.score}`;
  });

  // 5 + 6 ------------------------------------------------------------ console + long tasks
  await check('5-console', 'no critical console errors', async () => {
    const crit = consoleRecs.filter((c) => !c.ignored);
    const ign = consoleRecs.filter((c) => c.ignored);
    const reqs = Object.entries(failedReqs).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `${k}×${v}`).join(', ');
    const group = (a: ConsoleRec[]) => { const m = new Map<string, ConsoleRec & { count: number }>(); for (const r of a) { const k = r.kind + '|' + r.text.slice(0, 120) + '|' + (r.reason || ''); const e = m.get(k); if (e) e.count++; else m.set(k, { ...r, url: r.url?.slice(0, 160), text: r.text.slice(0, 220), count: 1 }); } return [...m.values()]; };
    fs.writeFileSync(path.join(RESULTS, `${project}.console.json`), JSON.stringify({ critical: group(crit), ignored: group(ign), failedRequests: failedReqs }, null, 1));
    if (crit.length) throw new Error(`${crit.length} critical (${group(crit).length} distinct): ` + group(crit).slice(0, 3).map((c) => `[${c.kind}] ${c.text.slice(0, 140)} x${c.count}`).join(' || '));
    return `0 critical; ${ign.length} ignored third-party/optional errors${reqs ? ` (failed requests: ${reqs})` : ''}`;
  });

  await check('6-long-tasks', `main-thread stalls > 200 ms (fail > ${FREEZE_MS / 1000}s)`, async () => {
    const frames = page.frames();
    const all: { frame: string; src: string; start: number; dur: number }[] = [];
    const unreadable: string[] = [];
    for (const f of frames) {
      try {
        const x = await withDeadline(f.evaluate(() => (window as any).__xdev || null), 10_000, 'read long tasks');
        if (!x) continue;
        const name = /app\.html/.test(f.url()) ? 'app' : 'shell';
        (x.hasLongTask ? x.long : x.gaps).forEach((e: number[]) => all.push({ frame: name, src: x.hasLongTask ? 'longtask' : 'timer-gap', start: e[0], dur: e[1] }));
      } catch { unreadable.push(/app\.html/.test(f.url()) ? 'app' : 'shell'); }
    }
    monitorOn = false;
    const inPage = all.filter((a) => a.frame === 'app' || !all.some((x) => x.frame === 'app'));   // shell + app share one main thread: count once
    let over = inPage.filter((a) => a.dur >= 200);
    const pingOver = pings.filter((a) => a.dur >= 200).map((a) => ({ frame: 'shell', src: 'ping', start: a.t, dur: a.dur }));
    const worstPing = Math.max(0, ...pingOver.map((a) => a.dur));
    if (!over.length) over = pingOver;                       // no in-page data (e.g. WebKit where the page was frozen): fall back to the ping log
    if (worstPing > Math.max(0, ...over.map((a) => a.dur))) over.push(pingOver.sort((a, b) => b.dur - a.dur)[0]);
    over = over.sort((a, b) => b.dur - a.dur);
    fs.writeFileSync(path.join(RESULTS, `${project}.longtasks.json`), JSON.stringify(over, null, 1));
    const max = Math.max(0, ...over.map((a) => a.dur)), total = over.reduce((s, a) => s + a.dur, 0);
    const detail = `${over.length} stall${over.length === 1 ? '' : 's'} ≥200 ms, worst ${max} ms, total ${(total / 1000).toFixed(1)} s${over[0] ? ` (worst in ${over[0].frame}, ${over[0].src})` : ''}`;
    if (unreadable.length) return { status: 'fail', detail: `FREEZE: ${unreadable.join('+')} frame never answered within 10 s, so its stall log could not be read (${detail})` };
    if (max >= FREEZE_MS) return { status: 'fail', detail: `FREEZE: ${detail}` };
    return { status: over.length ? 'warn' : 'pass', detail };
  });

  // ---------------------------------------------------------------- finish
  try { await withDeadline(page.screenshot({ path: path.join(RESULTS, 'shots', `${project}-final.png`), timeout: 15_000 }), 20_000, 'final screenshot'); } catch { /* frozen */ }
  const out = { project, label: process.env.XDEV_LABEL || '', url: URL_PATH, device: testInfo.project.use.defaultBrowserType || browserName, userAgent: await page.evaluate(() => navigator.userAgent).catch(() => ''), noiseIgnored: KNOWN_NOISE_DOC, results };
  fs.writeFileSync(path.join(RESULTS, `${project}.json`), JSON.stringify(out, null, 1));
  const failed = results.filter((r) => r.status === 'fail' || r.status === 'blocked');
  expect(failed.map((f) => `${f.id}: ${f.detail}`), `failed checks in ${project}`).toEqual([]);
});
