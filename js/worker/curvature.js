/* ================================================================
   worker/curvature.js — principal curvature directions on the mesh
   The field behind the Curvature fill type (docs/shading-types-plan.md
   §12): at every face corner, the direction the surface bends most toward
   its outside (Across: rings around a tube), and how sure that is. A leaf
   like the other worker modules: it imports nothing, and every mesh fact
   arrives as an argument.

   Nodes. Corners of one vertex that share a corner normal (the Smoothing
   angle's smooth fans, computeCornerNormals in mesh.js — identical values
   within a fan) are one node, so nothing is estimated or smoothed across
   a hard edge: two faces meet at a node only on the same side of it.

   The estimate (after Rusinkiewicz, "Estimating Curvatures and Their
   Derivatives on Triangle Meshes", 2004): each face's second fundamental
   form is fitted to how its corner normals change along its three edges,
   and the faces round a node are summed, weighted by a third of their
   area, as one 3D tensor, so faces at slightly different angles add up
   without a change of frame. That tensor is then averaged over each
   node's neighbours (TENSOR_PASSES) against tessellation noise.

   Direction. Of the two principal directions the one with the larger
   SIGNED curvature — the most convex, with the mesh's outward normals.
   Ordering by size instead swapped the two on the inside of a tube's
   sharp bend, where the bend curves about as much as the tube does.
   Confidence is how different the two curvatures are, 2r / (|k1| + |k2|)
   plus a small floor scaled to the model: 0 where there is no direction
   (flat faces, sphere-like spots), up to 1 on a cylinder.

   Following the majority. The direction is then smoothed as a line field
   (a direction and its reverse are one line): conf · d dᵀ averaged over
   each node's neighbours MAJORITY_PASSES times, so a small patch that
   disagrees with its surroundings is overruled by them. Its main axis in
   the node's tangent plane is the final direction, and how strongly the
   average agrees — confidence included, so flat regions stay at 0 — the
   final confidence. (Fixed at 10 passes, the user's choice, 2026-10-08.)
   ================================================================ */

const TENSOR_PASSES = 2;      // averaging passes of the curvature tensor over each node's neighbours
const MAJORITY_PASSES = 10;   // averaging passes of the direction ("follow the majority")
const CONF_FLOOR = 0.05;      // the confidence's floor, in curvature units of 1 / the model's radius

// A tangent basis for unit normal n: [e1, e2], n × e1 = e2.
function tangentBasis(n){
  const r = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  let e1x = n[1]*r[2]-n[2]*r[1], e1y = n[2]*r[0]-n[0]*r[2], e1z = n[0]*r[1]-n[1]*r[0];
  const l = Math.hypot(e1x, e1y, e1z);
  e1x/=l; e1y/=l; e1z/=l;
  return [[e1x, e1y, e1z], [n[1]*e1z-n[2]*e1y, n[2]*e1x-n[0]*e1z, n[0]*e1y-n[1]*e1x]];
}

// Symmetric 3×3 tensor S (6 values from offset o: xx xy xz yy yz zz) in
// the tangent plane of n: [A, B, C], the 2×2 form in tangentBasis(n).
function inPlane(S, o, n){
  const [u, v] = tangentBasis(n);
  const quad = (p, q) =>
    p[0]*(S[o]*q[0] + S[o+1]*q[1] + S[o+2]*q[2]) +
    p[1]*(S[o+1]*q[0] + S[o+3]*q[1] + S[o+4]*q[2]) +
    p[2]*(S[o+2]*q[0] + S[o+4]*q[1] + S[o+5]*q[2]);
  return [quad(u, u), quad(u, v), quad(v, v), u, v];
}

// Averages a 6-per-node tensor over each node and its neighbours, `passes` times.
function smoothOver(S, nn, adjStart, adj, passes){
  let cur = S;
  for (let it = 0; it < passes; it++){
    const nx = new Float64Array(nn * 6);
    for (let i = 0; i < nn; i++){
      for (let q = 0; q < 6; q++) nx[i*6+q] = cur[i*6+q];
      for (let a = adjStart[i]; a < adjStart[i+1]; a++){
        const j = adj[a];
        for (let q = 0; q < 6; q++) nx[i*6+q] += cur[j*6+q];
      }
      const w = 1 + adjStart[i+1] - adjStart[i];
      for (let q = 0; q < 6; q++) nx[i*6+q] /= w;
    }
    cur = nx;
  }
  return cur;
}

