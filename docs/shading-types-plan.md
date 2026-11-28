# New fill types — design plan

Written 2026-09-29 on branch `new-shading-types`, before any code; revised as the user decided things
and as each phase landed. It records what was decided with the user, the shared design every new type
builds on, the golden-test coverage, and one phase per type with its settings, worker algorithm,
output, texture support, shadow behaviour and verification. A phase that is built carries a **DONE**
note at its head saying what was actually built and how it differs from its spec, which is kept below
the note so a claim can be checked against what was asked.

Read §0 first, then `CLAUDE.md` (the current map) and `docs/refactor-plan.md` §1 (the ground rules,
which still apply). Section numbers below are referenced from commit messages, the way the refactor
plan's were.

---

## 0. Status and handoff — read this first

**As of 2026-10-08 — Phases 6 and 7 done; nothing planned is open.** Everything on
`new-shading-types` is committed and `verify-golden` is identical. The user has browser-tested
everything, through Phase 7 (§12): the Isolines' Light / Camera directions and ground hatch, and two
new Flow-based fill types, **Curvature** and **Noise**. The remaining §12 ideas were previewed and
skipped (the Isolines fields) or left undecided (Flow's ink avoidance). Anything new: propose first
(§0.1: the user likes a proposal shown first, and names keys).

| | state |
|---|---|
| §4 golden coverage | **done** — every layer the app draws, including Curves, Circles and a shading matrix |
| Phase 0 (§5) | **done** — schema-built settings and pass descriptors, the `fills` result slot, render dispatch by `geometry`, the worker's surface probe, Tone on Hatch and Circles, "Fill cap" |
| Phase 1 (§6) | **done** — **Isolines** (planned as "Contours"), incl. CAD axis letters and Invert shadows |
| Phase 2 (§7) | **done** — **Flow** (`flow`), screen-space streamlines, Light / Camera / Axis fields |
| Phase 3 (§8) | **done** — **Stipple** (`stipple`), geometry `dots`, marks clipped at the outline |
| Horizon (§3.3) | **done** — a global toggle: the inverted ground fill stops at the horizon or fills the page |
| Phase 4 (§9) | **done** — **Halftone** (`halftone`), geometry `arcs`, rings one pen width apart (`penWidth`) |
| Phase 5 (§10) | **done** — **Scribble** (`scribble`), geometry `paths`, a turn-aware tour through Stipple's points |
| Phase 6 (§11) | **done** — Flow's **Trace in: Surface** (`traceIn`), and Flow's ground as a straight hatch in both modes |
| Phase 7 (§12) | **done** — the Isolines' Direction (Light / Camera) and ground hatch; the **Curvature** (`curvature`) and **Noise** (`noise`) fill types; the other fields skipped |

Each done phase has a note at the head of its section saying what was built, how it differs from its
spec, and how it was verified, with commit hashes. The spec text is kept below each note.

### 0.1 Decisions made after the original spec (they override it wherever it disagrees)

Naming and persisted keys are the user's call: **ask before introducing a type key, setting key or
control id, or renaming one.**

- **Isolines**, not "Contours": type key `isolines`, worker leaf `isolines.js`. Read "Contours" in §3
  and §8–§13 as Isolines.
- **Axis letters are CAD, Z up**, in every fill setting that names an axis. The layer stores the CAD
  letter; the worker converts it through `CAD_AXES` (`solver.js`): CAD X = +X, CAD Z = +Y,
  CAD Y = −Z.
- **Invert shadows applies on every fill layer.** A uniform layer ignores it on the model surface.
  How each type inverts is in §3.3.
- **No thinning of Isolines** where levels bunch up on paper (§6). Don't re-propose it.
- **Flow's field direction is interpolated as a line field** (doubled angles over the corner
  normals, `strokeDir`). The plain interpolated normal made hairpins on a ridge (§7 note).
  **Camera** joined Light and Axis as a field.
- **Stipple spacing is each dot's own radius** (`poisson.js`), not `max(r_i, r_j)`: the max rule cut
  holes in dark areas (§8 note).
