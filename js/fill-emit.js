/* ================================================================
   fill-emit.js — a fill layer's finished pieces become path data
   The last step of a fill layer between the worker's result and its
   <path>: run the pieces through the layer's texture stack and write the
   `d` tokens. Pure (no DOM, no module state), so renderResult and
   tools/harness/svg.mjs call the very same code — the harness renders a
   layer exactly as the app does, rather than keeping its own copy.
   Arcs (Circles, Halftone), the decoder for the `paths` payload the fill
   types after Hatch and Circles post in the result's `fills`
   (docs/shading-types-plan.md §5.4), and the `dots` payload's marks
   (Stipple).
   ================================================================ */
import { appendTexturedPolylinesD, applyTextureStack, arcToBezierSegments } from './hatch-texture.js';
import { appendPolylineD } from './chain.js';

// A `dots` payload → d tokens, one subpath per mark, counted into pathStats
// when given: { circles: x,y,r (whole rings), arcs: x,y,r,u0,u1 (rings
// clipped at an edge, u in turns) } or { strokes: x0,y0,x1,y1 }. A ring or
// arc is emitted exactly as a Circles piece (true Béziers); a stroke is a
// two-point line. No texture filter takes dots. Null → nothing.
export function marksInDots(p){
  return !p ? 0 : (p.circles ? p.circles.length/3 : 0) + (p.arcs ? p.arcs.length/5 : 0) + (p.strokes ? p.strokes.length/4 : 0);
}
export function appendDotsD(d, p, pathStats){
  if (!p) return;
  const pieces = [];
  if (p.circles) for (let i = 0; i < p.circles.length; i += 3)
    pieces.push({ cx: p.circles[i], cy: p.circles[i+1], radius: p.circles[i+2], u0: 0, u1: 1 });
  if (p.arcs) for (let i = 0; i < p.arcs.length; i += 5)
    pieces.push({ cx: p.arcs[i], cy: p.arcs[i+1], radius: p.arcs[i+2], u0: p.arcs[i+3], u1: p.arcs[i+4] });
  if (pieces.length) appendArcLayerD(d, pieces, [], { geometry: 'arcs', mmToPx: 1 }, pathStats);
  if (p.strokes) for (let i = 0; i < p.strokes.length; i += 4)
    appendPolylineD(d, [[p.strokes[i], p.strokes[i+1]], [p.strokes[i+2], p.strokes[i+3]]], false, pathStats);
}

// A `paths` payload ({ pts: x,y pairs, starts: each path's first point,
// closed: one flag per path }) → the {pts:[[x,y],…], closed} pieces the
// edge layers' texture filters and appendPolylineD take. Null → [].
export function pathsFromPayload(p){
  if (!p) return [];
  const out = [], n = p.pts.length / 2;
  for (let i = 0; i < p.starts.length; i++){
    const a = p.starts[i], b = i + 1 < p.starts.length ? p.starts[i+1] : n;
    const pts = [];
    for (let k = a; k < b; k++) pts.push([p.pts[k*2], p.pts[k*2+1]]);
    out.push({ pts, closed: !!p.closed[i] });
  }
  return out;
}

// A layer of circle arcs ({cx, cy, radius, u0, u1, …} pieces, u in turns):
// appends its d tokens, and counts every emitted subpath into pathStats when
// given. ctx is applyTextureStack's ({ geometry, mmToPx }).
export function appendArcLayerD(d, pieces, stack, ctx, pathStats){
  const tex = applyTextureStack({ rep: 'arcs', pieces }, stack, ctx);
  if (tex.rep === 'polylines'){
    // Wobbled: no longer circles — emitted as dense polylines.
    appendTexturedPolylinesD(d, tex.polylines, pathStats);
    return;
  }
  // Every piece is still a genuine circular arc all the way through, so it
  // can be emitted as a handful of Bezier curves instead of a dense polyline.
  for (const piece of tex.pieces){
    const segs = arcToBezierSegments(piece.cx, piece.cy, piece.radius, piece.u0, piece.u1);
    if (!segs.length) continue;
    if (pathStats){
      const sweep = Math.abs(piece.u1 - piece.u0) * 2 * Math.PI;   // u is a fraction of a full turn, not radians
      pathStats.paths++;
      if (Math.abs(sweep - 2*Math.PI) < 1e-4) pathStats.closedPaths++;
      pathStats.segments += segs.length;   // one per emitted C token, matching computeDStats
      pathStats.lenPx += piece.radius * sweep;
    }
    d.push('M', segs[0].p0[0].toFixed(2), segs[0].p0[1].toFixed(2));
    for (const seg of segs){
      d.push('C', seg.c1[0].toFixed(2), seg.c1[1].toFixed(2),
                  seg.c2[0].toFixed(2), seg.c2[1].toFixed(2),
                  seg.p3[0].toFixed(2), seg.p3[1].toFixed(2));
    }
  }
}
