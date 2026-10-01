/* ================================================================
   fill-emit.js — a fill layer's finished pieces become path data
   The last step of a fill layer between the worker's result and its
   <path>: run the pieces through the layer's texture stack and write the
   `d` tokens. Pure (no DOM, no module state), so renderResult and
   tools/harness/svg.mjs call the very same code — the harness renders a
   layer exactly as the app does, rather than keeping its own copy.
   Arcs (Circles), the decoder for the `paths` payload the new fill types
   post in the result's `fills` (docs/shading-types-plan.md §5.4), and the
   `dots` payload's marks (Stipple).
   ================================================================ */
import { appendTexturedPolylinesD, applyTextureStack, arcToBezierSegments } from './hatch-texture.js';
import { appendPolylineD } from './chain.js';

// A `dots` payload ({ circles: x,y,r triples } or { strokes: x,y,angle,
// length quadruples }) → d tokens, one subpath per mark, counted into
// pathStats when given. A circle mark is a whole ring, emitted exactly as a
// Circles ring (true Béziers); a stroke mark is a two-point line centred on
// its dot. No texture filter takes dots. Null → nothing.
export function appendDotsD(d, p, pathStats){
  if (!p) return;
  if (p.circles){
    const pieces = [];
    for (let i = 0; i < p.circles.length; i += 3)
      pieces.push({ cx: p.circles[i], cy: p.circles[i+1], radius: p.circles[i+2], u0: 0, u1: 1 });
    appendArcLayerD(d, pieces, [], { geometry: 'arcs', mmToPx: 1 }, pathStats);
  }
  if (p.strokes){
    for (let i = 0; i < p.strokes.length; i += 4){
      const x = p.strokes[i], y = p.strokes[i+1], hx = Math.cos(p.strokes[i+2]) * p.strokes[i+3] / 2, hy = Math.sin(p.strokes[i+2]) * p.strokes[i+3] / 2;
      appendPolylineD(d, [[x - hx, y - hy], [x + hx, y + hy]], false, pathStats);
    }
  }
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
