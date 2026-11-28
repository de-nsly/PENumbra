/* ================================================================
   worker/scribble.js — strokes that wander through stipple points
   The Scribble fill type (docs/shading-types-plan.md §10): the points
   are Stipple's (poisson.js, placed by generate() with the same probe),
   and this leaf joins them into long strokes. It imports nothing; what it
   knows about the scene comes through a callback:

     link(i, j) → whether dots i and j may be joined: the straight line
       between them stays on one surface patch (generate() §7.9 — the
       outline, another shell, and with Stop at creases a hard crease all
       end a stroke).

   The tour (scribbleTour): a stroke grows from its last dot to the
   cheapest unvisited dot within Max jump × that dot's own spacing, the
   cost being the distance stretched by how sharply the stroke would turn,
   d · (1 + turn · (1 − cos θ)) — turn 0 is plain nearest neighbour, which
   zig-zags; higher values give smoother loops. When nothing qualifies, the
   stroke turns round and grows from its first dot the same way, then ends
   (both ends: about a quarter fewer pen lifts than one, measured on the
   prototype). Strokes start at the dots in the order the sampler placed
   them. A dot nothing can join is dropped: a zero-length subpath is not a
   mark (decided with the user, 2026-10-03).

   The curve (strokePolyline): straight segments through the dots, or with
   Smooth a centripetal Catmull-Rom spline through them, sampled finely
   enough that no point of the curve is more than `tol` px off the
   polyline. A span whose curve fails spanOK (it would leave the patch)
   stays straight; the straight segment is known to stay on it.
   ================================================================ */

/* o: { dots: [{ x, y }], spacing (Float64Array, each dot's own spacing,
        px), maxSpacing (px, the widest), maxJump, turn, link }
   → { strokes: [[dot index, …], …] (two dots or more each), lone } */
export function scribbleTour(o){
  const { dots, spacing, maxSpacing, maxJump, turn, link } = o;
  const n = dots.length;
  if (!n) return { strokes: [], lone: 0 };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, minSp = Infinity;
  for (let i = 0; i < n; i++){
    const d = dots[i];
    if (d.x < x0) x0 = d.x; if (d.x > x1) x1 = d.x;
    if (d.y < y0) y0 = d.y; if (d.y > y1) y1 = d.y;
    if (spacing[i] < minSp) minSp = spacing[i];
  }
  // Cells a quarter of the widest spacing (never under the narrowest): a
  // light dot's reach spans a bounded number of them, a dark area puts only
  // a few dots in each. Visited dots leave their cell, so scans shrink.
  const cell = Math.max(minSp, maxSpacing / 4, 1e-3);
  const gw = Math.max(1, Math.ceil((x1 - x0) / cell) + 1), gh = Math.max(1, Math.ceil((y1 - y0) / cell) + 1);
  const cells = new Array(gw * gh);
  const where = new Int32Array(n), slot = new Int32Array(n);
  for (let i = 0; i < n; i++){
    const c = Math.floor((dots[i].x - x0) / cell) + gw * Math.floor((dots[i].y - y0) / cell);
    (cells[c] || (cells[c] = [])).push(i);
    where[i] = c; slot[i] = cells[c].length - 1;
  }
  const visit = i => {
    const arr = cells[where[i]], k = slot[i], last = arr.pop();
    if (last !== i){ arr[k] = last; slot[last] = k; }
  };
  const cands = [];
  // The next dot after the stroke's last, or -1.
  const next = stroke => {
    const i = stroke[stroke.length - 1], p = dots[i];
    let ux = 0, uy = 0, dir = false;
    if (stroke.length > 1){
      const q = dots[stroke[stroke.length - 2]], l = Math.hypot(p.x - q.x, p.y - q.y);
      if (l > 1e-12){ ux = (p.x - q.x) / l; uy = (p.y - q.y) / l; dir = true; }
    }
    const reach = maxJump * spacing[i];
    const ca = Math.max(0, Math.floor((p.x - reach - x0) / cell)), cb = Math.min(gw - 1, Math.floor((p.x + reach - x0) / cell));
    const ra = Math.max(0, Math.floor((p.y - reach - y0) / cell)), rb = Math.min(gh - 1, Math.floor((p.y + reach - y0) / cell));
    cands.length = 0;
    for (let cy = ra; cy <= rb; cy++) for (let cx = ca; cx <= cb; cx++){
      const arr = cells[cy * gw + cx];
      if (!arr) continue;
      for (const j of arr){
        const q = dots[j], ex = q.x - p.x, ey = q.y - p.y, d = Math.hypot(ex, ey);
        if (d > reach) continue;
        const cos = dir && d > 1e-12 ? (ex * ux + ey * uy) / d : 1;
        cands.push(d * (1 + turn * (1 - cos)), j);
      }
    }
    // Cheapest first; ties by index, so the order never depends on the scan.
    const m = cands.length / 2, order = new Array(m);
    for (let k = 0; k < m; k++) order[k] = k;
    order.sort((a, b) => cands[a*2] - cands[b*2] || cands[a*2+1] - cands[b*2+1]);
    for (const k of order){ const j = cands[k*2+1]; if (link(i, j)) return j; }
    return -1;
  };
  const strokes = [];
  let lone = 0;
  const seen = new Uint8Array(n);
  for (let s = 0; s < n; s++){
    if (seen[s]) continue;
    seen[s] = 1; visit(s);
    const stroke = [s];
    for (let end = 0; end < 2; end++){
      for (let j; (j = next(stroke)) >= 0; ){ seen[j] = 1; visit(j); stroke.push(j); }
      if (end === 0) stroke.reverse();
    }
    if (stroke.length < 2) lone++;
    else strokes.push(stroke);
  }
  return { strokes, lone };
}

