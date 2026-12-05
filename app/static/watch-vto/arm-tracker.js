/**
 * MediaPipe Pose Landmarker (lite) — elbow + wrist for forearm axis.
 * Used together with Hand Landmarker for wrist VTO occlusion.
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
     * @param {"Left"|"Right"} handedness MediaPipe hand label (person's hand).
     * @returns {{ elbow: {x,y,z}, wrist: {x,y,z} } | null}
     */
    detectForearm(video, timestampMs, handedness) {
      const result = landmarker.detectForVideo(video, timestampMs);
      const lm = result && result.landmarks && result.landmarks[0];
      if (!lm) return null;
      const right = String(handedness || "Right").toLowerCase().startsWith("r");
      const elbow = lm[right ? POSE.rightElbow : POSE.leftElbow];
      const wrist = lm[right ? POSE.rightWrist : POSE.leftWrist];
      if (!elbow || !wrist) return null;
      // Visibility / presence when available.
      if (elbow.visibility != null && elbow.visibility < 0.25) return null;
      if (wrist.visibility != null && wrist.visibility < 0.25) return null;
      return { elbow, wrist };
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
