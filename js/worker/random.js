/* ================================================================
   worker/random.js — the seeded random numbers of the random fill types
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
