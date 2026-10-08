/* ================================================================
   worker/random.js — the seeded randomness of the random fill types
   Every random choice a fill type makes in the worker comes from here, so
   regenerating an unchanged scene draws the identical plot
   (docs/shading-types-plan.md §3.5). solver.js makes one generator per
   layer from that layer's Seed and hands it to the leaf that needs it — a
   leaf like the other worker modules: it imports nothing.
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
