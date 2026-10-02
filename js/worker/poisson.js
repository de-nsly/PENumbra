/* ================================================================
   worker/poisson.js — dots whose spacing follows tone
   The sampler behind the Stipple fill type (docs/shading-types-plan.md §8):
   variable-radius Poisson disk sampling, Bridson's algorithm ("Fast
   Poisson Disk Sampling in Arbitrary Dimensions", 2007) with the radius
   varying point by point, in screen px. A leaf like the other worker
   modules: it imports nothing, and what it knows about the scene comes
   through one callback generate() builds:

     probe(px, py) → null where there is nothing to draw on, else
       { rho, … }: rho the ink density there (1 at Min spacing, 0 none).
       The rest is the caller's own, handed back with each dot.

   Spacing: a dot where the density is rho wants its neighbours
   r = minSep / rho away. A candidate is kept only if no dot lies closer
   than its OWN r — so every dot is at least its own spacing from every dot
   kept before it, any two are at least the smaller of their two spacings
   apart, and none closer than minSep. Flow's tracer uses the same rule.
   Not the larger of the two spacings (the plan's first spec): a sparse dot
   at the edge of a dark area then forbade dark dots within its own wide
   spacing and punched a half-disc out of the dark area beside it. With
   each dot's own spacing, a dark area fills right up to the edge, and the
   sparse side keeps its dots one sparse spacing off it — its normal gap.

   Growth, as Bridson: an active dot tries up to TRIES candidates in the
   annulus [r, 2r] around it (uniform by area); the first that fits is kept
   and becomes active too; a dot whose tries all fail retires. A single
   start can't cross an ink-free region to the next dark area, so a
   jittered grid of seeds at twice Min spacing, in a random order, restarts
   the growth wherever a seed still fits. All random choices are drawn from
   `rand`.
   ================================================================ */

// Candidates per active dot. Bridson's usual 30 was measured: about 2.5%
// more dots (0.54 of a hexagonal packing instead of 0.53) for 25–45% more
// time, so not worth it.
const TRIES = 20;

/* o: { x0, y0, x1, y1 (the domain, screen px), minSep (px, the spacing at
        rho = 1), maxSep (px, the widest spacing a dot may want), cap (dots),
        rand, probe }
   Returns { dots: [{ x, y, P }], capped }, P the probe at the dot. */
export function poissonDots(o){
  const { x0, y0, x1, y1, minSep, maxSep, cap, rand, probe } = o;
  const inDomain = (x, y) => x >= x0 && x <= x1 && y >= y0 && y <= y1;

  // Every kept dot, in a linked list per grid cell.
  const cell = Math.max(minSep, maxSep / 3);
  const gw = Math.max(1, Math.ceil((x1 - x0) / cell)), gh = Math.max(1, Math.ceil((y1 - y0) / cell));
  const head = new Int32Array(gw * gh).fill(-1);
  const dx = [], dy = [], dr = [], next = [], dots = [];
  // Whether a dot lies closer to (x, y) than r. With r = minSep it is the
  // cheap pre-test every candidate gets before it is probed (no spacing is
  // narrower); with the candidate's own spacing, the test itself.
  const blocked = (x, y, r) => {
    const ca = Math.max(0, Math.floor((x - r - x0) / cell)), cb = Math.min(gw - 1, Math.floor((x + r - x0) / cell));
    const ra = Math.max(0, Math.floor((y - r - y0) / cell)), rb = Math.min(gh - 1, Math.floor((y + r - y0) / cell));
    for (let cy = ra; cy <= rb; cy++) for (let cx = ca; cx <= cb; cx++){
      for (let i = head[cy * gw + cx]; i >= 0; i = next[i]){
        const ex = dx[i] - x, ey = dy[i] - y;
        if (ex * ex + ey * ey < r * r) return true;
      }
    }
    return false;
  };
  let capped = false;
  const active = [];
  const keep = (x, y, P, r) => {
    const i = dx.length, c = Math.min(gw - 1, Math.max(0, Math.floor((x - x0) / cell))) +
      gw * Math.min(gh - 1, Math.max(0, Math.floor((y - y0) / cell)));
    dx.push(x); dy.push(y); dr.push(r); next.push(head[c]); head[c] = i;
    dots.push({ x, y, P });
    active.push(i);
    if (dots.length > cap) capped = true;
  };
  // A dot at (x, y) if one fits there.
  const tryAt = (x, y) => {
    if (!inDomain(x, y) || blocked(x, y, minSep)) return false;
    const P = probe(x, y);
    if (!P || !(P.rho > 0)) return false;
    const r = minSep / P.rho;
    if (blocked(x, y, r)) return false;
    keep(x, y, P, r);
    return true;
  };
  const grow = () => {
    while (active.length && !capped){
      const k = Math.floor(rand() * active.length), i = active[k], r = dr[i];
      let found = false;
      for (let t = 0; t < TRIES && !found; t++){
        const a = rand() * 2 * Math.PI, d = r * Math.sqrt(1 + 3 * rand());
        found = tryAt(dx[i] + d * Math.cos(a), dy[i] + d * Math.sin(a));
      }
      if (!found){ active[k] = active[active.length - 1]; active.pop(); }
    }
  };

  const pitch = 2 * minSep;
  const nx = Math.max(1, Math.ceil((x1 - x0) / pitch)), ny = Math.max(1, Math.ceil((y1 - y0) / pitch));
  const order = new Int32Array(nx * ny);
  for (let i = 0; i < order.length; i++) order[i] = i;
  for (let i = order.length - 1; i > 0; i--){
    const j = Math.floor(rand() * (i + 1)), t = order[i];
    order[i] = order[j]; order[j] = t;
  }
  for (let k = 0; k < order.length && !capped; k++){
    const gx = x0 + (order[k] % nx + rand()) * pitch, gy = y0 + (Math.floor(order[k] / nx) + rand()) * pitch;
    if (tryAt(gx, gy)) grow();
  }
  return { dots, capped };
}
