/* diag/freeze: on-device freeze diagnostics. Inert unless ?debug=1 (overlay + probes) or one of ?nosky=1 ?nohero=1 ?nomap=1 ?nofx=1 is set.
   Overlay: build, flags, WebGL renderer + live contexts, longest task, rAF gaps >200 ms (+ what was running), errors, context-lost, memory,
   250 ms heartbeat, plus non-sky probes: localStorage writes, big JSON parse/stringify, tile/fetch counts, timers, service workers, input lag. */
(function () {
  "use strict";
  var Q = location.search, DBG = /[?&]debug=1/.test(Q), W = window;
  var F = { nosky: /[?&]nosky=1/.test(Q), nohero: /[?&]nohero=1/.test(Q), nomap: /[?&]nomap=1/.test(Q), nofx: /[?&]nofx=1/.test(Q), fixctx: /[?&]fixctx=1/.test(Q) };
  var secs = [], stats = {};
  function b(tag) { return DBG ? { t: tag, s: performance.now() } : 0; }
  function e(k) { if (!k) return; var n = performance.now(), d = n - k.s, st = stats[k.t] || (stats[k.t] = { n: 0, max: 0, tot: 0 }); st.n++; st.tot += d; if (d > st.max) st.max = d; if (d >= 25) { secs.push([k.s, n, k.t]); if (secs.length > 80) secs.shift(); } }
  var glStage = "none (map page: WebGL deferred)", glStageT = 0, bootStage = "start", rendCap = "";
  var PK = "ag-diag-last", prev = null; try { prev = DBG ? JSON.parse(localStorage.getItem(PK) || "null") : null; } catch (x) {}
  function persist(hb) { if (!DBG) return; try { localStorage.setItem(PK, JSON.stringify({ at: Date.now(), up: Math.round(performance.now() / 100) / 10, hb: hb, gl: glStage, boot: bootStage, b: W.AG_BUILD, q: location.search.slice(0, 80) })); } catch (x) {} }
  function gl(s, keep) { if (!DBG) return; glStage = s; glStageT = performance.now(); if (keep) { persist(); if (W.__agDiagFlush) W.__agDiagFlush(); } }
  function st(s) { if (!DBG) return; bootStage = s; persist(); if (W.__agDiagFlush) W.__agDiagFlush(); }
  W.AGD = { b: b, e: e, F: F, on: DBG, gl: gl, st: st };
  var oGC = HTMLCanvasElement.prototype.getContext, gls = [], glCreated = 0, glLost = 0, glRestored = 0, glLastLost = "";
  if (DBG || F.nosky) {
    HTMLCanvasElement.prototype.getContext = function (t) {
      if (typeof t === "string" && /webgl/i.test(t)) {
        if (F.nosky) return null;
        var c = oGC.apply(this, arguments);
        if (c && DBG && !rendCap) { try { var rx = c.getExtension("WEBGL_debug_renderer_info"); rendCap = String(rx ? c.getParameter(rx.UNMASKED_RENDERER_WEBGL) : c.getParameter(c.RENDERER)).slice(0, 60); } catch (x) { rendCap = "?"; } }
        if (c && DBG && typeof WeakRef === "function") { glCreated++; gls.push(new WeakRef(c)); var cv = this;
          cv.addEventListener("webglcontextlost", function () { glLost++; glLastLost = (performance.now() / 1000).toFixed(1) + "s"; }, false);
          cv.addEventListener("webglcontextrestored", function () { glRestored++; }, false); }
        return c;
      }
      return oGC.apply(this, arguments);
    };
  }
  if (F.nofx) { var st0 = document.createElement("style"); st0.textContent = "*,*::before,*::after{animation:none!important;transition:none!important}"; (document.head || document.documentElement).appendChild(st0); }
  if (!DBG) return;
  var T0 = 0, BUILD = W.AG_BUILD || "?", errN = 0, rejN = 0, lastErr = "", longMax = 0, longN = 0, hasLT = false, gaps = [], gapN = 0, gapMax = 0, hb = 0, hbLast = performance.now(), hbLate = 0, hbLateN = 0;
  var lsK = {}, lsN = 0, lsBytes = 0, lsMs = 0, lsMax = 0, lsQuota = 0, lsLast = "", jpN = 0, jpMs = 0, jpMax = 0, jpBig = "", jsN = 0, jsMs = 0, jsMax = 0, jsBig = "";
  var ivN = 0, ivMin = 1e9, toN = 0, fetchN = 0, fetchInfl = 0, fetchSlow = 0, tiles = 0, tileOther = 0, tileBytes = 0, swN = "?", lagMax = 0, lagLast = 0, lagN = 0, evN = { pointerdown: 0, touchstart: 0, touchmove: 0 };
  try { var oSI = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { var s = performance.now(); try { return oSI.apply(this, arguments); } catch (x) { if (/quota/i.test(x && (x.name + x.message))) lsQuota++; lsLast = "ERR " + k.slice(0, 22) + " " + Math.round(String(v).length / 1024) + "k"; throw x; } finally { var d = performance.now() - s; lsN++; lsBytes += String(v).length; var kk = /^ag_frz/.test(k) ? "ag_frz*" : k.slice(0, 26), q = lsK[kk] || (lsK[kk] = [0, 0, 0]); q[0]++; q[1] += String(v).length; q[2] += d; lsMs += d; if (d > lsMax) { lsMax = d; lsLast = k.slice(0, 22) + " " + Math.round(String(v).length / 1024) + "k " + d.toFixed(0) + "ms"; } } }; } catch (x) {}
  try { var oJP = JSON.parse; JSON.parse = function (s) { if (typeof s === "string" && s.length > 40000) { var t = performance.now(), r = oJP.apply(this, arguments), d = performance.now() - t; jpN++; jpMs += d; if (d > jpMax) { jpMax = d; jpBig = Math.round(s.length / 1024) + "k " + d.toFixed(0) + "ms"; } return r; } return oJP.apply(this, arguments); };
    var oJS = JSON.stringify; JSON.stringify = function (v) { var t = performance.now(), r = oJS.apply(this, arguments), d = performance.now() - t; if (r && r.length > 40000) { jsN++; jsMs += d; if (d > jsMax) { jsMax = d; jsBig = Math.round(r.length / 1024) + "k " + d.toFixed(0) + "ms"; } } return r; }; } catch (x) {}
  try { var oSInt = W.setInterval; W.setInterval = function (f, d) { ivN++; if (d < ivMin) ivMin = d; return oSInt.apply(W, arguments); }; var oSTo = W.setTimeout; W.setTimeout = function () { toN++; return oSTo.apply(W, arguments); }; } catch (x) {}
  try { var oF = W.fetch; W.fetch = function () { fetchN++; fetchInfl++; var t = performance.now(); var p = oF.apply(W, arguments); p.then(function () { fetchInfl--; var d = performance.now() - t; if (d > fetchSlow) fetchSlow = d; }, function () { fetchInfl--; }); return p; }; } catch (x) {}
  try { if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) navigator.serviceWorker.getRegistrations().then(function (r) { swN = r.length; }, function () { swN = "err"; }); else swN = "n/a"; } catch (x) { swN = "n/a"; }
  try { new PerformanceObserver(function (l) { l.getEntries().forEach(function (x) { if (/arcgisonline|mesonet|tile/i.test(x.name)) { tiles++; tileBytes += x.decodedBodySize || 0; } else tileOther++; }); }).observe({ type: "resource", buffered: true }); } catch (x) {}
  try { var sup = W.PerformanceObserver && PerformanceObserver.supportedEntryTypes; if (sup && sup.indexOf("longtask") >= 0) { hasLT = true; new PerformanceObserver(function (l) { l.getEntries().forEach(function (x) { longN++; if (x.duration > longMax) longMax = x.duration; }); }).observe({ entryTypes: ["longtask"] }); } } catch (x) {}
  W.addEventListener("error", function (ev) { errN++; lastErr = String((ev && ev.message) || "error").slice(0, 70); }, true);
  W.addEventListener("unhandledrejection", function (ev) { rejN++; lastErr = "rej: " + String(ev && ev.reason && (ev.reason.message || ev.reason)).slice(0, 62); });
  ["pointerdown", "touchstart", "touchmove"].forEach(function (n) { W.addEventListener(n, function (ev) { var l = performance.now() - ev.timeStamp; evN[n]++; lagN++; lagLast = l; if (l > lagMax && l < 1e5) lagMax = l; }, { capture: true, passive: true }); });
  var lastRaf = 0;
  function active() { var a = [], m = document.getElementById("map"), ld = document.getElementById("loading"); if (m && m.classList.contains("moving")) a.push("map-moving"); if (ld && !/done/.test(ld.className)) a.push("loading"); if (document.body && document.body.classList.contains("detail-open")) a.push("spot-open"); return a.join("+"); }
  function raf(t) { var n = performance.now(); if (lastRaf && !document.hidden) { var gap = n - lastRaf; if (gap > 200) { gapN++; if (gap > gapMax) gapMax = gap; var g0 = lastRaf, best = null, bo = 0; secs.forEach(function (s) { var o = Math.min(s[1], n) - Math.max(s[0], g0); if (o > bo) { bo = o; best = s; } });
      gaps.push({ at: ((n - T0) / 1000).toFixed(1), ms: Math.round(gap), tag: (best ? best[2] + "(" + Math.round(best[1] - best[0]) + ")" : "untagged(paint/GPU/layout/GC?)") + (active() ? " [" + active() + "]" : "") }); if (gaps.length > 3) gaps.shift(); } }
    lastRaf = n; W.requestAnimationFrame(raf); }
  document.addEventListener("visibilitychange", function () { lastRaf = 0; hbLast = performance.now(); });
  W.requestAnimationFrame(raf);
  var el, hbEl, bodyEl, rend = "…";
  function mk() { if (el) return; el = document.createElement("div"); el.id = "ag-diag"; el.style.cssText = "position:fixed;left:3px;top:calc(3px + env(safe-area-inset-top,0px));z-index:2147483647;pointer-events:none;font:9px/1.22 ui-monospace,Menlo,monospace;color:#9fffa8;background:rgba(0,0,0,.78);padding:3px 5px;border-radius:4px;max-width:calc(100vw - 6px);white-space:pre-wrap;word-break:break-all;-webkit-user-select:none;user-select:none";
    hbEl = document.createElement("b"); hbEl.style.color = "#ffd75e"; bodyEl = document.createElement("span"); el.appendChild(hbEl); el.appendChild(document.createTextNode("\n")); el.appendChild(bodyEl); document.documentElement.appendChild(el); }
  function glInfo() { try { var c = document.createElement("canvas"), g = oGC.call(c, "webgl") || oGC.call(c, "experimental-webgl"); if (!g) return "none"; var x = g.getExtension("WEBGL_debug_renderer_info"), r = x ? g.getParameter(x.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER); var l = g.getExtension("WEBGL_lose_context"); if (l) l.loseContext(); return String(r).slice(0, 60); } catch (x) { return "err"; } }
  function liveGL() { var a = 0, att = 0; gls.forEach(function (w) { var c = w.deref(); if (c && !c.isContextLost()) { a++; if (c.canvas && c.canvas.isConnected) att++; } }); return a + " (" + att + " on-page, " + glCreated + " made)"; }
  function ms(x) { return Math.round(x) + "ms"; }
  function render() {
    var flags = Object.keys(F).filter(function (k) { return F[k]; }).join(",") || "none", mem = performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) + "MB used" : "n/a (iOS hides it)";
    rend = F.nosky ? "disabled (nosky)" : rendCap || "no context yet (none is made on the map page)";
    var sec = Object.keys(stats).map(function (k) { var s = stats[k]; return k + " " + s.n + "x max" + Math.round(s.max) + " tot" + Math.round(s.tot); }).join(" | ");
    var t = "BUILD " + BUILD + "  flags: " + flags + "  up " + Math.round((performance.now() - T0) / 1000) + "s\n" +
      "glstage: " + glStage + (glStageT ? " @" + ((glStageT - T0) / 1000).toFixed(1) + "s" : "") + "  | boot: " + bootStage + "\n" + (prev ? "PREVIOUS LOAD ended: glstage=" + prev.gl + " boot=" + prev.boot + " up " + prev.up + "s hb " + prev.hb + " (" + Math.round((Date.now() - prev.at) / 1000) + "s ago, " + prev.b + ")\n" : "") + "GL: " + rend + "\nGL ctx alive: " + liveGL() + "  lost:" + glLost + (glLastLost ? "@" + glLastLost : "") + " restored:" + glRestored + "\n" +
      "longest task: " + (hasLT ? ms(longMax) + " (" + longN + " long)" : "n/a (no longtask API) → rAF gaps") + "\n" +
      "rAF gaps>200ms: " + gapN + "  max " + ms(gapMax) + "  hb-late max " + ms(hbLate) + " (" + hbLateN + ")\n" +
      gaps.map(function (g) { return " @" + g.at + "s " + g.ms + "ms " + g.tag; }).join("\n") + (gaps.length ? "\n" : "") +
      "err " + errN + " rej " + rejN + (lastErr ? "  last: " + lastErr : "") + "\nmem: " + mem + "\n" +
      "input lag max " + ms(lagMax) + " last " + ms(lagLast) + " (pd " + evN.pointerdown + " ts " + evN.touchstart + " tm " + evN.touchmove + ")\n" +
      "ls writes " + lsN + " " + Math.round(lsBytes / 1024) + "k " + ms(lsMs) + " max " + ms(lsMax) + " quotaERR " + lsQuota + (lsLast ? "  [" + lsLast + "]" : "") + "\n  top keys: " + Object.keys(lsK).sort(function (a, b) { return lsK[b][1] - lsK[a][1]; }).slice(0, 3).map(function (k) { return k + " " + lsK[k][0] + "x " + Math.round(lsK[k][1] / 1024) + "k " + Math.round(lsK[k][2]) + "ms"; }).join(" | ") + "\n" +
      "JSON.parse>40k: " + jpN + "x " + ms(jpMs) + " worst " + (jpBig || "-") + " | stringify>40k: " + jsN + "x " + ms(jsMs) + " worst " + (jsBig || "-") + "\n" +
      "timers: setInterval " + ivN + " (min " + (ivMin === 1e9 ? "-" : ivMin) + "ms) setTimeout " + toN + " | fetch " + fetchN + " in-flight " + fetchInfl + " slowest " + ms(fetchSlow) + " | tiles " + tiles + " " + Math.round(tileBytes / 1024) + "k other-res " + tileOther + " | SW " + swN + "\n" +
      "sections: " + (sec || "-") + "\nnow: " + (active() || "idle");
    bodyEl.textContent = t;
  }
  function start() { mk(); render(); W.__agDiagFlush = function () { try { render(); } catch (x) {} }; oSInt.call(W, function () { render(); }, 500);
    oSInt.call(W, function () { var n = performance.now(), d = n - hbLast - 250; hbLast = n; hb++; if ((hb & 3) === 0) persist(hb); if (d > 200 && !document.hidden) { hbLateN++; if (d > hbLate) hbLate = d; } hbEl.textContent = "♥ " + hb + " " + "|/-\\".charAt(hb & 3) + (d > 200 ? " LATE " + Math.round(d) : ""); }, 250); }
  if (document.documentElement) { if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start(); }
})();
