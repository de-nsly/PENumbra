# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

PENumbra is a browser-based hidden-line-removal (HLR) "plotter studio": load an STL/OBJ mesh, it computes
silhouette/contour/crease edges and hatching, and exports pen-plotter-ready SVG laid out on a paper sheet.
It is a single static page — no build step, no bundler, no package.json. The HLR worker
(`js/worker/solver.js`) is booted as a module worker, which browsers refuse to load from a `file://` page,
so `index.html` must be served over HTTP — e.g. `python3 -m http.server 8000` from the repo root, then open
`http://localhost:8000/`.

The only external dependency is `three.js r128`, loaded from a CDN `<script>` tag in `index.html` (used
for the live 3D viewport only — the HLR solver itself is dependency-free). Fonts are loaded from Google
Fonts. Both require network access on first load.

## Ongoing cleanup

The whole-codebase cleanup on branch `cleanup` is complete (Phases 0–7: goldens, dead code, shared
helpers, ES modules, the settings registry and layer-instance model, the file splits that produced the
module list below, the naming pass, and the two performance items that measured as worth doing).
`docs/refactor-plan.md` is the record — read it before any refactor work; it lists the ground rules
(byte-identical output, keys that must not be renamed, module discipline) and what each phase actually
did. Two things were deliberately NOT done and should not be re-proposed without new evidence: the
worker's `generate()` was left whole, and three of Phase 7's five items were measured and declined —
§6 has the numbers and the benches to re-run.

