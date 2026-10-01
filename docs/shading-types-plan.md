# New fill types — design plan

Written 2026-09-29 on branch `new-shading-types`, before any code; revised 2026-09-30 with the user's
answers to the first round of open questions. It records what was decided with the user, the shared
design every new type builds on, the golden-test coverage that has to exist first, and one phase per
type with its settings, worker algorithm, output, texture support, shadow behaviour and verification.
Nothing here is built yet.

Read `CLAUDE.md` (the current map) and `docs/refactor-plan.md` §1 (the ground rules, which still apply)
first. Section numbers below are meant to be referenced from commit messages, the way the refactor
plan's were.

---

## 1. Decisions

The types came from the user; the references they pointed to are in §15.

| type | what it draws | decided |
|---|---|---|
| **Contours** | iso-lines of a scalar on the surface — first, parallel plane slices along a fixed world axis | fixed axis first, other fields later; spacing authored in mm; tone by hatch's power-of-two banding plus the "Below" cutoff |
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
   `select` style, `.modeToggle` (segmented toggle) and `.chk` — no new styles.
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
| `paths` | edge layers; **Contours, Flow, Scribble** | `{pts, closed}` polylines | break at corners, trim/extend, overshoot, wobble, gaps — the edge-layer set, for free |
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
- **Banded types** (Contours, which have a line index like hatch) snap the spacing to a power of two and
  keep index `k` where `k % step === 0`. **Continuous types** (Flow, Stipple, Scribble) use the spacing
  directly. **Halftone** turns density into dot size (§8).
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

Phase 0 extracts the **facts** part of both into one probe built once per `generate()`:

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
the status line reports it the way it reports "hatch capped" today.

### 3.7 Where the code goes

| file | contents |
|---|---|
| `js/worker/contours.js` (new leaf) | level crossings per face, chaining by mesh edge, tone-gated splitting |
| `js/worker/streamlines.js` (new leaf) | Jobard–Lefer tracer (screen space; surface space in Phase 6) |
| `js/worker/poisson.js` (new leaf) | variable-radius Poisson disk sampling, and the scribble tour |
| `js/worker/random.js` (new leaf) | the seeded PRNG |
| `js/worker/geom-utils.js` | Halftone's rings reuse `walkCircleSplit`/`makeRingPiece` (already here) |
| `js/worker/mesh.js` | a face→edge table built at load (chaining needs it; `M` has edge→face only) |
| `js/worker/solver.js` | the probe and `dirAt` (they close over solve state), one short block per type |
| `js/fill-emit.js` (new, pure) | worker payload → `d` string for `arcs`, `paths` and `dots`, shared by `renderResult` and the harness |
| `js/layers.js` | the new `LAYER_TYPES` entries and schema kinds |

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
  - `dots` goes through `fill-emit.js` (§7.3).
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

### 7.1 Settings (`flow`, geometry `paths`)

| key | label | range | default | notes |
|---|---|---|---|---|
| `field` | Field | light / axis | light | noise and curvature join in Phase 7 |
| `axis` | Axis | X / Y / Z | Y | `showIf` field = axis |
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
   - `creaseStop` is on and the face changed across a hard edge;
   - `ρ = 0`: brighter than "Below", or outside a shadow in shadow-only mode;
   - the line is closer than `d_test · d_sep(x)` to another line;
   - the field is undefined there (`dirAt` returns null);
   - the accumulated turn or the maximum length is exceeded.

   The last step is bisected against the surface and visibility stops, so lines end on the outline
   instead of up to `h` short of it.
5. **Tone.** `d_sep(x) = minS / ρ(x)`, with γ applied (§3.3). As the surface brightens, lines end where
   their neighbours come too close, which gives tapered, hand-drawn ends.
6. **Ground shadow.** Included, because the probe supports it. The ground normal is +Y, so its light or
   axis field is constant and the lines on it are straight, inked only where the ground is in shadow.
   The depth-jump stop keeps model lines and ground lines separate.
7. **Output.** Open polylines, dropping those shorter than `minLength`, as a `paths` payload.

### 7.3 Expected cost

- At 1 mm Min spacing, an A4 page entirely in the darkest tone holds about 62 m of line. At a 0.25 mm
  step that is about 250k probe and grid steps, which should take well under a second or two in the
  worker.
- At 0.3 mm spacing it is several times that. The cap (§3.6) bounds it.
- Timings on the demo, `arches.pen` and one high-poly model get recorded here when the phase is done.

