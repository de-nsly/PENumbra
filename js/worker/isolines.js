/* ================================================================
   isolines.js — level lines of a scalar on the mesh surface
   The geometry behind the Isolines fill type (docs/shading-types-plan.md
   §6): for a scalar h given per vertex (today a world axis, so the levels
   are parallel plane slices), find where each level crosses the visible
   surface and chain the crossings into polylines through the mesh itself.
   generate() decides what of each chain to keep — tone, visibility — and
   hands the kept intervals back to assembleChain. A leaf like the other
   worker modules: it imports nothing, and every mesh or camera fact it
   needs arrives as an argument.

   Levels. Level k is at h0 + (k + offset)·delta (levelValue), h0 the
   scalar's minimum over the whole mesh, so k counts up from the bottom and
   the banded tone can keep every 2nd, 4th, … level by index.

   Exactness. A vertex exactly on a level counts as ABOVE it (h >= level),
   so a face is crossed iff min(h) < level <= max(h), and then on exactly
   two of its edges. A crossing point is computed from its edge alone, with
   the edge's lower vertex index first (crossingPoint), so the two faces
   sharing an edge produce bit-identical points: chains join exactly, by
   the mesh's own edge adjacency (M.faceNbr), with no distance tolerance.
   A level through a vertex gives zero-length segments there, which the
   chain simply passes through; a level exactly on a flat face crosses
   none of that face's edges, but its lower neighbours' edges meet the
   level at the face's own corners — so the face's outline is traced, the
   case the layer's Offset setting is there to move away from.
   ================================================================ */

export function levelValue(h0, delta, offset, k){ return h0 + (k + offset) * delta; }

/* Every level's chains over the eligible faces (faceOK: front-facing and
   wholly in front of the near plane — the faces Hatch also draws on).
     o: { nt, tri, pos, faceNbr, faceOK, h (per vertex), h0, delta, offset,
          project(x,y,z) → [sx, sy, iz], cap }
   Returns { chains, segments, capped }: each chain is
     { k, closed, pts: [[sx, sy, iz], …], faces: [f, …] }
   with segment i running pts[i] → pts[i+1] inside faces[i]; a closed chain
   repeats its first point last. Chains end at a face that isn't eligible
   (back-facing, near-clipped) and at a boundary or non-manifold edge
   (faceNbr -1). Stops once more than `cap` segments have been produced. */
