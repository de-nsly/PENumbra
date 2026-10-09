/* ================================================================
   worker/random.js — the seeded randomness of the random fill types
   Every random choice a fill type makes in the worker comes from here, so
   regenerating an unchanged scene draws the identical plot
   (docs/shading-types-plan.md §3.5). solver.js makes one generator per
   layer from that layer's Seed and hands it, and the seed grid drawn from
   it, to the leaf that needs them — a leaf like the other worker modules:
   it imports nothing.
   ================================================================ */

/* mulberry32: a 32-bit state, one multiply-xorshift round per draw — small,
   fast, and plenty for jitter and shuffles. Returns a function giving the
   next number in [0, 1); the same seed always gives the same sequence. */
export function seededRandom(seed){
  let a = seed | 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* The seed grid a random fill type starts from where its growth reaches
   nothing (the Flow tracers, the Stipple / Scribble sampler): one point per
   cell of a `pitch` grid over [x0, x1] × [y0, y1], jittered within its
   cell, the cells in a random order. The order is shuffled here, from rand;
   each next() then draws that point's jitter, so a caller can draw from the
   same rand between seeds and stop at any point. → next(): [x, y], or null
   once every cell has been given. A point may land up to a cell past x1 or
   y1: the caller tests its own domain. */
export function seedGrid(x0, y0, x1, y1, pitch, rand){
  const nx = Math.max(1, Math.ceil((x1 - x0) / pitch)), ny = Math.max(1, Math.ceil((y1 - y0) / pitch));
  const order = new Int32Array(nx * ny);
  for (let i = 0; i < order.length; i++) order[i] = i;
  for (let i = order.length - 1; i > 0; i--){
    const j = Math.floor(rand() * (i + 1)), t = order[i];
    order[i] = order[j]; order[j] = t;
  }
  let k = 0;
  return () => {
    if (k >= order.length) return null;
    const c = order[k++];
    const x = x0 + (c % nx + rand()) * pitch, y = y0 + (Math.floor(c / nx) + rand()) * pitch;
    return [x, y];
  };
}

/* Smooth value noise in 3D, for the Noise fill type's field (plan §12):
   noise(x, y, z, channel) in about −1..1, one unit the lattice spacing, a
   separate field per channel. Each lattice point's value is hashed from
   its cell, the channel and the seed — no state, so any point can be asked
   in any order — and the eight round a point are blended with smoothstep
   weights. The same seed always gives the same field. */
export function valueNoise3(seed){
  const s = Math.imul(seed | 0, 0x9E3779B1);
  const lattice = (i, j, k, c) => {
    let x = Math.imul(i, 0x27D4EB2D) ^ Math.imul(j, 0x165667B1) ^ Math.imul(k, 0x61C88647) ^ Math.imul(c + 1, 0x85EBCA6B) ^ s;
    x = Math.imul(x ^ (x >>> 15), 0x2C1B3C6D);
    x = Math.imul(x ^ (x >>> 12), 0x297A2D39);
    x ^= x >>> 15;
    return (x >>> 0) / 2147483648 - 1;
  };
  const smooth = t => t * t * (3 - 2 * t);
  return (x, y, z, c) => {
    const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z);
    const fx = smooth(x - i), fy = smooth(y - j), fz = smooth(z - k);
    let v = 0;
    for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) for (let d = 0; d < 2; d++)
      v += (a ? fx : 1 - fx) * (b ? fy : 1 - fy) * (d ? fz : 1 - fz) * lattice(i + a, j + b, k + d, c);
    return v;
  };
}
