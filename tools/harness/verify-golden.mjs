#!/usr/bin/env node
/* ================================================================
   tools/harness/verify-golden.mjs — "did this change alter any output?"
   Re-runs every golden capture and compares against tools/harness/golden.
   Per scene (SCENES below), any of:
     · sweep       sweep.mjs fingerprint — 28 views x the edge layers
                   (+ Curves when the model has curves) — golden/<name>.json
     · combined    one combined SVG of the listed layers at the scene's own
                   camera and settings, by SHA-256 — golden/combined-sha256.txt
     · fills       fill-matrix.mjs fingerprint — every fill layer under six
                   shadow configurations x 4 views — golden/fills-<name>.json
   Diffs go through sweep.mjs --diff. Exit code 0 only when nothing moved.
   pen_files/ is local and untracked: a scene there that is missing is
   reported and skipped; the fixtures/ scenes are committed and always run.

     node tools/harness/verify-golden.mjs
     node tools/harness/verify-golden.mjs --capture-missing   # write goldens that don't exist yet
     node tools/harness/verify-golden.mjs --recapture-hashes  # rewrite combined-sha256.txt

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
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
const recaptureHashes = process.argv.includes('--recapture-hashes');
const captureMissing = process.argv.includes('--capture-missing');

const node = (script, args) =>
  execFileSync(process.execPath, [path.join(HERE, script), ...args], { cwd: REPO, encoding: 'utf8' });
const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex');

const tmp = mkdtempSync(path.join(tmpdir(), 'penumbra-golden-'));
let failed = false;
const hashFile = path.join(GOLDEN, 'combined-sha256.txt');
const hashLines = existsSync(hashFile) ? readFileSync(hashFile, 'utf8').split('\n').filter(l => l.trim()) : [];
const expectedHash = svg => { const l = hashLines.map(l => l.trim().split(/\s+\*?/)).find(([, f]) => f === svg); return l ? l[0] : null; };
const newHashLines = [];

/* One fingerprint check: capture to tmp, then diff against the golden — or,
   with --capture-missing and no golden yet, adopt the capture as it. */
function fingerprint(label, script, args, goldenName){
  const after = path.join(tmp, goldenName);
  node(script, [...args, '--out', after]);
  const golden = path.join(GOLDEN, goldenName);
  if (!existsSync(golden)){
    if (captureMissing){ copyFileSync(after, golden); console.log(`${label}: captured new golden ${goldenName}`); }
    else { failed = true; console.log(`${label}: no golden ${goldenName} (run with --capture-missing to create it)`); }
    return;
  }
  const diff = node('sweep.mjs', ['--diff', golden, after]);
  const changed = /changed\s*:\s*(\d+)/.exec(diff);
  const nChanged = changed ? +changed[1] : NaN;
  const lost = /coverage lost/.test(diff) && !/no per-layer coverage lost anywhere/.test(diff);
  if (nChanged !== 0 || lost){ failed = true; console.log(`${label}: CHANGED\n` + diff); }
  else console.log(`${label}: identical (${/identical:\s*(\d+)/.exec(diff)[1]} pairs)`);
}

for (const scene of SCENES){
  if (!existsSync(path.join(REPO, scene.arg)) && scene.arg !== 'demo'){
    console.log(`[${scene.name}] ${scene.arg} not present locally — skipped`);
    continue;
  }
  if (scene.sweep) fingerprint(`[${scene.name}] sweep`, 'sweep.mjs', [scene.arg], scene.name + '.json');
  if (scene.fills) fingerprint(`[${scene.name}] fills`, 'fill-matrix.mjs', [scene.arg, ...scene.fills], 'fills-' + scene.name + '.json');

  if (scene.combined){
    const outDir = path.join(tmp, scene.name + '-svg');
    node('run.mjs', [scene.arg, '--combined', '--on', scene.combined, '--layers', scene.combined, '--out', outDir]);
    const svg = readdirSync(outDir).find(f => f.endsWith('.svg'));
    const hash = sha256(path.join(outDir, svg));
    newHashLines.push(`${hash} *${svg}`);
    const expected = expectedHash(svg);
    if (recaptureHashes) continue;
    if (!expected){
      if (captureMissing){ hashLines.push(`${hash} *${svg}`); console.log(`[${scene.name}] combined svg: captured new hash (${svg})`); }
      else { failed = true; console.log(`[${scene.name}] combined svg: no golden hash for ${svg} (run with --capture-missing)`); }
    }
    else if (expected !== hash){ failed = true; console.log(`[${scene.name}] combined svg: HASH CHANGED (${svg})`); }
    else console.log(`[${scene.name}] combined svg: identical`);
  }
}

if (recaptureHashes){
  writeFileSync(hashFile, newHashLines.join('\n') + '\n');
  console.log('re-captured combined-sha256.txt');
} else if (captureMissing){
  writeFileSync(hashFile, hashLines.join('\n') + '\n');
}
console.log(failed ? '\nRESULT: OUTPUT CHANGED' : '\nRESULT: all golden outputs identical');
process.exit(failed ? 1 : 0);
