/* ================================================================
   halftone.js — the Halftone fill type's dots (docs/shading-types-plan.md
   §9): a rotated grid of dots whose size follows tone, each filled with
   concentric rings one pen width apart. A leaf: it imports nothing, and
   what it needs from the solve arrives as arguments — the probe that
   says how much ink a point takes (generate() §7.55, in its 'coverage'
   mode). Clipping a dot at the outline stays in generate() (§7.8), where
   the surface-patch test lives.
   ================================================================ */

/* The rings that fill a dot of radius R with a pen w wide, all in px, as
   centre-line radii from the outside in — or null for no dot. A ring of
   radius r inks the band r ± w/2, so:
   - the outer ring is at R − w/2, its outer edge exactly on R, and further
     rings follow every w inward while they stay above w/2;
   - one centre ring fills the hole they leave, sized to meet it — a ring
     under w/2 inks a solid disc of radius r + w/2 — but never under w/4,
     the smallest mark (never a zero-length subpath);
   - so a dot asking for less than that mark's ink (radius 0.75 w) is drawn
     at it when it asks for at least half its area, and skipped otherwise
     (rounded by area, decided with the user 2026-10-03). */
export function dotRings(R, w){
  if (!(R > 0)) return null;
  const minMark = Math.max(0.05, w/4), minInk = minMark + w/2;
  if (R < minInk) return R >= minInk / Math.SQRT2 ? [minMark] : null;
  const rings = [];
  let hole = R;
  for (let r = R - w/2; r > w/2; r -= w){ rings.push(r); hole = r - w/2; }
  rings.push(Math.max(minMark, hole - w/2));
  return rings;
}

/* The dots of one Halftone pass over the rectangle [x0, x1] × [y0, y1]:
   grid points at `pitch` along u = (cos angle, sin angle) and u turned a
   quarter, through (cx, cy) — so the grid stays put on the page when the
   model moves. Each point asks probe(x, y) for its ink, null or { rho, … }
   with rho the dot's share of its largest area (radius maxDot · pitch),
   and gets dotRings for it at pen width penW. Stops once the rings would
   pass `cap`.
   → { dots: [{ x, y, P (the probe), rings }], capped } */
export function halftoneDots({ x0, y0, x1, y1, cx, cy, pitch, angle, maxDot, penW, cap, probe }){
  const ux = Math.cos(angle), uy = Math.sin(angle);
  let iMin = Infinity, iMax = -Infinity, jMin = Infinity, jMax = -Infinity;
  for (const [X, Y] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]){
    const i = ((X-cx)*ux + (Y-cy)*uy) / pitch, j = (-(X-cx)*uy + (Y-cy)*ux) / pitch;
    iMin = Math.min(iMin, i); iMax = Math.max(iMax, i); jMin = Math.min(jMin, j); jMax = Math.max(jMax, j);
  }
  const Rmax = maxDot * pitch;
  const dots = [];
  let nRings = 0;
  for (let j = Math.ceil(jMin); j <= Math.floor(jMax); j++){
    for (let i = Math.ceil(iMin); i <= Math.floor(iMax); i++){
      const x = cx + (i*ux - j*uy) * pitch, y = cy + (i*uy + j*ux) * pitch;
      if (x < x0 || x > x1 || y < y0 || y > y1) continue;
      const P = probe(x, y);
      if (!P || !(P.rho > 0)) continue;
      const rings = dotRings(Rmax * Math.sqrt(Math.min(1, P.rho)), penW);
      if (!rings) continue;
      if (nRings + rings.length > cap) return { dots, capped: true };
      nRings += rings.length;
      dots.push({ x, y, P, rings });
    }
  }
  return { dots, capped: false };
}
