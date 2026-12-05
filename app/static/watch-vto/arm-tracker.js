/**
 * MediaPipe Pose Landmarker (lite) — elbow + wrist for forearm axis.
 */
const MODULE = "/static/vendor/mediapipe/vision_bundle.mjs";
const WASM_BASE = "/static/vendor/mediapipe/wasm";
const MODEL_URL = "/static/vendor/mediapipe/pose_landmarker_lite.task";

const POSE = {
  leftElbow: 13,
  rightElbow: 14,
  leftWrist: 15,
  rightWrist: 16,
};

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms)),
  ]);
}

function pickSide(lm, right) {
  const elbow = lm[right ? POSE.rightElbow : POSE.leftElbow];
  const wrist = lm[right ? POSE.rightWrist : POSE.leftWrist];
  if (!elbow || !wrist) return null;
  if (elbow.visibility != null && elbow.visibility < 0.25) return null;
  if (wrist.visibility != null && wrist.visibility < 0.25) return null;
  return { elbow, wrist, side: right ? "Right" : "Left" };
}

export async function createArmTracker() {
  const mp = await import(MODULE);
  const vision = await mp.FilesetResolver.forVisionTasks(WASM_BASE);

  const build = (delegate) =>
    mp.PoseLandmarker.createFromOptions(vision, {
      baseOptions: { modelAssetPath: MODEL_URL, delegate },
      runningMode: "VIDEO",
      numPoses: 1,
      minPoseDetectionConfidence: 0.4,
      minPosePresenceConfidence: 0.4,
      minTrackingConfidence: 0.4,
    });

  let landmarker;
  try {
    landmarker = await withTimeout(build("GPU"), 9000);
  } catch {
    landmarker = await build("CPU");
  }

  return {
    /**
     * @param {"Left"|"Right"|null} handedness preferred; if null, try both.
     */
    detectForearm(video, timestampMs, handedness) {
      const result = landmarker.detectForVideo(video, timestampMs);
      const lm = result && result.landmarks && result.landmarks[0];
      if (!lm) return null;

      const preferRight = handedness == null ? null : String(handedness).toLowerCase().startsWith("r");
      if (preferRight != null) {
        const hit = pickSide(lm, preferRight);
        if (hit) return hit;
        return pickSide(lm, !preferRight);
      }
      return pickSide(lm, true) || pickSide(lm, false);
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