**New fill types (branch `new-shading-types`):** Isolines (planned as "Contours"), Flow, Stipple,
Halftone and Scribble are planned in `docs/shading-types-plan.md` — read it before touching fill
layers, and start with its **§0 (status and handoff)**. Done: §4 (golden coverage for every layer:
Curves, Circles, a shading matrix), Phase 0 (§5: schema-built settings and pass descriptors, the
`fills` result slot, the worker's surface probe, Tone on every fill layer) and Phase 1 (§6: the
Isolines type, `js/worker/isolines.js`, with CAD-letter axes and Invert shadows) and Phase 2 (§7:
the Flow type, `js/worker/streamlines.js`, seeded by `js/worker/random.js`, with Light, Camera and
Axis fields) and Phase 3 (§8: the Stipple type, `js/worker/poisson.js`, geometry `dots`, marks
clipped at the outline). Also global since then: the **Horizon** toggle (under Invert shadows) — the
inverted ground fill of every fill type stops at the horizon instead of filling the page (`skyFill`
in `generate()`; the Isolines and Flow fill the ground with a straight hatch, `groundHatch`). And Phase 4 (§9: the Halftone type, `js/worker/halftone.js`,
geometry `arcs`, dots filled with rings one pen width apart, so its solve reads the pen's width —
`penWidth` on the type), and Phase 5 (§10: the Scribble type, `js/worker/scribble.js`, a
turn-aware tour through Stipple's points, geometry `paths`). All five planned types are done,
and so is Phase 6 (§11: Flow's Trace in: Surface, `traceIn`, and Flow's ground as a straight hatch
in both modes). Of Phase 7 (§12, more fields), the Isolines' Direction (Light / Camera / Axis) and
their ground hatch, and the **Curvature** (`js/worker/curvature.js`) and **Noise** (`valueNoise3`,
`random.js`) fill types are done — nothing planned is open; the plan's §0 says what was skipped.
Curvature and Noise are Flow with their own field: Flow's code traces them.

**One word per concept, since Phase 6:** a Layout snapshot is a **block**, in the code and in the UI.
A **layer** is a draw layer (Silhouette, Contour, Crease, Hatch, Circles) — including *inside* a block,
which holds one path per draw layer (`layerPaths`, `layerVisible`, `overrideStyle`).

## Verifying changes

There is no lint or build step. Two checks:

1. **Golden output** (headless, node ≥ 18, no browser): `tools/harness` runs the real worker and the real
   main-thread chaining code on a scene and compares against committed fingerprints.
   ```
   node tools/harness/verify-golden.mjs
   ```
   must end with `RESULT: all golden outputs identical`. It covers every layer the app draws (edges,
   Curves, Hatch, Circles, Isolines, Flow, Curvature, Noise, Stipple, Halftone, Scribble — the fill
   layers under seven shadow configurations,
   Horizon included) on the built-in demo
   mesh, the committed fixtures in `tools/harness/fixtures/`, and `pen_files/arches.pen` (a local
   file, not in the repo; the run skips it when absent). Any refactor that is meant to be
   output-neutral must pass this. `tools/harness/README.md` documents the other
   tools (per-view sweeps, contour audit, double-ink search) and how to re-capture goldens after an
   intended output change.
2. **Browser**: open `index.html` served over HTTP and exercise the UI (load a model via drag-drop or the
   demo scene, toggle layers, Generate, export SVG, Layout tab, save/load a `.pen`). The harness cannot
   cover WebGL-dependent paths (the Smooth-shading buffer) or any UI.

## Main-thread modules

`index.html` loads `three.min.js` (CDN, a classic script that defines the `THREE` global) and then one
module script, `js/app.js`. Every other main-thread file is an ES module with explicit `import`/`export`:

Only two clusters are foldered (`js/layout/`, `js/viewport/`) — the rest is flat on purpose: the modules
cycle freely, so deeper folders would imply a layering that does not exist.

```
js/app.js            - entry point: imports every module and calls their init functions in order, then boots
js/main.js           - $, svgEl/SVG_NS, downloadFile, focus guards, PEN_LIBRARY/penById, DASH_*, the worker (bootWorker)
js/settings.js       - SETTINGS registry: one entry per control (regen flag, label unit/decimals/presets, scene persistence, onRestore hook)
js/layers.js         - layer instances (layers, LAYER_TYPES), TEXTURE_FILTERS schema, .pen v1/v2 layer loading (pure data, no DOM)
js/texture-stack.js  - the Texture tab's per-layer stack editor
js/paper-preview.js  - pan/zoom for the on-screen paper pane, rulers, the fill-layer centre gizmo
js/layer-rows.js     - the Lines tab's layer rows + fill settings panels, the dash editor, layerStyle/applyLayerStyle
js/paper-layout.js   - PAPERS/getMargins/computePaperLayout/pxPerMm, renderPaper(), trim mask, page + guide colours
js/chain.js          - chaining and merge passes: worker segments -> polylines (pure geometry, imports nothing)
js/hatch-texture.js  - the texture filter implementations behind TEXTURE_FILTERS, and applyTextureStack
js/render-result.js  - renderResult(): the worker's result becomes the on-screen SVG; refreshStatusR() stats readout
js/fill-emit.js      - a fill layer's pieces -> texture stack -> path data (pure; shared by renderResult and tools/harness)
js/path-model.js     - d-string <-> typed segments, dash splitting, the margin trim, computeDStats (curve-preserving)
js/export.js         - exportSvg(): the Export button, both modes (clone of the screen, or one path per pen)
js/panel-controls.js - control panel wiring, gatherSettings(), generate/staleness/auto-generate state
js/pen-library.js    - the Pen library tab, pen add/delete, matching incoming pens
js/scene-io.js       - worker.onmessage dispatcher, file I/O, .pen scene save/load, boots the demo scene
js/viewport/
  viewport3d.js      - three.js scene/camera/orbit controls, gizmos, lighting, onLoaded(), smooth shading
  saved-views.js     - the named camera views panel (part of the scene: a .pen import replaces the list)
  shading-capture.js - the WebGL shading-buffer readback the worker samples for Smooth shading
js/layout/
  layout-model.js       - the Layout tab: the blocks, their DOM, the canvas scaffold
  layout-list.js        - the Layout tab: block list rows, context menu, the floating buttons + overlay state
  layout-interaction.js - the Layout tab: selection, hit testing, move/rotate/scale gestures, snapping, guides
  layout-clipboard.js   - the Layout tab: copy / paste of blocks
  layout-history.js     - the Layout tab: undo / redo (whole-list snapshots; every block mutation ends with commitLayoutChange)
js/debug/*.js        - console-only diagnostics, dynamically imported by scene-io.js only when the URL has ?debug
```

**The rule that keeps this importable headlessly:** a module's top level only *declares* (functions,
constants, `let` state, `$('id')` element lookups). Every side effect — event wiring, DOM building, the
render loop, `new Worker` — lives in that module's exported `init…()` function, which `app.js` calls in the
order above. `tools/harness` imports the same modules in Node with a small browser stand-in
(`tools/harness/app-env.mjs`) and never calls the inits. Keep new side effects inside the inits.