---

## 8. Phase 3 — Stipple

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
- **Acceleration grid:** cell size `minS/√2`.
- **Seeding:** a single start point can't reach separate dark areas across empty regions. A jittered grid
  of seed candidates, at Max-spacing pitch, restarts the process wherever an unclaimed valid seed
  remains.
- **Ground:** included, through the ground probe.
- **Output:** circle marks `(x, y, r)`, or stroke marks `(x, y, angle, length)` with the angle set by
  `strokeDir`.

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

A separate type (`scribble`, geometry `paths`) rather than a Stipple mark. Its output is polylines that
take the `paths` filters, while Stipple's `dots` take none, and a type's geometry is fixed, so the two
can't be one type.

| key | label | range | default |
|---|---|---|---|
| `minSpacing` / `maxSpacing` / `threshold` / `gamma` / `tone` / `seed` / `seedRandom` | as Stipple | | |
| `maxJump` | Max jump | 1–10 × local spacing | 2.5 |
| `smooth` | Smooth | checkbox | on |

Algorithm:
1. **Points.** Generate the Poisson points exactly as Stipple does.
2. **Tour.** A greedy nearest-neighbour tour through the points, using the Poisson grid.
   - The next point must be on the same surface and depth patch (the probe's depth key and shell), and
     within `maxJump` × the local spacing.
   - When no point qualifies, the stroke ends and a new one starts from an unvisited point.
   - The Blender add-on has no such limit, so its connecting jumps draw across light areas.
3. **Smoothing.** With `smooth` on, a Catmull-Rom spline through the points, converted exactly to cubic
   Béziers (compact `C` segments), or sampled to a polyline if a texture filter needs points.

---

## 11. Phase 6 — Flow, traced on the surface

This adds a **Trace in: screen / surface** setting to the Flow layer, using the same fields and settings.

- **Tracing.** Points live on the mesh as `(face, barycentric)`. A step follows the field inside the
  face's plane to the exit edge, crosses to the neighbour through the face→edge table, and re-projects
  the direction onto the new face.
- **Spacing.** Separation is tested in a 3D grid, with `d_sep` converted from paper mm at the point's own
  depth. Spacing is therefore even on the surface and **bunches up towards silhouettes** on paper. That
  bunching is the look this mode exists for.
- **Visibility.** Only front faces are traced. Pieces are then hidden the way Contours are:
  `occlude(…, f, −2)` per segment, since the face is known.
- **Tone in Smooth shading** is read from the buffer at the projected point. For a front face hidden
  behind another part, that reading belongs to the occluder, but those pieces are removed by `occlude`
  anyway. It only affects spacing where nothing is drawn.
- **Cost:** a triangle-walking tracer that stays robust at edge crossings (vertex hits, degenerate
  faces), plus the separate hidden-line pass. This is why it comes after the screen-space version.

---

## 12. Phase 7 — more fields

- **Contours:**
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
- **Contours:**
  - no doubled ink (`double-ink.mjs --layer <id>`);
  - chains are exact: every open end is a visibility, tone or back-face break, never two ends at one
    point;
  - on a synthetic sphere, every fully visible level is one closed ring.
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

None open. Resolved 2026-09-30: `arches.pen` is back in `pen_files/`; the Halftone grid is anchored at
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
| [vpalos/Krbn](https://github.com/vpalos/Krbn) | MIT, © 2026 Krbn contributors | curvature-following hatch: exact iso-curves on primitives (which Contours reproduces with plane slices), streamlines on meshes |
| [a-johanson/blender-screen-space-hatch-lines](https://github.com/a-johanson/blender-screen-space-hatch-lines) | MIT, © 2025 Ane Johanson | screen-space Jobard–Lefer over a (luminance, direction) buffer, the light-tangent field and its orientation offset (§3.4), luminance-driven Poisson stippling, nearest-neighbour scribbles smoothed with Catmull-Rom (§7, §8, §10) |
| Bridson, *Fast Poisson Disk Sampling in Arbitrary Dimensions*, 2007 | paper | the Stipple sampler (§8) |
| Rusinkiewicz, *Estimating Curvatures and Their Derivatives on Triangle Meshes*, 2004 | paper | the curvature field (§12) |
| Hertzmann & Zorin, *Illustrating Smooth Surfaces*, 2000 | paper | hatching traced in image space from a surface field, the idea behind §7 |
