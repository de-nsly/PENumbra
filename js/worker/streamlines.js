/* ================================================================
   worker/streamlines.js — evenly spaced streamlines in screen space
   The tracer behind the Flow fill type (docs/shading-types-plan.md §7; its
   "Trace in: Surface" mode, traceSurfaceStreamlines, is further down, §11):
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
    const out = simplifyPolyline(pts, o.simplify, fwd.closed);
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

/* ================= traced on the surface (plan §11) =================
   Flow's "Trace in: Surface": the same Jobard–Lefer scheme, but a line's
   points live on the mesh, each on a face, and their separation is
   measured there, in world units: Min spacing in px divided by the paper
   scale at the point's own depth, so a surface seen square-on gets the
   spacing it would in screen space and one turning away bunches up on
   paper. Nothing here knows what is visible: lines run on across front
   faces whether or not something hides them, and generate() removes the
   hidden parts afterwards (§7.6).

   Moving along the mesh (walk): a step is a displacement in the face's
   plane, followed to the edge it leaves by; there it unfolds into the
   neighbour across that edge (faceNbr) — the part along the edge kept, the
   part across it turned into the neighbour's plane — and goes on. canEnter
   refuses an edge a line must stop at: a back face (the outline), a hard
   crease with Stop at creases, a near-clipped face, a boundary. Every edge
   crossed becomes a point of the line, so each segment lies within one face
   — what the hidden-line pass needs.

   The callbacks:
     sample(f, P, w) → null where there is no ink, else { rho, d }: rho the
       density (1 at Min spacing), d the field's unit direction in 3D, or
       null where it is undefined; P is on face f, w its barycentric
       weights there.
     canEnter(f, g) → whether a line may cross from face f into g.
     scale(P) → screen px per world unit at P's depth.
     inDomain(P) → whether P is still worth tracing (on the page, in front
       of the camera).
     project(P) → [x, y], P's page point (screen px).
     reach(P, r) → how far from P's page point any point within r of P can
       land (px) — the separation grid's query bound.
     seen(f, P) → whether P, on face f, is visible: lines start only there.
     seedAt(px, py) → { f, P } — the traceable face seen at a page point —
       or null.
   ================================================================ */
const SURF_MAX_CROSSINGS = 64;  // edge crossings within one step before a walk counts as stuck (at a vertex)
const SURF_STEP_STRETCH = 4;    // how much longer on the surface than a square-on step a step may get

/* o: { tri, pos, faceNbr (the mesh, in generate()'s world frame),
        x0, y0, x1, y1 (the page, screen px — the seed grid and the
        separation grid), minSep (px, the separation at rho = 1), step (px),
        dTest, cell (the separation grid's cell, px), cap (traced points),
        rand, sample, canEnter, scale, inDomain, seedAt, project, reach,
        seen }
   Returns { lines: [{ pts: [{ P, f, f2 }], closed }], capped }: f the face
   a point lies on, f2 the other face when it lies on the edge between two
   (else f). A closed line does not repeat its first point. */
