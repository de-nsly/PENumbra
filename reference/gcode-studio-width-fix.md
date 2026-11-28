# G-Code Studio: thin-line width fix for the WebGL renderer

**For:** the Claude working in the G-Code Studio repo.
**Touches:** `js/app/gl-renderer.js` (main change), `js/app/canvas.js` (Canvas 2D fallback).
**Origin:** worked out and A/B-tested in the user's other app (PENumbra), on a ~50 MB SVG, against
G-Code Studio's current renderer. The user picked this variant and tuned its one constant by eye.
Line numbers and names below refer to the version of `gl-renderer.js` that was tested. The code
may have moved since, so match on intent rather than on exact text.

## The problem

`render()` draws every plot layer at a half width of `max(1 CSS px, pen.width * zoom) * dpr / 2`, at
full opacity. Zoomed out, a 0.3 mm pen at about 1 px/mm is drawn about three times too heavy, and
the whole drawing turns dark and bold compared with how it will look plotted.

The obvious fix doesn't work on its own: keep the 1 px minimum but fade the alpha by
`width / 1px`. Every segment is its own instanced quad with round caps. Flattened curves have
many segments shorter than a pixel when zoomed out, and every joint overlaps its neighbour, so with
alpha < 1 the overlaps stack. Curves, rings and joints go blotchy and nearly solid. The fade
only works if a pen's own segments can't cover the same pixel twice.

## The fix: union per pen, plus a softened fade

Keep everything about the current renderer: the 16-byte segment format, `flattenSubpaths` /
`DISPLAY_TOL`, the per-layer buffer cache and eviction, one instanced draw per layer, the vertex
shader. Change only how a plot layer reaches the screen:

1. **Width rule.** In device pixels, `w = pen.width * zoom * dpr`. If `w < 1`: draw at `w = 1` and
   multiply the colour's alpha by `fade = w ^ FADE_GAMMA`, with **`FADE_GAMMA = 0.2`**. Wider
   strokes are unchanged, at full opacity.
   - Gamma 1 (alpha exactly proportional to width) is physically right per line, but the user
     tested it and it read as too transparent. They tried 0.5 and 0.35 before settling on 0.2.
   - Guard a zero or missing width, e.g. `Math.max(w, 1e-3)`, so a line never vanishes outright.
2. **Coverage pass.** Draw the layer's segments into an offscreen, canvas-sized `R8` texture with
   `blendEquation(MAX)`, using the same vertex shader and a fragment shader that outputs plain
   coverage. A pixel covered by several of the layer's segments keeps the *maximum* coverage, not
   the sum. That's the union of the layer's strokes, the way a stroked SVG path behaves.
3. **Composite pass.** One full-screen triangle samples that texture and blends
   `colour * fade * coverage` onto the canvas with the normal premultiplied over-blend
   (`ONE, ONE_MINUS_SRC_ALPHA`).

Repeat 2–3 per plot layer, in the order `render()` draws them now. Different layers and items still
composite over each other normally; only a layer's overlaps with itself are merged.

**Leave the overlays alone:** travel moves and breakpoints (`_overlayFor`, the dashed travel draw,
the points). They're UI with fixed pixel widths, so keep drawing them with the existing program and
blend state, after the plot layers.

### Measured

On the user's machine and 50 MB file:
- current renderer: about 60 fps
- this variant: close to that, and clearly the fastest of the correct-width variants tried
- a variant that stored each segment's polyline neighbours and decided joints in the fragment
  shader: noticeably slower
- a point-stream variant (8 bytes per point, four overlapping attributes): about 12 fps

Don't swap in either of the last two.

## Shaders

The vertex shader is the existing `VERT`, unchanged. A second program links it with the coverage
fragment shader below. Its attribute locations are fixed by `layout(location)`, so the existing
per-entry VAOs work with both programs. As the repo's CLAUDE.md says, every shader string must start
with `#version 300 es` on its very first line.

