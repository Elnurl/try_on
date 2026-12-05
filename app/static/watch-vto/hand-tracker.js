import { createWorkerTracker, createInlineTracker } from "./vision-pipeline.js?v=29";
import { bodySkinIndex, copySkinMask, closeSegmentation, createMaskSource } from "./skin-mask.js?v=26";

// Both paths pair inference with the exact displayed frame.
const MODULE = "/static/vendor/mediapipe/vision_bundle.mjs";
const WASM_BASE = "/static/vendor/mediapipe/wasm";
const MODEL_URL = "/static/vendor/mediapipe/hand_landmarker.task";

export async function createHandTracker() {
  const delegates = { hand: "", skin: "" };
  try {
    const tracker = await createWorkerTracker();
    // Some browsers support WebGL in a page but not in an OffscreenCanvas
    // worker. Try their page GPU before accepting the expensive CPU skin path.
    if (tracker.delegates?.skin !== "CPU") return tracker;
    tracker.close();
  } catch { /* Older browsers use inline inference. */ }
  const mp = await import(MODULE);
  const vision = await mp.FilesetResolver.forVisionTasks(WASM_BASE);

  const build = (delegate) =>
    mp.HandLandmarker.createFromOptions(vision, {
      // MediaPipe otherwise chooses OffscreenCanvas again, even on the page.
      // This fallback specifically exists for browsers where that path failed.
      canvas: document.createElement("canvas"),
      baseOptions: { modelAssetPath: MODEL_URL, delegate },
      runningMode: "VIDEO",
      numHands: 1,
      minHandDetectionConfidence: 0.5,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });

  let landmarker;
  try {
    landmarker = await build("GPU");
    delegates.hand = "GPU";
  } catch {
    landmarker = await build("CPU");
    delegates.hand = "CPU";
  }

  let segmenter = null;
  try {
    const buildSkin = (delegate) => mp.ImageSegmenter.createFromOptions(vision, {
      canvas: document.createElement("canvas"),
      baseOptions: {
        modelAssetPath: "/static/vendor/mediapipe/selfie_multiclass_256x256.tflite", delegate,
      },
      runningMode: "VIDEO", outputCategoryMask: true, outputConfidenceMasks: false,
    });
    try { segmenter = await buildSkin("GPU"); delegates.skin = "GPU"; }
    catch { segmenter = await buildSkin("CPU"); delegates.skin = "CPU"; }
  } catch { /* No invented cylinder when the real mask is unavailable. */ }
  const tracker = createInlineTracker(landmarker, segmenter, copySkinMask, closeSegmentation,
    bodySkinIndex(segmenter?.getLabels()), segmenter ? "" : "Real qol maskası açıla bilmədi.",
    createMaskSource(document.createElement("canvas")));
  tracker.delegates = delegates;
  return tracker;
}
