import type { Frame, Page } from '@playwright/test';
import { PNG } from 'pngjs';

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Init script injected into every frame (shell + app iframe). Records main-thread stalls. */
export const HEARTBEAT_SCRIPT = `(() => {
  if (window.__xdev) return;
  const X = window.__xdev = { long: [], gaps: [], hasLongTask: false, t0: performance.now() };
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) X.long.push([Math.round(e.startTime), Math.round(e.duration)]); })
      .observe({ entryTypes: ['longtask'] });
    X.hasLongTask = true;
  } catch (e) {}
  // Timer-gap heartbeat works in every engine (WebKit has no Long Tasks API).
  let last = performance.now();
  setInterval(() => { const n = performance.now(); const gap = n - last - 50; if (gap > 200) X.gaps.push([Math.round(last), Math.round(gap)]); last = n; }, 50);
})();`;

/** Race a page call against a deadline so a frozen main thread becomes a clear failure instead of a test timeout. */
export async function withDeadline<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  p.catch(() => {});
  let timer: NodeJS.Timeout;
  const dl = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error(`page unresponsive: "${label}" did not return within ${Math.round(ms / 1000)}s (main thread blocked?)`)), ms); });
  try { return await Promise.race([p, dl]); } finally { clearTimeout(timer!); }
}

export function appFrame(page: Page): Frame | undefined {
  return page.frames().find((f) => /app\.html/.test(f.url()));
}

export interface ImgStats { w: number; h: number; distinct: number; topFrac: number; meanLum: number; stdLum: number; blank: boolean; why: string }

/** Decide whether a screenshot (PNG buffer) is "blank": one flat colour, or nearly so. */
export function imageStats(buf: Buffer): ImgStats {
  const png = PNG.sync.read(buf);
  const { width: w, height: h, data } = png;
  const buckets = new Map<number, number>();
  let sum = 0, sum2 = 0, n = 0;
  const step = Math.max(1, Math.floor((w * h) / 40000));
  for (let i = 0; i < w * h; i += step) {
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    buckets.set(key, (buckets.get(key) || 0) + 1);
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    sum += l; sum2 += l * l; n++;
  }
  let top = 0; buckets.forEach((v) => { if (v > top) top = v; });
  const mean = sum / n, std = Math.sqrt(Math.max(0, sum2 / n - mean * mean));
  const topFrac = top / n, distinct = buckets.size;
  let why = '';
  if (topFrac > 0.97) why = `${Math.round(topFrac * 100)}% of pixels are one colour`;
  else if (distinct < 8) why = `only ${distinct} distinct colours`;
  else if (std < 2) why = `luminance std-dev ${std.toFixed(1)}`;
  if (mean > 245 && std < 8) why = `all-white (mean luminance ${mean.toFixed(0)})`;
  return { w, h, distinct, topFrac, meanLum: mean, stdLum: std, blank: !!why, why };
}

/** Fraction of sampled pixels that differ noticeably between two same-size PNGs. */
export function diffFraction(a: Buffer, b: Buffer, clipTopFrac = 0): number {
  const A = PNG.sync.read(a), B = PNG.sync.read(b);
  if (A.width !== B.width || A.height !== B.height) return 1;
  const y0 = Math.floor(A.height * clipTopFrac);
  let diff = 0, n = 0;
  for (let y = y0; y < A.height; y += 2) for (let x = 0; x < A.width; x += 2) {
    const i = (y * A.width + x) * 4;
    const d = Math.abs(A.data[i] - B.data[i]) + Math.abs(A.data[i + 1] - B.data[i + 1]) + Math.abs(A.data[i + 2] - B.data[i + 2]);
    if (d > 24) diff++;
    n++;
  }
  return n ? diff / n : 0;
}

/**
 * Console noise that is NOT a Afterglow defect. Everything matched here is still listed in the
 * report under "ignored", with counts, so nothing is hidden.
 *  - tile/imagery providers rate-limit shared CI IPs (HTTP 429/403/5xx), and so does Open-Meteo.
 *  - optional first-party data files (calib.json, buoys.json, marine-history.json, feedback-history.json)
 *    are known to 404 on some deployments; the app treats them as optional.
 *  - the page is served from 127.0.0.1, so third-party fetches that need CORS/Origin allow-lists can fail.
 */
