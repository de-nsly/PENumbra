/* ================================================================
   tools/harness/svg.mjs — the main thread's half of the pipeline
   renderResult() (js/render-result.js) turns the worker's flat per-layer
   segment arrays into the actual <path> data that gets exported. For
   Contour (sv/sh) that is chainByRun -> mergeContourRunSplits ->
   splitSelfTouching -> simplifyCollinear; Silhouette (so/iv/ih) and
   Crease (cv/ch, and Curves kv/kh with it) each have their own chain path. All of those are pure
   geometry functions imported straight from the real module — if the
   app's chaining changes, the harness changes with it.

   Two emit modes:
     'chained' — what the app actually exports (post-chaining).
     'raw'     — one <path> subpath per worker segment, nothing joined.
                 Use this to tell "the worker never emitted it" apart
                 from "the chaining lost it".

   A Circles layer (m.circlePatternSegs) goes through fill-emit.js's
   appendArcLayerD — the function renderResult calls — with an empty
   texture stack, and so does an `arcs` payload in m.fills (Halftone's
   `pieces`); a newer fill type's `paths` payload (m.fills) through
   pathsFromPayload + appendPolylineD, the same pair, and a `dots` payload
   (Stipple) through appendDotsD; a Hatch layer's
   segments come out one subpath each, which is what renderResult writes
   for an empty stack too.
   ================================================================ */
import './app-env.mjs';   // first: the app modules need its globals at import time
import {
  chainByRun, mergeContourRunSplits, splitSelfTouching, simplifyCollinear,
  chainSegments, mergeAdjacentTouching, mergeCreaseScreenSpace, buildChainedPathD,
  SIMPLIFY_COLLINEAR_TOL, SIMPLIFY_FOLDBACK_TOL, trimTipFoldback,
  trimContourFoldbacks, dropRedundantContourSlivers,
  appendContourPathD, appendCreasePathD, appendPolylineD,
} from '../../js/chain.js';
import { appendArcLayerD, appendDotsD, pathsFromPayload } from '../../js/fill-emit.js';
import { LAYER_TYPES } from '../../js/layers.js';
export {
  chainByRun, mergeContourRunSplits, splitSelfTouching, simplifyCollinear,
  chainSegments, mergeAdjacentTouching, mergeCreaseScreenSpace, buildChainedPathD,
  SIMPLIFY_COLLINEAR_TOL, SIMPLIFY_FOLDBACK_TOL, trimTipFoldback,
  trimContourFoldbacks, dropRedundantContourSlivers,
  appendContourPathD, appendCreasePathD,
};

const CHAIN_LAYERS = { so:1, iv:1, ih:1 };
const SEQ_CHAIN_LAYERS = { cv:1, ch:1, kv:1, kh:1 };   // Crease, and Curves (chained like it)

/* The per-layer branch of renderResult's LAYERS loop, for one layer key —
   calling the same per-layer builders renderResult calls. Returns the layer's
   `d` string in solver-px units, exactly as the app would put it on the
   <path>. */
