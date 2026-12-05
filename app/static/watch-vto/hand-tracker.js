/**
 * MediaPipe Hand Landmarker — self-hosted.
 * detectVideo / detectImage → { landmarks, handedness } | null
 */
const MODULE = "/static/vendor/mediapipe/vision_bundle.mjs";
const WASM_BASE = "/static/vendor/mediapipe/wasm";
const MODEL_URL = "/static/vendor/mediapipe/hand_landmarker.task";

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms)),
  ]);
}

function toHand(result) {
  const landmarks = result && result.landmarks && result.landmarks[0];
  if (!landmarks) return null;
  const handedness =
    (result.handednesses && result.handednesses[0] && result.handednesses[0][0] && result.handednesses[0][0].categoryName) ||
    (result.handedness && result.handedness[0] && result.handedness[0][0] && result.handedness[0][0].categoryName) ||
    "Right";
  return { landmarks, handedness };
}

export async function createHandTracker() {
  const mp = await import(MODULE);
  const vision = await mp.FilesetResolver.forVisionTasks(WASM_BASE);

  const build = (delegate) =>
    mp.HandLandmarker.createFromOptions(vision, {
      baseOptions: { modelAssetPath: MODEL_URL, delegate },
      runningMode: "IMAGE",
      numHands: 1,
      minHandDetectionConfidence: 0.5,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });

  let landmarker;
  try {
    landmarker = await withTimeout(build("GPU"), 9000);
  } catch {
    landmarker = await build("CPU");
  }

  let mode = "IMAGE";
  async function ensureMode(next) {
    if (mode === next) return;
    await landmarker.setOptions({ runningMode: next });
    mode = next;
  }

  return {
    async detectImage(image) {
      await ensureMode("IMAGE");
      return toHand(landmarker.detect(image));
    },
    async detectVideo(video, timestampMs) {
      await ensureMode("VIDEO");
      return toHand(landmarker.detectForVideo(video, timestampMs));
    },
    close() {
      try {
        landmarker.close();
      } catch {
        /* ignore */
      }
    },
  };
}