/* One stroke's polyline, [[x, y], …]: through dots[idx[0]], dots[idx[1]], …
   — straight, or with smooth a centripetal Catmull-Rom spline through them
   (its own end tangents along the end chords), each span sampled into
   enough points that the curve is never more than tol px off them. A cubic
   span with Bézier points b0..b3 bends at most 6·max|b(k) − 2b(k+1) + b(k+2)|
   per unit parameter², and a chord over 1/n of it strays at most an eighth
   of that over n², which sets n. spanOK(k, samples) — the span from
   idx[k] to idx[k+1], its samples excluding the start — says whether the
   curve stays on the surface; a span it rejects is drawn straight. */
export function strokePolyline(dots, idx, smooth, tol, spanOK){
  const P = idx.map(i => dots[i]);
  const out = [[P[0].x, P[0].y]];
  for (let k = 0; k + 1 < P.length; k++){
    const p1 = P[k], p2 = P[k + 1];
    if (!smooth){ out.push([p2.x, p2.y]); continue; }
    const p0 = P[k - 1], p3 = P[k + 2];
    const knot = (a, b) => Math.max(1e-9, Math.sqrt(Math.hypot(b.x - a.x, b.y - a.y)));
    const d12 = knot(p1, p2);
    // Tangents (per unit of the knot parameter) at p1 and p2.
    const tangent = (a, b, c, dab, dbc) => ({
      x: (b.x - a.x) / dab - (c.x - a.x) / (dab + dbc) + (c.x - b.x) / dbc,
      y: (b.y - a.y) / dab - (c.y - a.y) / (dab + dbc) + (c.y - b.y) / dbc });
    const chord = { x: (p2.x - p1.x) / d12, y: (p2.y - p1.y) / d12 };
    const m1 = p0 ? tangent(p0, p1, p2, knot(p0, p1), d12) : chord;
    const m2 = p3 ? tangent(p1, p2, p3, d12, knot(p2, p3)) : chord;
    const b1x = p1.x + m1.x * d12 / 3, b1y = p1.y + m1.y * d12 / 3;
    const b2x = p2.x - m2.x * d12 / 3, b2y = p2.y - m2.y * d12 / 3;
    const bend = Math.max(Math.hypot(p1.x - 2*b1x + b2x, p1.y - 2*b1y + b2y), Math.hypot(b1x - 2*b2x + p2.x, b1y - 2*b2y + p2.y));
    const n = Math.max(1, Math.ceil(Math.sqrt(0.75 * bend / tol)));
    const samples = [];
    for (let s = 1; s <= n; s++){
      const t = s / n, u = 1 - t;
      const a = u*u*u, b = 3*u*u*t, c = 3*u*t*t, e = t*t*t;
      samples.push([a*p1.x + b*b1x + c*b2x + e*p2.x, a*p1.y + b*b1y + c*b2y + e*p2.y]);
    }
    if (n > 1 && !spanOK(k, samples)){ out.push([p2.x, p2.y]); continue; }
    for (const q of samples) out.push(q);
  }
  return out;
}
