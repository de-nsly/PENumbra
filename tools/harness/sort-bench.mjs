#!/usr/bin/env node
/* ================================================================
   tools/harness/sort-bench.mjs — checks and times the export's
   plot-order sort (sortSubpathsForPlot, js/path-model.js).
     · correctness: on small random sets (lines, cubics, closed loops,
       duplicates, collinear and single-point degenerate cases) the k-d
       tree search must pick exactly what a brute-force O(n²) greedy with the
       same tie-break picks, and every output subpath must be an input
       one, as-is or exactly reversed, each used once.
     · speed: large synthetic hatch-like and stroke-like sets, timed,
       with the pen-up travel before and after.
     · --svg <file>: also sorts every path's d in an SVG (a browser
       export, or run.mjs output) and reports the same numbers.

     node tools/harness/sort-bench.mjs [--svg file.svg]
   ================================================================ */
import { readFileSync } from 'node:fs';
import { emitPathD, parsePathD, reverseSubpath, sortSubpathsForPlot } from '../../js/path-model.js';

let seed = 1;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const pt = (w) => [+(rnd()*w).toFixed(2), +(rnd()*w).toFixed(2)];

function randomSet(n, w, kind){
  const out = [];
  for (let i = 0; i < n; i++){
    if (kind === 'point'){ out.push({ start: [5, 5], segs: [{ t: 'L', p: [5, 5] }], closed: false }); continue; }
    if (kind === 'collinear'){ const x = +(rnd()*w).toFixed(2); out.push({ start: [x, 3], segs: [{ t: 'L', p: [+(x + rnd()*4).toFixed(2), 3] }], closed: false }); continue; }
    if (kind === 'hatch'){ const s = pt(w); out.push({ start: s, segs: [{ t: 'L', p: [+(s[0] + 3).toFixed(2), +(s[1] + 1).toFixed(2)] }], closed: false }); continue; }
    const start = pt(w), segs = [];
    const k = 1 + Math.floor(rnd()*4);
    for (let j = 0; j < k; j++) segs.push(rnd() < 0.3 ? { t: 'C', c1: pt(w), c2: pt(w), p: pt(w) } : { t: 'L', p: pt(w) });
    out.push({ start, segs, closed: rnd() < 0.2 });
    if (rnd() < 0.05) out.push(out[out.length-1]);   // an exact duplicate now and then
  }
  return out;
}
const endOf = sp => sp.segs[sp.segs.length-1].p;
const d2 = (a, b) => (a[0]-b[0])**2 + (a[1]-b[1])**2;

// Brute-force reference: same greedy, same tie-break, no index.
function bruteSort(subpaths, from, allowReverse){
  const src = subpaths.filter(sp => sp.segs.length);
  const used = new Array(src.length).fill(false);
  const out = [];
  let cur = from;
  for (let step = 0; step < src.length; step++){
    let best = null;
    for (let i = 0; i < src.length; i++){
      if (used[i]) continue;
      const sp = src[i], cands = [[sp.start, 0]];
      const e = endOf(sp);
      if (allowReverse && !sp.closed && (e[0] !== sp.start[0] || e[1] !== sp.start[1])) cands.push([e, 1]);
      for (const [p, isEnd] of cands){
        const dd = d2(p, cur);
        if (!best || dd < best.dd || (dd === best.dd && (i < best.i || (i === best.i && isEnd < best.isEnd)))) best = { dd, i, isEnd };
      }
    }
    used[best.i] = true;
    const taken = best.isEnd ? reverseSubpath(src[best.i]) : src[best.i];
    out.push(taken);
    cur = endOf(taken);
  }
  return out;
}