export function layerPathD(m, key, { mmToPx = 1, mode = 'chained' } = {}){
  const fill = m.fills && m.fills[key];
  // Circles' arcs, or an `arcs` payload in m.fills (Halftone's rings).
  const arcs = (m.circlePatternSegs && m.circlePatternSegs[key]) || (fill && fill.pieces);
  if (arcs){
    // No 'raw' form: the pieces are the worker's own arcs, with nothing
    // chained in between.
    const d = [];
    appendArcLayerD(d, arcs, [], { geometry: LAYER_TYPES.circles.geometry, mmToPx }, null);
    return d.join(' ');
  }
  if (fill && fill.pts){
    // A newer fill type's `paths` payload (Isolines): already whole
    // polylines from the worker, emitted one subpath each as renderResult
    // does for an empty texture stack. No 'raw' form either.
    const d = [];
    for (const { pts, closed } of pathsFromPayload(fill)) appendPolylineD(d, pts, closed, null);
    return d.join(' ');
  }
  if (fill && (fill.circles || fill.strokes)){
    // A `dots` payload (Stipple): one subpath per mark, as renderResult
    // writes it. No 'raw' form either.
    const d = [];
    appendDotsD(d, fill, null);
    return d.join(' ');
  }
  const segs = m.groups[key];
  if (!segs || !segs.length) return '';
  const d = [];
  if (mode === 'raw'){
    for (let i=0;i<segs.length;i+=4)
      d.push('M', segs[i].toFixed(2), segs[i+1].toFixed(2), 'L', segs[i+2].toFixed(2), segs[i+3].toFixed(2));
    return d.join(' ');
  }
  if (key === 'sv' || key === 'sh'){
    appendContourPathD(d, segs, m.runIds[key], m.seqs[key], m.counts && m.counts.contourAdjacency, null);
  } else if (CHAIN_LAYERS[key]){
    d.push(buildChainedPathD(segs, null, { tolMerge: 0.25 * mmToPx, foldbackAngleThreshDeg: 150 }));
  } else if (SEQ_CHAIN_LAYERS[key]){
    appendCreasePathD(d, segs, null);
  } else {
    for (let i=0;i<segs.length;i+=4){
      d.push('M', segs[i].toFixed(2), segs[i+1].toFixed(2), 'L', segs[i+2].toFixed(2), segs[i+3].toFixed(2));
    }
  }
  return d.join(' ');
}

/* Flattens a `d` string back into a flat [x0,y0,x1,y1,…] segment list.
   Use this, not m.groups[key], whenever you want to LOOK at what the app
   actually exports: the worker's raw segments and the emitted path differ by
   the whole chaining/merge/simplify tail, which is exactly where ink can go
   missing. A cubic Bézier (`C`, the Circles layer's arcs) is flattened
   into BEZIER_STEPS chords. */
const BEZIER_STEPS = 8;
function cubicAt(p0, c1, c2, p3, t){
  const u = 1 - t, a = u*u*u, b = 3*u*u*t, c = 3*u*t*t, e = t*t*t;
  return [a*p0[0] + b*c1[0] + c*c2[0] + e*p3[0], a*p0[1] + b*c1[1] + c*c2[1] + e*p3[1]];
}
export function pathDToSegs(d){
  const t = d.trim().split(/[\s,]+/);
  const out = [];
  let c = null, s = null;
  for (let i = 0; i < t.length;){
    if (t[i] === 'M'){ c = [+t[i+1], +t[i+2]]; s = c; i += 3; }
    else if (t[i] === 'L'){ const p = [+t[i+1], +t[i+2]]; out.push(c[0], c[1], p[0], p[1]); c = p; i += 3; }
    else if (t[i] === 'C'){
      const c1 = [+t[i+1], +t[i+2]], c2 = [+t[i+3], +t[i+4]], p = [+t[i+5], +t[i+6]];
      let q = c;
      for (let k = 1; k <= BEZIER_STEPS; k++){
        const r = k === BEZIER_STEPS ? p : cubicAt(c, c1, c2, p, k/BEZIER_STEPS);
        out.push(q[0], q[1], r[0], r[1]); q = r;
      }
      c = p; i += 7;
    }
    else if (t[i] === 'Z' || t[i] === 'z'){ out.push(c[0], c[1], s[0], s[1]); c = s; i += 1; }
    else i += 1;
  }
  return out;
}
/* Total drawn length of a `d` string, in its own units — `C` measured along
   the same chords pathDToSegs flattens it into. A stretch drawn twice counts
   twice. */
