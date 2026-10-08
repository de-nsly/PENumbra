/* ================================================================
   tools/harness/fixture-defs.mjs — what the committed fixtures contain
   The one definition of the harness's own test scenes, so the files in
   fixtures/ (written by make-fixtures.mjs) and the scenes fill-matrix.mjs
   injects layers into can never drift apart. See
   docs/shading-types-plan.md §4.2.

   fixtureFillLayers() — the fill layers every fill fixture solves: two
     hatch layers at the default angles/thresholds, a third past 180° with
     its own spacing (the range the version-1 migration relies on), Circles
     at the page centre, and a second Circles layer off-centre with its own
     spacing, so two circles passes solve in one generate; then one Hatch
     and one Circles layer with Tone: uniform; then two Isolines layers
     (the default vertical axis with lighting; X, uniform, with an offset);
     then two Flow layers with fixed seeds (the light field with lighting;
     the camera field, uniform, at an angle); then two Stipple layers with
     fixed seeds (circle marks with lighting; strokes along the camera
     field, uniform); then two Halftone layers (the defaults with
     lighting; a coarser grid, uniform, off-centre and turned); then two
     Scribble layers with fixed seeds (the defaults with lighting;
     uniform, Turn 0, straight, a longer jump); then two Flow layers traced
     on the surface with fixed seeds (the light field with lighting; the X
     axis field, uniform, at an angle, Stop at creases off); then two more
     Isolines layers along the other Directions (the light with lighting;
     the camera, uniform, with an offset); then two Curvature layers with
     fixed seeds (Across with lighting; Along, uniform, at an angle, Stop at
     creases off); then two Noise layers with fixed seeds (the defaults with
     lighting; a finer Scale, uniform, at an angle, Stop at creases off).
   curvesObj() — the demo mesh (torus on a pedestal, built exactly as the
     worker's demoSoup builds it) as OBJ text, plus `l` polylines for the
     Curves layers: a helix lying on the torus surface (Surface tolerance),
     a ring around the torus (in front of it on one side, hidden behind it
     on the other: kh), and a vertical line through the torus hole.
   ================================================================ */
import './app-env.mjs';   // first: the app modules need their globals at import time
import { LAYER_TYPES, defaultLayers, newFillLayer } from '../../js/layers.js';
import { DEMO_CAMERA, DEMO_SETTINGS } from './app.mjs';

export function fixtureFillLayers(){
  return [
    newFillLayer('hatch',   'h1', { on: true, angleDeg: 45,  threshold: 0.92 }),
    newFillLayer('hatch',   'h2', { on: true, angleDeg: 135, threshold: 0.45 }),
    newFillLayer('hatch',   'f1', { on: true, angleDeg: 217, minSpacing: 0.6, maxSpacing: 5, threshold: 0.7 }),
    newFillLayer('circles', 'cr', { on: true }),
    newFillLayer('circles', 'f2', { on: true, centerX: 40, centerY: -30, minSpacing: 1.5, maxSpacing: 9, threshold: 0.6 }),
    // Tone: uniform (plan §3.3) — the whole visible surface at Min spacing.
    newFillLayer('hatch',   'f3', { on: true, tone: 'uniform', angleDeg: 100, minSpacing: 2 }),
    newFillLayer('circles', 'f4', { on: true, tone: 'uniform', centerX: -50, centerY: 60, minSpacing: 2.5 }),
    // Isolines (plan §6): the default axis with lighting, and another axis,
    // uniform, with the levels moved by an offset.
    newFillLayer('isolines', 'f5', { on: true }),
    newFillLayer('isolines', 'f6', { on: true, tone: 'uniform', axis: 'x', offset: 0.5, minSpacing: 2 }),
    // Flow (plan §7), each with a fixed seed: the default light field with
    // lighting, and the camera field, uniform, turned by an angle.
    newFillLayer('flow',     'f7', { on: true, seed: 1 }),
    newFillLayer('flow',     'f8', { on: true, tone: 'uniform', field: 'camera', angleDeg: 30, minSpacing: 1.5, seed: 7 }),
    // Stipple (plan §8), each with a fixed seed: circle marks with lighting
    // (big enough rings to be clipped at the outline), and stroke marks along
    // the camera field, uniform.
    newFillLayer('stipple',  'f9',  { on: true, minSpacing: 1, radius: 0.4, seed: 1 }),
    newFillLayer('stipple',  'f10', { on: true, tone: 'uniform', shape: 'stroke', strokeDir: 'field', field: 'camera', length: 1.5, minSpacing: 1.5, seed: 3 }),
    // Halftone (plan §9): the defaults with lighting, and a coarser grid,
    // uniform, off-centre, at another angle with bigger dots and Stop at
    // creases off. Rings are spaced by the pen's width: the default
    // library's p5.
    newFillLayer('halftone', 'f11', { on: true }),
    newFillLayer('halftone', 'f12', { on: true, tone: 'uniform', centerX: 30, centerY: -20, angleDeg: 15, pitch: 3, maxDot: 0.7, creaseStop: false }),
    // Scribble (plan §10), each with a fixed seed: the defaults with
    // lighting (smoothed, Turn 1), and the other side of every choice —
    // uniform, plain nearest neighbour, straight, a longer jump, Stop at
    // creases off.
    newFillLayer('scribble', 'f13', { on: true, seed: 1 }),
    newFillLayer('scribble', 'f14', { on: true, tone: 'uniform', minSpacing: 1.2, maxJump: 4, turn: 0, smooth: false, creaseStop: false, seed: 5 }),
    // Flow traced on the surface (plan §11), each with a fixed seed: the
    // light field with lighting, and the X axis field, uniform, turned by an
    // angle, Stop at creases off.
    newFillLayer('flow',     'f15', { on: true, traceIn: 'surface', seed: 1 }),
    newFillLayer('flow',     'f16', { on: true, traceIn: 'surface', tone: 'uniform', field: 'axis', axis: 'x', angleDeg: 20, minSpacing: 1.5, creaseStop: false, seed: 7 }),
    // Isolines along the other two Directions (plan §12): the light with
    // lighting, and the camera, uniform, with an offset.
    newFillLayer('isolines', 'f17', { on: true, field: 'light' }),
    newFillLayer('isolines', 'f18', { on: true, tone: 'uniform', field: 'camera', offset: 0.3, minSpacing: 1.5 }),
    // Curvature (plan §12), each with a fixed seed: Across with lighting,
    // and Along, uniform, turned by an angle, Stop at creases off. Both in
    // screen mode: surface mode reads the same field (faceDir3), and its
    // tracer is f15/f16's.
    newFillLayer('curvature', 'f19', { on: true, seed: 1 }),
    newFillLayer('curvature', 'f20', { on: true, tone: 'uniform', direction: 'along', angleDeg: 20, minSpacing: 1.5, creaseStop: false, seed: 7 }),
    // Noise (plan §12), each with a fixed seed: the defaults with lighting,
    // and a finer Scale, uniform, turned by an angle, Stop at creases off.
    newFillLayer('noise',     'f21', { on: true, seed: 1 }),
    newFillLayer('noise',     'f22', { on: true, tone: 'uniform', scale: 15, angleDeg: 30, minSpacing: 1.5, creaseStop: false, seed: 7 }),
  ];
}
export const FIXTURE_FILL_IDS = fixtureFillLayers().map(L => L.id);

