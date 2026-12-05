# Watch virtual try-on

Open `/watch` through the existing FastAPI app. Camera access requires HTTPS
(or localhost). Three.js and MediaPipe are served through the existing
`app.vendor_assets.ensure_vendor()` startup mechanism.

## Prepare a product once

1. Upload a self-contained GLB 2.0 watch, with the strap already in its worn
   shape. The renderer does not bend an open strap or change its topology.
2. The importer attempts to infer the empty strap axis and the outward dial
   surface separately. Supported models are aligned automatically. For a
   manual correction, enable axes in the seller panel and rotate so **+Y** is the
   forearm / strap-hole axis, **+Z** points out through the dial, and **X**
   spans the wrist. Drag the preview to inspect all sides.
3. Set the physical size of the **entire model along X**, in millimeters.
   This is not necessarily the advertised case diameter.
4. Adjust the pivot until the axis origin is at the center of the strap hole.
   Pivot components are fractions of the normalized model's X width. The
   default bounding-box center is only a starting point.
   With automatic fitting enabled, a detected strap opening supplies the center
   instead; manual pivot placement applies when auto-fit is off or unavailable.
5. Test on camera and tune the elliptical wrist depth and longitudinal offset.
   If the strap runs along the arm, use the quick ±90° buttons. They rotate the
   model around the dial axis, preserving physical size, pivot and tracking frame.
6. Save locally, or download a prepared `*-tryon.glb`. The exported file stores
   versioned settings in `asset.extras.watchTryOn`; geometry, BIN chunks,
   existing GLB transforms and other extras are preserved. Re-exporting does
   not bake or accumulate transformations. The buyer's wrist measurement is
   deliberately not exported or saved as a product property.

A buyer uploads the prepared GLB and opens either camera. Settings are loaded
automatically. Old GLBs without metadata still load; models that cannot be
aligned confidently expose the setup panel.
No video or selected GLB is uploaded to the server by this page.
Profiles carry `alignmentVersion: 1` after inference. Legacy embedded/local
rotations are migrated once when an inferred alignment exists; unrelated size,
offset and fit settings are preserved. Later deliberate manual adjustments and
exported aligned profiles are not overwritten. Reset restores the model's
inferred/imported default rather than an arbitrary identity rotation.

## Tracking and rendering

- Image landmarks control the screen anchor; metric hand-world landmarks
  supply wrist twist and a weak-perspective scale estimate.
- Screen roll follows the visible wrist/forearm direction. Without a measured
  elbow/world axis, hand-only tracking assumes a screen-plane forearm: palm
  flexion is not forearm pitch. This prevents a noisy or bent palm from exposing
  a camera-facing bracelet ring, but cannot recover true camera-facing arm
  tilt. Optional elbow tracking supplies that depth when visible and matched.
  Local corrections saved for the exact file override its embedded profile
  on subsequent loads in that browser.
- An unambiguous projected palm triangle disambiguates front/back when the
  world frame has the opposite normal sign. This works for palm-up and dorsal
  views, including mirrored cameras; edge-on frames retain their 3D estimate.
- Transverse MCP breadth takes priority for scale when visible; a continuous
  blend to several palm segments handles breadth becoming edge-on.
  Camera background and landmarks share the same cover-crop and mirror math.
- Palm-bone lengths are calibrated over the first 12 valid frames per hand and
  held fixed for that camera session. The fallback weighted median across
  segments rejects scale outliers while allowing distance-to-camera changes.
- On model/orientation changes, a planar mesh section plus axial ray checks
  locate a supported empty strap
  opening, independently of dial/crown bounding-box bias. Solid or unsupported
  shapes fall back to manual fitting. With `autoFit` enabled (default), the
  opening center stays at the wrist anchor and its depth follows the wrist
  ellipse. XY scales stay equal to preserve the dial's round face; Z compression
  changes case thickness as well as strap depth. This is visual fitting, not a
  physically exact simulation or arbitrary open-strap deformation. Disable
  auto-fit to retain the supplied physical width without this deformation.
- An optional pose tracker matches a forearm by wrist proximity and runs at
  most 8 times per second. It is not required for hand-only operation.
- Time-based position / quaternion / scale filters handle differing FPS.
  Isolated large jumps are rejected; three consistent observations confirm
  a new pose. Without a fresh contour the last pose holds for at most 180ms;
  fresh skin can bridge a hand dropout for up to 320ms, then the watch hides.
  Long-gap reacquisition is confirmed
  before resetting smoothing. Automatic selection briefly locks hand identity.