export const THIRD_PARTY_HOSTS = [
  'server.arcgisonline.com', 'services.arcgisonline.com',          // base map tiles (Esri)
  'mesonet.agron.iastate.edu',                                      // GOES / NEXRAD tiles (Iowa Mesonet)
  'api.open-meteo.com', 'ensemble-api.open-meteo.com', 'marine-api.open-meteo.com', 'air-quality-api.open-meteo.com', 'archive-api.open-meteo.com',
  'api.weather.gov', 'aviationweather.gov', 'tidesandcurrents.noaa.gov', 'www.ndbc.noaa.gov', 'nominatim.openstreetmap.org',
  'unpkg.com', 'fonts.googleapis.com', 'fonts.gstatic.com', 'cdn.jsdelivr.net',
  'noaa-hrrr-pds.s3.amazonaws.com', 'cdn.star.nesdis.noaa.gov', 'tile.openstreetmap.org', 'basemaps.cartocdn.com',
];
export const OPTIONAL_FIRST_PARTY_DATA = /(calib|buoys|marine-history|feedback-history)\.json|\/api\/health/;
export const KNOWN_NOISE_TEXT: RegExp[] = [
  /status of (429|403|502|503|504)/i,                    // rate limits / upstream hiccups
  /Failed to load resource: net::ERR_(INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|CONNECTION_(RESET|CLOSED|TIMED_OUT)|ABORTED|BLOCKED_BY_CLIENT)/i,
  /Cross-Origin Request Blocked|has been blocked by CORS policy|Access-Control-Allow-Origin/i,
  /Origin .* is not allowed by Access-Control-Allow-Origin/i,
  /geolocation|Geolocation/,                             // no geolocation permission in CI
  /AudioContext|autoplay|play\(\) failed|The play\(\) request/i, // background music needs a user gesture
  /favicon|apple-touch-icon/i,
];
export const KNOWN_NOISE_DOC = [
  'HTTP 429/403/5xx and net::ERR_* on any request (tile servers, Open-Meteo, NOAA/NWS, Iowa Mesonet)',
  'CORS / Access-Control-Allow-Origin rejections from third-party hosts when served from 127.0.0.1',
  `404 on optional first-party data files: ${OPTIONAL_FIRST_PARTY_DATA.source}`,
  'any console message whose source URL is a known third-party host: ' + THIRD_PARTY_HOSTS.join(', '),
  'geolocation / autoplay / AudioContext gesture warnings',
];

export interface ConsoleRec { kind: 'pageerror' | 'console.error' | 'webgl' | 'request'; text: string; url?: string; ignored: boolean; reason?: string }

/**
 * HTTP failures are judged from the request log (they carry a URL; Chrome's console line often doesn't).
 * Third-party => ignored; optional first-party data => ignored; any OTHER first-party 4xx/5xx
 * (a missing script, image, data file the app needs) is critical. Returns null for non-failures.
 */
export function classifyRequest(status: number, url: string, pageUrl: string): ConsoleRec | null {
  if (status < 400) return null;
  let host = '', pageHost = '';
  try { host = new URL(url).host; pageHost = new URL(pageUrl).host; } catch { return null; }
  const text = `HTTP ${status} ${url.slice(0, 200)}`;
  if (host !== pageHost) return { kind: 'request', text, url, ignored: true, reason: THIRD_PARTY_HOSTS.some((h) => host === h || host.endsWith('.' + h)) ? `third-party host ${host}` : `external host ${host} (not served by this checkout)` };
  if (OPTIONAL_FIRST_PARTY_DATA.test(url)) return { kind: 'request', text, url, ignored: true, reason: 'optional data/health endpoint' };
  return { kind: 'request', text, url, ignored: false };
}

export function classifyConsole(kind: ConsoleRec['kind'], text: string, url: string | undefined): ConsoleRec {
  const rec: ConsoleRec = { kind, text: text.slice(0, 400), url, ignored: false };
  if (kind === 'webgl') return rec; // WebGL context loss is never ignored
  if (kind === 'console.error' && /^Failed to load resource/i.test(text)) return { ...rec, ignored: true, reason: 'network failure, judged via the request log' };
  let host = '';
  try { host = url ? new URL(url).host : ''; } catch { /* ignore */ }
  if (host && THIRD_PARTY_HOSTS.some((h) => host === h || host.endsWith('.' + h))) return { ...rec, ignored: true, reason: `third-party host ${host}` };
  if (url && OPTIONAL_FIRST_PARTY_DATA.test(url)) return { ...rec, ignored: true, reason: 'optional data file' };
  if (/Failed to load resource/i.test(text) && /status of 404/.test(text) && url && /\.(png|jpe?g|webp|svg|ico|mp3|m4a|json|woff2?)(\?|$)/i.test(url) && /afterglowpremium\.github\.io/.test(url))
    return { ...rec, ignored: true, reason: 'cross-site asset 404 (shared Pages data)' };
  const k = KNOWN_NOISE_TEXT.find((r) => r.test(text));
  if (k) return { ...rec, ignored: true, reason: `matches ${k}` };
  return rec;
}