// Every edge layer at its default pen/dash, switched per `on` (id -> bool).
function edgeLayers(on){
  return defaultLayers().filter(L => LAYER_TYPES[L.type].kind === 'edge')
    .map(L => ({ ...L, on: !!on[L.id] }));
}

export function curvesObj(){
  const out = ['# PENumbra harness fixture: the demo mesh plus curves (tools/harness/fixture-defs.mjs)'];
  const verts = [];
  const vert = p => { verts.push(p); out.push('v ' + p.map(n => +n.toFixed(6)).join(' ')); return verts.length; };
  // torus: R=1, r=0.42, axis Y, centre height TY — demoSoup's own parametrisation
  const R = 1.0, r = 0.42, NU = 30, NV = 15, TY = 0.35;
  const tIdx = [];
  for (let i = 0; i < NU; i++){
    tIdx.push([]);
    for (let j = 0; j < NV; j++){
      const th = i/NU*2*Math.PI, ph = j/NV*2*Math.PI, w = R + r*Math.cos(ph);
      tIdx[i].push(vert([w*Math.cos(th), r*Math.sin(ph)+TY, w*Math.sin(th)]));
    }
  }
  const t = (i, j) => tIdx[i % NU][j % NV];
  // demoSoup's quad(p0,p1,p2,p3) is the fan (p0,p1,p2)+(p0,p2,p3) — the same
  // triangles the OBJ parser fans a quad face into.
  for (let i = 0; i < NU; i++) for (let j = 0; j < NV; j++)
    out.push('f ' + [t(i,j), t(i,j+1), t(i+1,j+1), t(i+1,j)].join(' '));
  // pedestal box
  const hx = 1.55, y0 = -0.62, y1 = -0.28, hz = 1.55;
  const A = vert([-hx,y0,-hz]), B = vert([hx,y0,-hz]), C = vert([hx,y0,hz]), D = vert([-hx,y0,hz]);
  const E = vert([-hx,y1,-hz]), F = vert([hx,y1,-hz]), G = vert([hx,y1,hz]), H = vert([-hx,y1,hz]);
  for (const q of [[A,B,C,D],[H,G,F,E],[E,F,B,A],[F,G,C,B],[G,H,D,C],[H,E,A,D]]) out.push('f ' + q.join(' '));
  // curves
  const poly = pts => out.push('l ' + pts.map(vert).join(' '));
  const helix = [];
  for (let k = 0; k <= 420; k++){
    const th = k/420*2*Math.PI, ph = 7*th, w = R + r*Math.cos(ph);
    helix.push([w*Math.cos(th), r*Math.sin(ph)+TY, w*Math.sin(th)]);
  }
  poly(helix);
  const ring = [];
  for (let k = 0; k <= 96; k++){ const a = k/96*2*Math.PI; ring.push([1.75*Math.cos(a), TY, 1.75*Math.sin(a)]); }
  poly(ring);
  const stem = [];
  for (let k = 0; k <= 8; k++) stem.push([0, y1 + (1.4 - y1)*k/8, 0]);
  poly(stem);
  return out.join('\n') + '\n';
}

// The two fixture scenes, as .pen (version 2) objects — the same fields a
// browser save writes that the loader reads, so they also open in the app.
export function curvesScene(){
  return {
    penumbraScene: 2, appVersion: 'harness-fixture',
    model: { name: 'curves.obj', zUp: false, dataB64: Buffer.from(curvesObj(), 'utf8').toString('base64') },
    camera: { ...DEMO_CAMERA, target: DEMO_CAMERA.target.slice() },
    settings: { ...DEMO_SETTINGS, curveSurfTol: '0.005' },
    layers: edgeLayers({ sv: true, sh: true, cv: true, ch: true, kv: true, kh: true }),
  };
}
export function demoFillsScene(){
  return {
    penumbraScene: 2, appVersion: 'harness-fixture',
    model: { demo: true },
    camera: { ...DEMO_CAMERA, target: DEMO_CAMERA.target.slice() },
    settings: { ...DEMO_SETTINGS },
    layers: [...edgeLayers({}), ...fixtureFillLayers()],
  };
}