```glsl
#version 300 es
precision highp float;
uniform float uHalfWidth;
in vec2 vPos;
flat in vec2 vA;
flat in vec2 vB;
out vec4 outColor;
void main() {
  vec2 pa = vPos - vA;
  vec2 ba = vB - vA;
  float l2 = dot(ba, ba);
  float h = l2 > 0.0 ? clamp(dot(pa, ba) / l2, 0.0, 1.0) : 0.0;
  float d = length(pa - ba * h);
  // Exact 1 px box-filter coverage of a stroke of half-width uHalfWidth at
  // distance d (the second term matters only for strokes under 1 px).
  float cov = clamp(uHalfWidth + 0.5 - d, 0.0, 1.0) - clamp(0.5 - uHalfWidth - d, 0.0, 1.0);
  if (cov <= 0.0) discard;
  outColor = vec4(cov);
}
```

Composite program, with no vertex attributes (draw with an empty VAO bound):

```glsl
#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));   // one triangle over the screen
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
```

```glsl
#version 300 es
precision highp float;
uniform sampler2D uCov;
uniform vec4 uColor;   // premultiplied, fade included
out vec4 outColor;
void main() {
  float c = texelFetch(uCov, ivec2(gl_FragCoord.xy), 0).r;
  if (c <= 0.0) discard;
  outColor = uColor * c;
}
```

## JS changes in `GLRenderer`

### State and setup

**In `_init()`:**
- link the two new programs and look up their uniforms;
- create an empty VAO for the composite;
- set `this.covTex = this.covFbo = null; this.covW = this.covH = 0`.

`_init()` also runs on `webglcontextrestored`, so old GL objects are simply dropped and rebuilt.

**Coverage target,** (re)created whenever the canvas size changes:

```js
_ensureCoverageTarget() {
  const { gl, canvas } = this;
  if (this.covTex && this.covW === canvas.width && this.covH === canvas.height) return;
  if (this.covTex) { gl.deleteTexture(this.covTex); gl.deleteFramebuffer(this.covFbo); }
  this.covW = canvas.width; this.covH = canvas.height;
  this.covTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, this.covTex);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8, this.covW, this.covH);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  this.covFbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, this.covFbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.covTex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}
```

### Width rule

```js
const FADE_GAMMA = 0.2;          // thin-line fade: alpha = (width / 1 device px) ^ FADE_GAMMA

/** Device-px half width and alpha factor for a pen at the current zoom. */
function penStroke(widthMm, zoom, dpr) {
  const w = Math.max(widthMm * zoom * dpr, 1e-3);
  return w >= 1 ? { half: w / 2, fade: 1 } : { half: 0.5, fade: Math.pow(w, FADE_GAMMA) };
}
```

This replaces `const half = (Math.max(1, (pen?.width ?? 0.3) * zoom) * dpr) / 2` in `render()`.

The minimum is **1 device pixel**, not 1 CSS pixel: that's what was tested. On a dpr-2 screen,
lines under a pixel come out thinner and fainter than today's 2-device-px minimum.

### One plot layer: coverage, then composite

```js
_drawUnion(entry, matrix, stroke, rgb, box) {
  if (!entry.count) return;
  const gl = this.gl;
  this._ensureCoverageTarget();
  // Optional but recommended: limit both passes to the layer's on-screen box (see below).
  if (box) { gl.enable(gl.SCISSOR_TEST); gl.scissor(box.x, box.y, box.w, box.h); }

  // 1. coverage: MAX blending, so the layer's own overlaps never add up
  gl.bindFramebuffer(gl.FRAMEBUFFER, this.covFbo);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.blendEquation(gl.MAX);
  gl.blendFunc(gl.ONE, gl.ONE);
  gl.useProgram(this.covProgram);
  gl.uniformMatrix3fv(this.covLoc.matrix, false, toMat3(matrix));
  gl.uniform2f(this.covLoc.resolution, this.canvas.width, this.canvas.height);
  gl.uniform1f(this.covLoc.halfWidth, stroke.half);
  gl.bindVertexArray(entry.vao);
  gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, entry.count);

  // 2. composite once in the pen colour
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.blendEquation(gl.FUNC_ADD);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.useProgram(this.compProgram);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, this.covTex);
  gl.uniform1i(this.compLoc.cov, 0);
  const a = stroke.fade;
  gl.uniform4f(this.compLoc.color, rgb[0] * a, rgb[1] * a, rgb[2] * a, a);
  gl.bindVertexArray(this.emptyVao);
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  if (box) gl.disable(gl.SCISSOR_TEST);
}
```

