/**
 * MediaPipe Hand Landmarker — self-hosted.
 * VIDEO-only, synchronous inference: no mode changes or overlapping promises.
 */
const MODULE = "/static/vendor/mediapipe/vision_bundle.mjs";
const WASM_BASE = "/static/vendor/mediapipe/wasm";
const MODEL_URL = "/static/vendor/mediapipe/hand_landmarker.task";

export async function createHandTracker() {
  const mp = await import(MODULE);
  const vision = await mp.FilesetResolver.forVisionTasks(WASM_BASE);

  const build = (delegate) =>
    mp.HandLandmarker.createFromOptions(vision, {
      baseOptions: { modelAssetPath: MODEL_URL, delegate },
      runningMode: "VIDEO",
      numHands: 2,
      minHandDetectionConfidence: 0.6,
      minHandPresenceConfidence: 0.6,
      minTrackingConfidence: 0.6,
    });

  let landmarker;
  try {
    landmarker = await build("GPU");
  } catch {
    landmarker = await build("CPU");
  }

  return {
    detectVideo(video, timestampMs) {
      const result = landmarker.detectForVideo(video, timestampMs);
      return (result.landmarks || []).map((landmarks, i) => ({
        landmarks,
        worldLandmarks: result.worldLandmarks?.[i],
        handedness: (result.handednesses || result.handedness)?.[i]?.[0]?.categoryName || "Right",
        score: (result.handednesses || result.handedness)?.[i]?.[0]?.score || 0,
      }));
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
