/**
 * MediaPipe Pose Landmarker (lite) — elbow + wrist (image + world).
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

function pickSide(lm, wlm, right) {
  const ei = right ? POSE.rightElbow : POSE.leftElbow;
  const wi = right ? POSE.rightWrist : POSE.leftWrist;
  const elbow = lm[ei];
  const wrist = lm[wi];
  if (!elbow || !wrist) return null;
  if (elbow.visibility != null && elbow.visibility < 0.25) return null;
  if (wrist.visibility != null && wrist.visibility < 0.25) return null;
  return {
    elbow,
    wrist,
    elbowWorld: wlm ? wlm[ei] : null,
    wristWorld: wlm ? wlm[wi] : null,
    side: right ? "Right" : "Left",
  };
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
    detectForearm(video, timestampMs, handedness) {
      const result = landmarker.detectForVideo(video, timestampMs);
      const lm = result && result.landmarks && result.landmarks[0];
      if (!lm) return null;
      const wlm = (result.worldLandmarks && result.worldLandmarks[0]) || null;
      const preferRight = handedness == null ? null : String(handedness).toLowerCase().startsWith("r");
      if (preferRight != null) {
        return pickSide(lm, wlm, preferRight) || pickSide(lm, wlm, !preferRight);
      }
      return pickSide(lm, wlm, true) || pickSide(lm, wlm, false);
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
