/* ================================================================
   worker/streamlines.js — evenly spaced streamlines in screen space
   The tracer behind the Flow fill type (docs/shading-types-plan.md §7):
   Jobard & Lefer's "Creating Evenly-Spaced Streamlines of Arbitrary
   Density" (1997), with the separation varying point by point. A leaf
   like the other worker modules: it imports nothing, and everything it
   knows about the scene comes through two callbacks generate() builds:

     probe(px, py) → null where there is nothing to draw on, else
       { rho, dx, dy, … }: rho the ink density there (1 at Min spacing,
       0 none), (dx, dy) the field's unit screen direction — or dx null
       where the field is undefined. The rest is the caller's own (which
       surface, which face, the depth), for joins.
     joins(a, b) → whether probe b continues probe a's surface patch: the
       same surface, no occlusion or depth jump between them, no hard
       crease crossed when Stop at creases is on.

   Separation: a point where the density is rho wants its neighbours
   minSep / rho away. A seed is accepted only that far from every line
   already drawn; a line being traced stops when another comes closer than
   dTest times it. As the surface brightens the wanted separation grows, so
   lines end where their neighbours crowd them: the tapered ends.

   Seeding, as Jobard–Lefer do: every accepted line offers candidates one
   separation away on both sides, all along it, in the order the lines
   were made (a queue), which grows an evenly spaced fill outward from the
   first line. What that front can't reach — another object, another
   island of shadow — is reached by a jittered grid of seeds tried in a
   random order: the only random choices, all drawn from `rand`.

   Integration: second-order (midpoint) steps of `step` px, forwards and
   backwards from the seed. The field is a line field (a direction and its
   reverse are the same line), so each new direction is flipped to agree
   with the last. A line stops at a stop condition below, and where it
   leaves the surface, crosses a crease or reaches ink-free tone, its last
   step is bisected so the line ends on that boundary rather than up to a
   step short of it.
   ================================================================ */

const BISECT_STEPS = 10;        // a boundary located to step / 2^10
const MAX_TURN = 2.5 * Math.PI; // net turning per direction: stops spirals round a singular point
const CLOSE_LATERAL_PX = 0.5;   // how far off its seed a returning line may pass and still close

/* o: { x0, y0, x1, y1 (the domain, screen px), minSep (px, the separation
        at rho = 1), step (px), dTest, minLength (px), cap (posted points),
        cell (the separation grid's cell, px), simplify (px), rand,
        probe, joins }
   Returns { polys: [{ pts: [[x, y], …], closed }], capped }. */