export function isolineChains(o){
  const { nt, tri, pos, faceNbr, faceOK, h, h0, delta, offset, project, cap } = o;
  const L = k => levelValue(h0, delta, offset, k);
  // Each eligible face's level range [kLo, kHi]: the levels with
  // min(h) < level <= max(h), found from the estimate and then settled
  // against levelValue itself, so the range agrees exactly with the
  // per-edge test the walk applies.
  const kLo = new Int32Array(nt), kHi = new Int32Array(nt).fill(-1);
  let kTop = -1;
  for (let f = 0; f < nt; f++){
    if (!faceOK[f]) continue;
    const ha = h[tri[f*3]], hb = h[tri[f*3+1]], hc = h[tri[f*3+2]];
    const hmin = Math.min(ha, hb, hc), hmax = Math.max(ha, hb, hc);
    if (!(hmax > hmin)) continue;                 // flat across this axis: never crossed
    let lo = Math.max(0, Math.floor((hmin - h0) / delta - offset));
    while (L(lo) <= hmin) lo++;
    while (lo > 0 && L(lo - 1) > hmin) lo--;
    let hi = Math.floor((hmax - h0) / delta - offset) + 1;
    while (hi >= lo && L(hi) > hmax) hi--;
    while (L(hi + 1) <= hmax) hi++;
    if (hi < lo) continue;
    kLo[f] = lo; kHi[f] = hi;
    if (hi > kTop) kTop = hi;
  }
  // Faces by level, CSR: bucket k is faces bStart[k] .. bStart[k+1].
  const bStart = new Int32Array(kTop + 2);
  for (let f = 0; f < nt; f++) for (let k = kLo[f]; k <= kHi[f]; k++) bStart[k + 1]++;
  for (let k = 0; k <= kTop; k++) bStart[k + 1] += bStart[k];
  const bFaces = new Int32Array(bStart[kTop + 1]);
  { const cur = bStart.slice(0, kTop + 1);
    for (let f = 0; f < nt; f++) for (let k = kLo[f]; k <= kHi[f]; k++) bFaces[cur[k]++] = f; }

  // The face's two crossed edges at level value Lk, as local indices 0..2
  // (edge j runs tri[f*3+j] → tri[f*3+(j+1)%3]).
  const crossed = (f, Lk) => {
    let j1 = -1;
    for (let j = 0; j < 3; j++){
      const u = tri[f*3+j], v = tri[f*3+(j+1)%3];
      if ((h[u] >= Lk) !== (h[v] >= Lk)){ if (j1 < 0) j1 = j; else return [j1, j]; }
    }
    return null;                                  // unreachable for a crossed face
  };
  const crossingPoint = (f, j, Lk) => {
    const u = tri[f*3+j], v = tri[f*3+(j+1)%3];
    const p = u < v ? u : v, q = u < v ? v : u;   // from the edge alone: the same in both faces
    const t = (Lk - h[p]) / (h[q] - h[p]);
    return project(pos[p*3]   + t*(pos[q*3]   - pos[p*3]),
                   pos[p*3+1] + t*(pos[q*3+1] - pos[p*3+1]),
                   pos[p*3+2] + t*(pos[q*3+2] - pos[p*3+2]));
  };
  const localEdge = (g, u, v) => {
    for (let j = 0; j < 3; j++){
      const a = tri[g*3+j], b = tri[g*3+(j+1)%3];
      if ((a === u && b === v) || (a === v && b === u)) return j;
    }
    return -1;
  };
  const visited = new Int32Array(nt).fill(-1);    // the level a face was last walked at
  const chains = [];
  let segments = 0;
  // Walks one chain from face f0, entering through its edge jIn.
  const walk = (f0, jIn, k, Lk) => {
    const pts = [crossingPoint(f0, jIn, Lk)], faces = [];
    let f = f0, j = jIn, closed = false;
    for (;;){
      visited[f] = k;
      const [e1, e2] = crossed(f, Lk);
      const jOut = e1 === j ? e2 : e1;
      pts.push(crossingPoint(f, jOut, Lk));
      faces.push(f);
      segments++;
      const g = faceNbr[f*3+jOut];
      if (g < 0 || !faceOK[g]) break;                       // an open end
      if (visited[g] === k){ closed = g === f0; break; }
      const jg = localEdge(g, tri[f*3+jOut], tri[f*3+(jOut+1)%3]);
      if (jg < 0) break;
      f = g; j = jg;
    }
    chains.push({ k, closed, pts, faces });
  };
  let capped = false;
  for (let k = 0; k <= kTop && !capped; k++){
    const Lk = L(k), b0 = bStart[k], b1 = bStart[k + 1];
    // Open chains first, each walked from an end, so none is split in the
    // middle; what is left unvisited then lies on closed loops.
    for (let b = b0; b < b1 && !capped; b++){
      const f = bFaces[b];
      if (visited[f] === k) continue;
      const [e1, e2] = crossed(f, Lk);
      const n1 = faceNbr[f*3+e1], n2 = faceNbr[f*3+e2];
      if (n1 < 0 || !faceOK[n1]) walk(f, e1, k, Lk);
      else if (n2 < 0 || !faceOK[n2]) walk(f, e2, k, Lk);
      if (segments > cap) capped = true;
    }
    for (let b = b0; b < b1 && !capped; b++){
      const f = bFaces[b];
      if (visited[f] === k) continue;
      walk(f, crossed(f, Lk)[0], k, Lk);
      if (segments > cap) capped = true;
    }
  }
  return { chains, segments, capped };
}

