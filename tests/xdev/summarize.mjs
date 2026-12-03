#!/usr/bin/env node
// Usage: node summarize.mjs <results-dir> [--expect p1,p2,...] [--title "..."] [--json out.json]
// Merges every <project>.json under <results-dir> (recursively, so downloaded artifact folders work)
// into one markdown report on stdout. Exit code 1 if any check failed or an expected project is missing.
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const dir = args[0] && !args[0].startsWith('--') ? args[0] : 'results';
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const expected = (opt('--expect') || '').split(',').filter(Boolean);
const title = opt('--title') || 'Afterglow cross-device results';
const jsonOut = opt('--json');

const walk = (d) => fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]) : [];
const files = walk(dir);
const projects = {};
for (const f of files) {
  if (!f.endsWith('.json') || /\.(console|longtasks)\.json$|playwright-report|summary\.json$/.test(f)) continue;
  try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); if (j.project && j.results) projects[j.project] = j; } catch { /* ignore */ }
}
const side = (project, kind) => { const f = files.find((x) => x.endsWith(`${project}.${kind}.json`)); try { return f ? JSON.parse(fs.readFileSync(f, 'utf8')) : null; } catch { return null; } };

const order = expected.length ? expected : Object.keys(projects);
const checkIds = ['1-sky', '2a-map-tap', '2b-map-pan', '2c-map-pinch', '3-location', '4-waves', '5-console', '6-long-tasks'];
const short = { '1-sky': '1 sky', '2a-map-tap': '2a tap', '2b-map-pan': '2b pan', '2c-map-pinch': '2c pinch', '3-location': '3 spot', '4-waves': '4 waves', '5-console': '5 console', '6-long-tasks': '6 stalls' };
const icon = { pass: '✅', fail: '❌', warn: '⚠️', skip: '➖', blocked: '🧊', none: '❓' };
let failed = 0;
const lines = [];
lines.push(`## ${title}`, '');
const label = Object.values(projects).map((p) => p.label).find(Boolean);
if (label) lines.push(`Ref under test: \`${label}\``, '');
lines.push('| Environment | ' + checkIds.map((c) => short[c]).join(' | ') + ' |', '|---|' + checkIds.map(() => ':-:').join('|') + '|');
const fails = [];
for (const name of order) {
  const p = projects[name];
  if (!p) { failed++; lines.push(`| **${name}** | ` + checkIds.map(() => icon.none).join(' | ') + ' |'); fails.push({ env: name, id: 'all', detail: 'no result file: the job crashed, timed out or never started' }); continue; }
  const by = Object.fromEntries(p.results.map((r) => [r.id, r]));
  lines.push(`| **${name}** | ` + checkIds.map((c) => icon[by[c]?.status || 'none']).join(' | ') + ' |');
  for (const r of p.results) if (r.status === 'fail' || r.status === 'blocked') { failed++; fails.push({ env: name, id: r.id, detail: r.detail, shot: r.shot }); }
}
lines.push('', '✅ pass · ⚠️ pass with warning · ❌ fail · 🧊 not attempted because the page was frozen (counts as failed) · ❓ not run', '');
if (fails.length) {
  lines.push('### Failures', '', '| Environment | Check | What went wrong |', '|---|---|---|');
  for (const f of fails) lines.push(`| ${f.env} | ${f.id} | ${String(f.detail).replace(/\|/g, '\\|').replace(/\n/g, ' ')} |`);
  lines.push('');
} else lines.push('### All checks passed', '');

lines.push('<details><summary>Every check, with detail</summary>', '', '| Environment | Check | Status | Time | Detail |', '|---|---|---|---:|---|');
for (const name of order) for (const r of projects[name]?.results || []) lines.push(`| ${name} | ${r.id} | ${icon[r.status]} ${r.status} | ${(r.ms / 1000).toFixed(1)}s | ${String(r.detail).replace(/\|/g, '\\|').replace(/\n/g, ' ')} |`);
lines.push('', '</details>', '');

// console errors across environments
const crit = new Map(), ign = new Map();
for (const name of order) {
  const c = side(name, 'console'); if (!c) continue;
  for (const r of c.critical) { const k = `${r.kind}: ${r.text}`; crit.set(k, [...(crit.get(k) || []), `${name}${r.count > 1 ? ' x' + r.count : ''}`]); }
  for (const r of c.ignored) { const k = `${r.kind}: ${r.reason || ''}`; ign.set(k, (ign.get(k) || 0) + (r.count || 1)); }
}
if (crit.size) { lines.push('### Critical console / request errors', ''); for (const [k, v] of crit) lines.push(`- \`${k.slice(0, 300)}\` — ${[...new Set(v)].join(', ')}`); lines.push(''); }
if (ign.size) { lines.push('<details><summary>Ignored console noise (known third-party / optional)</summary>', ''); for (const [k, v] of ign) lines.push(`- ${v}× ${k}`); const any = Object.values(projects)[0]; if (any?.noiseIgnored) { lines.push('', 'Ignore rules:'); any.noiseIgnored.forEach((n) => lines.push(`- ${n}`)); } lines.push('', '</details>', ''); }

const lt = order.map((n) => [n, side(n, 'longtasks')]).filter(([, l]) => l);
if (lt.length) { lines.push('### Main-thread stalls ≥ 200 ms', '', '| Environment | Count | Worst | Total |', '|---|---:|---:|---:|'); for (const [n, l] of lt) lines.push(`| ${n} | ${l.length} | ${l[0]?.dur ?? 0} ms | ${(l.reduce((s, a) => s + a.dur, 0) / 1000).toFixed(1)} s |`); lines.push(''); }

console.log(lines.join('\n'));
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify({ title, label, failed, projects: Object.fromEntries(order.map((n) => [n, projects[n] ? Object.fromEntries(projects[n].results.map((r) => [r.id, { status: r.status, detail: r.detail }])) : null])) }, null, 1));
process.exit(failed ? 1 : 0);