- **Marks are clipped at the outline** (Stipple; Halftone's spec asks for the same), at the edges
  Flow's lines end on, and with **Stop at creases** (default on) at hard creases.
- **Horizon** (a global toggle under Invert shadows, off by default): the inverted ground fill of
  every type that fills the ground (Hatch, Circles, Flow, Stipple) stops at the horizon or covers
  the page. One flag, `skyFill`, in `generate()` §6.95. Halftone honours it through the shared
  probe.
- **Halftone** (2026-10-03, §9 note): coverage `c = 1 − (t / Below)^Gamma`; a dot's centre ring
  sized so the ink edge lands exactly on R; dots smaller than the smallest mark rounded by area.
- **Scribble** (2026-10-03, §10 note): a **Turn** slider (0–4, default 1) weighs distance against
  turning; strokes grow from both ends; Smooth is sampled to a polyline in the worker, so the
  layer is plain `paths`; lone points are dropped; no Min length.
- **Flow's ground is a plain straight hatch**, in both Trace in modes (2026-10-07, §11): traced
  ground lines converge on a vanishing point and an evenly spaced tracer leaves ragged gaps there.
  Four ways of tracing the plane were rendered and rejected; don't re-propose tracing it.
  **The Isolines' ground is the same hatch** (2026-10-08, §12), along where the levels would cut
  the ground.
- **Trace in: Surface** spaces lines at each point's own depth and does not cut them off where they
  crowd at the outline (§11), as with the Isolines.
- The user prefers to be **shown a proposal** for anything with a visible trade-off before it is
  coded, and to do **all browser tests themselves**. End each step with a short browser checklist.

### 0.2 The toolbox — what is built and where

**Worker, `generate()` in `js/worker/solver.js`** (section numbers are the block comments):
- **§6.95, the probe:**
  - `modelProbe(px, py)` → `null` or `{ f, x, y, z, t }`, where `t` is the brightness (the buffer
    in Smooth shading, `bright[f]` in Flat);
  - `modelShadowed(hit)`;
  - `groundProbe(px, py)` → `null` (model in front), `NO_GROUND` (past the horizon) or `[x, y, z]`;
  - `groundShadowed(w)`;
  - `groundPageBounds`, the printable page in worker px;
  - `skyFill`, plus `pickVisibleFace` and `coverPoint`.
- **§6.96, `groundLines(fam)`**: the ground's exact fill along a family of straight screen lines,
  clipped to the analytic ground shadow (GS, §1.5, which keeps the plane's height `GS.gy`), Invert
  and Horizon included — Hatch's ground; and **`groundHatch(minS, groundDir, polys)`**, those lines
  at Min spacing through the point below the model, the ground of the Isolines and Flow.
  `screenDir(w, d)` (a world direction at a world point, on screen) sits beside them.
- **`refineSplits`, `HATCH_CAP`** (the Fill cap) and **`invertMesh`** (Invert's gate on the model,
  the same expression as Hatch's `meshInvertActive`).
- **At the top of `generate()`** (cleanup `2e866b3`): every fill-type grouping (`flowPasses` holds
  Flow, Curvature and Noise; `groundSampling` / `groundLined` say how each fills the ground), and
  the per-pass helpers `spacingOf`, `seedOf`, `thrOf`; `markFillCapped` beside the `fills` slot;
  `groundPlaneY()` (the ground's height, scanned once); `faceOK()` (the faces a fill line may lie
  on); `viewBack`.
- **`visibleOnFace(f, A, B, split)`** (just before §7.5): what of a segment inside face f is seen
  and kept, sub-MIN_SEG gaps and joint slivers bridged — the Isolines' and surface Flow's.
- **§7.55, shared by Flow, Stipple, Halftone and Scribble:**
  - `samplerFor(pass, { dir, ink, ground })` builds a pass's probe: `rho` from tone (Gamma, `thr`,
    `castOnly`, Invert's complement, uniform, the ground, the area past the horizon) plus, when
    wanted, the field's screen direction. `ink` `'spacing'` (the default; Flow, Stipple) is a
    spacing density from `minS`/`maxS` with its floor; `'coverage'` (Halftone) is a dot's share of
    its largest area. `ground: false` leaves the ground out (Flow).
  - On the probe: `probe.groundDir(w)`, the field's screen direction on the ground at world point
    w (Flow's ground hatch), and `probe.at(f, P, wts)`, tone and 3D field direction at a world
    point of the model (surface Flow). Inside: `dir3At`, `faceDir3` (the field over a face's
    interpolated corner normals), `dirAt`.
  - `hardBetween(f, g)`: a hard edge between two faces (the Smoothing angle); `joinsFor` and the
    surface walk use it.
  - The Curvature and Noise types are Flow with their own field: `curvDir` (from `curvatureOf()`,
    cached on M) and `noiseDir`, tried in `faceDir3` before the light field; `turned` is the Angle
    turn all three share. Their passes run through Flow's block (§7.6), ground hatch included.
  - `joinsFor(creaseStop)` → `joins(P, Q)`, the same-surface-patch test: surface, shell, depth
    continuity, hard crease. It is made for points at most about 2 px apart.
  - `surfaceAt(px, py)`, which surface is at a point.
  - `markReach(joins, P, x, y)` (just after the block) walks from a dot to a point in 2 px steps
    and bisects onto the edge; `MARK_RING_SEED_PX`, the ring walk's seed pitch.
- **Other helpers:**
  - `cornerNormals()`: corner normals rotated with the Rotate panel, lazily;
  - `M.hardEdgeDeg`: the Smoothing angle, sent with every load;
  - `CAD_AXES`, `projectWorld`, `M.faceNbr`.

**Worker leaves** (import nothing; everything arrives as arguments):
- `isolines.js`;
- `streamlines.js` (the Flow tracers: `traceStreamlines` in screen space,
  `traceSurfaceStreamlines` on the mesh, and `simplifyPolyline`);
- `poisson.js` (the Stipple sampler);
- `halftone.js` (the Halftone grid, `dotRings`);
- `scribble.js` (the Scribble tour, `scribbleTour`, and its spline, `strokePolyline`);
- `curvature.js` (`curvatureField`, the Curvature type's per-corner directions and confidence);
- `random.js` (`seededRandom`, one generator per layer; `seedGrid`, the shuffled jittered seed
  grid the Flow tracers and the Stipple sampler start from, handed to them as `nextSeed`;
  `valueNoise3`, the Noise type's field);
- `geom-utils.js`, which has `packPaths` (the `paths` payload), `walkCircleSplit` (walks a ring
  against a point test) and `makeRingPiece` (the arc piece shape), both exported.

**Main thread:**
- **The settings schema** (`LAYER_TYPES`, `layers.js`):
  - kinds: slider, `select` (a segmented toggle up to 3 options), `checkbox`;
  - `showIf` takes one condition or a list that must all hold;
  - `unit:'mm'` is converted to worker px, `soft` zeroed without Soft shadows, `paperHalf` makes a
    page-centre pair (the centre gizmo and paper rescale follow it, `layerCentreKeys`);
  - `rerollIf` names the checkbox that re-rolls a slider each generate (`rerollSeeds`, called from
    `doGenerate`);
  - `penWidth` on a type adds the pen's width to the descriptor (`penW`) and makes pen changes
    re-solve (Halftone).
- **Rendering by `geometry`:**
  - `renderResult` has `paths`, `arcs` (Circles' `circlePatternSegs[id]` or a `fills[id].pieces`
    payload — Halftone's), `dots` and `lines` (Hatch);
  - `fill-emit.js` (shared with the harness) has `pathsFromPayload`, `appendArcLayerD`,
    `appendDotsD` and `marksInDots`.
- **Globals:** `horizon` (control id, persisted) beside `invertShadows`; `syncShadowUI` dims it
  unless Invert and Ground shadow are on.

**Harness** (`tools/harness`):
- `layerPathD` (`svg.mjs`) renders any layer as the app does. It knows `circlePatternSegs`, and
  `fills` paths, dots and arcs pieces.
- `fill-matrix.mjs`: 7 shadow configurations × 5 views, the element count per type.
- `fixture-defs.mjs`: the fixture layers, Hatch and Circles plus `f5`–`f16` (Isolines, Flow,
  Stipple, Halftone, Scribble, Flow traced on the surface), `f17`/`f18` (Isolines along the light
  and the camera), `f19`/`f20` (Curvature) and `f21`/`f22` (Noise). Next free fixture id: `f23`.

### 0.3 Phase 4 (Halftone) — done

All of the list below was settled, built, browser-tested and given goldens on 2026-10-03; the §9
note says how. One thing to know: the harness resolves pens from the default library, so the
Halftone fixtures' ring spacing follows the default pen `p5`'s width (0.2 mm). Changing that
default moves `f11`/`f12`'s goldens.

The list as it stood before the work:

Spec: §9. Before coding:
1. **Ask the user:**
   - **Type key and name.** The plan assumes `halftone` / "Halftone".
   - **How tone becomes coverage.** §9.2 says "coverage `c = ρ` (with γ)", but ρ in this branch is
     a spacing density built from Min/Max spacing, which Halftone doesn't have; its knobs are Grid
     spacing and Max dot. Propose an explicit map, e.g. `c = ((thr − t) / thr)^γ` for `t < thr`,
     else 0. That way `t` = 0 (or a cast shadow) is a full-size dot and the dot shrinks to nothing
     at "Below". Show a picture.
   - **Under Invert:** `c' = 1 − c` (decided, §3.3).
   - **Uniform:** every dot at Max dot.
   - **The ground:** `c = 1` in shadow, and per `skyFill` past the horizon.
2. **Pen width in the pass descriptor** (§9.2 step 3): `fillPasses` (`panel-controls.js`) doesn't
   carry it. Add a schema-level flag on the type, so the code keys off the schema rather than the
   type name, that makes `fillPasses` add the pen's width in worker px
   (`penById(L.pen).width`, mm → `mmToPx`).
3. **Staleness on pen changes** (§9.2 step 5). Today a pen change only restyles. A Halftone
   layer's pen choice (the layer row's pen select, `layer-rows.js`), or a width edit of the pen it
   uses (`pen-library.js`, the width field's `input` handler, about line 84), must call
   `markStale()`. A Layout block override never re-solves, by design.
4. **Payload `arcs` via `fills[id] = { pieces }`.**
   - The pieces must have `makeRingPiece`'s shape (`poly`, `ringIdx`, `closed`, `cx`, `cy`,
     `radius`, `u0`, `u1`): the arc texture filters read `ringIdx` (spacing jitter) and `poly`
     (wobble). So export `makeRingPiece`.
   - In the harness, `layerPathD` must render `fills[id].pieces` through `appendArcLayerD`, and
     `fill-matrix.mjs`'s element count must count them.
5. **Clipping at the outline:** the same as Stipple's rings — `walkCircleSplit` over each ring with
   `markReach(joins, centreProbe, …) >= 1`. Hoist `markReach` first (output-neutral; Stipple's
   goldens prove it). Consider a Stop at creases checkbox, as Flow and Stipple have.
6. **The grid:**
   - over `groundPageBounds`, rotated by Angle, anchored at the layer's centre (a `paperHalf`
     pair, converted like Circles' `centerX`/`centerY`);
   - tone sampled once per centre;
   - ground and `skyFill` exactly as the probe does;
   - deterministic, so no seed;
   - capped on the ring count (`counts.fillCapped[id]`).
7. **Verify** (§13): dot area against tone at sampled centres; rings `w` apart, none below `w/2`
   except the `w/4` centre mark; no ring across the outline (the instrumented-worker spill check,
   §0.4). Fixture layers and goldens come in their own commit once the user accepts the look.

### 0.4 How the work has been verified (techniques worth reusing)

- **`node tools/harness/verify-golden.mjs`** after every step. Its captures run in parallel
  (`--jobs N`; about 13 min with three at once, 2026-10-08), so run it in the background, and
  don't edit the code while it runs — each capture process reads the files when it starts. The
  slow solves are the inverted Stipple page fill and Flow traced on the surface.
- **Adopting new goldens without a second run:** `verify-golden` leaves its captures in
  `%TEMP%/penumbra-golden-*` (the merged `fills-<scene>.json` among them); after the entry-by-entry
  comparison those can be copied over the goldens. Its own diff compares only the pairs a golden
  already has, so new fixture layers show up there as "identical".
- **Adding coverage:** `--capture-missing` writes goldens that don't exist yet and never overwrites
  one.
- **After an intended output change:**
  1. Copy the old goldens aside.
  2. Re-capture (commands in `tools/harness/README.md`).
  3. **Compare old and new JSON entry by entry** and confirm only the expected (view, layer)
     entries moved.
  4. Commit the goldens on their own.
- **A/B against the previous worker:** `git show HEAD:js/worker/<file>` into a scratch folder, then
  `openScene(pen, { workerDir })`. A **patched copy** instruments the worker without touching the
  real file. That is how the Stipple outline-spill check was done: sample every posted mark every
  0.25 px, and compare the shell found there (`surfaceAt` / `COMP`) with its dot's.
- **Unit-test a leaf directly:** import `poisson.js` or `streamlines.js` in node with a synthetic
  `probe`, e.g. a hard tone step, to measure spacing and edge density with exact control.
- **Smooth shading headlessly:** post `generate` yourself with a synthetic `shadingBuffer` (RGBA
  Float32Array, R = brightness, G = 1 where there is geometry). `flipBufferRowsY` mutates it, so
  build a fresh one per call.
- **Look at the output:** `raster.mjs` (`Raster`) with `layerPathD` / `pathDToSegs` writes a PNG the
  model can view.
  - To change the view, set `app.orbit.theta`, `.phi` and `.radius`, then call `app.orbit.apply()`
    after `app._activate()`.
  - Crop and scale for close-ups; at 1:1, dense fills look grainy when they aren't.
- **Mutation test a new golden:** perturb the worker slightly, confirm exactly the expected layers
  move, then restore it with `git checkout`.
- Scratch scripts live in the session's scratchpad and don't survive the session; rewrite them
  from these notes.

### 0.5 Practical gotchas on this machine

- **Line endings vary.** Most `js/*.js` and harness files are **CRLF in the working copy**
  (`core.autocrlf=true`); the newer files (`isolines.js`, `streamlines.js`, `poisson.js`,
  `random.js`, this plan) are LF. The Edit tool keeps either. A node splice script must split on
  the file's own line ending; count CRs with node, because Git Bash `grep` hides `\r`.
- **Harmless warnings.** Git warns "LF will be replaced by CRLF" on the LF files. The editor
  sometimes reports a file "changed on disk" after a path-case switch (`c:` vs `C:`): check with
  `git diff`; so far it was always only the session's own edit.
- **Bash heredocs** passed through the tool can mangle backslashes in JS regexes. Write scripts with
  the Write tool when they contain `\`.
- **Spreading into `push(...arr)`** overflows the call stack on big arrays (Stipple's segments): use
  a loop.
- **Temp files:** `/tmp` from Git Bash is not where node on Windows looks. Use the session
  scratchpad.
- **`pen_files/`** (local, untracked): `arches.pen` (in the goldens), `knot.pen` (26k triangles —
  high-poly timings), `pipe_missing_lines.pen`.
- **Commits:** one per step, each message ending with the Co-Authored-By line.

---

## 1. Decisions

The types came from the user; the references they pointed to are in §15.

| type | what it draws | decided |
|---|---|---|
| **Contours** → built as **Isolines** (§6) | iso-lines of a scalar on the surface — first, parallel plane slices along a fixed world axis | fixed axis first, other fields later; spacing authored in mm; tone by hatch's power-of-two banding plus the "Below" cutoff |
| **Flow** | evenly spaced streamlines following a direction field | must follow the surface; both screen-space and surface-space tracing (screen first); continuous density with a per-layer **Gamma** setting; **Stop at creases on by default** |
| **Stipple** | dots whose density follows tone | plot time is not a concern — plain dots are first-class; a dot is a **tiny circle or a very short stroke, never a zero-length subpath** (importers such as Blender's drop those) |
| **Halftone** | a rotated grid of dots whose *size* follows tone | **in**; each dot is **small concentric circles spaced by the layer's pen width at generate time**. A pen-width change in a Layout block override does not re-flow them. |
| **Scribble** | one continuous stroke wandering through stipple points | the plotter-friendly variant of stippling |

Decided for every new type:
- **Invert shadows on every fill layer**, for consistency (user, 2026-10-01). This reverses the
  2026-09-30 decision that new types ignore it. How each type inverts is in §3.3; a uniform layer
  ignores Invert on the model surface, as Hatch and Circles do. Isolines have it since 2026-10-01.
- **Seed** (random types: Flow, Stipple, Scribble) is a visible setting, with a **"New seed each
  generate"** checkbox (§3.5).
- **Tone** setting, `lighting` / `uniform`, on every new type **and on Hatch and Circles** (§3.3).
- **"Hatch cap" is renamed "Fill cap"** — label only, the persisted control id `hatchCap` stays (§3.6).

Other constraints from the user:
- They plot both **high-poly smooth** models and **low-poly CAD** models. No type or default field may
  depend on curvature alone, and every field must behave on large planar faces.
- The form-following hatching they asked about (Krbn-style) is covered by **Flow with a surface-derived
  field**, not a separate type (§3.4). Curvature becomes an optional field in the last phase.
- **Golden tests are extended first**, to cover every layer the app can draw (§4), before any code that
  touches a fill layer.
- Every reference used is listed in `README.md` with its licence (§15).

---

## 2. Ground rules

Everything in `docs/refactor-plan.md` §1 still holds. In particular:

1. **Existing output stays byte-identical.** A new type is off unless the user adds it, and new
   settings on Hatch/Circles default to today's behaviour, so after every step `node
   tools/harness/verify-golden.mjs` must still end with `RESULT: all golden outputs identical`. The
   golden extension (§4) adds coverage without changing output. A new type joins the goldens once the
   user accepts its look (§13) — never re-capture an existing golden to make a step pass.
2. **`generate()` stays one function** (refactor plan §1.6). New algorithms go into **new leaf modules**
   in `js/worker/` that `solver.js` imports, like `parsers.js`/`mesh.js`/`geom-utils.js`/`dedup.js`:
   they import nothing from `solver.js` or from each other. Everything they need from the solve (the
   probe, projection, occlusion) is passed in as arguments. The block each type adds to `generate()`
   stays short: build the inputs, call the leaf, store the output.
3. **No switching on type literals** where a schema field can say it (refactor plan §1.5, extended).
   Phase 0 replaces today's `if hatch / else` and `if circles / else` with dispatch on the type's
   declared properties.
4. **Persisted keys.** New types get `f1, f2, …` ids like any added fill layer, and their settings live
   on the instance, so `.pen` version 2 carries them with no format change. An older build loading a
   newer file drops the unknown types (`sceneLayers` already skips a type it doesn't know). No
   `penumbraScene` bump is needed. Hatch and Circles gain a `tone` field; a record without it reads as
   `lighting`.
5. **Module discipline and CSS conventions** as in `CLAUDE.md`. New setting controls reuse the shared
   `select` style, the `.projRow` segmented toggle (the Perspective/Orthographic look — `.modeToggle`
   is the icon-tab bar) and `.chk` — no new styles. `buildFillSetting` (`layer-rows.js`) already builds
   all three from the schema.
6. **Testing split:** the model runs the node harness; the user does every browser test. Each phase ends
   with a short browser checklist of what the harness cannot reach (all UI, and Smooth shading — the
   harness has no WebGL buffer).
7. **Deterministic output.** Every random choice in the worker comes from a seeded generator (§3.5), so
   regenerating an unchanged scene gives the identical plot and fixtures stay testable.
8. **References.** The new types are implemented from the papers and the ideas in §15, not by copying
   code. All the code references are MIT, which is compatible with PENumbra's GPL-3.0; if any code is
   ever adapted, its MIT copyright and permission notice has to travel with it.

---

## 3. Shared design

### 3.1 How a fill type works today, and what has to change

(Written before Phase 0, which did all of the "after" column — §5.)

A fill type is a `LAYER_TYPES` entry (`layers.js`) with `kind:'fill'`, a `geometry` and a `settings`
schema. From that alone the app builds its row, its settings panel, "+ Add layer", duplicate/delete/
reorder, and `.pen` persistence. Three places still hard-code the two existing types, and Phase 0
removes them:

| where | today | after Phase 0 |
|---|---|---|
| `fillPasses` (`panel-controls.js`) | `if hatch: angleDeg, else: centerX/Y` — a third type would fall into the circles branch | built from the schema (§5.3) |
| worker result | `groups[id]` + `hatchCarrier` (hatch), `circlePatternSegs` (circles) | those two stay as they are; every new type writes `fills[id]` (§5.4) |
| `renderResult` | `if circles … else` (hatch, or edge layer via `T.chain`) | dispatch on `T.geometry` (§5.4) |
| centre gizmo, `rescaleCirclesCentres` | `type === 'circles'` | any layer whose schema has `paperHalf` settings |

Downstream of the SVG — Layout blocks, both export modes, margin trim, dash splitting, the plot-order
sort, stats — already works on any `<path>` and needs nothing.

### 3.2 Output kinds (`geometry`)

| geometry | used by | what the layer's pieces are | texture filters that apply |
|---|---|---|---|
| `lines` | Hatch | straight segments + carrier index | as today |
| `arcs` | Circles; **Halftone** | circle arcs `{cx, cy, radius, u0, u1, closed}`, emitted as Béziers | as today (trim, overshoot, spacing jitter, wobble, gaps) |
| `paths` | edge layers; **Isolines** (built), **Flow, Scribble** | `{pts, closed}` polylines | break at corners, trim/extend, overshoot, wobble, gaps — the edge-layer set, for free |
| `dots` (new) | **Stipple** | circle marks `(x, y, r)` or stroke marks `(x, y, angle, length)` | none at first (a position-jitter filter can come later) |

New fill types that emit polylines deliberately reuse `paths`: the edge layers' filter implementations
(`applyPath*` in `hatch-texture.js`) already handle open and closed polylines. Halftone reuses `arcs`,
so it renders through the same Bézier emitter as Circles. Spacing jitter and angle jitter need a line
family and stay with the types that have one.

### 3.3 Tone and density — one model for every new type

Hatch and Circles share one rule: brightness `t` (0 dark … 1 lit) below the layer's threshold maps to a
spacing `minS + t·(maxS − minS)`, snapped to a power-of-two multiple of `minS`, and a line with index
`k` draws where `k % step === 0`. New types use the same inputs, expressed as a **density**
`ρ = minS / spacing` (1 at Min spacing, 0 = no ink):

- **Brightness** `t` comes from the probe (§3.4):
  - Flat shading: the face's `bright[f]`, with a cast shadow overriding it to 0 (the existing "shadow is
    always densest" rule).
  - Smooth shading: the shading buffer, which already folds shadow in.
  - Ground: 0 where the ground is in shadow, otherwise no ink.
- **Cutoff:** `t ≥ thr` gives ρ = 0. `thr` is the layer's "Below". It is zeroed when Soft shadows is
  off, and replaced by `SHADOW_ONLY_THR` in cast-shadow-only mode, exactly as `fillPasses` and
  `generate()` do today.
- **Spacing:** `spacing = minS + (maxS − minS) · t^γ`, where γ is the **Gamma** setting. γ = 1
  reproduces hatch's linear mapping; the power is the one the Blender add-on uses.
- **Banded types** (Isolines, which have a line index like hatch) snap the spacing to a power of two
  and keep index `k` where `k % step === 0`; they have no Gamma (γ = 1). **Continuous types** (Flow,
  Stipple, Scribble) use the spacing directly. **Halftone** turns density into dot size (§9).
- **Invert shadows** (every fill type, §1), gated like Hatch's `meshInvertActive`: active only with
  Soft or Cast shadows on. Visibility is never inverted, and a uniform layer ignores Invert on the
  model surface.
  - **Banded types** (Isolines) negate the per-point lighting decision, exactly as Hatch does. Kept
    where a cast shadow falls, else where brightness keeps this level; inverted, the opposite: shadowed
    stretches blank, bright faces every level, in-between faces the complementary subset. Built.
  - **Continuous types** (Flow, Stipple, Scribble) invert as the density complement `ρ' = 1 − ρ`:
    shadowed areas get none, unlit and unshadowed areas fill at Min spacing. To build with each type.
  - **Halftone** inverts dot coverage (`c' = 1 − c`). To build with it.
  - Ground: a type that draws on the ground shadow inverts there the way Hatch and Circles do (fill the
    page outside the shadow). Isolines draw nothing on the ground, so their invert stays on the model.
  - **Above the horizon, and the Horizon toggle (built 2026-10-02).** Past the horizon (the view ray
    never meets the ground plane; in orthographic, a plane seen edge-on) there is no ground. Hatch and
    Circles always filled it anyway, as the rest of the page. Flow and Stipple did not, because their
    probe returned nothing there; a user's browser check found the gap. The rule is now one flag,
    `skyFill` = Invert shadows on and **Horizon** off (`generate()` §6.95; a settings blob without
    `horizon` reads as off, the earlier Hatch/Circles behaviour):
    - **Circles:** the ground test's above-horizon answer is `skyFill`.
    - **Hatch:** its inverted ground carriers already cover the page. With Horizon on, they are
      clipped by one more half-plane, the ground plane's depth key above zero: in perspective,
      1/distance on a plane is affine in screen space and reaches zero exactly on the horizon line.
      Orthographic has no horizon, so the row is skipped there.
    - **Flow and Stipple** (the shared probe, §7.55): past the horizon is ground with ink
      (`rho = 1`) while `skyFill`, else nothing. `surfaceAt` counts it as the ground's patch, so
      lines and marks cross the horizon, or with Horizon on stop at it like any edge.
    - **Flow's direction past the horizon:** the ground's lines are carried on through their
      vanishing point. On the plane the field is one 3D direction `d0` — the light's or the Axis';
      the Camera field takes the light's there — and every ground line along it passes through the
      vanishing point of `d0`. So a line crossing the horizon continues straight, and only the
      vanishing point itself has no direction. When it's at infinity (orthographic, or `d0` parallel
      to the screen) the direction is constant. The other option, parallel screen lines, was
      declined: it would break visibly along the horizon.

    Goldens: Hatch and Circles unchanged. Flow's `f7`/`f8` changed only at all+invert, axis+Z (the
    edge-on view, now filled like Circles). The fill matrix gained a low perspective view with the
    horizon on the page and an all+invert+horizon configuration, where Hatch, Circles, Flow and
    Stipple all stop at the horizon and Isolines are unchanged.
- **`tone: uniform`** draws the whole visible model surface at Min spacing (Halftone: at its largest
  dot), ignoring lighting, cast shadow and "Below". The ground shadow still draws only where the ground
  is in shadow, because the ground has no surface of its own to fill. On Hatch and Circles, uniform also
  means Invert shadows has nothing to flip on the model surface, so it only acts on their ground fill.
  While a layer is uniform, the settings uniform makes inert (Max spacing, Below, Gamma) are hidden
  (`showIf`, §5.2).
  - Hatch, uniform: in Flat shading every front face is lit-eligible with step 1 and the shadow split is
    skipped; in Smooth shading every visible piece is kept instead of going through `bufferSplit`. The
    ground block is untouched.
  - Circles, uniform: the model-surface ring test is true wherever a visible face is, and the ring set's
    gate (`S.shadow.on || circlesThr > 0`) also opens for uniform. The ground ring set is untouched.
  - `lighting`, the default, must run exactly today's code paths; the goldens prove it.

### 3.4 The surface probe and direction fields

Circles already asks "what is at this screen point?" through two closures inside its own loop:
- `castTest`: `pickVisibleFace`, then brightness or buffer, then the shadow map;
- `groundTest`: `coverPoint`, then the ground-plane ray hit, then the shadow map, with the invert page
  bounds.

Phase 0 extracts the **facts** part of both into one probe built once per `generate()`. **As built**
the API differs from the sketch below — separate functions instead of one tagged object, so the hot
path allocates nothing extra: `modelProbe` / `modelShadowed` / `groundProbe` (with a `NO_GROUND`
sentinel) / `groundShadowed` / `groundPageBounds` — see §0.2 and the §5 DONE note. The sketch:

```
probe(px, py) → null                                     nothing there (background)
              | { surf:'model', f, x, y, z, iz, t, shadow() }   visible model face f, world point, depth key,
                                                         brightness, lazy cast-shadow test
              | { surf:'ground', x, y, z, iz, shadow() }        visible ground plane (only when Ground shadow is on)
```

`shadow()` is lazy because Circles' Flat path skips the shadow query when brightness alone already
decides (`brightStep === 1`). A probe that always queried would not change the output, but it would
cost time. Circles' two tests are then rewritten to read the probe while keeping their own decision
logic, and the golden coverage from §4 proves the rewrite neutral. Hatch's shading tests stay as they
are: its analytic per-face clip and exact ground-shadow clip are faster and more exact than sampling.

**Direction fields.** Flow, and Stipple's stroke marks, also need a direction at a point. The probe
gets a companion `dirAt(hit, field)` that returns a unit screen-space direction, or null where the field
is undefined.

- **The surface normal at the point** is the corner normals `M.cn`, interpolated across the visible face
  (barycentric in screen space, perspective-corrected like `worldOnFace`). `M.cn` already follows the
  viewport's smoothing angle and keeps hard edges sharp. On high-poly models directions come out smooth;
  on CAD models they bend only at real creases. `generate()` rotates `pos`/`fn` for the Rotate panel but
  not `cn`, so the rotated copy joins `M._rotCache`.
- **To the screen:** a 3D tangent direction `d` at world point `p` is projected by projecting `p ± ε·d`
  with the same `V`/`P` the solver uses, as the Blender add-on's shader does. This is exact in
  orthographic and a first-order derivative in perspective.
- **Fields:**
  - **light** (Phase 2, the default):
    - `v = normalize(L − (n·L)n)` points up the brightness gradient along the surface, and `u = n × v`
      runs along the isophotes (lines of equal brightness).
    - The direction is `u` rotated towards `v` by the layer's **Angle**. At 0° the strokes wrap around
      the form along the isophotes; at 90° they run from light into dark.
    - It is undefined only where `n ∥ L`, the brightest point, which is normally above the cutoff anyway.
    - On a planar face it is constant, so CAD faces get straight parallel strokes angled by their
      lighting.
  - **axis** (Phase 2): `n × a` for a world axis `a`, which gives rings around the axis (Angle 90° gives
    the meridians). It is undefined where `n ∥ a` — on CAD models, whole faces perpendicular to the axis
    — so it falls back to the light field there.
  - **noise** (Phase 7): a paper-space field from 2D value noise at page-mm coordinates. This is the
    classic flow-field look: it ignores the model's form but is still masked by it.
  - **curvature** (Phase 7): principal directions, with a confidence fallback (§12).

### 3.5 Seeds and determinism

- A small seeded PRNG (mulberry32 or similar) lives in its own worker leaf, `js/worker/random.js`.
  `solver.js` creates one generator per layer from the layer's seed and passes it to the leaf that needs
  it (leaves don't import each other).
- Random types have a **Seed** slider and a **New seed each generate** checkbox (off by default).
  - When the checkbox is on, `gatherSettings` draws a fresh seed for that layer on every generate and
    **writes it back into the layer's `seed`**, so the slider shows it. The current plot is always
    reproducible: switch the checkbox off to freeze that pattern, and a scene saved at that moment
    reloads the same one.
  - With the checkbox on, every auto-generate (a camera move, a setting change) re-rolls the pattern too.
    That is what the checkbox asks for.
  - The golden fixtures keep it off.
- Halftone is a deterministic grid and has no seed.
- The main-thread texture filters' existing use of `Math.random` is out of scope here (and is why
  textures are not in the goldens, §4.5).

### 3.6 Budgets — the Fill cap

Every new type caps its own output, so a mistake in settings can't hang the solve. The cap scales with
the existing cap preset (`S.hatch.cap`), so one slider still bounds solve effort for every fill type.
Its label becomes **"Fill cap"**; the persisted control id `hatchCap` and the settings key stay. The
README's two mentions of "Hatch cap" change with it. A capped layer sets `counts.fillCapped[id]`, and
the status line reports it the way it reports "hatch capped" today. (Built: the label, the README, and
a status line that says "fill capped" for Hatch's flag or any `counts.fillCapped` entry; Isolines cap
on their segment count.)

### 3.7 Where the code goes

| file | contents |
|---|---|
| `js/worker/isolines.js` (**built**, planned as `contours.js`) | level crossings per face, exact chaining through `M.faceNbr`, assembly of kept stretches, `packPaths`; the tone/visibility decisions stay in `generate()` §7.5 |
| `js/worker/streamlines.js` (**built**) | Jobard–Lefer tracer (screen space; surface space in Phase 6); the probe, joins and field stay in `generate()` §7.6 |
| `js/worker/poisson.js` (**built**: the sampling) | variable-radius Poisson disk sampling, and the scribble tour (Phase 5) |
| `js/worker/random.js` (**built**) | the seeded PRNG |
| `js/worker/geom-utils.js` | Halftone's rings reuse `walkCircleSplit`/`makeRingPiece` (already here) |
| `js/worker/mesh.js` | **built:** `M.faceNbr`, the neighbour across each face edge |
| `js/worker/solver.js` | **built:** the probe, `CAD_AXES`, the shared `refineSplits`/`HATCH_CAP`, the Isolines block (§7.5). To add: `dirAt`, one short block per type |
| `js/fill-emit.js` (new, pure) | **built** for `arcs` (`appendArcLayerD`), `paths` (`pathsFromPayload`) and `dots` (`appendDotsD`) — shared by `renderResult` and the harness |
| `js/layers.js` | the `LAYER_TYPES` entries and schema kinds (**built**: select, checkbox, `showIf`, `TONE_SETTING`/`LIT_ONLY`) |

---

## 4. Golden coverage — do this first

**DONE 2026-09-30**, as specified. Built: `js/fill-emit.js` (`appendArcLayerD`, the Circles
emission moved verbatim out of `renderResult`), `C` flattening and the shared `pathDLength` /
`coverageCells` in `tools/harness/svg.mjs`, `fixture-defs.mjs` + `make-fixtures.mjs` writing
`fixtures/curves.pen` and `fixtures/demo-fills.pen`, `fill-matrix.mjs`, Curves in `sweep.mjs` for a
model with curves, and `verify-golden.mjs` driven by a scene table with a `--capture-missing` flag
that never overwrites an existing golden. New goldens: `curves.json` (28 views × 9 layers),
`fills-demo-fills.json` and `fills-arches.json` (6 configurations × 4 views × 5 fill layers each), and
the curves combined hash. Verified:
- every pre-existing golden identical throughout;
- the old inline Circles emission against `appendArcLayerD` on both scenes, stats included, with no
  stack, trim, wobble (plain and shared) and gaps + overshoot (`Math.random` pinned): identical;
- two independent fill-matrix runs: 144/144 pairs identical;
- a mutation test: nudging the circles centre 0.01 px changed exactly `cr`/`f2` (22 of 24 pairs
  each), and doubling the curve surface tolerance changed exactly `kv`/`kh` (25 of 28 views);
- the full `verify-golden` takes about a minute.

Since then each phase has added its layers to the fixture (`fixture-defs.mjs`). As of 2026-10-01 the
fill fixture holds nine layers, and both fill goldens are 6 configurations × 4 views × 9 layers:

| id | layer |
|---|---|
| `h1` | Hatch 45° |
| `h2` | Hatch 135°, Below 0.45 |
| `f1` | Hatch 217°, spacing 0.6–5 mm, Below 0.7 |
| `cr` | Circles, page centre |
| `f2` | Circles, off-centre, spacing 1.5–9 mm, Below 0.6 |
| `f3` | Hatch 100°, Tone uniform |
| `f4` | Circles, Tone uniform |
| `f5` | Isolines, CAD Z, lighting |
| `f6` | Isolines, CAD X, uniform, Offset 0.5, Min spacing 2 mm |

The spec as written before the work:

**Current coverage, measured 2026-09-30:**

| layer | covered today? |
|---|---|
| `so iv ih sv sh cv ch` (edges) | yes — `sweep.mjs`, 28 views, per layer; and the combined SVG hash |
| `kv kh` (Curves) | **no** — neither built-in scene has curves, and neither check lists them |
| `h1 h2` (Hatch) | only in the combined hash, at one camera, with each scene's own shadow settings (the demo: Soft off, Cast on, Ground off — so hatch appears only in cast shadow) |
| `h3` | **no** — listed in the combined set, but `defaultLayers()` has it commented out, so it doesn't exist in the demo scene |
| `cr` (Circles) | **no** — not listed, and `tools/harness/svg.mjs` cannot render circles at all |
| any shadow mode other than a scene's own | **no** |
| texture stacks | **no** |
| Smooth shading | cannot be — no WebGL buffer headlessly |

Phase 0's changes to Circles (§5.5), the new `tone` on Hatch/Circles (§5.6), and every later phase
depend on this coverage existing first.

### 4.1 Render every layer kind headlessly

- Move the circles `d`-string emission out of `renderResult` into the new pure `js/fill-emit.js`, and
  call it from both `renderResult` and `tools/harness/svg.mjs`'s `layerPathD`. The harness reimplements
  nothing, as its README requires.
- Teach `pathDToSegs` and `sweep.mjs`'s `lenOf` to flatten `C` segments, so circle ink counts towards
  length and coverage.
- `layerPathD` already renders Hatch the way `renderResult` does with an empty texture stack (one
  subpath per segment), and Curves through the crease chain.

### 4.2 Committed fixtures

`pen_files/` is local and untracked, so coverage must not depend on it alone. Add
`tools/harness/fixtures/`, generated by a committed script (`make-fixtures.mjs`) so each fixture can be
rebuilt and reviewed:

- **`curves.pen`** — a small version-2 scene embedding a generated OBJ: a torus on a box, plus `l`
  polylines that exercise both curve layers. A helix lying on the torus surface tests the Surface
  tolerance; a polyline passing behind the torus gives hidden stretches (`kh`); one floats in front,
  never hidden. Explicit settings and an explicit layer list, so it doesn't depend on HTML defaults.
- **`demo-fills.pen`** — the built-in demo mesh (`model: { demo: true }`, the torus on a pedestal:
  curved and flat surfaces in one) with an explicit fill-layer list. It lists `h1` 45° and `h2` 135° at
  their default thresholds, and a third hatch at 217° with non-default spacing (the angle range past
  180° that the version-1 migration relies on). It also lists `cr` at the page centre, and a second
  circles layer with an off-centre centre and different spacing, so two circles layers solve in one
  pass list.
- `arches.pen` stays as the user's real-world scene when present.

### 4.3 The shading matrix

A new harness script, `fill-matrix.mjs`, solves each fill fixture under a fixed list of configurations
(Flat shading) at the scene camera plus three more views (one axis-aligned orthographic, two generic).
For every (config, view, fill layer) it records the same fingerprint `sweep.mjs` does: hash, segment
count, drawn length, coverage.

| config | Soft | Cast | Ground | Invert | exercises |
|---|---|---|---|---|---|
| `soft` | on | off | off | off | brightness bands only |
| `soft+cast` | on | on | off | off | cast shadow overriding bands |
| `castOnly` | off | on | off | off | `SHADOW_ONLY_THR` path |
| `all` | on | on | on | off | + ground shadow (hatch's analytic clip, circles' ground rings, and the ring merge across both) |
| `all+invert` | on | on | on | on | Invert shadows on mesh and ground, including the page-bounds widening |
| `groundOnly` | off | off | on | off | ground fill alone |

Run on `demo-fills.pen` and, when present, `arches.pen` (with the same fill-layer list swapped in). The
output is `golden/fills-<scene>.json`, diffed like the sweep. Each later phase adds its own layer
instances (and, from Phase 0, `tone: uniform` variants of Hatch and Circles) to the fixture, and
recaptures in its own commit.

### 4.4 The edge sweep gains Curves

`sweep.mjs` runs on `curves.pen` with `kv`/`kh` added to its layer list, which gives 28 views of the
Curves layers. The existing demo and arches fingerprints keep their seven layers, so their golden files
don't change.

### 4.5 Out of scope, on purpose

- **Texture stacks:** the main-thread filters (overshoot, jitter, gaps, per-segment wobble) draw from
  `Math.random`, so their output is not reproducible. Seeding them is a separate, user-visible change.
- **Smooth shading:** needs the WebGL buffer; it stays on the user's browser checklist.

### 4.6 Procedure

1. Land 4.1 (emitter extraction and `C` flattening) and run `verify-golden`: still identical.
2. Land 4.2–4.4 (fixtures, matrix and curves sweep). Before committing the new golden files, check
   that every hash also present in the old goldens is unchanged, then commit the new ones on their own,
   with the message saying they add coverage and change no output.
3. `verify-golden.mjs` runs the new checks too, and still ends in the single
   `RESULT: all golden outputs identical` line.

---

## 5. Phase 0 — groundwork (output-neutral)

**DONE 2026-09-30**, one commit per step, `verify-golden` identical after each. What differs from the
spec below, and how each step was checked beyond the goldens:
- **5.2** A select renders as a `.projRow` segmented toggle (the Perspective/Orthographic look, the
  shared `positionSegPill`), not `.modeToggle`, which is the icon-tab bar. Each control sits in a plain
  wrapper that `showIf` hides, because `hidden` on a `.ctl` (display:grid) wouldn't take effect. Every
  control has a uniform `sync()`. A scratch check of the loader passed: defaults, valid values, bad
  values, the slider clamp unchanged, `showIf`.
- **5.3** Checked against HEAD's hand-written `fillPasses` over 80 random configurations (layer values,
  Soft shadows, three paper sizes, both orientations, two scenes): identical descriptors.
- **5.4** `renderResult` dispatches on `geometry`, with each existing branch's conditions kept exactly.
  `pathsFromPayload` (in `fill-emit.js`) decodes the `paths` payload. `rescaleCirclesCentres` became
  `rescaleFillCentres`, and the gizmo and rescale use `layerCentreKeys`.
- **5.5** Probe API as built: `modelProbe` / `modelShadowed` / `groundProbe` (null where the model
  covers the ground, `NO_GROUND` where the ray misses the plane) / `groundShadowed` / `groundPageBounds`,
  hoisted out of the per-pass loop. Beyond the Flat-shading goldens, HEAD's worker (via the harness's
  `workerDir`) was compared with the new one under **Smooth shading with a synthetic buffer**: 6
  configurations × 2 scenes, 12/12 identical.
- **5.6** `tone` is the first setting of Hatch and Circles. Max spacing and Below are hidden while
  uniform. A visual check with Ground shadow and Invert confirmed the model surface stays fully filled
  and only the ground inverts. The fixtures gained uniform Hatch (`f3`) and Circles (`f4`) layers, and
  their goldens were captured in their own commit: all old per-layer entries identical, only the
  per-view `_all` coverage totals grew.

Browser-only, left for the user's checklist: the new setting controls and `showIf`, the render
dispatch, the gizmo, and the "Fill cap" label.

The spec as written before the work:

Each step is its own commit, each ending with `verify-golden` identical, including the §4 coverage.

### 5.1 Golden coverage

§4.

### 5.2 Settings schema kinds

Today every fill setting is a slider. The new types need:
- **`kind:'select'`** with `options:[{value, label}]`: the field, the axis, the mark shape, `tone`.
  Two or three options render as a `.modeToggle`, more as a `select`.
- **`kind:'checkbox'`**: "Stop at creases", "New seed each generate". The texture filters already have
  this kind; reuse their markup.
- **`showIf:{key, values}`**: a setting shown only while another setting has one of these values. For
  example, the axis only for the axis field, the dot radius only for circle marks, and Max spacing,
  Below and Gamma only while `tone` is `lighting`.

`buildFillSettings` (`layer-rows.js`) builds the new kinds. The loader (`fillSettingsFor` /
`clampSetting` in `layers.js`) learns them too: a select value that isn't among its options, or a
checkbox that isn't a boolean, takes the default. Today the loader assumes numbers
(`Number.isFinite(+own)`).

### 5.3 `fillPasses` from the schema

Each setting may declare how it reaches the worker:
- `pass:'thr'`: renamed in the descriptor. Settings marked `soft:true` are zeroed when Soft shadows is
  off (today's rule).
- `unit:'mm'`: converted with `mmToPx`.
- `paperHalf`: converted to a worker-pixel centre (today's formula).

The descriptor is then built generically. Hatch and Circles gain the annotations that reproduce their
descriptors exactly (`minSpacing → minS`, `threshold → thr`, `angleDeg`, `centerX/Y`). The worker reads
only the pass objects' contents, so identical contents mean identical output. Halftone's descriptor
also carries the layer's pen width in worker px (§8).

### 5.4 Generic result slot and render dispatch

- **Worker:** the result gets a `fills` object keyed by layer id. `paths` payloads are transferable
  typed arrays (`{ pts: Float32Array (x,y pairs), starts: Int32Array, closed: Uint8Array }`). `arcs`
  payloads are the same piece objects `circlePatternSegs` carries. `dots` payloads are
  `{ circles: Float32Array (x,y,r) }` or `{ strokes: Float32Array (x,y,angle,length) }`.
  `groups`, `hatchCarrier` and `circlePatternSegs` are untouched.
- **`renderResult`:** one branch per `geometry` instead of per type.
  - `paths` takes its pieces from `edgePieces()` for an edge layer and from `fills[id]` for a fill layer;
    both go through the same texture stack and `appendPolylineD`.
  - `arcs` takes them from `circlePatternSegs[id]` (Circles) or `fills[id]` (Halftone); both go through
    the arc texture stack and `fill-emit.js`.
  - `dots` goes through `fill-emit.js` (§8.3).
- **Centre gizmo and `rescaleCirclesCentres`:** key off `paperHalf` settings instead of the type name.

### 5.5 The probe

Build `probe`/`groundProbe` once per `generate()`, and rewrite `castTest`/`groundTest` on top of them
(§3.4).
- The ground-plane setup (`gy3`, `groundWorldAt`, the page bounds) is hoisted out of the per-circles-pass
  loop, where it is recomputed identically for every pass.
- Exact float behaviour must be kept: the same calls, in the same order.
- The §4.3 matrix proves the rewrite neutral: both Circles layers, all six configurations.

`dirAt` is not part of Phase 0; it arrives with its first user, Phase 2.

### 5.6 `tone` on Hatch and Circles, and the Fill cap label

- Add the `tone` select to both schemas (default `lighting`) and the uniform branches described in §3.3.
- Output is identical at the default. Then add `tone: uniform` instances of Hatch and Circles to
  `demo-fills.pen` and capture them in their own commit.
- Rename the cap slider's label to "Fill cap", in the UI and the README (id and key unchanged).

---

## 6. Phase 1 — Contours, built as **Isolines**

**DONE 2026-09-30.** What was built, and how it differs from the spec below:
- **Named "Isolines"**, type key `isolines` (user's choice, 2026-09-30). "Contours" would have sat
  beside the existing Contour edge layer (`sv`/`sh`, `chain:'contour'`, `contourPieces`…) in both the
  UI and the code. The worker leaf is `js/worker/isolines.js`. The rest of this plan still says
  "Contours" in places; read it as Isolines.
- **Settings as specified,** except the axis convention. Tone comes first, per the Phase 0 convention.
  Axis is a segmented X/Y/Z toggle in **CAD letters, Z up** (2026-10-01, at the user's request): the
  convention the axis gizmo, the Rotate sliders and the Z-up import already present. The layer stores
  the CAD letter (default `z`, vertical), and the worker converts it through `CAD_AXES` (`solver.js`):
  CAD X = +X, CAD Z = +Y, CAD Y = −Z, the sign mattering for the level anchor and the Offset direction.
  Flow's Axis field (§7) uses the same table. The spec's "Y is up" below is the internal frame and
  predates this.
- **Groundwork commit, output-neutral:**
  - `M.faceNbr` (`mesh.js`): the neighbour across each face's own edge.
  - The Fill cap value and `refineSplits` hoisted to `generate()` scope, verbatim.
  - `layerPathD` and `fill-matrix.mjs` render and count a `fills` paths payload.
  - "fill capped" in the status line, for any fill layer.
- **Worker:** `isolineChains` (crossings over output-sensitive per-face level ranges, walked exactly
  through `faceNbr`), `assembleChain`, `packPaths`. The §7.5 block in `generate()` does tone (banded,
  as specified), `occlude(…, f, −2)` and the paths payload.
- **One addition — joint bridging.** The first chain-exactness check found runs split at segment
  joints. The neighbouring face touches a segment exactly at its end, and `occlude` can leave a hidden
  sliver there. Hatch bridges the same effect when it merges per-carrier intervals across faces. So an
  interval stopping within a quarter `MIN_SEG` of a segment end is now taken to reach it: a joint
  bridges at most the half `MIN_SEG` Hatch does. This cut path counts by about 21% (fewer pen lifts).
- **Invert shadows, added 2026-10-01** (the user's point: Isolines are banded, so it's the negated
  per-point decision Hatch uses). `invertMesh` is gated as Hatch's `meshInvertActive`, and a uniform
  layer ignores it. The cast-shadow test is one helper (`shadowTestOn`) used both ways. Only the
  all+invert configuration's `f5` goldens changed; they were re-captured in their own commit.
- **Decision — no thinning (user, 2026-09-30).** Levels are evenly spaced in world units, so on paper
  they bunch up where the surface turns away, down to solid ink at silhouettes and on nearly edge-on
  faces. The double-ink search reports this on the fixture (up to ~43,000 px of near-coincident ink in
  a view 1° off edge-on). Thinning by projected spacing (a per-face power-of-two step combined with the
  tone step) was offered and declined: Isolines keep the true projection. **This is expected output,
  not a bug** — don't re-propose thinning without new evidence.
- **Verified:**
  - chain exactness: no coincident chain ends at float64 precision over demo, arches, knot and curves
    × 10 views × 2 axes. What stays near is adjacent levels crowding at silhouettes, or collinear levels
    meeting at an occlusion boundary in edge-on axis views;
  - a UV sphere seen from the top gives one closed ring per level (47/47 orthographic, 35/35
    perspective);
  - cast-shadow-only mode keeps levels only in the cast shadow;
  - Smooth shading with synthetic buffers keeps all / about a quarter / none of the levels for dark /
    mid / above-threshold brightness;
  - about 30 ms per solve on the 26k-triangle knot;
  - the fixtures gained `f5` (Y, lighting) and `f6` (X, uniform, offset 0.5), with all old golden
    entries identical.
- **Browser checklist for the user:**
  - add an Isolines layer;
  - the Axis toggle, Offset, Tone, and `showIf` hiding Max spacing / Below;
  - Lighting in Flat and in Smooth shading, and cast shadows;
  - a texture stack (break at corners, trim, wobble, gaps) on it;
  - Add to Layout, export in both modes, and a `.pen` round trip.

The spec as written before the work:

### 6.1 Settings (`contours`, geometry `paths`)

| key | label | range | default | notes |
|---|---|---|---|---|
| `axis` | Axis | select X / Y / Z | Y | world axis, Y is up (the ground plane is Y-down); slices are perpendicular to it |
| `offset` | Offset | 0–1 | 0 | shifts every level by this fraction of Min spacing; moves lines off a face plane on CAD models |
| `minSpacing` | Min spacing | 0.1–5 mm | 1 | |
| `maxSpacing` | Max spacing | 1–20 mm | 4 | |
| `threshold` | Below | 0.01–1 | 0.92 | `soft` |
| `tone` | Tone | lighting / uniform | lighting | |

Later phases add fields beyond a fixed axis (§12).

### 6.2 Worker algorithm (`contours.js`)

1. **Levels.**
   - Spacing is authored in mm on paper and converted to world units with the solve's own
     `pxPerWorldUnit` (§1.2 of `generate()`): exact in orthographic, measured at the model centre's
     depth in perspective.
   - The scalar per vertex is `h_i = pos_i · axis`, on the rotated positions, so the slices stay fixed
     to the world as the model rotates — like height lines.
   - Level `k` sits at `h0 + (k + offset)·Δ`, anchored at the model's minimum along the axis, so levels
     don't slide when the model moves.
   - In perspective, zooming changes `Δ`, because spacing stays constant on paper. That's the same
     paper-first policy as every other layer.
2. **Crossings, output-sensitive.** For each front-facing face with all three vertices in front of the
   near plane (hatch's rule), compute the range of level indices crossing it (like hatch's
   `cMin/cMax`). Emit one segment per level, between its two edge crossings.
3. **Degenerate levels (the CAD case).**
   - A vertex exactly on a level, common on axis-aligned CAD models, is treated as *above* it (symbolic
     perturbation). A triangle then always has 0 or 2 crossings.
   - Each crossing point is computed **from its edge alone**, with the endpoints in a fixed order (lower
     vertex index first). The two faces sharing an edge therefore produce bit-identical points.
   - Chaining is then exact, by mesh edge id, with no distance tolerance (unlike the edge layers).
4. **Chaining.** Per level, walk from a crossing to the other crossing of the same face, then to the
   neighbouring face across that edge (`et0/et1` plus the new face→edge table). The result is polylines,
   closed when the walk returns to its start. Chains break at back faces (visibility changes there
   anyway), at boundary and non-manifold edges, and at near-clipped faces.
5. **Tone gating (banding).** At each point, level `k` is kept where `k % step(ρ) === 0` (§3.3).
   - In Flat shading with no cast shadow, tone is constant per face, so each segment is decided whole,
     without sampling.
   - Otherwise the segment is split by bisection along its length, the way hatch's
     `shadowSplit`/`bufferSplit` do: `sm.test` at the exact world point on the face in Flat mode, the
     buffer at the projected point in Smooth mode.
6. **Visibility.**
   - Each kept piece goes through `occlude(…, f, −2)`, with depths from the face plane. The segment lies
     inside face `f`, so skipping `f` is exact; hatch treats its carrier pieces the same way.
   - This is more robust than the Curves layer, which can't know its face and so needs a surface
     tolerance.
7. **Emission.** Consecutive visible, kept pieces of one chain join into one polyline, using the exact
   shared points from step 3. Pieces below `MIN_SEG` are dropped. The result is a `paths` payload.

### 6.3 Behaviour

- **Ground shadow:** not drawn. A Y-axis slice never crosses the level ground plane, and X/Z slices
  would be straight parallel lines on it, which hatch already does.
- **Invert shadows:** ~~ignored (§1)~~ — supported since 2026-10-01: the per-point lighting decision
  negated, as Hatch does (§3.3).
- **Smooth shading:** tone comes from the buffer. The harness can't test it (§13).
- **Low-poly models:**
  - Lines are straight across each face and kink at edges, which is correct for the geometry.
  - A face perpendicular to the axis gets no lines (it lies between two levels), or a whole-face
    outline when a level coincides with it. `offset` is the user's control for that.
- **Plotting:** long closed loops and few pen lifts.

---

## 7. Phase 2 — Flow, traced in screen space

**DONE 2026-10-01**, browser-tested by the user. Type key `flow`, name "Flow" (user, 2026-10-01).
What was built, and how it differs from the spec below:
1. **Smoothing angle at load** (`ebc3b58`), a fix the user asked to fold in. A dropped model or the
   demo was built with 30° corner normals whatever the Smoothing angle slider showed, until it was
   next moved (a `.pen` load was fine — its restore re-sends the slider). Every `load`/`demo` message
   now carries the slider's angle (`postModel`, `scene-io.js`). `buildMesh` groups the normals by it,
   and `M.hardEdgeDeg` keeps it, also updated by `recomputeSmoothAngle`. A message without it (the
   harness) gets 30.
2. **Groundwork** (`5b193cf`), output-neutral:
   - `cornerNormals()`: `M.cn` rotated with the Rotate panel, on first use, cached in `M._rotCache`
     and keyed on the `M.cn` it was rotated from;
   - `groundSampling` opens the ground probe and the shared shadow map for Circles or Flow;
   - `packPaths` moved to `geom-utils.js`, and `projectWorld` hoisted;
   - `js/worker/random.js`, `seededRandom` (mulberry32).

   Beyond the goldens, a rotated scene (4 rotations × 3 shadow settings) matched the previous worker
   12/12.
3. **Flow** (`69ba05b`): `js/worker/streamlines.js` (the tracer), `generate()` §7.6 (probe, joins,
   field), the `flow` schema and `rerollSeeds` in `layers.js`. Differences from the spec:
   - **The direction is interpolated as a line field.** Each corner's isophote direction `m × g` is
     summed with doubled angles in the tangent plane (`strokeDir`). The spec's interpolated normal
     then `n × g` swirled into hairpins along a ridge square to the axis (the demo torus's top under
     the Axis field): there the corner vectors are nearly opposite, and their sum's leftover points
     anywhere. A corner whose normal nearly is `g` now weighs nearly nothing.
   - **An alternative Axis field was tried and dropped:** rings round the axis *line* through the
     model centre. It had no ridge problem, but it ignores each object's own shape (it swirled across
     the separate arches and the ground), while level rings follow it.
   - **Stop at creases** compares the two faces' normals against the Smoothing angle. For adjacent
     faces that is exactly `M.eang` (the spec's test); a 0.5–2 px step almost always lands in an
     adjacent face.
   - **Depth jump:** the next point's depth key against the current face's plane carried over to it,
     within 3 × the step × the steeper face's depth gradient — the most a fold between two adjoining
     faces can open up.
   - **Density floor:** a density under Min/Max spacing is no ink. Plain lighting never goes below
     it; it bounds Invert's complement `1 − ρ`, which would otherwise ask for spacings far past Max
     spacing.
   - **Closed lines:** a line that comes back round to its own seed, heading the way it left
     (within 0.5 px sideways), closes into a loop — e.g. the isophote rings round a bright spot.
   - **Line ends:** an end at the outline, a crease or ink-free tone is bisected onto the boundary,
     unless that last bit would come closer to another line than a full step may. An end where a
     neighbour crowds the line stays where the proximity test stopped it.
   - **Fill cap:** counts the *posted* (simplified, 0.1 px) points. Traced points at a 0.5 px step
     capped a fully inked A3 page at the default cap. The solve's own effort is bounded by the area
     and the separation.
   - **Seed grid** at 2 × Min spacing; seeds are tried in a seeded random order with seeded jitter,
     the only random choices.
   - **"New seed each generate"** re-rolls in `doGenerate`, not `gatherSettings`: the SVG export
     calls `gatherSettings` for the settings it records, and must not change the seed. Only enabled
     layers re-roll. The seed setting names its checkbox (`rerollIf`), so the code keys off the
     schema.
   - **Constants:** step `clamp(Min spacing / 4, 0.5, 2)` px, `d_test` 0.5, net turn 2.5π per
     direction, separation grid cell `max(Min, Max / 4)`.
4. **Camera field** (`e49b9b3`, asked for by the user after their browser check): a third Field
   option. Its `g` points from the surface point toward the eye: the view's back axis in
   orthographic, per point in perspective. The strokes follow the lines of equal facing — parallel
   to the outline, wrapping the form, and ringing round a spot seen head-on — and Angle 90° turns
   them toward the outline. Like Axis, it falls back to the light where it is undefined (a face
   seen square-on). A flat face in perspective gets arcs round the point nearest the eye, which is
   what equal facing on a plane is.
5. **Fixtures** (`bb4973e`): `f7` (light, lighting, seed 1) and `f8` (camera, uniform, 30°, Min
   spacing 1.5 mm, seed 7) in `fixture-defs.mjs`. Compared with the previous goldens entry by
   entry: every existing layer entry identical; only the fill list, the per-view `_all` totals and
   the new entries changed. A mutation test (simplification 0.1 → 0.11 px) moved `f7`, `f8` and
   `_all` only.

Verified headlessly:
- separation, by brute force over the posted lines densified to 0.25 px: at least 0.9 of
  `d_test × Min spacing` in six configurations (demo, arches, knot; light, axis, invert, uniform).
  The rest is the 0.1 px simplification on each side;
- Smooth shading with synthetic buffers: dense / sparser / nothing for brightness 0.05 / 0.5 / 0.95;
- cast-shadow-only mode inks only shadows (arches);
- the ground fill, including Invert's page fill outside the shadow;
- the same seed gives the identical plot, and another seed a different one.

Timings: demo 0.4–1.3 s (Axis-uniform the slowest), arches 0.2 s, knot (26k triangles) 0.2–0.35 s.

**Browser checklist for the user:**
- add, duplicate, delete and reorder a Flow layer;
- every setting:
  - the Field toggle, with Axis shown only for the Axis field;
  - Angle, Gamma and Min length;
  - Max spacing, Below and Gamma hidden while Tone is Uniform;
  - Stop at creases;
- Seed, and **New seed each generate**: the first checkbox setting on a fill layer — its slider
  should show each new seed;
- Flat vs Smooth shading on one scene, and the Smoothing angle moving where lines stop at creases;
- Soft, Cast and Ground shadows, and Invert shadows (a uniform layer ignores it on the model);
- the Rotate panel;
- a texture stack;
- Add to Layout, export in both modes, and a `.pen` round trip.

The spec below predates the CAD-axis and Invert decisions; where they apply, they are marked
**(updated 2026-10-01)**.

### 7.1 Settings (`flow`, geometry `paths`)

Order the row as Isolines does: Tone first.

| key | label | range | default | notes |
|---|---|---|---|---|
| `field` | Field | light / camera / axis | light | **camera added 2026-10-01** (§7 note, step 4); noise and curvature join in Phase 7 |
| `axis` | Axis | X / Y / Z (CAD) | **Z** | `showIf` field = axis. **(updated 2026-10-01)** CAD letters through `CAD_AXES`, as Isolines |
| `angleDeg` | Angle | 0–180° | 0 | rotation within the tangent plane (§3.4) |
| `minSpacing` | Min spacing | 0.2–5 mm | 0.8 | |
| `maxSpacing` | Max spacing | 1–20 mm | 5 | |
| `threshold` | Below | 0.01–1 | 0.92 | `soft` |
| `gamma` | Gamma | 0.2–5 | 1 | §3.3 |
| `minLength` | Min length | 0–20 mm | 2 | shorter streamlines are dropped |
| `creaseStop` | Stop at creases | checkbox | **on** | end a line where it crosses a hard edge (the smoothing angle), which keeps CAD faces clean |
| `tone` | Tone | lighting / uniform | lighting | |
| `seed` | Seed | 1–9999 | 1 | |
| `seedRandom` | New seed each generate | checkbox | off | §3.5 |

Internal constants, to be tuned during the phase and recorded here:
- step `h` ≈ Min spacing / 4, clamped to 0.5–2 px;
- separation test ratio `d_test = 0.5` (Jobard–Lefer);
- a maximum accumulated turn per line, which stops spirals near singular points;
- a maximum line length.

### 7.2 Worker algorithm (`streamlines.js`) — Jobard–Lefer with varying separation

The key property: tracing in screen space over the **visible** surface means hidden-line removal comes
for free, because every point is on the visible surface by construction. Spacing is also measured on
paper, which is what the plot needs.

1. **Separation grid.** A uniform grid in screen px, with a cell size of about Min spacing. Every
   accepted line point registers in it with its local `d_sep`.
2. **Seeds**, tried in two stages:
   - Jobard–Lefer neighbour seeding: from each finished line, candidates at `±d_sep` perpendicular to
     it, at each sample. This is what produces the evenly spaced fill.
   - A jittered grid over the domain (as the Blender add-on seeds), to reach regions the first stage
     can't, such as separate objects and islands of shadow.

   A candidate is accepted only if `ρ > 0` there and it is at least `d_sep` from every registered point.
3. **Integration.** Second-order (midpoint) steps of length `h`, forwards and backwards from the seed.
   The field is a line field (direction ± is the same line), so each new direction is flipped to agree
   with the previous one.
4. **Stop conditions**, checked at each step:
   - there is no surface (`probe` returns null);
   - there is an occlusion or depth jump: the new point's depth key disagrees with the previous face's
     plane extrapolated there, or its shell (`M.comp`) changed;
   - `creaseStop` is on and the face changed across a hard edge (`M.eang` at or above the stored
     smoothing angle — §0.2);
   - `ρ = 0`: brighter than "Below", or outside a shadow in shadow-only mode;
   - the line is closer than `d_test · d_sep(x)` to another line;
   - the field is undefined there (`dirAt` returns null);
   - the accumulated turn or the maximum length is exceeded.

   The last step is bisected against the surface and visibility stops, so lines end on the outline
   instead of up to `h` short of it.
5. **Tone.** `d_sep(x) = minS / ρ(x)`, with γ applied (§3.3). As the surface brightens, lines end where
   their neighbours come too close, which gives tapered, hand-drawn ends. **(updated 2026-10-01)**
   Invert shadows uses `ρ' = 1 − ρ` (§3.3), gated like Isolines' `invertMesh`; Tone: uniform is
   `ρ = 1` everywhere on the model and ignores Invert there.
6. **Ground shadow.** Included, because the probe supports it (widen `groundProbe`'s and
   `needSharedShadowMap`'s gates first — §0.2). The ground normal is internal +Y (CAD Z), so its light or
   axis field is constant and the lines on it are straight, inked only where the ground is in shadow.
   The depth-jump stop keeps model lines and ground lines separate. **(updated 2026-10-01)** Under
   Invert shadows the ground fills outside its shadow, as Hatch and Circles do (to the page bounds,
   `groundPageBounds`).
7. **Output.** Open polylines, dropping those shorter than `minLength`, as a `paths` payload.

### 7.3 Expected cost

- At 1 mm Min spacing, an A4 page entirely in the darkest tone holds about 62 m of line. At a 0.25 mm
  step that is about 250k probe and grid steps, which should take well under a second or two in the
  worker.
- At 0.3 mm spacing it is several times that. The cap (§3.6) bounds it.
- Timings on the demo, `arches.pen` and one high-poly model get recorded here when the phase is done.

---

## 8. Phase 3 — Stipple

**DONE 2026-10-02**, browser-tested by the user. Type key `stipple`, name "Stipple" (user,
2026-10-01). Fixture layers `f9` (0.4 mm circle marks with lighting) and `f10` (strokes along the
camera field, uniform) joined the goldens with the Horizon change (§3.3). What was built, and how it
differs from the spec below:
1. **Shared probe** (`e9fe2eb`, output-neutral, Flow's goldens included): Flow's probe moved out of
   its block into `samplerFor(pass, wantDir)` (`generate()` §7.55). Stipple therefore samples exactly
   the same tone (Gamma, Invert's complement, uniform, the density floor, the ground shadow) and the
   same field. `wantDir` false skips the direction work.
2. **Stipple** (`5d3db99`):
   - `js/worker/poisson.js` and `generate()` §7.7;
   - the `stipple` schema;
   - `appendDotsD` in `fill-emit.js`, used by `renderResult`'s new `dots` branch and by the
     harness (`layerPathD`, `fill-matrix.mjs`'s element count).

   Differences from the spec:
   - **Stroke direction "field"** is Flow's Light / Camera / Axis field, not the light field alone
     (user, 2026-10-01): Direction Fixed / Random / Field, then Flow's Field toggle and Axis. Angle
     is the page angle when Fixed (Hatch's convention, `(cos a, sin a)` on the screen, y down) and
     the turn within the surface when Field. A dot where the field is undefined takes the Fixed
     angle. Random draws from the layer's seeded generator.
   - **`showIf` takes a list** of conditions that must all hold. The Field toggle shows only for
     Mark = Stroke *and* Direction = Field.
   - **Spacing: a candidate is kept clear of its OWN spacing only** (`be79100`, 2026-10-02,
     after the user's browser check). The spec's `max(r_candidate, r_neighbour)` was
     built first and cut half-disc holes out of dark areas. A sparse dot at the edge of a dark area
     (the lit pedestal top beside its dark front face, or its cast-shadow band) forbade dark dots
     within its own wide spacing. On a hard tone step over 20 seeds, the dark side's density next
     to the boundary fell to 0.55 of its interior. With each dot's own spacing it never falls
     below 0.99: the dark area fills right up to the edge, and the sparse side keeps one sparse
     spacing off it, its normal gap. Flow's tracer already used this rule. The guarantee is now
     that every dot is at least its own spacing from every dot kept before it, so any two dots
     are at least the smaller of their spacings apart, and never closer than Min spacing.
   - **Seeding:** the seed grid is at 2 × Min spacing, like Flow's, not Max spacing, so small
     shadow islands are reached. Seeds are tried in a seeded random order with jitter.
   - **20 candidates per dot**, not Bridson's 30. 30 was measured: 2.5% more dots (0.54 vs 0.53 of a
     hexagonal packing) for 25–45% more time.
   - **Marks:** a circle mark is a whole ring, emitted exactly as a Circles ring (`appendArcLayerD`,
     four Béziers). A stroke mark is a two-point subpath centred on its dot. Neither can be
     zero-length: the schema minimums are 0.05 mm for both radius and length — the length lowered
     from 0.2 mm at the user's request (2026-10-02), for a stroke that reads almost as a dot — and
     the worker floors a stroke at 0.1 px, which survives the 2-decimal rounding in any direction.
   - **Marks are clipped at the outline** (`c338be9` + `41a55db`, 2026-10-02, the user's request
     after their browser check; the spec didn't ask for it). A mark never leaves its dot's surface
     patch — the edges Flow's lines end on. Flow's `joins` moved into the shared block (§7.55,
     output-neutral) next to a new `surfaceAt`. A new **Stop at creases** checkbox (default on,
     like Flow's) adds hard creases to those edges.
     - A point of a mark is on the patch when the straight walk to it from the dot stays on it, in
       2 px steps (what `joins` is made for), with the leaving step bisected onto the edge
       (`markReach`).
     - Strokes are trimmed on each half.
     - Rings are walked with `walkCircleSplit` (exported from `geom-utils.js`) at a 1 px seed pitch;
       only their arcs on the patch are posted. Rings under half a pixel (the 0.15 mm default)
       aren't walked: the pen is wider than any spill.
     - The `dots` payload became `{ circles: x,y,r, arcs: x,y,r,u0,u1 }` or
       `{ strokes: x0,y0,x1,y1 }` (§5.4's centre/angle/length strokes predate it).

     Checked with an instrumented worker copy that samples every posted mark every 0.25 px against
     its dot's shell:
     - strokes: no crossings on the demo (random, and camera field with Invert + Ground), arches
       and the knot;
     - rings: 1 of 6547 on the demo with 1 mm rings, a 0.01 px graze. A graze shorter than the seed
       pitch can stray at most pitch² / (8·radius); at a 2 px pitch, 3 rings strayed.

     Cost: about 30% more on rings big enough to walk (156 vs 120 ms); nothing for the default
     radius.
   - **Help text** about the pen width adding to a mark's size isn't shown, because the schema has
     no help-text field. It's in the schema comment and this note.
3. **Fixtures:** `f9` and `f10` above, captured with the Horizon goldens. The fill matrix's
   coverage-total code had to stop spreading a layer's segments into `push(...)`, which overflowed
   the call stack on a Stipple layer.

Verified headlessly:
- the spacing, as a unit test on `poisson.js` with synthetic density fields (uniform, a gradient,
  checkerboard islands of no ink, a hard step): every dot at least its own spacing from every
  earlier dot (ratio ≥ 1.000), no dot in zero ink, 0.53–0.57 of a hexagonal packing at the local
  spacing; on the step, the dark side's edge density at least 0.99 of its interior over 20 seeds
  (0.55 under the first, `max`, rule);
- the same seed gives the identical plot, and another seed a different one;
- Smooth shading with synthetic buffers: 78k / 13k / 0 dots for brightness 0.05 / 0.5 / 0.95;
- the look of circle, Fixed, Random and Field (Camera) strokes, and Invert with Ground shadow.

Timings: a lit demo scene 0.3 s (11k dots); the heaviest case, Invert + Ground filling the whole A3
page at 0.6 mm, 1.3 s for 147k dots. **Output size:** a circle mark costs about 190 bytes of `d`, so
that heaviest case is a 28 MB path (stroke marks 4.6 MB); a normal lit scene is about 2 MB. The plot
sort takes 0.5 s on 147k marks. If the size matters in practice, a mark could be two Béziers instead
of four (radial error under 2% of the radius) — not done, so the marks stay true circles like Circles'.

**Browser checklist for the user:**
- add, duplicate, delete and reorder a Stipple layer;
- Mark Circle / Stroke, with Radius and Length following it;
- Direction Fixed / Random / Field, with the Field toggle, Axis and Angle showing only where they
  apply — the first setting with a two- and three-condition `showIf`;
- Seed and New seed each generate;
- Tone, Gamma, Below; Flat vs Smooth shading; Soft, Cast, Ground and Invert shadows;
- the Texture tab offers no filters for a Stipple layer;
- large rings and long strokes stop at the outline and, with Stop at creases, at hard creases;
- Add to Layout; export in both modes, with the plot sort, and a `.pen` round trip;
- the Blender import of an exported file (circle marks are four-Bézier rings; stroke marks are
  two-point paths).

The spec as written before the work:

### 8.1 Settings (`stipple`, geometry `dots`)

| key | label | range | default | notes |
|---|---|---|---|---|
| `minSpacing` | Min spacing | 0.2–5 mm | 0.6 | minimum distance between dots in the darkest tone |
| `maxSpacing` | Max spacing | 0.5–10 mm | 3 | |
| `threshold` | Below | 0.01–1 | 0.92 | `soft` |
| `gamma` | Gamma | 0.2–5 | 1 | |
| `shape` | Mark | circle / stroke | circle | |
| `radius` | Radius | 0.05–2 mm | 0.15 | `showIf` shape = circle |
| `length` | Length | 0.2–5 mm | 1 | `showIf` shape = stroke |
| `strokeDir` | Direction | fixed / random / field | fixed | `field` = Flow's light field (needs Phase 2) |
| `angleDeg` | Angle | 0–180° | 45 | `showIf` strokeDir = fixed or field |
| `tone` | Tone | lighting / uniform | lighting | |
| `seed` / `seedRandom` | Seed / New seed each generate | as Flow | | |

### 8.2 Worker algorithm (`poisson.js`)

Variable-radius Poisson disk sampling (Bridson's algorithm) in screen px:
- **Radius:** each point `x` carries `r(x) = minS / ρ(x)`.
- **Candidates:** drawn from the annulus `[r, 2r]` around an active point, up to 30 tries each. A
  candidate is accepted if `ρ > 0` there and no neighbour lies within `max(r(candidate), r(neighbour))`.
  **(Changed 2026-10-02: within `r(candidate)` only, and 20 tries — see the note above.)**
- **Acceleration grid:** cell size `minS/√2`.
- **Seeding:** a single start point can't reach separate dark areas across empty regions. A jittered grid
  of seed candidates, at Max-spacing pitch, restarts the process wherever an unclaimed valid seed
  remains.
- **Ground:** included, through the ground probe.
- **Invert shadows (updated 2026-10-01):** the density complement `ρ' = 1 − ρ` (§3.3); a uniform layer
  ignores it on the model.
- **Output:** circle marks `(x, y, r)`, or stroke marks `(x, y, angle, length)` with the angle set by
  `strokeDir`.
- **Rendering plumbing still to add:** a `dots` branch in `renderResult`, the `dots` emitter in
  `fill-emit.js`, and the same in the harness (`layerPathD`, `fill-matrix.mjs`'s element count).

### 8.3 Rendering and plotting

- **Circle mark:** a closed circle of the set radius, as four Bézier `C` segments. `path-model.js`
  already parses, trims and sorts `C` segments.
- **Stroke mark:** a two-point subpath of the set length, centred on the dot.
- **Never a zero-length subpath** (§1).
- **Mark size:** a circle much smaller than the pen width draws a round dot roughly the pen width plus
  2 × radius across. The setting's help text says the pen width is part of the mark.
- **Size of the output:** 100k circle marks make a `d` string of several MB. The browser copes; the
  stats line reports the dot count, and the cap (§3.6) bounds it.
- **Plot order:** the sort is benchmarked at 100k subpaths (`sort-bench.mjs`).

---

## 9. Phase 4 — Halftone

**DONE 2026-10-03**, browser-tested by the user ("all tests pass"). Type key `halftone`, name
"Halftone". Commits: `a2ff98b` (markReach hoisted, makeRingPiece exported), `d081d72` (the harness
reads an arcs payload), `62e08cc` (`penWidth`), `2342360` (Halftone), `08e6b12` (goldens).

**Goldens:** fixture layers `f11` (the defaults, lighting) and `f12` (uniform, a 3 mm grid at 15°,
Max dot 0.7, off-centre, Stop at creases off) joined the fill matrix of both scenes. Old against new,
entry by entry: all 455 earlier (view, layer) entries per scene identical; only `f11`/`f12` were
added, and the `_all` coverage record moved with them. Nothing hit the cap. Mutation tests on
`demo-fills`:
- perturbing Gamma in the coverage map moved `f11` only, in every configuration but Ground only;
  `f12` (uniform) held;
- perturbing the ring step in `dotRings` moved `f11` and `f12` and nothing else.

The user chose all four proposals from §0.3, shown
to them as an interactive page comparing ring rules and tone maps:
1. **Tone map:** coverage `c = 1 − (t / Below)^Gamma` below Below, 0 above it. The dot shrinks
   smoothly to nothing at Below, and Gamma > 1 darkens the mid-tones, the same direction as on
   Flow and Stipple. `samplerFor(pass, wantDir, 'coverage')` (§7.55) gives it, with Invert's
   `1 − c` and no floor; uniform, the ground and `skyFill` are unchanged.
2. **Ring rule (changed from step 3 below):** rings at `R − w/2`, then every `w` inward while
   above `w/2`, and **one centre ring sized to close the hole** they leave,
   `max(w/4, hole − w/2)`, so the ink edge lands exactly on `R` (π R², to float precision, for
   every R past the smallest mark). The spec's fixed `w/4` centre left a ring-shaped gap in some
   dots, and drew every dot between `w/4` and `w` at one size (ink radius 0.75 w), a flat step in
   the light tones.
3. **Dots smaller than the smallest mark** (a `w/4` ring, ink radius 0.75 w): **rounded by
   area.** Drawn at that mark when they ask for at least half its area, skipped otherwise. The
   smallest mark is also never under 0.05 px.
4. **Stop at creases** checkbox (default on), as Flow and Stipple have.

What was built:
- **Output-neutral first:** `markReach` hoisted out of Stipple's block to just after §7.55;
  `makeRingPiece` exported; the harness renders and counts `fills[id].pieces` (`layerPathD`,
  `fill-matrix.mjs`).
- **`penWidth`** on a type (`LAYER_TYPES`) makes `fillPasses` add `penW`, the pen's width in
  worker px. While such a layer is on, changing its pen (`layer-rows.js`), editing that pen's width
  (`pen-library.js`), or deleting its pen (moving it to another) calls `markStale()`. A Layout
  block never re-solves.
- **`js/worker/halftone.js`**, a leaf: `dotRings(R, w)` and `halftoneDots(…)`, the grid over
  `groundPageBounds` through the layer's centre, turned by Angle (Hatch's convention), one probe
  per grid point, capped on the ring count.
- **`generate()` §7.8:** each dot is clipped like a Stipple ring (`walkCircleSplit` with
  `markReach`). Only the outer ring is walked first; when it stays whole, every ring inside does
  too, since each lies on the same rays from the centre. Rings under 0.5 px aren't walked, as for
  Stipple. Each ring gets its own `ringIdx`, so the arc texture filters' spacing jitter moves every
  ring on its own. Posted as `fills[id] = { pieces }`, rendered by `renderResult`'s existing
  `arcs` branch.

Verified headlessly:
- the leaf, with synthetic probes: ink area exactly π R² for every dot past the smallest mark
  (pen widths 0.2–2.5 px); rings `w` apart, outer ones above `w/2`, the centre one in
  `[w/4, w/2]`; small dots rounded by area; grid points exactly on the rotated grid at 0/15/45/75/
  90°, none outside the page; the cap;
- the demo scene, with an instrumented worker copy that samples every posted ring every 0.25 px
  against its dot's shell. **No cut arc ever left its patch.** Some whole inner rings stray:
  11–58 per run, out of 30k–141k rings, over six runs (lit, uniform, a 4 mm grid with Max dot
  0.7, Invert with Ground, Horizon):
  - rings under 0.5 px, which aren't walked: at most 0.45 px past the edge, under the 0.56 px
    pen;
  - larger whole rings: under 0.15 px, the walk's graze limit.
- the look: lit, inverted with Ground shadow, uniform, Horizon.

  The same check on `arches.pen` and `knot.pen`, six runs each: the same picture, no cut arc
  across, whole rings at most 0.39 px past the edge against a 0.8 px pen.

Timings (Flat, defaults: 2 mm grid, 0.2 mm pen): the demo 0.65 s for 14.8k dots and 46k rings;
arches 0.3 s; the knot (26k triangles) 0.73 s. The heaviest case, a 4 mm grid with Max dot 0.7,
inverted over the whole page: 4.5–5.5 s on all three for 43k–95k rings (where that time goes
was not profiled).

**Browser checklist** (all passed, 2026-10-03):
- add, duplicate, delete and reorder a Halftone layer; every setting, with Below and Gamma hidden
  while uniform;
- the centre gizmo moves the grid, and a paper change keeps it;
- change the layer's pen, and edit that pen's width in the Pen library: the preview goes stale and
  re-solves, with the rings re-spaced. Add to Layout, then override the block's pen: its rings
  stay as drawn;
- Flat vs Smooth shading; Soft, Cast, Ground, Invert and Horizon;
- dots clipped at the outline, and with Stop at creases at hard creases;
- a texture stack (trim, overshoot, spacing jitter, wobble, gaps);
- export in both modes with the plot sort, a `.pen` round trip, and the Blender import.

The spec as written before the work (it predates the CAD-axis, Invert, Horizon and clipping
work):

### 9.1 Settings (`halftone`, geometry `arcs`)

| key | label | range | default | notes |
|---|---|---|---|---|
| `pitch` | Grid spacing | 0.5–10 mm | 2 | distance between dot centres |
| `angleDeg` | Angle | 0–90° | 45 | grid rotation (the classic screen angles are 15/45/75) |
| `maxDot` | Max dot | 0.3–0.75 × grid spacing | 0.5 | the radius of the darkest dot, as a fraction of the grid spacing: 0.5 touching, 0.71 covering the cell |
| `threshold` | Below | 0.01–1 | 0.92 | `soft` |
| `gamma` | Gamma | 0.2–5 | 1 | |
| `tone` | Tone | lighting / uniform | lighting | uniform = every dot at Max dot |
| `centerX` / `centerY` | Center X / Y | `paperHalf` | 0 | grid origin, dragged with the centre gizmo like Circles; keeps the grid still when the model moves |

### 9.2 Worker algorithm

1. **Grid.** Dot centres on a rotated grid at `pitch`, anchored at the layer's centre in page
   coordinates, covering the model's (and, with Ground shadow on, the ground shadow's) screen bounds.
2. **Dot size.** Tone is sampled once, at each centre, through the probe. Darkness maps to the covered
   area:
   - coverage `c = ρ` (with γ), and radius `R = maxDot · pitch · √c`;
   - `ρ = 0` gives no dot;
   - area-proportional, so tone reads correctly.
3. **Filling a dot with the pen.** The descriptor carries the layer's pen width `w` at generate time.
   - Rings are drawn at radii `R − w/2, R − 3w/2, …` while they stay above `w/2`, so the pen's strokes
     tile the disc.
   - The innermost mark is a circle of radius `w/4`: never a zero-length subpath, and the pen's own
     width fills the centre.
   - A dot with `R < w/4` is skipped, because the pen can't draw it smaller than itself.
4. **Clipping at the outline.** Each ring is walked with the existing `walkCircleSplit`
   (`geom-utils.js`) against "same visible surface patch as the centre" — the probe's face shell and
   depth continuity, not tone.
   - A dot near the outline is therefore cut by it rather than spilling onto the background or onto
     another object.
   - Output pieces are the same `{cx, cy, radius, u0, u1, closed}` arcs Circles emits, built by
     `makeRingPiece`.
5. **Pen width is baked in.**
   - Changing the layer's pen, or editing that pen's width in the library, marks the solve stale for
     layers of this type, so auto-generate refreshes them.
   - A Layout block's style override never re-solves; a frozen block keeps the rings it was drawn with.
     That is the user's stated behaviour.
6. **Invert shadows:** coverage complement `c' = 1 − c` (§3.3; the 2026-10-01 decision). **Ground:**
   included, through the ground probe.

### 9.3 Rendering

Halftone renders through the same `arcs` emitter as Circles (`fill-emit.js`), so its rings are true
Béziers, and the arc texture filters apply (wobble, gaps and trim work on rings as they do for Circles).
A dot of `n` rings is `n` closed subpaths, which the plot-order sort visits in sequence.

---

## 10. Phase 5 — Scribble

**DONE 2026-10-03**, browser-tested by the user ("everything works"). Type key `scribble`, name
"Scribble". Commits: `cbd25f0` (Scribble), `fc9f9c1` (goldens).

**Goldens:** fixture layers `f13` (the defaults, lighting) and `f14` (uniform, Min spacing 1.2 mm,
Max jump 4, Turn 0, Smooth off, Stop at creases off) joined the fill matrix of both scenes. Old
against new, entry by entry: all 525 earlier entries per scene identical; only `f13`/`f14` added,
and the `_all` coverage record with them. Nothing hit the cap. Mutation tests on `demo-fills`:
- perturbing the Turn cost moved `f13` only; `f14` (Turn 0) held;
- perturbing the jump reach moved `f13` and `f14` and nothing else.

Before building, the spec was gone through against §0.1 and
shown to the user as an interactive prototype that toured the same points three ways. The user's
choices:
1. **Turn**, a new slider from 0 to 4, default 1. The next point is the cheapest by
   `d · (1 + turn · (1 − cos θ))`, θ being the turn the stroke would make. Turn 0 is the spec's
   plain nearest neighbour, which zig-zags (mean turn about 61°); 1 gives smoother loops (about
   38°). It is purely a matter of look and doesn't save pen lifts.
2. **Lone points are dropped.** A zero-length subpath is not a mark. About 1.5% of points at Max
   jump 2.5, but 19% at 1.2.
3. **No Min length.** It would cut ink from small dark areas.
4. **Smooth** stays, on by default, sampled to a polyline in the worker. The layer is plain `paths`
   and takes the edge layers' texture filters. The spec's exact Béziers would have needed a new
   output kind.

Also built without a setting: **each stroke grows from both ends**. When the stroke dead-ends, it
turns round and grows from its first point. In the prototype that gave 20–26% fewer pen lifts and
30–40% longer strokes.

What was built (one commit, `cbd25f0`):
- **`js/worker/scribble.js`**, a new leaf (§3.7 had put the tour in `poisson.js`):
  - `scribbleTour`: the tour over a grid of cells a quarter of Max spacing; visited points leave
    their cell. A jump is limited by Max jump × the current point's own spacing.
  - `strokePolyline`: a centripetal Catmull-Rom spline, each span sampled so the curve is never
    more than 0.1 px off the posted polyline. The sample count comes from a bound on the span's
    second derivative, so no simplification pass is needed (Flow's lives in its own leaf).
- **`generate()` §7.9:**
  - the points come from `poissonDots` with `samplerFor(pass, false)`, exactly as Stipple places
    them, so Tone, Gamma, Below, Invert, the ground and the Horizon behave the same;
  - two points may be joined only when `markReach` reaches all the way: the straight line stays
    on the first point's patch. The edges are those Flow's lines and Stipple's marks stop at, and
    with Stop at creases, hard creases;
  - a smoothed span must pass the same walk along its curve, or it is drawn straight;
  - posted with `packPaths`.
- **The `scribble` schema**: Stipple's tone settings, then Max jump, Turn, Smooth, Stop at
  creases, Seed and New seed each generate.

Verified headlessly:
- **The leaf**, with Poisson points over two discs, five seeds and five Max jump / Turn
  combinations:
  - every link stays on its disc, and no jump is longer than its limit;
  - every point is used at most once, and the unused ones match the lone count;
  - the spline goes through every point and is never more than 0.096 px off the true curve (the
    tolerance is 0.1).
- **The demo, arches and the knot**, six runs each (lit, straight with Turn 0, uniform, Ground,
  Invert, Horizon), with an instrumented worker copy. It samples every posted stroke every 0.25 px
  against its first point's shell:
  - no stroke left its surface, except one on arches (uniform, Stop at creases off);
  - that stroke's 7.9 px straight link jumps a sliver of visible ground under 1 px wide between
    two parts of the same arch. This is the 2 px resolution of the patch walk that Flow and
    Stipple share (`joins` is made for points about 2 px apart), not something new to Scribble.
    It happened once in about 12 million samples over the 18 runs.

Timings (Flat, defaults): the demo 0.55 s (11k points, 426 strokes); arches 0.2 s; the knot 0.6 s.
The heaviest case, Invert with Ground over the whole page: 3.2 s on the demo (147k points, 5.2k
strokes), about 2 s on arches and the knot.

**Browser checklist** (all passed, 2026-10-03):
- add, duplicate, delete and reorder a Scribble layer; every setting, with Max spacing, Below and
  Gamma hidden while uniform;
- Turn 0 against 1 and 4; Smooth on and off; Max jump low (more, shorter strokes and dropped
  points) and high;
- Seed and New seed each generate;
- Flat vs Smooth shading; Soft, Cast, Ground, Invert and Horizon;
- strokes stop at the outline, and with Stop at creases at hard creases;
- a texture stack (break at corners, trim/extend, overshoot, wobble, gaps);
- Add to Layout; export in both modes with the plot sort; a `.pen` round trip; the Blender
  import.

The spec as written before the work:

A separate type (`scribble`, geometry `paths`) rather than a Stipple mark. Its output is polylines that
take the `paths` filters, while Stipple's `dots` take none, and a type's geometry is fixed, so the two
can't be one type.

| key | label | range | default |
|---|---|---|---|
| `minSpacing` / `maxSpacing` / `threshold` / `gamma` / `tone` / `seed` / `seedRandom` | as Stipple | | |
| `maxJump` | Max jump | 1–10 × local spacing | 2.5 |
| `smooth` | Smooth | checkbox | on |

Algorithm:
1. **Points.** Generate the Poisson points exactly as Stipple does — Invert shadows included (the
   density complement, §3.3).
2. **Tour.** A greedy nearest-neighbour tour through the points, using the Poisson grid.
   - The next point must be on the same surface and depth patch (the probe's depth key and shell), and
     within `maxJump` × the local spacing.
   - When no point qualifies, the stroke ends and a new one starts from an unvisited point.
   - The Blender add-on has no such limit, so its connecting jumps draw across light areas.
3. **Smoothing.** With `smooth` on, a Catmull-Rom spline through the points, converted exactly to cubic
   Béziers (compact `C` segments), or sampled to a polyline if a texture filter needs points.

---

## 11. Phase 6 — Flow, traced on the surface

**DONE (2026-10-08).** Built in two steps (below), browser-tested by the user ("seems to work
well"), goldens `f15`/`f16` in `7a4c19b`. How it differs from the spec further down:
- **The ground is not traced in either mode** (decision 4): it is a straight hatch, so surface mode
  never walks the ground plane, and nothing of the plane tracing was kept.
- **Separation is not a 3D grid**: points are filed by their page point and compared by their true
  3D distance, with `reach(P, r)` bounding the page query (a 3D grid would mostly look up empty
  cells: the surface is a sheet through them).
- **Seeds only where a surface is seen** (`seen`), so hidden surface is crossed only by lines
  passing through it.
- The spec's "Cost" item held: surface mode is about 4–6× screen mode (timings below).

Decided with the user, after an interactive prototype (analytic spheres) and renders from the
real worker:
1. **A `traceIn` select on Flow**, "Trace in": Screen (the default) / Surface.
2. **Spacing measured at each point's own depth**: even on the object, bunching on paper only where
   the surface turns away.
3. **No cut-off where lines crowd at the outline** (it also broke lines into dashes), matching the
   Isolines decision.
4. **Flow's ground becomes a plain straight hatch, in both modes** (user, 2026-10-07). Traced, the
   ground's lines all follow one 3D direction and so converge on one vanishing point. An evenly
   spaced tracer can keep a fan apart only by ending lines, which gives ragged gaps, density jumps
   and missing lines. The user's screenshots showed this in screen and surface mode alike. Four
   ways of tracing it on the plane were rendered and rejected:
   - even on the plane: a solid band at the horizon, fill cap hit;
   - with a paper floor: anisotropic, and slow;
   - stopping at the floor: from a low camera the whole ground disappeared;
   - surface model with a screen ground: the fan problem remains.

**Done:**
- `e1897b6` (output-neutral): Hatch's exact ground fill lifted into **`groundLines(fam)`**
  (`generate()` §6.96), for Flow to reuse; `samplerFor(pass, { dir, ink })` takes options.
- `fb896ff`: `verify-golden` runs its captures in parallel (about 9 minutes, from about 20).
- `1aba85e` on the local branch **`wip/surface-flow`** (made from `3024afc`; **not for merging**):
  the whole surface tracer as it stood, ground experiments included. Now fully brought over (step
  2), so the branch can be deleted once the user agrees.
- **Step 1, `2344721` + goldens `a42c646`: Flow's ground hatch**, both modes.
  - `samplerFor` takes `{ ground }` (default true); Flow's tracer passes false.
  - `flowGround` (§7.6) draws the ground through `groundLines`: lines at Min spacing along
    `probe.groundDir` at the point below the model (`M.center` at `GS.gy`, GS's own reference
    point, so in front of the camera whenever GS exists), sub-MIN_SEG gaps bridged as Hatch's.
  - GS's gate opens for Flow; Flow left `groundSampling`.
  - Where the field has no ground direction (the Light field with the light straight overhead)
    there are no ground lines, as before.
  - The goldens moved only for `f7`/`f8`/`_all` in the four Ground configurations, compared entry
    by entry. The big drop at `all+invert|axis+Z` is the ground plane edge-on to that level view:
    GS gives up there, and Hatch draws no ground in it either.
- **Step 2, `7eae5e5`: Trace in: Surface**, with no ground code (none of the WIP's ground
  walking, plane tracing, floor or ground seeds came over).
  - Leaf: `traceSurfaceStreamlines` (points `{ P, f, f2 }`; `seedAt` returns `{ f, P }`),
    `simplifyPolyline` (the old `simplify`, exported).
  - `generate()`: `flowOnSurface` (§7.6); `probe.at`, model only; `dir3At` and `faceDir3`, which
    the probe now uses too; `hardBetween`, which `joinsFor` now calls; and `visibleOnFace`, Isolines'
    per-segment occlusion hoisted to just before §7.5 and shared with surface Flow.
  - `verify-golden` identical. The instrumented spill check (every posted surface line sampled
    each 0.25 px; `pickVisibleFace` within 0.3 px) found no ink off the model on demo, arches and
    knot at four views.
  - Timings (Flat shading, ground off), screen → surface: the demo's two layers 0.7–1.4 s →
    4.1–8.6 s; arches' two 0.2 s → 0.7–1.2 s; knot's one 0.25–0.4 s → 1.0–1.7 s.

- **Browser test** (user, 2026-10-08): Trace in toggling, Stop at creases, the fields, Smooth
  shading, the ground hatch with Invert/Horizon in both modes, a `.pen` round trip, an old `.pen`
  loading as Screen — all fine.
- **Goldens, `7a4c19b`:** `f15` (surface, the light field, lighting) and `f16` (surface, the X
  axis field, uniform, Angle 20°, Stop at creases off — the first fixture on Flow's Axis field).
  All 595 earlier per-layer entries of each scene identical; `f15` is empty only under Ground
  only at `axis+Z` (nothing shaded, the ground edge-on). Mutation tests: the surface tracer's seed
  pitch moved `f15`/`f16` only; `probe.at`'s tone moved `f15` only. `verify-golden` now takes
  about 13 minutes with three at once.

The spec as written before the work:

This adds a **Trace in: screen / surface** setting to the Flow layer, using the same fields and settings.

- **Tracing.** Points live on the mesh as `(face, barycentric)`. A step follows the field inside the
  face's plane to the exit edge, crosses to the neighbour through the face→edge table, and re-projects
  the direction onto the new face.
- **Spacing.** Separation is tested in a 3D grid, with `d_sep` converted from paper mm at the point's own
  depth. Spacing is therefore even on the surface and **bunches up towards silhouettes** on paper. That
  bunching is the look this mode exists for.
- **Visibility.** Only front faces are traced. Pieces are then hidden the way Isolines are:
  `occlude(…, f, −2)` per segment, since the face is known — and with Isolines' joint bridging (§6
  note), since a traced line crosses face edges exactly like an isoline does. `M.faceNbr` is the walk's
  neighbour table.
- **Tone in Smooth shading** is read from the buffer at the projected point. For a front face hidden
  behind another part, that reading belongs to the occluder, but those pieces are removed by `occlude`
  anyway. It only affects spacing where nothing is drawn.
- **Cost:** a triangle-walking tracer that stays robust at edge crossings (vertex hits, degenerate
  faces), plus the separate hidden-line pass. This is why it comes after the screen-space version.

---

## 12. Phase 7 — more fields

**DONE (2026-10-08) — see the end of this note for what was built and what was skipped.** The user asked for exactly two items for now: the Isolines' light and
camera directions (the first bullet below). Built, browser-tested by the user ("all works well"),
goldens `f17`/`f18` in `6faab86`:
- **A `field` select on Isolines, labelled "Direction"**: Light / Camera / Axis (Flow's
  `FIELD_OPTIONS`), default Axis, so old scenes are unchanged; X/Y/Z shows only under Axis (user's
  choice of shape and label, 2026-10-08).
- **Light:** levels square to the light direction, level 0 at the point nearest the light (rings
  round the lit pole on a sphere, parallel to the terminator). **Camera:** levels square to the
  view axis — planes of equal depth, in both projections — level 0 at the point nearest the
  camera; they follow the view as it orbits. Offset moves the levels away from the light or camera.
- Worker: §7.5 builds `h` from that direction (the axis branch is unchanged byte for byte).
  `verify-golden` identical (`b08f01e`).
- Fixtures `f17` (Light, lighting) and `f18` (Camera, uniform, offset 0.3, Min spacing 1.5); all
  earlier entries identical (`6faab86`).
- **The Isolines' ground, `c238f72` + goldens `a810f94`** (the user's request after the test): with
  Ground shadow on, the Isolines fill the ground shadow with a straight hatch at Min spacing, as
  Flow does — Invert shadows and Horizon included, so an inverted layer now fills the page too.
  The lines run where the levels would cut the ground plane (up × the Direction); a vertical
  Direction never cuts it and takes up × the light instead, as Flow's ground does. Flow's
  `flowGround` became the shared `groundHatch(minS, groundDir, polys)` (§6.96), `screenDir`
  hoisted beside it. Only `f5`/`f6`/`f17`/`f18` moved, in the Ground configurations only; every
  Flow layer identical.
- Browser-tested by the user ("everything seems to work as expected", 2026-10-08). **This part of
  §12 is DONE.**

**Field previews and the user's picks (2026-10-08).** Every remaining field was prototyped in a
scratch copy of the worker and rendered on demo, arches and knot (artifact
`St5yUBHSnHC4SSwXNZaCvc`). The user's decisions:
- **All remaining Isolines fields are skipped** (isophotes, distance from a point, view depth).
- **Curvature becomes its own fill type**, key `curvature`, "Curvature" — not a Flow field — for
  smooth models (CAD isn't the target). Direction **Across** (rings around a tube, the most convex
  direction) / **Along**; the "follow the majority" smoothing fixed at 10 passes, no slider.
- **Noise becomes its own fill type too**, key `noise`, "Noise" (instead of a 4th Flow field),
  Flow-based, with a Scale in mm; Stipple's stroke field doesn't get it.
- Ink avoidance: no decision.

**Curvature, built (awaiting the browser test):**
- `js/worker/curvature.js` (`curvatureField`): per face corner, the Across direction and a
  confidence. Corners of one vertex that share a corner normal are one node, so nothing is
  estimated or smoothed across a hard edge (the Smoothing angle). Per face, the second
  fundamental form fitted to the corner normals' change along its edges (Rusinkiewicz 2004),
  summed onto its nodes as 3D tensors weighted by a third of the area, averaged twice over the
  neighbours; the larger SIGNED principal curvature's direction (ordering by size swapped the
  two on a tube's inner bend — the knot's sharp turns); confidence 2r / (|k1| + |k2| + floor);
  then the direction smoothed as a line field (conf · d dᵀ, 10 passes) — "follow the majority".
- `generate()`: `curvatureOf()` caches the field on M with the corner normals and positions it
  came from (so the Rotate panel and the Smoothing angle are honoured); the sampler's `curvDir`
  sums the corners' directions as a line field, turned by Angle and a quarter turn for Along,
  and falls back to the light field under `CURV_MIN_CONF` (0.2). Curvature passes run through
  Flow's block (both tracers, ground hatch along the light).
- `layers.js`: `curvature` with Tone, Trace in, Direction, then Flow's settings, now shared
  constants (`TRACE_IN_SETTING`, `STREAMLINE_SETTINGS`).
- `verify-golden` identical. No measurable cost for the estimate (knot ~0.6 s per solve).
- Browser-tested by the user ("everything seems to work as planned"); fixtures `f19` (Across,
  lighting) and `f20` (Along, uniform, Angle 20°, Stop at creases off), both screen mode, goldens
  `9497e74` — all earlier entries identical; 9 majority passes instead of 10 moved only them.
  **Curvature is DONE.**

**Noise, built (awaiting the browser test):**
- `valueNoise3(seed)` in `random.js`: stateless hashed-lattice value noise in 3D, one field per
  channel.
- The sampler's `noiseDir`: a 3D noise vector (two octaves) at the world point, fixed to the
  object, one lattice cell the layer's Scale on paper (via `pxPerWorldUnit`), laid into the
  tangent plane and turned by Angle; under `NOISE_MIN_LEN` the light field takes over. Noise
  passes run through Flow's block. Flow, Curvature and Noise share `turned` (the Angle turn).
- `layers.js`: `noise` with Tone, Trace in, Scale (5–100 mm, default 30 — 10 mm looked like
  brain coral on the demo and the knot), then the shared streamline settings.
- `verify-golden` identical.
- Browser-tested by the user ("all works as expected"); fixtures `f21` (defaults, lighting) and
  `f22` (uniform, Scale 15 mm, Angle 30°, Stop at creases off), goldens `77f85d1` — all earlier
  entries identical; a perturbed smoothstep in `valueNoise3` moved only them. **Noise is DONE.**

**Phase 7 is DONE as far as the user wanted it (2026-10-08):** the Isolines' Direction (Light /
Camera) and ground hatch, and the Curvature and Noise fill types. The Isolines fields below
(distance, view depth, isophotes) were skipped by the user after the previews; Flow's ink
avoidance was previewed but not decided — don't build it without asking.

- **Isolines:**
  - an axis taken from the light direction or the view direction;
  - distance from a point (concentric shells), with the centre placed through a `paperHalf` setting pair
    and the centre gizmo, or as a 3D point;
  - view depth;
  - isophotes (brightness levels), with per-vertex brightness from `M.cn`.
- **Flow, noise:** paper-space value noise with a scale in mm; the angle is the noise value × 2π.
- **Flow, curvature:**
  - a per-vertex curvature tensor estimated at load (Rusinkiewicz 2004), smoothed over a neighbourhood,
    and rotated with the Rotate panel like `cn`;
  - confidence from `|k1 − k2|` relative to `|k1| + |k2|`, falling back to the light field below a
    threshold. That fallback is required: curvature is undefined on planes (all of a CAD model) and on
    spheres, and noisy on raw STL tessellation.
- **Flow, ink avoidance (optional):**
  - register the enabled edge layers' polylines in the separation grid, so streamlines stop short of
    outlines;
  - fill layers have never avoided anything (`HIER` in `generate()` excludes them), so this would be new
    behaviour and should be opt-in.

---

## 13. Verification recipe

After **every** step:
1. `node tools/harness/verify-golden.mjs` must end with `RESULT: all golden outputs identical`. From
   §4 on, that includes Curves, both Circles layers and the shading matrix.
2. Scenes without the new type are unchanged by construction, and step 1 proves it.

Per new type, once the user accepts its look:
- **Goldens.** Its instances join `demo-fills.pen` (and the arches variant), in both `tone` modes where
  that matters, with a fixed seed. They are captured in their own commit.
- **Isolines (done — how it was run):**
  - doubled ink: `double-ink.mjs` itself only reads edge layers' `m.groups`, so its exported
    `findDoubleInk` was fed `pathDToSegs(layerPathD(m, id))`. Near-coincident ink where levels bunch up
    at silhouettes is **expected** (the no-thinning decision, §6); only same-level overlaps would be a
    bug;
  - chains are exact: polyline ends compared at float64 precision (the payload is Float32, which merges
    near ends — measure in the worker or an instrumented copy, not on the posted result);
  - on a synthetic UV sphere, every fully visible level is one closed ring.
- **Flow:** a brute-force check that no two lines come closer than `d_test · d_sep(x)`, and that no line
  enters a region where `ρ = 0`.
- **Stipple:** a brute-force check of the Poisson property (no two dots closer than their local `r`),
  and the dot count against the expected density.
- **Halftone:**
  - dot area against tone at sampled centres;
  - rings `w` apart, with no ring below `w/2` except the `w/4` centre mark;
  - no ring crosses the outline.
- **Scribble:** no connecting jump longer than `maxJump` × the local spacing, and every stroke stays on
  one surface patch.
- **Timings** on the demo, `arches.pen` and a high-poly model, recorded in the phase's DONE note.

Browser checklist for the user after each phase:
- add, duplicate and delete the layer, and reorder it among fill layers;
- every setting, including the select, toggle and checkbox kinds, and `showIf` hiding;
- Seed and "New seed each generate", including the seed written back to the slider;
- Smooth versus Flat shading on the same scene;
- Soft, Cast and Ground shadows, and Invert shadows (and that a uniform layer ignores it);
- a texture stack on the layer;
- Add to Layout, export in both modes, and re-import a `.pen` save;
- for Halftone: change the pen width and see the solve go stale and refresh, and see a Layout override
  leave the rings alone;
- for Stipple and Halftone: the Blender import of an exported file.

---

## 14. Open questions

Open as of 2026-10-02 (question 1, Flow's type key, was settled as `flow` / "Flow"; Stipple's as
`stipple`):
2. **The user-facing `README.md` is out of date** in places that predate this branch:
   - the Shading section's old global thresholds;
   - the fixed Hatch/Crosshatch/Deep shadow layer table;
   - "textures apply to fills only".

   It doesn't mention Tone, Isolines, Flow, Stipple or the Horizon toggle. Offered to the user on
   2026-09-30, with no answer yet: bring it up to date when they ask, or at the end of a phase.
3. **Optional tooling:** teach `double-ink.mjs` to read any layer through `layerPathD` (today it reads
   edge `m.groups` only), so `--layer f5` works for fill layers.
4. **Optional, user-visible:** seed the main-thread texture filters (they use `Math.random`), which
   would let texture stacks into the goldens (§4.5).
5. **Stipple output size (flagged to the user, no action asked).** A circle mark is four Béziers,
   about 190 bytes of `d`: a whole inverted A3 page at 0.6 mm is a 28 MB path. Two-Bézier marks
   would roughly halve it, with radial error under 2%.
6. **`verify-golden`'s length.** It had grown to about 20 min run serially; since `fb896ff` its
   captures run in parallel, about 9 min (§0.4). If it becomes a drag again, the cheapest cut is
   coarser spacing on the inverted Flow/Stipple fixture layers,
   which would need a deliberate golden re-capture.

Resolved 2026-09-30: `arches.pen` is back in `pen_files/`; the Halftone grid is anchored at
a centre point with the Circles-style gizmo (§9.1); the seed is a slider, 1–9999; and the user agreed
with the three calls made in the revision — Halftone dots are clipped at the outline (§9.2 step 4),
the grid anchor above, and a uniform Hatch/Circles layer's Invert shadows acting on its ground fill
only (§3.3).

---

## 15. References

Listed with their licences in `README.md` (References & acknowledgements). The three code repositories
are all MIT-licensed (checked 2026-09-30); none of their code is copied (§2.8).

| reference | licence | used for |
|---|---|---|
| Jobard & Lefer, *Creating Evenly-Spaced Streamlines of Arbitrary Density*, 1997 | paper | the Flow tracer (§7) |
| [jacquemv/evenlyspacedstreamlines](https://github.com/jacquemv/evenlyspacedstreamlines) | MIT, © 2023 Vincent Jacquemet | Jobard–Lefer on triangulated surfaces with a per-triangle field; the model for §11 |
| [vpalos/Krbn](https://github.com/vpalos/Krbn) | MIT, © 2026 Krbn contributors | curvature-following hatch: exact iso-curves on primitives (which Isolines reproduce with plane slices), streamlines on meshes |
| [a-johanson/blender-screen-space-hatch-lines](https://github.com/a-johanson/blender-screen-space-hatch-lines) | MIT, © 2025 Ane Johanson | screen-space Jobard–Lefer over a (luminance, direction) buffer, the light-tangent field and its orientation offset (§3.4), luminance-driven Poisson stippling, nearest-neighbour scribbles smoothed with Catmull-Rom (§7, §8, §10) |
| Bridson, *Fast Poisson Disk Sampling in Arbitrary Dimensions*, 2007 | paper | the Stipple sampler (§8) |
| Rusinkiewicz, *Estimating Curvatures and Their Derivatives on Triangle Meshes*, 2004 | paper | the curvature field (§12) |
| Hertzmann & Zorin, *Illustrating Smooth Surfaces*, 2000 | paper | hatching traced in image space from a surface field, the idea behind §7 |
