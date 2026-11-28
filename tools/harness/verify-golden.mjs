#!/usr/bin/env node
/* ================================================================
   tools/harness/verify-golden.mjs — "did this change alter any output?"
   Re-runs every golden capture and compares against tools/harness/golden.
   Per scene (SCENES below), any of:
     · sweep       sweep.mjs fingerprint — 28 views x the edge layers
                   (+ Curves when the model has curves) — golden/<name>.json
     · combined    one combined SVG of the listed layers at the scene's own
                   camera and settings, by SHA-256 — golden/combined-sha256.txt
     · fills       fill-matrix.mjs fingerprint — every fill layer under its
                   shadow configurations x views — golden/fills-<name>.json
   Diffs go through sweep.mjs --diff. Exit code 0 only when nothing moved.
   pen_files/ is local and untracked: a scene there that is missing is
   reported and skipped; the fixtures/ scenes are committed and always run.

     node tools/harness/verify-golden.mjs
     node tools/harness/verify-golden.mjs --jobs 4             # at most 4 solves at once
     node tools/harness/verify-golden.mjs --capture-missing    # write goldens that don't exist yet
     node tools/harness/verify-golden.mjs --recapture-hashes   # rewrite combined-sha256.txt

   Every capture is its own node process, and they run side by side: a fill
   matrix is split into FILL_PARTS processes, each solving every n-th shadow
   configuration (fill-matrix --part i/n), merged back into one fingerprint
   before the diff.
   --jobs caps how many run at once; the default is one per core, fewer when
   free memory is short (a solve can hold well over a gigabyte). Results are
   reported in the same order whatever finishes first.

   --capture-missing never overwrites an existing golden, so adding coverage
   can't hide a changed output. To re-capture after an INTENDED output
   change, write the fingerprints explicitly, in their own commit:
     node tools/harness/sweep.mjs demo --out tools/harness/golden/demo.json
     node tools/harness/sweep.mjs pen_files/arches.pen --out tools/harness/golden/arches.json
     node tools/harness/sweep.mjs tools/harness/fixtures/curves.pen --out tools/harness/golden/curves.json
     node tools/harness/fill-matrix.mjs tools/harness/fixtures/demo-fills.pen --out tools/harness/golden/fills-demo-fills.json
     node tools/harness/fill-matrix.mjs pen_files/arches.pen --inject-fills --out tools/harness/golden/fills-arches.json
     node tools/harness/verify-golden.mjs --recapture-hashes
   ================================================================ */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { availableParallelism, freemem, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const GOLDEN = path.join(HERE, 'golden');
const EDGES = 'so,iv,ih,sv,sh,cv,ch';
/* sweep: run the sweep. combined: the layer list for the combined SVG (the
   file name, and so the hash key, is built from it). fills: run the fill
   matrix, with these extra arguments. */
const SCENES = [
  { name: 'demo',       arg: 'demo',                                  sweep: true, combined: EDGES + ',h1,h2,h3' },
  { name: 'arches',     arg: 'pen_files/arches.pen',                  sweep: true, combined: EDGES + ',h1,h2,h3', fills: ['--inject-fills'] },
  { name: 'curves',     arg: 'tools/harness/fixtures/curves.pen',     sweep: true, combined: EDGES + ',kv,kh' },
  { name: 'demo-fills', arg: 'tools/harness/fixtures/demo-fills.pen', fills: [] },
];
const argv = process.argv.slice(2);
const recaptureHashes = argv.includes('--recapture-hashes');
const captureMissing = argv.includes('--capture-missing');
const PER_SOLVE_BYTES = 2e9;    // what one capture process may hold, for the default --jobs
const FILL_PARTS = 7;           // processes per fill matrix (fill-matrix --part i/n)
const jobsAt = argv.indexOf('--jobs');
const JOBS = jobsAt >= 0 ? Math.max(1, +argv[jobsAt + 1] || 1)
  : Math.max(1, Math.min(availableParallelism(), Math.floor(freemem() / PER_SOLVE_BYTES)));

// One node script as its own process; resolves with its stdout.
const node = (script, args) => new Promise((resolve, reject) =>
  execFile(process.execPath, [path.join(HERE, script), ...args],
    { cwd: REPO, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 },
    (err, stdout, stderr) => err ? reject(new Error(`${script} ${args.join(' ')}\n${stderr || err.message}`)) : resolve(stdout)));
// A pool: f(task) for every task, at most JOBS at a time.
let running = 0;
const queue = [];
const limited = f => new Promise((resolve, reject) => {
  const go = () => { running++; f().then(resolve, reject).finally(() => { running--; if (queue.length) queue.shift()(); }); };
  if (running < JOBS) go(); else queue.push(go);
});
const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex');

const tmp = mkdtempSync(path.join(tmpdir(), 'penumbra-golden-'));
const hashFile = path.join(GOLDEN, 'combined-sha256.txt');
const hashLines = existsSync(hashFile) ? readFileSync(hashFile, 'utf8').split('\n').filter(l => l.trim()) : [];
const expectedHash = svg => { const l = hashLines.map(l => l.trim().split(/\s+\*?/)).find(([, f]) => f === svg); return l ? l[0] : null; };

/* One fingerprint check: the capture (already written to `after`) against
   its golden — or, with --capture-missing and no golden yet, adopted as it.
   Returns { lines, failed }. */
async function compare(label, after, goldenName){
  const golden = path.join(GOLDEN, goldenName);
  if (!existsSync(golden)){
    if (captureMissing){ copyFileSync(after, golden); return { lines: [`${label}: captured new golden ${goldenName}`], failed: false }; }
    return { lines: [`${label}: no golden ${goldenName} (run with --capture-missing to create it)`], failed: true };
  }
  const diff = await limited(() => node('sweep.mjs', ['--diff', golden, after]));
  const changed = /changed\s*:\s*(\d+)/.exec(diff);
  const nChanged = changed ? +changed[1] : NaN;
  const lost = /coverage lost/.test(diff) && !/no per-layer coverage lost anywhere/.test(diff);
  if (nChanged !== 0 || lost) return { lines: [`${label}: CHANGED\n` + diff], failed: true };
  return { lines: [`${label}: identical (${/identical:\s*(\d+)/.exec(diff)[1]} pairs)`], failed: false };
}
async function sweepCheck(scene){
  const after = path.join(tmp, scene.name + '.json');
  await limited(() => node('sweep.mjs', [scene.arg, '--out', after]));
  return compare(`[${scene.name}] sweep`, after, scene.name + '.json');
}
// The fill matrix, one process per shadow configuration, merged.
async function fillsCheck(scene){
  const parts = await Promise.all([...Array(FILL_PARTS).keys()].map(async i => {
    const out = path.join(tmp, `fills-${scene.name}.${i}.json`);
    await limited(() => node('fill-matrix.mjs', [scene.arg, ...scene.fills, '--part', i + '/' + FILL_PARTS, '--out', out]));
    return JSON.parse(readFileSync(out, 'utf8'));
  }));
  const merged = { ...parts[0], views: Object.assign({}, ...parts.map(p => p.views)) };
  const after = path.join(tmp, `fills-${scene.name}.json`);
  writeFileSync(after, JSON.stringify(merged, null, 1));
  return compare(`[${scene.name}] fills`, after, 'fills-' + scene.name + '.json');
}
async function combinedCheck(scene){
  const outDir = path.join(tmp, scene.name + '-svg');
  await limited(() => node('run.mjs', [scene.arg, '--combined', '--on', scene.combined, '--layers', scene.combined, '--out', outDir]));
  const svg = readdirSync(outDir).find(f => f.endsWith('.svg'));
  const hash = sha256(path.join(outDir, svg));
  const line = `${hash} *${svg}`;
  if (recaptureHashes) return { lines: [], failed: false, line };
  const expected = expectedHash(svg);
  if (!expected){
    if (captureMissing){ hashLines.push(line); return { lines: [`[${scene.name}] combined svg: captured new hash (${svg})`], failed: false, line }; }
    return { lines: [`[${scene.name}] combined svg: no golden hash for ${svg} (run with --capture-missing)`], failed: true, line };
  }
  if (expected !== hash) return { lines: [`[${scene.name}] combined svg: HASH CHANGED (${svg})`], failed: true, line };
  return { lines: [`[${scene.name}] combined svg: identical`], failed: false, line };
}

const t0 = Date.now();
console.log(`running with up to ${JOBS} at once`);
const checks = [];
for (const scene of SCENES){
  if (!existsSync(path.join(REPO, scene.arg)) && scene.arg !== 'demo'){
    checks.push(Promise.resolve({ lines: [`[${scene.name}] ${scene.arg} not present locally — skipped`], failed: false }));
    continue;
  }
  if (scene.sweep) checks.push(sweepCheck(scene));
  if (scene.fills) checks.push(fillsCheck(scene));
  if (scene.combined) checks.push(combinedCheck(scene));
}
const results = await Promise.all(checks);
let failed = false;
for (const r of results){ for (const l of r.lines) console.log(l); if (r.failed) failed = true; }
if (recaptureHashes){
  writeFileSync(hashFile, results.filter(r => r.line).map(r => r.line).join('\n') + '\n');
  console.log('re-captured combined-sha256.txt');
} else if (captureMissing){
  writeFileSync(hashFile, hashLines.join('\n') + '\n');
}
console.log(`(${((Date.now() - t0) / 1000).toFixed(0)} s)`);
console.log(failed ? '\nRESULT: OUTPUT CHANGED' : '\nRESULT: all golden outputs identical');
process.exit(failed ? 1 : 0);