/* One chain's kept stretches → polylines. P: the chain's screen points
   ([x, y, …] each, n+1 of them); keeps[i]: segment i's kept parameter
   intervals, a flat sorted list [u0, u1, …] in [0, 1]. A stretch runs on
   across a segment joint when one interval ends at u=1 and the next
   segment's first starts at u=0 — joints are exact (see the header), so
   no tolerance is involved. On a closed chain the last stretch joins the
   first across the start point, and a chain kept all the way round comes
   back closed (its first point not repeated, the paths convention).
   Stretches shorter than minLen are dropped.
   Returns [{ pts: [[x, y], …], closed }]. */
export function assembleChain(P, closed, keeps, minLen){
  const EPS = 1e-9, n = keeps.length;
  const at = (i, u) => u <= 0 ? [P[i][0], P[i][1]]
    : u >= 1 ? [P[i+1][0], P[i+1][1]]
    : [P[i][0] + (P[i+1][0] - P[i][0]) * u, P[i][1] + (P[i+1][1] - P[i][1]) * u];
  const push = (pts, p) => {                       // skips the repeats zero-length segments make
    const last = pts[pts.length - 1];
    if (last[0] !== p[0] || last[1] !== p[1]) pts.push(p);
  };
  const runs = [];
  let cur = null, curOpen = false;                // curOpen: cur ended at u=1 of the last segment seen
  for (let i = 0; i < n; i++){
    const K = keeps[i];
    if (!K.length){ curOpen = false; continue; }
    for (let q = 0; q < K.length; q += 2){
      const a = K[q], b = K[q+1];
      if (cur && curOpen && q === 0 && a <= EPS) push(cur.pts, at(i, b));
      else {
        if (cur) runs.push(cur);
        cur = { pts: [at(i, a)], fromStart: i === 0 && a <= EPS, toEnd: false };
        push(cur.pts, at(i, b));
      }
      curOpen = b >= 1 - EPS;
      cur.toEnd = i === n - 1 && curOpen;
    }
  }
  if (cur) runs.push(cur);
  const out = [];
  if (closed && runs.length && runs[0].fromStart && runs[runs.length - 1].toEnd){
    if (runs.length === 1){
      const pts = runs[0].pts;
      if (pts.length > 2 && pts[pts.length-1][0] === pts[0][0] && pts[pts.length-1][1] === pts[0][1]) pts.pop();
      runs.shift();
      out.push({ pts, closed: true });
    } else {
      const last = runs.pop(), first = runs[0];
      for (let i = 1; i < first.pts.length; i++) push(last.pts, first.pts[i]);
      first.pts = last.pts;
    }
  }
  for (const r of runs) out.push({ pts: r.pts, closed: false });
  return out.filter(({ pts, closed: c }) => {
    let len = 0;
    for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i-1][0], pts[i][1] - pts[i-1][1]);
    if (c && pts.length > 1) len += Math.hypot(pts[0][0] - pts[pts.length-1][0], pts[0][1] - pts[pts.length-1][1]);
    return pts.length > 1 && len >= minLen;
  });
}

// Polylines → the result's `paths` payload (docs/shading-types-plan.md
// §5.4): x,y pairs, each path's first point index, one closed flag each.
export function packPaths(polys){
  let n = 0;
  for (const p of polys) n += p.pts.length;
  const pts = new Float32Array(n * 2), starts = new Int32Array(polys.length), closed = new Uint8Array(polys.length);
  let o = 0;
  polys.forEach((p, i) => {
    starts[i] = o;
    closed[i] = p.closed ? 1 : 0;
    for (const [x, y] of p.pts){ pts[o*2] = x; pts[o*2+1] = y; o++; }
  });
  return { pts, starts, closed };
}