export function pathDLength(d){
  const t = d.trim().split(/[\s,]+/);
  let len = 0, c = null, s = null;
  for (let i = 0; i < t.length;){
    if (t[i] === 'M'){ c = [+t[i+1], +t[i+2]]; s = c; i += 3; }
    else if (t[i] === 'L'){ const p = [+t[i+1], +t[i+2]]; len += Math.hypot(p[0]-c[0], p[1]-c[1]); c = p; i += 3; }
    else if (t[i] === 'C'){
      const c1 = [+t[i+1], +t[i+2]], c2 = [+t[i+3], +t[i+4]], p = [+t[i+5], +t[i+6]];
      let q = c;
      for (let k = 1; k <= BEZIER_STEPS; k++){
        const r = k === BEZIER_STEPS ? p : cubicAt(c, c1, c2, p, k/BEZIER_STEPS);
        len += Math.hypot(r[0]-q[0], r[1]-q[1]); q = r;
      }
      c = p; i += 7;
    }
    else if (t[i] === 'Z' || t[i] === 'z'){ len += Math.hypot(s[0]-c[0], s[1]-c[1]); c = s; i += 1; }
    else i += 1;
  }
  return len;
}
/* Coverage as a set of marked cells on a fixed grid, NOT as clustered
   collinear intervals. Clustering was tried first and is actively misleading
   here: deciding which strokes lie on "the same line" is a greedy,
   seed-order-dependent judgment, and the strokes under test are 0.02-0.3px
   apart — precisely the regime where that judgment flips between two runs
   and reports ink as lost that is plainly still on the page. A grid has no
   such decision in it. Cells are 0.5px, comfortably above the separations
   that count as duplicate ink and below MIN_SEG, so two strokes a hair apart
   mark the same cells and removing one changes nothing. */
export const COV_CELL = 0.5;
export function coverageCells(segs){
  const cells = new Set();
  for (let i = 0; i < segs.length; i += 4){
    const x0 = segs[i], y0 = segs[i+1], x1 = segs[i+2], y1 = segs[i+3];
    const len = Math.hypot(x1-x0, y1-y0);
    const steps = Math.max(1, Math.ceil(len / (COV_CELL/2)));
    for (let s = 0; s <= steps; s++){
      const t = s/steps;
      const cx = Math.round((x0 + (x1-x0)*t) / COV_CELL);
      const cy = Math.round((y0 + (y1-y0)*t) / COV_CELL);
      cells.add(cx + ',' + cy);         // string key so neighbours can be probed by name
    }
  }
  return cells;
}

/* A paper-space SVG of the given layers, laid out through the app's own
   computePaperLayout — the same page a real export produces, so the output
   overlays 1:1 on anything exported from the browser.
   `layers`: [{ key, color, width, dash }]. */
export function buildPaperSvg(m, layers, layout, extra = []){
  const mmToPx = 1/Math.max(1e-6, layout.scale);
  const parts = [];
  for (const L of layers.slice().reverse()){         // same reverse paint order as renderResult
    const d = layerPathD(m, L.key, { mmToPx, mode: L.mode });
    if (!d) continue;
    parts.push('<path data-layer="' + L.key + '" d="' + d + '" fill="none" stroke="' +
      (L.color || '#000') + '" stroke-width="' + ((L.width || 0.3) * mmToPx).toFixed(4) +
      '" stroke-linecap="round" stroke-linejoin="round"' +
      (L.opacity != null ? ' stroke-opacity="' + L.opacity + '"' : '') + '/>');
  }
  for (const e of extra) parts.push(e);
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<svg xmlns="http://www.w3.org/2000/svg" width="' + layout.paperW.toFixed(2) + 'mm" height="' +
    layout.paperH.toFixed(2) + 'mm" viewBox="0 0 ' + layout.paperW.toFixed(3) + ' ' + layout.paperH.toFixed(3) + '">' +
    '<rect width="100%" height="100%" fill="#fbf9f3"/>' +
    '<g transform="translate(' + layout.offX.toFixed(3) + ',' + layout.offY.toFixed(3) +
    ') scale(' + layout.scale.toFixed(6) + ')">' + parts.join('') + '</g></svg>';
}