In `render()`'s item/layer loop, call
`this._drawUnion(this._layerEntry(layer.subpaths, scaleMax), M, penStroke(width, zoom, dpr), rgb, box)`
instead of `this._draw(...)`.

After the loop, the existing program and blend state must be current again before the overlays draw:
`gl.useProgram(this.program)`, its `uResolution`, `FUNC_ADD` with `ONE, ONE_MINUS_SRC_ALPHA`.
Uniforms are per program, so set the coverage program's `uResolution` too; the current code sets it
only on `this.program`.

### Scissor box per layer (recommended)

Each layer costs a clear plus a full-screen composite. That's cheap for a few layers, but a document
with many items would pay it many times. To avoid that, project the item's `bounds` corners through
`M` into device pixels, pad by `stroke.half + 2`, and clamp to the canvas. Convert to GL's
bottom-left origin (`y = canvas.height - maxY`) and skip the layer if the box is empty. Both passes
are scissored to that box, so leftover coverage outside it is never read.

### Things to know

- **No feedback loop:** the coverage program has no sampler. So `covTex` can stay bound to texture
  unit 0 while it's the framebuffer attachment. Only the composite samples it, and only with the
  default framebuffer bound.
- **Everything is core WebGL2,** with no extensions: R8 is colour-renderable and `MAX` is a core
  blend equation.
- **Coverage is quantised to 1/255** in R8. That's invisible.
- **Same-pen overlaps across layers or items:** they still blend over each other. Only overlaps
  within one layer's draw are merged, which is the intent.

## Canvas 2D fallback (`canvas.js`)

`_drawItems2D` strokes a whole `Path2D` per layer, and the browser already treats that as a union.
So only the width rule has to match: when `pen.width * zoom * dpr < 1`, set
`ctx.lineWidth = 1 / dpr` (1 device px in CSS px) and `ctx.globalAlpha = (pen.width * zoom * dpr) ^ FADE_GAMMA`.
Reset `globalAlpha` afterwards. That replaces `_penPx`'s `Math.max(1, …)`. Export `FADE_GAMMA`
(or `penStroke`) from one module and use it in both places, rather than writing 0.2 twice.

## Out of scope

- Clipping plot lines to the paper. The test app scissored to the page, but G-Code Studio shows
  items on the bed too. Don't add it unless the user asks.
- Changes to flattening, the buffer cache, eviction or the overlays.
- **Later, not now:** the user wants PENumbra and G-Code Studio to share this renderer as one
  dependency-free module. Keeping the new GL code self-contained inside `GLRenderer` (shaders,
  `penStroke`, `_drawUnion`, `_ensureCoverageTarget`) will make that easier.

## Checking it

- Run the repo's node tests as usual (`node test/pipeline_test.mjs`). They don't cover the renderer,
  but they make sure nothing else moved.
- The user does the browser testing. Finish with a short checklist for them:
  1. Zoom far out on a heavy file. Thin lines should be lighter than before but not washed out, with
     no blotches on curves, rings or joints.
  2. Zoom in. Lines wider than a pixel should look exactly as before.
  3. Crossing lines of one pen don't darken at the crossing. Different pens still overlap normally.
  4. Travel moves and breakpoints look unchanged.
  5. Resize the window, and move it between monitors with different scaling. The coverage buffer
     follows the canvas size.
  6. Context loss and restore: in the console, run
     `c = document.querySelector('canvas…').getContext('webgl2').getExtension('WEBGL_lose_context'); c.loseContext(); setTimeout(() => c.restoreContext(), 500)`.
  7. Frame rate while zooming a heavy file is about the same as before.
