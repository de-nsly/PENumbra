#!/usr/bin/env node
/* ================================================================
   tools/harness/fill-matrix.mjs — golden fingerprint for the fill layers
   sweep.mjs covers the edge layers from 28 views at one scene's own
   settings; the fill layers' output instead turns on the SHADOW settings,
   so this solves a scene under a fixed matrix of shadow configurations
   (Flat shading — the harness has no WebGL buffer) at five views, and
   fingerprints every fill layer: the emitted path data's hash, its
   element count (hatch segments, arcs, polylines or marks), drawn length and
   coverage — the same record sweep.mjs writes, in the same file shape,
   so `sweep.mjs --diff` compares two of them. See
   docs/shading-types-plan.md §4.3.

     node tools/harness/fill-matrix.mjs tools/harness/fixtures/demo-fills.pen --out fills.json
     node tools/harness/fill-matrix.mjs pen_files/arches.pen --inject-fills --out fills.json
     node tools/harness/sweep.mjs --diff before.json after.json

   --inject-fills swaps the scene's own fill layers for the fixture set
   (fixture-defs.mjs), so a real scene is checked with the same layers as
   the fixture. Edge layers are switched off either way: nothing in the
   fill passes reads them, and they would only slow the solve.
   ================================================================ */
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { openScene, DEFAULT_VIEWPORT } from './app.mjs';
import { coverageCells, layerPathD, pathDLength, pathDToSegs } from './svg.mjs';
import { fixtureFillLayers } from './fixture-defs.mjs';
import { LAYER_TYPES } from '../../js/layers.js';
import { marksInDots } from '../../js/fill-emit.js';

const argv = process.argv.slice(2);
const pen = argv.find(a => !a.startsWith('--'));
const outAt = argv.indexOf('--out');
if (!pen || outAt < 0){
  console.error('usage: node tools/harness/fill-matrix.mjs <scene.pen> [--inject-fills] [--part i/n] --out fingerprint.json');
  process.exit(1);
}

/* The shadow configurations (§4.3 of the plan). Each sets all four
   toggles, so nothing is inherited from the scene. */
const CONFIGS = [
  { name: 'soft',       softShadows: true,  castShadows: false, groundShadow: false, invertShadows: false, horizon: false },
  { name: 'soft+cast',  softShadows: true,  castShadows: true,  groundShadow: false, invertShadows: false, horizon: false },
  { name: 'castOnly',   softShadows: false, castShadows: true,  groundShadow: false, invertShadows: false, horizon: false },
  { name: 'all',        softShadows: true,  castShadows: true,  groundShadow: true,  invertShadows: false, horizon: false },
  { name: 'all+invert', softShadows: true,  castShadows: true,  groundShadow: true,  invertShadows: true,  horizon: false },
  { name: 'groundOnly', softShadows: false, castShadows: false, groundShadow: true,  invertShadows: false, horizon: false },
  // The inverted ground fill stopping at the horizon (the Horizon toggle).
  { name: 'all+invert+horizon', softShadows: true, castShadows: true, groundShadow: true, invertShadows: true, horizon: true },
];
// The scene's own camera plus three of sweep.mjs's views: one exact
// axis-aligned orthographic pole and two generic ones (one ortho, one
// perspective — sweep's own rule: theta < 200° is ortho) — and a low
// perspective view just above the ground, the one view with the horizon
// on the page (what the Horizon toggle acts on).
const D = Math.PI/180;
const VIEWS = [
  { name: 'axis+Z',     theta: 0,      phi: 90*D,  pole: 0, ortho: true },
  { name: 'gen63_72',   theta: 63*D,   phi: 72*D,  pole: 0, ortho: true },
  { name: 'gen214_115', theta: 214*D,  phi: 115*D, pole: 0, ortho: false },
  { name: 'low40_81',   theta: 40*D,   phi: 81*D,  pole: 0, ortho: false },
];