function checkPermutation(input, output, allowReverse){
  const pool = new Map();
  const key = sp => emitPathD([sp]);
  for (const sp of input) pool.set(key(sp), (pool.get(key(sp)) || 0) + 1);
  for (const sp of output){
    let k = key(sp);
    if (!pool.get(k)){
      if (!allowReverse || sp.closed) return 'output subpath not in input';
      k = key(reverseSubpath(sp));
      if (!pool.get(k)) return 'output subpath not in input, even reversed';
    }
    pool.set(k, pool.get(k) - 1);
  }
  return output.length === input.length ? null : 'count changed ' + input.length + ' -> ' + output.length;
}
function travelOf(list){
  let t = 0;
  for (let i = 1; i < list.length; i++) t += Math.sqrt(d2(endOf(list[i-1]), list[i].start));
  return t;
}

let failed = false;
// 1 · correctness against the brute-force reference
let cases = 0;
for (const kind of ['mixed', 'hatch', 'collinear', 'point']){
  for (const n of [1, 2, 3, 17, 400, 1500]){
    for (const allowReverse of [true, false]){
      for (const from of [[0, 0], [50, 50], [-1000, 3]]){
        const input = randomSet(n, 100, kind);
        const got = sortSubpathsForPlot(input, from, allowReverse).subpaths;
        const want = bruteSort(input, from, allowReverse);
        const perm = checkPermutation(input, got, allowReverse);
        const same = got.length === want.length && got.every((sp, i) => emitPathD([sp]) === emitPathD([want[i]]));
        cases++;
        if (perm || !same){ failed = true; console.log(`FAIL ${kind} n=${n} rev=${allowReverse} from=${from}: ${perm || 'differs from brute force'}`); }
      }
    }
  }
}
console.log(`correctness: ${cases} cases ${failed ? 'with FAILURES' : 'all match brute force'}`);

// 2 · speed
function bench(label, input, allowReverse = true){
  const t0 = performance.now();
  const { subpaths, travel } = sortSubpathsForPlot(input, [0, 0], allowReverse);
  const ms = performance.now() - t0;
  const again = sortSubpathsForPlot(input, [0, 0], allowReverse).subpaths;
  const deterministic = emitPathD(again) === emitPathD(subpaths);
  const perm = checkPermutation(input.filter(sp => sp.segs.length), subpaths, allowReverse);
  if (perm || !deterministic){ failed = true; console.log(`FAIL ${label}: ${perm || 'not deterministic'}`); }
  console.log(`${label.padEnd(34)} ${String(input.length).padStart(7)} subpaths  ${ms.toFixed(0).padStart(5)} ms   travel ${travelOf(input.filter(sp => sp.segs.length)).toFixed(0).padStart(9)} -> ${travel.toFixed(0)}`);
}
bench('hatch-like, 100k, 300 wide', randomSet(100000, 300, 'hatch'));
bench('mixed strokes, 100k, 300 wide', randomSet(100000, 300, 'mixed'));
bench('mixed strokes, 100k, no reversal', randomSet(100000, 300, 'mixed'), false);
// Two dense clusters far apart with a sparse scatter: the late-stage case.
{
  const a = randomSet(50000, 20, 'hatch'), b = randomSet(50000, 20, 'hatch').map(sp => ({ ...sp,
    start: [sp.start[0] + 5000, sp.start[1] + 5000], segs: sp.segs.map(s => ({ t: 'L', p: [s.p[0] + 5000, s.p[1] + 5000] })) }));
  const scatter = randomSet(300, 5000, 'hatch');
  bench('two clusters + scatter, 100k', a.concat(scatter, b));
}
bench('collinear, 100k', randomSet(100000, 300, 'collinear'));

// 3 · a real SVG
const svgAt = process.argv.indexOf('--svg');
if (svgAt > 0){
  const text = readFileSync(process.argv[svgAt + 1], 'utf8');
  let i = 0;
  for (const m of text.matchAll(/\sd="([^"]*)"/g)){
    const subs = parsePathD(m[1]);
    if (subs.length > 1) bench('svg path #' + (i++), subs);
  }
}
console.log(failed ? '\nRESULT: FAILED' : '\nRESULT: ok');
process.exit(failed ? 1 : 0);