Modules import each other freely (there are cycles); that is safe precisely because nothing at module top
level reads another module's state. Cross-module *writes* go through small exported setters
(`setActiveTab`, `setActiveSheet`, `setSavedViews`, `replaceBlocks`, `generateFinished`,
`takePendingSceneImport`, …) — an imported `let` binding is readable live but not assignable.

Each file's own header comment documents its responsibilities in more detail — read the top of the file
you're editing first.

## Architecture

**Two execution contexts:**
1. **Main thread** (the files above): UI, three.js viewport, paper preview, SVG assembly/export.
2. **HLR worker**: `js/worker/*.js`, real ES modules imported by `js/worker/solver.js`, the entry point
   `main.js` boots as a module worker: `new Worker('js/worker/solver.js', { type: 'module' })`. Split along
   the solver's own declaration groups, each a one-directional leaf `solver.js` imports from — none of them
   import from each other or from `solver.js`:
   - `parsers.js` — parseSTL/parseOBJ/demoSoup, turning a file (or nothing) into a flat triangle soup.
   - `mesh.js` — buildMesh/computeCornerNormals and the module-level mesh state `M`, rebuilt only on
     `load`/`demo`.
   - `geom-utils.js` — segment intersection/spatial indexing, the light-space shadow map
     (`buildShadowMap`), screen→world face recovery (`worldOnFace`), circle/ring pattern walking, and
     shading-buffer sampling.
   - `dedup.js` — collinear-overlap cleanup (`dedupCollinear`), higher-layer coverage subtraction
     (`subtractCovered`), and crease-junction arm pairing (`pairJunctionArms`).
   - `isolines.js` — the Isolines fill type's geometry: each level's crossings of the surface, chained
     exactly through the mesh (`M.faceNbr`), and the assembly of kept stretches into polylines.
   - `streamlines.js` — the Flow fill type's tracers: evenly spaced streamlines (Jobard–Lefer) in
     screen space, driven by a probe and a joins callback `generate()` builds (§7.6), and on the
     mesh for Trace in: Surface (`traceSurfaceStreamlines`). Flow's ground is a straight hatch.
   - `curvature.js` — the Curvature fill type's field: principal curvature directions per face
     corner (never across a hard edge), smoothed to follow the majority; traced by Flow's code.
   - `poisson.js` — the Stipple fill type's sampler: variable-radius Poisson disk sampling (Bridson),
     driven by the probe `generate()` builds (`samplerFor`, §7.55, shared with Flow).
   - `halftone.js` — the Halftone fill type's grid of dots and the rings that fill each one
     (`dotRings`), driven by the same probe in its coverage mode; clipping stays in `generate()` §7.8.
   - `scribble.js` — the Scribble fill type's tour through Stipple's points (`scribbleTour`) and its
     Catmull-Rom spline (`strokePolyline`); the surface tests arrive as callbacks (`generate()` §7.9).
   - `random.js` — `seededRandom`, the seeded PRNG every random fill type draws from (one per layer),
     `seedGrid`, the shuffled jittered seed grid drawn from it, and `valueNoise3`, the Noise fill
     type's seeded 3D noise.
   - `geom-utils.js` also holds `packPaths`, the `paths` payload every polyline fill type posts.
   - `solver.js` — `generate()`/`generateRawEdges()` (the actual HLR solve) and the `self.onmessage`
     dispatcher; composes the modules above.