- A real body-skin segmentation mask and local forearm contour refine width,
  position and roll. Contour scale corrections also reposition the attachment
  relative to the detected wrist joint. A bent palm can retry a recently
  observed forearm axis only if the current mask supports a complete contour.
  Intact adjacent forearm sections can bridge the wrist/hand junction.
- Skin cross-section boundaries and the fitted wrist ellipse estimate the
  **front** skin surface. A center-plane-only test missed strap fragments
  buried between that plane and the front skin. The shader now compares
  against the estimated surface, while leaving genuinely outward case geometry
  visible. No synthetic cylinder is rendered and no skin pixels are invented.
  This is still an approximate monocular surface, not measured 3D depth.
  RGBA mask/depth uploads support WebGL1 and WebGL2.
- PBR materials retain GLB textures and use a generated room environment.
  Lighting does not reconstruct the real room or cast a shadow on live skin.
- On phones, a cached live-only LOD targets 125,000 triangles with at most
  0.002 relative geometric error, using self-hosted Meshopt 0.22.0. All vertex
  attributes/material groups are preserved together; topology/error constraints
  may prevent reaching the target. Skinned/morph/instanced or unsupported geometry
  safely remains original. Preview, fitting, alignment, configuration and export
  use original geometry/data. Missing simplifier assets retain the original
  model and expose the status in performance statistics.
- Inference runs in a bounded worker pipeline where supported, with separate
  GPU hand/skin delegates and native 256px segmentation input. Matching camera
  frames, masks and landmarks are presented together; cold/stalled inference
  shows live video without an old watch. Each camera frame is inferred once.
  Live matched frames are rendered only when their content changes, so an
  unchanged PBR watch does not consume GPU cycles between inference packets.
  Phone live pixel ratio is capped at 1.25, with the original preview resolution
  restored on exit. Inline automatic tracking uses one hand; explicit hand
  selection still searches two.
  Camera switches, cancellation, tab
  hiding, video failure and page exit stop streams and release resources.
  Video crop is recomputed if camera dimensions change during phone rotation.
- The expandable performance panel reports hand/skin delegates and stage
  timings, capture/round-trip time, rendered FPS and active occlusion mode.
  Render submission time is not a GPU execution timer; benchmark results from
  a development computer do not predict a phone's FPS.

Wrist size without calibration is an anatomical estimate. Entering a known
wrist **width**, not circumference, improves visual scale but does not make
this a fit/measurement instrument. A single RGB camera and hand landmarks do
not recover exact wrist geometry. Real-hand alignment, palm-up behavior,
occlusion, GPU support and performance must also be checked on target phones.

## Regression checks

Node 24 (or Node 22.15+ with `node:module.registerHooks`) is used for tests:

```powershell
python -c "from app.vendor_assets import ensure_vendor; ensure_vendor()"
node --test tests/*.test.mjs
node tools/inspect_watch_glb.mjs "path/to/watch.glb" auto
```

The math / GLB tests are dependency-free. Engine integration tests use the real
vendored Three.js math and GLTFLoader, with GPU rendering, DOM, inference and
camera boundaries stubbed. They do **not** certify visual quality or real
MediaPipe performance on a phone.
The optional asset diagnostic loads only local geometry (textures omitted), then
checks the inferred strap opening and outward case. It does not upload the file.

For local real-GPU regressions, run
`python tools/watch_qa_server.py --image "path/to/frame.png" --model "path/to/watch.glb"`.
Open `http://127.0.0.1:8078/qa-diagnostics` to test rear/near skin clipping,
mirror and portrait crop mapping on explicit WebGL1/WebGL2 contexts. Results
are in `window.occlusionReport`; unavailable contexts are explicitly marked.
The front-surface regression first demonstrates a strap fragment incorrectly
visible with center-plane clipping, then verifies it is hidden with surface
clipping while the outward case stays visible.
`/qa?pattern=1` additionally checks four framebuffer corners while the real
engine changes camera source dimensions, then benchmarks semantic delegates.
Add `&mobile=1` to exercise phone live pixel-ratio policy.
`tools/watch_qa_model.js` also compares full/live rendering of the supplied
local GLB: actual draw counts, alpha-silhouette overlap, pixel difference,
material/geometry restoration and clipping with the watch's real PBR shader.
These synthetic/source-frame checks are not a physical phone/camera test.