export function traceStreamlines(o){
  const { x0, y0, x1, y1, minSep, step: h, dTest, minLength, cap, cell, rand, probe, joins } = o;
  const sepOf = P => minSep / P.rho;
  const inDomain = (x, y) => x >= x0 && x <= x1 && y >= y0 && y <= y1;

  /* The separation grid: every traced point, in a linked list per cell.
     A point remembers its line and its arc position along it, so a line's
     own recent points don't count as a neighbour; a line that is then
     rejected (too short) is marked dead rather than unlinked. */
  const gw = Math.max(1, Math.ceil((x1 - x0) / cell)), gh = Math.max(1, Math.ceil((y1 - y0) / cell));
  const head = new Int32Array(gw * gh).fill(-1);
  const ptX = [], ptY = [], ptLine = [], ptArc = [], ptNext = [];
  const dead = [];
  const cellOf = (x, y) => {
    const cx = Math.min(gw - 1, Math.max(0, Math.floor((x - x0) / cell)));
    const cy = Math.min(gh - 1, Math.max(0, Math.floor((y - y0) / cell)));
    return cy * gw + cx;
  };
  const addPoint = (x, y, line, arc) => {
    const i = ptX.length, c = cellOf(x, y);
    ptX.push(x); ptY.push(y); ptLine.push(line); ptArc.push(arc);
    ptNext.push(head[c]); head[c] = i;
  };
  // Whether a live point lies within r of (x, y) — ignoring line `line`'s
  // own points within `window` of arc position `arc` along it.
  const near = (x, y, r, line, arc, window) => {
    const r2 = r * r;
    const ca = Math.max(0, Math.floor((x - r - x0) / cell)), cb = Math.min(gw - 1, Math.floor((x + r - x0) / cell));
    const ra = Math.max(0, Math.floor((y - r - y0) / cell)), rb = Math.min(gh - 1, Math.floor((y + r - y0) / cell));
    for (let cy = ra; cy <= rb; cy++) for (let cx = ca; cx <= cb; cx++){
      for (let i = head[cy * gw + cx]; i >= 0; i = ptNext[i]){
        if (dead[ptLine[i]]) continue;
        if (ptLine[i] === line && Math.abs(ptArc[i] - arc) < window) continue;
        const ddx = ptX[i] - x, ddy = ptY[i] - y;
        if (ddx * ddx + ddy * ddy < r2) return true;
      }
    }
    return false;
  };

  // The last point on segment A→B (A good) where ok() still holds, by
  // bisection; null when none past A is.
  const lastGood = (ax, ay, bx, by, ok) => {
    let lo = 0, hi = 1, best = null;
    for (let i = 0; i < BISECT_STEPS; i++){
      const t = (lo + hi) / 2, x = ax + (bx - ax) * t, y = ay + (by - ay) * t;
      const P = probe(x, y);
      if (ok(P)) { lo = t; best = [x, y, P]; } else hi = t;
    }
    return best;
  };

  const maxSteps = Math.ceil(4 * ((x1 - x0) + (y1 - y0)) / h);
  let total = 0, capped = false;

  /* One direction of one line from its seed S (probe PS at sx, sy):
     sign +1 follows the field's own direction, −1 its reverse. Registers
     every point it takes; returns { pts: [[x, y, rho], …] (the seed
     excluded), closed } — closed when, going forwards, the line came back
     round to its own seed. */
  const traceDir = (sx, sy, PS, sign, line) => {
    const pts = [];
    let x = sx, y = sy, P = PS, dx = PS.dx * sign, dy = PS.dy * sign, arc = 0, turn = 0;
    const live = Q => !!Q && Q.dx !== null && Q.rho > 0 && joins(P, Q);
    // On to the boundary between here and (bx, by) — unless that last bit
    // would come closer to another line than a full step may.
    const endAt = (bx, by) => {
      const g = lastGood(x, y, bx, by, live);
      if (!g) return;
      const d = Math.hypot(g[0] - x, g[1] - y), gArc = arc + d * sign, sep = sepOf(g[2]);
      if (d <= 1e-3 || near(g[0], g[1], dTest * sep, line, gArc, 3 * sep)) return;
      addPoint(g[0], g[1], line, gArc);
      pts.push([g[0], g[1], g[2].rho]);
    };
    for (let n = 0; n < maxSteps; n++){
      const Pm = probe(x + dx * h / 2, y + dy * h / 2);
      if (!live(Pm)){ endAt(x + dx * h, y + dy * h); break; }
      let ex = Pm.dx, ey = Pm.dy;
      if (ex * dx + ey * dy < 0){ ex = -ex; ey = -ey; }
      const nx = x + ex * h, ny = y + ey * h;
      if (!inDomain(nx, ny)) break;
      const Pn = probe(nx, ny);
      if (!live(Pn)){ endAt(nx, ny); break; }
      let fx = Pn.dx, fy = Pn.dy;
      if (fx * ex + fy * ey < 0){ fx = -fx; fy = -fy; }
      const sep = sepOf(Pn), nArc = arc + h * sign;
      // Back round to the seed, heading the way the line left it: a loop.
      if (sign > 0 && n * h >= 4 * sep){
        const ox = sx - nx, oy = sy - ny;
        const along = ox * fx + oy * fy, lateral = Math.abs(ox * fy - oy * fx);
        if (along >= 0 && along <= dTest * sep && lateral <= CLOSE_LATERAL_PX &&
            fx * PS.dx + fy * PS.dy > 0.9){
          addPoint(nx, ny, line, nArc);
          pts.push([nx, ny, Pn.rho]);
          return { pts, closed: true };
        }
      }
      if (near(nx, ny, dTest * sep, line, nArc, 3 * sep)) break;
      turn += Math.atan2(dx * fy - dy * fx, dx * fx + dy * fy);
      if (Math.abs(turn) > MAX_TURN) break;
      addPoint(nx, ny, line, nArc);
      pts.push([nx, ny, Pn.rho]);
      x = nx; y = ny; P = Pn; dx = fx; dy = fy; arc = nArc;
    }
    return { pts, closed: false };
  };

  const lines = [];                      // accepted: { pts: [[x, y, rho], …], closed }
  // Traces a whole line from a seed, if the seed is far enough from every
  // line drawn so far; keeps it if it is long enough. Returns whether it did.
  const tryLine = (sx, sy, PS) => {
    if (!PS || PS.dx === null || !(PS.rho > 0)) return false;
    if (near(sx, sy, sepOf(PS) * 0.99, -1, 0, 0)) return false;
    const line = dead.length;
    dead.push(0);
    addPoint(sx, sy, line, 0);
    const fwd = traceDir(sx, sy, PS, 1, line);
    const bwd = fwd.closed ? { pts: [] } : traceDir(sx, sy, PS, -1, line);
    const pts = bwd.pts.reverse().concat([[sx, sy, PS.rho]], fwd.pts);
    let len = 0;
    for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i-1][0], pts[i][1] - pts[i-1][1]);
    if (fwd.closed) len += Math.hypot(pts[0][0] - pts[pts.length-1][0], pts[0][1] - pts[pts.length-1][1]);
    if (pts.length < 2 || len < minLength){ dead[line] = 1; return false; }
    // The traced points stay for seeding; the simplified line is what posts,
    // and what the cap counts — the solve's own effort is bounded anyway, by
    // the area and the separation.
    const out = simplify(pts, o.simplify, fwd.closed);
    lines.push({ pts, closed: fwd.closed, out });
    total += out.length;
    if (total > cap) capped = true;
    return true;
  };

  // Jobard–Lefer seeding from line L: candidates one separation off it on
  // both sides, every half Min spacing along it. Where the far side wants a
  // wider separation than the near side, the candidate moves out to it once.
  const seedFrom = L => {
    const pts = L.pts, n = pts.length;
    let since = Infinity;
    for (let i = 0; i < n && !capped; i++){
      if (i > 0) since += Math.hypot(pts[i][0] - pts[i-1][0], pts[i][1] - pts[i-1][1]);
      if (since < minSep / 2) continue;
      since = 0;
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
      const tl = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (tl < 1e-9) continue;
      const nx = -(b[1] - a[1]) / tl, ny = (b[0] - a[0]) / tl;
      const sepP = minSep / pts[i][2];
      for (const side of [1, -1]){
        let cx = pts[i][0] + nx * sepP * side, cy = pts[i][1] + ny * sepP * side;
        if (!inDomain(cx, cy) || near(cx, cy, minSep * 0.99, -1, 0, 0)) continue;
        let PC = probe(cx, cy);
        if (PC && PC.rho > 0 && sepOf(PC) > sepP * 1.01){
          cx = pts[i][0] + nx * sepOf(PC) * side; cy = pts[i][1] + ny * sepOf(PC) * side;
          if (!inDomain(cx, cy)) continue;
          PC = probe(cx, cy);
        }
        tryLine(cx, cy, PC);             // a new line joins the queue drain() walks
      }
    }
  };
  let qi = 0;
  const drain = () => { while (qi < lines.length && !capped) seedFrom(lines[qi++]); };

  // The jittered seed grid, at twice Min spacing, in a random order.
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
    if (!inDomain(gx, gy) || near(gx, gy, minSep * 0.99, -1, 0, 0)) continue;
    if (tryLine(gx, gy, probe(gx, gy))) drain();
  }

  return { polys: lines.map(L => ({ pts: L.out, closed: L.closed })), capped };
}

/* Drops the points a polyline doesn't need: Douglas–Peucker, keeping every
   point more than tol px off the chord of the stretch it sits in. A closed
   line keeps its first point (it is where the loop closes). */
function simplify(pts, tol, closed){
  const n = pts.length;
  if (n < 3) return pts.map(p => [p[0], p[1]]);
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  const tol2 = tol * tol;
  while (stack.length){
    const [a, b] = stack.pop();
    const ax = pts[a][0], ay = pts[a][1], bx = pts[b][0], by = pts[b][1];
    const lx = bx - ax, ly = by - ay, l2 = lx * lx + ly * ly;
    let worst = -1, wd = tol2;
    for (let i = a + 1; i < b; i++){
      const px = pts[i][0] - ax, py = pts[i][1] - ay;
      let d2;
      if (l2 < 1e-18) d2 = px * px + py * py;
      else { const c = px * ly - py * lx; d2 = c * c / l2; }
      if (d2 > wd){ wd = d2; worst = i; }
    }
    if (worst >= 0){ keep[worst] = 1; stack.push([a, worst], [worst, b]); }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push([pts[i][0], pts[i][1]]);
  return out;
}