**Worker message protocol** (dispatched in `scene-io.js`'s `worker.onmessage`, handled in the worker's own
`self.onmessage`): `load`/`demo` (parse STL/OBJ, build mesh at the Smoothing angle the message
carries — `postModel` in `scene-io.js` — reply `loaded`) -> `generate` (run the HLR
solve, reply `result`) -> `recomputeSmoothAngle`, `debugRawEdges`, `testShadingSample` for narrower
recompute/debug paths. The worker keeps mesh state in a module-level `M`, rebuilt only on `load`/`demo`.
The `generate` settings (`gatherSettings`, `panel-controls.js`) carry the edge layers as `layerOn` and the
fill layers as `passes`, one descriptor per enabled fill layer in layer order (`fillPasses`), each with
that layer's own angle/spacing/threshold/centre, built from its type's settings schema; the result's
`groups`, `hatchCarrier` and `circlePatternSegs` are keyed by layer id, and so is `fills`, where every
fill type after Hatch and Circles posts its output (`renderResult` dispatches on the type's `geometry`).

**HLR pipeline** (inside the worker, see `generate()`): build mesh + adjacency -> compute a shadow map for
soft-shadow sampling -> per-face/per-edge visibility via ray occlusion (`occlude`, `buildShadowMap`) ->
classify edges into silhouette/contour/crease, each split into visible/hidden -> generate hatch/crosshatch/
circle fill patterns for shaded faces -> post back flat segment arrays per layer.

**Curves** (`kv`/`kh`): an OBJ's `l` polylines, parsed by `parseOBJ` and carried on `M` apart from the
triangles (`curvePos`/`curveEA`/`curveEB`, chained once at load by `buildEdgeChains`). They are drawn and
hidden-line-removed (`generate()` step 6.2b, `occlude()` with a `bias` from the "Surface tolerance" slider
so curves lying on the surface don't flicker) but never occlude, shade or cast — they are not in `tri`, and
the viewport's `curveLines` is hidden during `captureShadingBuffer`. A model must still have triangles.
With no curves in the model, `syncCurveLayers` (`layer-rows.js`) hides their rows and slider and switches
both layers off, handing their on-states back when a model with curves loads.

**Layer model** (`layers` in `layers.js`): an ordered array of layer instances `{id, type, on, pen, dash,
texture, …fill settings}`. The ids are **persisted** (the layer list, every Layout block's
`layerPaths`/`layerVisible`/`overrideStyle`, clipboard payloads), so several of them no longer read like
what they draw — the same decoder table is on `LAYER_TYPES` in `layers.js`: `so` silhouette, `iv`/`ih`
silhouette individual, `sv`/`sh` **contour** (the "s" is from when contour edges were part of the
silhouette family), `cv`/`ch` crease, `kv`/`kh` curves (an OBJ file's `l` polylines — see below),
`h1`/`h2`/`h3` the first three hatch layers (once
Hatch/Crosshatch/Deep shadow), `cr` the first circles layer; layers the user adds get `f1`, `f2`, …
(`nextFillId`, never reused in a session). Edge layers are fixed singletons; fill layers can be added,
duplicated, deleted and reordered among themselves, any number of each type. Every fill setting is the
layer's own — `tone` (lighting / uniform), `angleDeg` (hatch), `minSpacing`/`maxSpacing` in mm,
`threshold`, and `centerX`/`centerY` for circles — declared by its type's `settings` schema (sliders,
selects, checkboxes, `showIf`), which also drives the row's controls and the worker pass descriptor
(`fillPasses`). Names are derived
from the type plus the layer's number among its type (`layerName`), never stored. The instance is the
state; the Lines-tab rows (`layerEls`, `layer-rows.js`) are a view of it. `texture` is an ordered stack of
filter entries typed by `TEXTURE_FILTERS`; an empty stack is no texture. Every layer applies its own —
a type's `geometry` (`paths` for edge layers, Isolines, Flow, Curvature, Noise and Scribble, `lines` hatch, `arcs` Circles and
Halftone, `dots` Stipple, which takes none) decides which filters it can hold; edge layers are chained into `{pts, closed}` pieces first (`silhouettePieces`/`contourPieces`/
`creasePieces`, `chain.js`), see `docs/refactor-plan.md` §10. Order is the drawing-priority hierarchy:
higher entries win ink-avoidance against lower ones, and the array is walked in reverse when painting so
the highest-priority layer ends up on top. Toggling any single layer can change what survives in every
layer below it, so every layer checkbox re-runs the pipeline; there is no display-only toggle.

**Pen library** (`PEN_LIBRARY` in `main.js`, UI in `pen-library.js`): an ordered list of `{id, name, color,
width}` pens. Layers and Layout block overrides store only a pen id (plus their own dash) and resolve colour/
width through `penById` on every render, so editing a pen restyles everything using it. The library is part of
the scene (a `.pen` import replaces it); pre-pen-library scenes and clipboard pastes are matched into it by
colour + width (`resolvePen`). "Pen" still means two things — the `.pen` scene file and the pen library —
so library code uses `penLib*`/`PEN_LIBRARY` to stay distinguishable from the file format.

**SVG export modes** (Export button, `export.js`): with the Pen library tab's "Export one path per pen" on
(default), `buildPenPathsExport` builds a fresh file with one `<path id="pen05_Blue_0.2">` per pen, dashes
always split, margin-trimmed, then baked into page mm — Blender's SVG importer makes one curve object per
path, named after its id. Off, the export is a cleaned-up clone of the on-screen SVG (one group per layer).
Dash patterns everywhere go through `dashPattern` (`main.js`): a pair whose dash is 0 is dropped whole.
In both modes the last geometry step, after the margin trim, is the plot-order sort ("Sort paths to
minimise pen travel", `sortPaths`, default on): `sortSubpathsForPlot` (`path-model.js`) reorders the
subpaths inside each exported `<path>` (a layer, a block's layer, or a pen) by greedy nearest neighbour
from the page origin over a k-d tree, reversing open ones where that's nearer. It never adds, drops, joins
or moves subpaths between paths, never re-seams closed ones, and doesn't reverse at all while a group
still has a live `stroke-dasharray` (clone mode, dashes not split). `tools/harness/sort-bench.mjs` checks
it against a brute-force greedy.

**Layout blocks vs. draw layers:** the Layout tab (`js/layout/*.js`) stacks frozen snapshots of past
generations. They are **blocks** everywhere now, code and UI alike — a *different* concept from the
`layers` instance array above. The one place both meet is inside a block, which holds one frozen path
per draw layer: `layerPaths`, `layerVisible` and `overrideStyle` are keyed by layer id and are persisted
`.pen` keys, and the block's right-click menu ("Block layers") lists exactly those.

**Scene files (`.pen`):** `scene-io.js` handles save/load of the entire app state (model geometry, camera,
every setting, the pen library, the layer instances with their texture stacks) as a single JSON-ish `.pen`
file, with the model embedded as base64. It writes `penumbraScene: 2` (layers as the instance array) and
loads version 1 too: `sceneLayers` in `layers.js` gives each fill layer its own copy of what used to be
global (hatch angle plus its offset, spacing, its threshold slider, the circles centre) and rebuilds its
texture stack from the old General / per-layer texture settings. Those control ids exist only in that
loader now. A version-2 file written before fill settings moved onto the layers is read the same way.

## Working in this codebase

- Adding a cross-file reference means adding it to the `import { … }` line at the top of the file; a
  name that isn't exported fails at module link time (the browser console and `node
  tools/harness/verify-golden.mjs` both report it). New module-level state that another module must
  *assign* needs an exported setter function.
- Anything new that changes a Layout block (or the block list) must end with
  `commitLayoutChange(label)` (`layout-history.js`), or it won't be its own undo step. A change
  that shouldn't be a step calls `rebaseLayoutHistory()`; one that invalidates old snapshots calls
  `resetLayoutHistory()`.
- The worker and the main thread each have their own copies of some logic (e.g. mesh math) and communicate
  only via `postMessage`/structured clone — the worker cannot touch DOM or main-thread globals directly.
- When a typed array needs to be reused by the sender after posting (e.g. the worker's own mesh buffers),
  it's copied via `.slice()` before being included in a transfer list — search for existing "copy, don't
  transfer" comments before changing a `postMessage` transfer list.
- Line-position bugs in exported SVGs have two homes: the main-thread chaining/merge passes in
  `chain.js` (`chainSegments`, `mergeSilhouetteClose`, `mergeContourRunSplits`,
  `mergeAdjacentTouching`, `mergeCreaseScreenSpace`, `splitSelfTouching`, `simplifyCollinear`) and the
  worker's `worldOnFace`/`intersectSegs`/`subtractCovered`. `tools/harness/sweep.mjs --diff` tells the two
  apart (`--raw` emits worker segments unchained).

## CSS styling conventions (`styles.css`)

`styles.css` was deliberately consolidated to a small set of reusable tokens and shared element classes
— keep it that way:

- **Never invent a new font styling combination** (size/weight/color/tracking/family). Reuse one of the
  existing `--fs-*`/`--ls-*` tokens and semantic colors (`--text`/`--muted`/`--accent`/etc.) in
  `:root`. Only add a new one if the user explicitly asks for it.
- **Never write new styling for a common element type** (buttons, icon buttons, checkboxes, sliders,
  pill toggles, segmented toggles, control rows, etc.). Reuse the existing shared class (`.btn`,
  `.chk`, `.pillToggle`, `.ctl`, the icon-button group, ...) instead of a one-off rule, unless it's
  genuinely unavoidable.
- Every element that looks the same (or nearly the same) as an existing one should share **one single
  source of truth** in CSS, not a duplicate/near-duplicate rule.