/* o: { nv, nt, tri, pos, cn (corner normals, 9 per face, in pos's frame),
        radius (the model's, for the confidence floor) }
   Returns { dir, conf }: per face corner (f*3+k), dir the unit Across
   direction (3 values) and conf its confidence, 0..1. */
export function curvatureField(o){
  const { nv, nt, tri, pos, cn, radius } = o;

  // ---- nodes: one per (vertex, smooth fan)
  const nodeOf = new Int32Array(nt * 3);
  const firstOfVertex = new Int32Array(nv).fill(-1), nextInVertex = [], nodeCorner = [];
  for (let c = 0; c < nt * 3; c++){
    const v = tri[c];
    let node = firstOfVertex[v];
    for (; node >= 0; node = nextInVertex[node]){
      const d = nodeCorner[node] * 3;
      if (cn[d] === cn[c*3] && cn[d+1] === cn[c*3+1] && cn[d+2] === cn[c*3+2]) break;
    }
    if (node < 0){
      node = nodeCorner.length;
      nodeCorner.push(c); nextInVertex.push(firstOfVertex[v]); firstOfVertex[v] = node;
    }
    nodeOf[c] = node;
  }
  const nn = nodeCorner.length;
  const normalOf = i => { const d = nodeCorner[i] * 3; return [cn[d], cn[d+1], cn[d+2]]; };

  // ---- neighbours: nodes sharing a face (CSR, duplicates removed)
  const nbSets = Array.from({ length: nn }, () => new Set());
  for (let f = 0; f < nt; f++){
    const a = nodeOf[f*3], b = nodeOf[f*3+1], c = nodeOf[f*3+2];
    nbSets[a].add(b).add(c); nbSets[b].add(a).add(c); nbSets[c].add(a).add(b);
  }
  const adjStart = new Int32Array(nn + 1);
  for (let i = 0; i < nn; i++){ nbSets[i].delete(i); adjStart[i+1] = adjStart[i] + nbSets[i].size; }
  const adj = new Int32Array(adjStart[nn]);
  for (let i = 0; i < nn; i++){ let a = adjStart[i]; for (const j of nbSets[i]) adj[a++] = j; }

  // ---- per face: the second fundamental form, summed onto its nodes
  const T = new Float64Array(nn * 6), wsum = new Float64Array(nn);
  const P = new Float64Array(9), N = new Float64Array(9);
  for (let f = 0; f < nt; f++){
    for (let k = 0; k < 3; k++){
      const v = tri[f*3+k] * 3, c = (f*3+k) * 3;
      P[k*3] = pos[v]; P[k*3+1] = pos[v+1]; P[k*3+2] = pos[v+2];
      N[k*3] = cn[c]; N[k*3+1] = cn[c+1]; N[k*3+2] = cn[c+2];
    }
    const ux = P[3]-P[0], uy = P[4]-P[1], uz = P[5]-P[2], wx = P[6]-P[0], wy = P[7]-P[1], wz = P[8]-P[2];
    const cx = uy*wz-uz*wy, cy = uz*wx-ux*wz, cz = ux*wy-uy*wx, a2 = Math.hypot(cx, cy, cz), lu = Math.hypot(ux, uy, uz);
    if (a2 < 1e-30 || lu < 1e-30) continue;                // degenerate: no plane
    const nfx = cx/a2, nfy = cy/a2, nfz = cz/a2;
    const tx = ux/lu, ty = uy/lu, tz = uz/lu;               // face frame: t along edge 0→1, b = n × t
    const bx = nfy*tz-nfz*ty, by = nfz*tx-nfx*tz, bz = nfx*ty-nfy*tx;
    // least squares for II = [[e, g], [g, h]] from II · [e·t, e·b] = [dn·t, dn·b] per edge
    let m00 = 0, m01 = 0, m11 = 0, m12 = 0, m22 = 0, r0 = 0, r1 = 0, r2 = 0;
    for (let k = 0; k < 3; k++){
      const a = ((k+1)%3)*3, b = ((k+2)%3)*3;
      const ex = P[b]-P[a], ey = P[b+1]-P[a+1], ez = P[b+2]-P[a+2];
      const dx = N[b]-N[a], dy = N[b+1]-N[a+1], dz = N[b+2]-N[a+2];
      const et = ex*tx+ey*ty+ez*tz, eb = ex*bx+ey*by+ez*bz, dt = dx*tx+dy*ty+dz*tz, db = dx*bx+dy*by+dz*bz;
      m00 += et*et; m01 += et*eb; m11 += eb*eb + et*et; m12 += eb*et; m22 += eb*eb;
      r0 += et*dt; r1 += eb*dt + et*db; r2 += eb*db;
    }
    // [[m00, m01, 0], [m01, m11, m12], [0, m12, m22]] · [e, g, h] = [r0, r1, r2]
    const det = m00*(m11*m22 - m12*m12) - m01*m01*m22;
    if (Math.abs(det) < 1e-30) continue;
    const e = (r0*(m11*m22 - m12*m12) - m01*(r1*m22 - m12*r2)) / det;
    const g = (m00*(r1*m22 - m12*r2) - r0*m01*m22) / det;
    const h = (m00*(m11*r2 - m12*r1) - m01*m01*r2 + r0*m01*m12) / det;
    // as a 3D tensor e·t tᵀ + g·(t bᵀ + b tᵀ) + h·b bᵀ, weighted by a third of the area
    const w = a2 / 6;
    const S = [
      e*tx*tx + 2*g*tx*bx + h*bx*bx,
      e*tx*ty + g*(tx*by + bx*ty) + h*bx*by,
      e*tx*tz + g*(tx*bz + bx*tz) + h*bx*bz,
      e*ty*ty + 2*g*ty*by + h*by*by,
      e*ty*tz + g*(ty*bz + by*tz) + h*by*bz,
      e*tz*tz + 2*g*tz*bz + h*bz*bz,
    ];
    for (let k = 0; k < 3; k++){
      const node = nodeOf[f*3+k];
      for (let q = 0; q < 6; q++) T[node*6+q] += w * S[q];
      wsum[node] += w;
    }
  }
  for (let i = 0; i < nn; i++) if (wsum[i] > 0) for (let q = 0; q < 6; q++) T[i*6+q] /= wsum[i];
  const Ts = smoothOver(T, nn, adjStart, adj, TENSOR_PASSES);

  // ---- per node: the most convex principal direction and its confidence,
  // as conf · d dᵀ for the majority smoothing
  const floor = CONF_FLOOR / Math.max(radius, 1e-12);
  const D = new Float64Array(nn * 6);
  for (let i = 0; i < nn; i++){
    const [A, B, C, u, v] = inPlane(Ts, i*6, normalOf(i));
    const mean = (A + C) / 2, r = Math.hypot((A - C) / 2, B), k1 = mean + r, k2 = mean - r;
    const th = Math.atan2(2*B, A - C) / 2, ct = Math.cos(th), st = Math.sin(th);   // k1's direction
    const d = [ct*u[0]+st*v[0], ct*u[1]+st*v[1], ct*u[2]+st*v[2]];
    const c = Math.min(1, 2*r / (Math.abs(k1) + Math.abs(k2) + floor));
    D[i*6] = c*d[0]*d[0]; D[i*6+1] = c*d[0]*d[1]; D[i*6+2] = c*d[0]*d[2];
    D[i*6+3] = c*d[1]*d[1]; D[i*6+4] = c*d[1]*d[2]; D[i*6+5] = c*d[2]*d[2];
  }
  const Dm = smoothOver(D, nn, adjStart, adj, MAJORITY_PASSES);

  // ---- per node: the main axis of the smoothed line field, then per corner
  const nodeDir = new Float64Array(nn * 3), nodeConf = new Float64Array(nn);
  for (let i = 0; i < nn; i++){
    const [A, B, C, u, v] = inPlane(Dm, i*6, normalOf(i));
    const th = Math.atan2(2*B, A - C) / 2, ct = Math.cos(th), st = Math.sin(th);
    nodeDir[i*3] = ct*u[0]+st*v[0]; nodeDir[i*3+1] = ct*u[1]+st*v[1]; nodeDir[i*3+2] = ct*u[2]+st*v[2];
    nodeConf[i] = Math.min(1, Math.hypot(A - C, 2*B));
  }
  const dir = new Float32Array(nt * 9), conf = new Float32Array(nt * 3);
  for (let c = 0; c < nt * 3; c++){
    const i = nodeOf[c];
    dir[c*3] = nodeDir[i*3]; dir[c*3+1] = nodeDir[i*3+1]; dir[c*3+2] = nodeDir[i*3+2];
    conf[c] = nodeConf[i];
  }
  return { dir, conf };
}
