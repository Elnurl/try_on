/**
 * MediaPipe Pose Landmarker (lite) — forearm + knuckle anchors (image + world).
 * Pose world landmarks are camera-aligned (unlike Hand worldLandmarks).
 */
const MODULE = "/static/vendor/mediapipe/vision_bundle.mjs";
const WASM_BASE = "/static/vendor/mediapipe/wasm";
const MODEL_URL = "/static/vendor/mediapipe/pose_landmarker_lite.task";

const POSE = {
  leftElbow: 13,
  rightElbow: 14,
  leftWrist: 15,
  rightWrist: 16,
  leftPinky: 17,
  rightPinky: 18,
  leftIndex: 19,
  rightIndex: 20,
  leftThumb: 21,
  rightThumb: 22,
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
  const ii = right ? POSE.rightIndex : POSE.leftIndex;
  const pi = right ? POSE.rightPinky : POSE.leftPinky;
  const ti = right ? POSE.rightThumb : POSE.leftThumb;
  const elbow = lm[ei];
  const wrist = lm[wi];
  if (!elbow || !wrist) return null;
  if (elbow.visibility != null && elbow.visibility < 0.25) return null;
  if (wrist.visibility != null && wrist.visibility < 0.25) return null;

  const index = lm[ii] || null;
  const pinky = lm[pi] || null;
  const thumb = lm[ti] || null;
  const knuckleOk =
    index &&
    pinky &&
    (index.visibility == null || index.visibility >= 0.2) &&
    (pinky.visibility == null || pinky.visibility >= 0.2);

  return {
    elbow,
    wrist,
    index: knuckleOk ? index : null,
    pinky: knuckleOk ? pinky : null,
    thumb: thumb && (thumb.visibility == null || thumb.visibility >= 0.15) ? thumb : null,
    elbowWorld: wlm ? wlm[ei] : null,
    wristWorld: wlm ? wlm[wi] : null,
    indexWorld: knuckleOk && wlm ? wlm[ii] : null,
    pinkyWorld: knuckleOk && wlm ? wlm[pi] : null,
    thumbWorld: wlm && thumb ? wlm[ti] : null,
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
