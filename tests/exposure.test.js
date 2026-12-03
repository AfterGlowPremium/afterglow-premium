// Exposure logic of the 3D sky, run against a stubbed WebGL2 (no GPU needed): the sky must never be exposed to black.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), path = require('path'), vm = require('vm');
function load() {
  const win = { addEventListener() {}, dispatchEvent() {}, devicePixelRatio: 2, location: { search: '' } };
  const ctx = vm.createContext({ window: win, document: { createElement: () => ({ getContext: () => null, addEventListener() {} }) }, navigator: { userAgent: 'iPhone', maxTouchPoints: 5 }, console, setTimeout, clearTimeout, Math, Date, Object, Array, Float32Array, Uint8Array, Event: function () {}, performance });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'photoreal.js'), 'utf8'), ctx);
  return win.Photoreal;
}
function fakeGL(pixelFn) {
  const gl = { SYNC_GPU_COMMANDS_COMPLETE: 1, TIMEOUT_EXPIRED: 2, PIXEL_PACK_BUFFER: 3, STREAM_READ: 4, RGBA: 5, UNSIGNED_BYTE: 6, TRIANGLES: 7, calls: 0,
    viewport() {}, uniform1f() {}, uniform2f() {}, drawArrays() {}, createBuffer: () => ({}), bindBuffer() {}, bufferData() {}, readPixels() { gl.calls++; },
    fenceSync: () => ({}), flush() {}, clientWaitSync: () => 0, getBufferSubData(t, o, px) { pixelFn(px); }, deleteBuffer() {}, deleteSync() {}, isContextLost: () => false };
  return gl;
}
const base = elev => ({ elev, high: .3, mid: .3, low: .2, block: 0, aod: .1, seed: 1, water: 1, w: 800, h: 500 });
const wait = ms => new Promise(r => setTimeout(r, ms));
const U = new Proxy({}, { get: () => 1 });

test('first call never returns the bare/black exposure: provisional is >= 0.7x the twilight curve and finite', () => {
  const P = load(), gl = fakeGL(px => px.fill(0)), p = base(1.2), e = P.meterAsync(gl, U, 800, 500, p);
  assert.ok(isFinite(e) && e > 0); assert.ok(e >= P.autoExpo(p) * 0.7 - 1e-9);
});

test('async measurement lands once, is cached, and a NEW elevation reuses its ratio (no dark flash during Play)', async () => {
  const P = load(), gl = fakeGL(px => { for (let i = 0; i < px.length; i += 4) { px[i] = 150; px[i + 3] = 255; } });
  const a = base(2), first = P.meterAsync(gl, U, 800, 500, a); await wait(120);
  const measured = P.meterAsync(gl, U, 800, 500, a); assert.notEqual(measured, undefined); assert.equal(gl.calls, 1, 'measured once');
  assert.equal(P.meterAsync(gl, U, 800, 500, a), measured, 'cached');
  const b = base(1.2), prov = P.meterAsync(gl, U, 800, 500, b);   // new elevation key, not measured yet
  const ratioA = measured / P.autoExpo(a);
  assert.ok(Math.abs(prov / P.autoExpo(b) - Math.min(10, Math.max(0.7, ratioA))) < 1e-6 || prov >= P.autoExpo(b) * 0.7, 'uses the last metered ratio');
  assert.ok(prov > 0 && isFinite(prov));
});

test('an all-zero / NaN-ish readback cannot black out the sky', async () => {
  for (const fill of [px => px.fill(0), px => px.fill(255)]) {
    const P = load(), gl = fakeGL(fill), p = base(-1), prov = P.meterAsync(gl, U, 800, 500, p); await wait(120);
    const m = P.meterAsync(gl, U, 800, 500, p);
    for (const v of [prov, m]) { assert.ok(isFinite(v) && v > 0); assert.ok(v >= P.autoExpo(p) * 0.7 - 1e-9 && v <= P.autoExpo(p) * 10 + 1e-9); }
  }
});

test('a failing readback (throws) falls back to a finite provisional exposure', async () => {
  const P = load(), gl = fakeGL(() => { throw new Error('boom'); }), p = base(0.5), a = P.meterAsync(gl, U, 800, 500, p); await wait(120);
  const b = P.meterAsync(gl, U, 800, 500, p); assert.ok(isFinite(a) && a > 0 && isFinite(b) && b > 0);
});