const app = await openScene(pen, { viewport: DEFAULT_VIEWPORT });
if (argv.includes('--inject-fills'))
  app.layerList = [...app.layerList.filter(L => LAYER_TYPES[L.type].kind === 'edge'), ...fixtureFillLayers()];
for (const L of app.layerList) if (LAYER_TYPES[L.type].kind === 'edge') L.on = false;
const fillIds = app.layerList.filter(L => L.on && LAYER_TYPES[L.type].kind === 'fill').map(L => L.id);
if (!fillIds.length){ console.error('no enabled fill layers in ' + pen); process.exit(1); }
const views = [{ name: 'scene', theta: app.orbit.theta, phi: app.orbit.phi,
                 pole: app.orbit.exactPole, ortho: !!app.scene.camera.ortho }, ...VIEWS];

// A layer's element count: hatch segments from the worker, circle arcs as
// pieces (Circles, or an `arcs` payload — Halftone), a `paths` payload
// (the Isolines, the Flow types, Scribble) as polylines, a `dots` payload
// (Stipple) as marks.
const elements = (m, k) => (m.circlePatternSegs && m.circlePatternSegs[k]) ? m.circlePatternSegs[k].length
  : (m.fills && m.fills[k] && m.fills[k].pieces) ? m.fills[k].pieces.length
  : (m.fills && m.fills[k] && m.fills[k].starts) ? m.fills[k].starts.length
  : (m.fills && m.fills[k] && (m.fills[k].circles || m.fills[k].strokes)) ? marksInDots(m.fills[k])
  : (m.groups[k] ? m.groups[k].length/4 : 0);

// --part i/n: only every n-th configuration from the i-th, so verify-golden
// can solve one matrix in n processes side by side and merge their views.
const partAt = argv.indexOf('--part');
const [part, parts] = partAt >= 0 ? argv[partAt+1].split('/').map(Number) : [0, 1];
const configs = CONFIGS.filter((c, i) => i % parts === part);

const out = { scene: pen, vp: DEFAULT_VIEWPORT, fills: fillIds, views: {} };
for (const cfg of configs){
  for (const [id, val] of Object.entries(cfg)) if (id !== 'name') app.setControl(id, val);
  for (const v of views){
    app.setProjMode(v.ortho ? 'ortho' : 'persp');
    app.orbit.theta = v.theta; app.orbit.phi = v.phi; app.orbit.exactPole = v.pole;
    app.orbit.apply();
    const m = app.generate();
    const mmToPx = 1/app.computePaperLayout({ w: m.w, h: m.h }).scale;
    const rec = {}, everything = [];
    for (const k of fillIds){
      const d = layerPathD(m, k, { mmToPx });
      const segs = pathDToSegs(d);
      for (const v of segs) everything.push(v);   // not push(...segs): a Stipple layer's segments overflow the call stack
      rec[k] = { hash: createHash('sha1').update(d).digest('hex').slice(0, 12),
                 segs: elements(m, k), len: +pathDLength(d).toFixed(4), cov: coverageCells(segs).size };
    }
    // Hitting the fill cap changes what the layers hold; recorded so a
    // change that only moves the cap point still shows up. ('capped' is
    // Hatch's own flag, the record's original meaning; a layer of another
    // type that capped adds its id.)
    const capped = [m.counts.hatchCapped ? 'capped' : '', ...Object.keys(m.counts.fillCapped || {})].filter(Boolean);
    rec._all = { hash: capped.length ? capped.join('+') : '-', segs: 0, len: 0, cov: coverageCells(everything).size };
    out.views[cfg.name + '|' + v.name] = rec;
    process.stdout.write('.');
  }
}
writeFileSync(argv[outAt+1], JSON.stringify(out, null, 1));
console.log('\n' + configs.length + ' configs x ' + views.length + ' views x ' + fillIds.length + ' fill layers -> ' + argv[outAt+1]);
