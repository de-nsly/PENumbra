/* ================================================================
   fill-emit.js — a fill layer's finished pieces become path data
   The last step of a fill layer between the worker's result and its
   <path>: run the pieces through the layer's texture stack and write the
   `d` tokens. Pure (no DOM, no module state), so renderResult and
   tools/harness/svg.mjs call the very same code — the harness renders a
   layer exactly as the app does, rather than keeping its own copy.
   Today: arcs (the Circles layer). docs/shading-types-plan.md §5.4 adds
   the new fill types' `paths` and `dots` output here too.
   ================================================================ */
import { appendTexturedPolylinesD, applyTextureStack, arcToBezierSegments } from './hatch-texture.js';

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