export function traceSurfaceStreamlines(o){
  const { tri, pos, faceNbr, x0, y0, x1, y1, minSep, step: hPx, dTest, cell, cap, rand, sample, canEnter, scale, inDomain, seedAt, project, reach, seen } = o;
  const sub = (a, b) => [a[0]-b[0], a[1]-b[1], a[2]-b[2]], add = (a, b) => [a[0]+b[0], a[1]+b[1], a[2]+b[2]];
  const mul = (a, k) => [a[0]*k, a[1]*k, a[2]*k], dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
  const cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
  const len = a => Math.hypot(a[0], a[1], a[2]);
  const unit = a => { const l = len(a); return l > 1e-300 ? [a[0]/l, a[1]/l, a[2]/l] : null; };

  // A face's plane and barycentric frame, on first use. A degenerate face
  // has none (inv 0, n zero): a walk stops at it.
  const faces = new Map();
  const face = f => {
    let g = faces.get(f);
    if (g) return g;
    const V = [0, 1, 2].map(k => { const i = tri[f*3+k] * 3; return [pos[i], pos[i+1], pos[i+2]]; });
    const e1 = sub(V[1], V[0]), e2 = sub(V[2], V[0]);
    const d00 = dot(e1, e1), d01 = dot(e1, e2), d11 = dot(e2, e2), den = d00*d11 - d01*d01;
    const n = unit(cross(e1, e2));
    g = { V, e1, e2, d00, d01, d11, inv: n && Math.abs(den) > 1e-30 * (d00*d11 + 1e-300) ? 1/den : 0, n: n || [0, 0, 0] };
    faces.set(f, g);
    return g;
  };
  const baryIn = (g, P) => {
    const v = sub(P, g.V[0]), d20 = dot(v, g.e1), d21 = dot(v, g.e2);
    const bv = (g.d11*d20 - g.d01*d21) * g.inv, bw = (g.d00*d21 - g.d01*d20) * g.inv;
    return [1 - bv - bw, bv, bw];
  };
  const at = (f, P) => sample(f, P, baryIn(face(f), P));

  /* Moves P on face f0 by the tangent displacement v. Returns { P, f,
     path, stopped }: path the edge points crossed on the way ({ P, f, f2 }),
     stopped when an edge refused it — P is then on that edge. */
  const walk = (f0, P, v) => {
    const path = [];
    let f = f0, g = face(f), p = P;
    let rem = sub(v, mul(g.n, dot(v, g.n)));
    for (let k = 0; k < SURF_MAX_CROSSINGS; k++){
      if (!g.inv) return { P: p, f, path, stopped: true };
      const b = baryIn(g, p), dv = dot(rem, g.e1), dw = dot(rem, g.e2);
      const db1 = (g.d11*dv - g.d01*dw) * g.inv, db2 = (g.d00*dw - g.d01*dv) * g.inv, db = [-db1 - db2, db1, db2];
      let tMin = 1, iMin = -1;
      for (let i = 0; i < 3; i++) if (db[i] < -1e-300){ const t = Math.max(0, b[i]) / -db[i]; if (t < tMin){ tMin = t; iMin = i; } }
      if (iMin < 0) return { P: add(p, rem), f, path, stopped: false };
      // Leaves by the edge opposite corner iMin: the face's own edge j.
      const q = add(p, mul(rem, tMin)), j = (iMin + 1) % 3, nb = faceNbr[f*3+j];
      if (nb < 0 || !canEnter(f, nb)){ path.push({ P: q, f, f2: f }); return { P: q, f, path, stopped: true }; }
      const h = face(nb);
      if (!h.inv){ path.push({ P: q, f, f2: f }); return { P: q, f, path, stopped: true }; }
      // Unfold what is left of the step across the edge: its part along the
      // edge stays, its part across it turns into nb's plane, away from the
      // edge — toward nb's corner off the edge.
      const ia = tri[f*3+j], ib = tri[f*3+(j+1)%3];
      const E0 = g.V[j], e = unit(sub(g.V[(j+1)%3], E0)) || [1, 0, 0];
      const left = mul(rem, 1 - tMin), along = dot(left, e), across = len(sub(left, mul(e, along)));
      let m = unit(cross(h.n, e)) || [0, 0, 0];
      let opp = h.V[0];
      for (let c = 0; c < 3; c++){ const vi = tri[nb*3+c]; if (vi !== ia && vi !== ib){ opp = h.V[c]; break; } }
      if (dot(m, sub(opp, E0)) < 0) m = mul(m, -1);
      rem = add(mul(e, along), mul(m, across));
      path.push({ P: q, f: nb, f2: f });
      f = nb; g = h; p = q;
    }
    return { P: p, f, path, stopped: true };    // stuck circling a vertex: an end
  };

  /* The separation grid: every traced point, filed by where it lands on the
     page, its distances measured in 3D. A 3D grid would mostly look up empty
     cells — the surface is a sheet through them. reach(P, r) bounds how far
     on the page any point within r of P can land, so a query scans just
     that, and points that only look close (another part, seen behind) are
     rejected by their true distance. A point remembers its line and its arc
     along it, so a line's own recent points don't count as a neighbour. */
  const gw = Math.max(1, Math.ceil((x1 - x0) / cell)), gh = Math.max(1, Math.ceil((y1 - y0) / cell));
  const head = new Int32Array(gw * gh).fill(-1);
  const ptP = [], ptLine = [], ptArc = [], ptNext = [];
  const cx = x => Math.min(gw - 1, Math.max(0, Math.floor((x - x0) / cell)));
  const cy = y => Math.min(gh - 1, Math.max(0, Math.floor((y - y0) / cell)));
  const addPoint = (P, line, arc) => {
    const i = ptP.length, q = project(P), c = cy(q[1]) * gw + cx(q[0]);
    ptP.push(P); ptLine.push(line); ptArc.push(arc); ptNext.push(head[c]); head[c] = i;
  };
  const near = (P, r, line, arc, window) => {
    const r2 = r * r, q = project(P), R = reach(P, r);
    const ca = cx(q[0] - R), cb = cx(q[0] + R), ra = cy(q[1] - R), rb = cy(q[1] + R);
    for (let b = ra; b <= rb; b++) for (let a = ca; a <= cb; a++){
      for (let i = head[b * gw + a]; i >= 0; i = ptNext[i]){
        if (ptLine[i] === line && Math.abs(ptArc[i] - arc) < window) continue;
        const p = ptP[i], dx = p[0]-P[0], dy = p[1]-P[1], dz = p[2]-P[2];
        if (dx*dx + dy*dy + dz*dz < r2) return true;
      }
    }
    return false;
  };
  const sepAt = (P, rho) => minSep / rho / scale(P);
  // A step along d from P: `step` px long on paper, where a surface turning
  // away (toward the outline) shortens it — but at most SURF_STEP_STRETCH
  // times a square-on step's length on the surface.
  const stepAt = (P, d) => {
    const k = scale(P), a = project(P), b = project(add(P, mul(d, 1 / k)));
    return hPx / Math.max(Math.hypot(b[0] - a[0], b[1] - a[1]) * k, k / SURF_STEP_STRETCH);
  };
  const live = Q => !!Q && !!Q.d && Q.rho > 0;
  const align = (d, ref) => dot(d, ref) < 0 ? mul(d, -1) : d;

  const maxSteps = Math.ceil(4 * ((x1 - x0) + (y1 - y0)) / hPx);
  let total = 0, capped = false;

  /* One direction of one line from its seed S ({ f, P }, sample QS): sign +1
     follows the field, −1 its reverse. Returns { pts (the seed excluded),
     closed }. */
  const traceDir = (S, QS, sign, line) => {
    const pts = [];
    let f = S.f, P = S.P, d = mul(QS.d, sign), arc = 0, turn = 0;
    // Steps never longer than a quarter of the separation here, so the
    // proximity test can't slip between a neighbour's points.
    let sepHere = sepAt(S.P, QS.rho);
    const stepHere = dir => Math.min(stepAt(P, dir), sepHere * dTest / 2);
    // A step that runs into ink-free tone or an undefined field: bisected so
    // the line ends on that boundary, unless that last bit comes too close
    // to another line.
    const endToward = dir => {
      const h = stepHere(dir);
      let lo = 0, hi = 1, best = null;
      for (let b = 0; b < BISECT_STEPS; b++){
        const t = (lo + hi) / 2, w = walk(f, P, mul(dir, h * t));
        if (!w.stopped && inDomain(w.P) && live(at(w.f, w.P))){ lo = t; best = w; } else hi = t;
      }
      if (!best || lo * h * scale(P) < 1e-3) return;
      const Q = at(best.f, best.P), sep = sepAt(best.P, Q.rho), a = arc + lo * h * sign;
      if (near(best.P, dTest * sep, line, a, 3 * sep)) return;
      for (const e of best.path) pts.push(e);
      pts.push({ P: best.P, f: best.f, f2: best.f });
      addPoint(best.P, line, a);
    };
    for (let n = 0; n < maxSteps; n++){
      const h = stepHere(d);
      const mid = walk(f, P, mul(d, h / 2));
      if (mid.stopped){
        // An edge the line must stop at: on to it, then stop.
        const full = walk(f, P, mul(d, h));
        for (const e of full.path) pts.push(e);
        break;
      }
      const Qm = at(mid.f, mid.P);
      if (!live(Qm)){ endToward(d); break; }
      const e = align(Qm.d, d);
      const full = walk(f, P, mul(e, h));
      if (full.stopped){ for (const q of full.path) pts.push(q); break; }
      if (!inDomain(full.P)) break;
      const Qn = at(full.f, full.P);
      if (!live(Qn)){ endToward(e); break; }
      const dn = align(Qn.d, e), sep = sepAt(full.P, Qn.rho), nArc = arc + h * sign;
      // Back round to the seed, heading the way the line left it: a loop.
      if (sign > 0 && n * h >= 4 * sep){
        const off = sub(S.P, full.P), along = dot(off, dn), lateral = len(sub(off, mul(dn, along)));
        if (along >= 0 && along <= dTest * sep && lateral <= CLOSE_LATERAL_PX / scale(full.P) && dot(dn, QS.d) > 0.9){
          for (const q of full.path) pts.push(q);
          pts.push({ P: full.P, f: full.f, f2: full.f });
          addPoint(full.P, line, nArc);
          return { pts, closed: true };
        }
      }
      if (near(full.P, dTest * sep, line, nArc, 3 * sep)) break;
      turn += Math.atan2(dot(cross(d, dn), face(full.f).n), dot(d, dn));
      if (Math.abs(turn) > MAX_TURN) break;
      for (const q of full.path) pts.push(q);
      pts.push({ P: full.P, f: full.f, f2: full.f });
      addPoint(full.P, line, nArc);
      if (++total > cap){ capped = true; break; }
      f = full.f; P = full.P; d = dn; arc = nArc; sepHere = sep;
    }
    return { pts, closed: false };
  };

  const lines = [];
  // Every line starts where it can be seen — from the seed grid or beside
  // another line — so hidden surface is crossed only by lines passing
  // through it, not filled with lines of its own nobody would see.
  const tryLine = S => {
    if (!S || capped || !inDomain(S.P) || !seen(S.f, S.P)) return;
    const QS = at(S.f, S.P);
    if (!live(QS) || near(S.P, sepAt(S.P, QS.rho) * 0.99, -1, 0, 0)) return;
    const line = lines.length;
    addPoint(S.P, line, 0);
    const fwd = traceDir(S, QS, 1, line);
    const bwd = fwd.closed ? { pts: [] } : traceDir(S, QS, -1, line);
    const pts = bwd.pts.reverse().concat([{ P: S.P, f: S.f, f2: S.f }], fwd.pts);
    if (pts.length > 1) lines.push({ pts, closed: fwd.closed });
  };
  // Jobard–Lefer seeding from a line: one separation off it on both sides,
  // across the surface, every half Min spacing (on paper) along it.
  const seedFrom = L => {
    const pts = L.pts, n = pts.length;
    let since = Infinity;
    for (let i = 0; i < n && !capped; i++){
      const q = pts[i];
      if (i > 0) since += len(sub(q.P, pts[i-1].P)) * scale(q.P);
      if (since < minSep / 2) continue;
      since = 0;
      const t = unit(sub(pts[Math.min(n - 1, i + 1)].P, pts[Math.max(0, i - 1)].P));
      if (!t) continue;
      const Q = at(q.f, q.P);
      if (!live(Q)) continue;
      const side = unit(cross(face(q.f).n, t));
      if (!side) continue;
      const sep = sepAt(q.P, Q.rho);
      for (const sg of [1, -1]){
        const w = walk(q.f, q.P, mul(side, sep * sg));
        if (!w.stopped) tryLine({ f: w.f, P: w.P });
      }
    }
  };
  let qi = 0;
  const drain = () => { while (qi < lines.length && !capped) seedFrom(lines[qi++]); };

  // The jittered seed grid on the page, at twice Min spacing, in a random
  // order: each seed onto the surface seen there.
  const pitch = 2 * minSep;
  const gnx = Math.max(1, Math.ceil((x1 - x0) / pitch)), gny = Math.max(1, Math.ceil((y1 - y0) / pitch));
  const order = new Int32Array(gnx * gny);
  for (let i = 0; i < order.length; i++) order[i] = i;
  for (let i = order.length - 1; i > 0; i--){
    const j = Math.floor(rand() * (i + 1)), t = order[i];
    order[i] = order[j]; order[j] = t;
  }
  for (let k = 0; k < order.length && !capped; k++){
    const gx = x0 + (order[k] % gnx + rand()) * pitch, gy = y0 + (Math.floor(order[k] / gnx) + rand()) * pitch;
    if (gx > x1 || gy > y1) continue;
    tryLine(seedAt(gx, gy));
    drain();
  }
  return { lines, capped };
}

/* Drops the points a polyline doesn't need: Douglas–Peucker, keeping every
   point more than tol px off the chord of the stretch it sits in. A closed
   line keeps its first point (it is where the loop closes). Exported for
   the surface tracer's lines, which generate() simplifies once their hidden
   parts are gone. */
export function simplifyPolyline(pts, tol, closed){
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
