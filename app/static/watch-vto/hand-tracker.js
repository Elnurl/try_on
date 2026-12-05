import { createWorkerTracker, createInlineTracker } from "./vision-pipeline.js?v=24";
import { bodySkinIndex, copySkinMask, closeSegmentation } from "./skin-mask.js?v=24";

// Both paths pair inference with the exact displayed frame.
const MODULE = "/static/vendor/mediapipe/vision_bundle.mjs";
const WASM_BASE = "/static/vendor/mediapipe/wasm";
const MODEL_URL = "/static/vendor/mediapipe/hand_landmarker.task";

export async function createHandTracker() {
  try { return await createWorkerTracker(); } catch { /* Older browsers use inline inference. */ }
  const mp = await import(MODULE);
  const vision = await mp.FilesetResolver.forVisionTasks(WASM_BASE);

  const build = (delegate) =>
    mp.HandLandmarker.createFromOptions(vision, {
      baseOptions: { modelAssetPath: MODEL_URL, delegate },
      runningMode: "VIDEO",
      numHands: 2,
      minHandDetectionConfidence: 0.5,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });

  let landmarker;
  try {
    landmarker = await build("GPU");
  } catch {
    landmarker = await build("CPU");
  }

  let segmenter = null;
  try {
    segmenter = await mp.ImageSegmenter.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath: "/static/vendor/mediapipe/selfie_multiclass_256x256.tflite", delegate: "CPU",
      },
      runningMode: "VIDEO", outputCategoryMask: true, outputConfidenceMasks: false,
    });
  } catch { /* No invented cylinder when the real mask is unavailable. */ }
  return createInlineTracker(landmarker, segmenter, copySkinMask, closeSegmentation,
    bodySkinIndex(segmenter?.getLabels()), segmenter ? "" : "Real qol maskası açıla bilmədi.");
}
