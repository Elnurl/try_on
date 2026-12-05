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
    landmarker = await build("GPU");
  } catch {
    landmarker = await build("CPU");
  }

  return {
    /**
     * Match by image-space wrist proximity, not hand-label conventions.
     */
    detectForearm(video, timestampMs, handWrist) {
      const result = landmarker.detectForVideo(video, timestampMs);
      const lm = result && result.landmarks && result.landmarks[0];
      if (!lm) return null;
      const aspect = (video.videoWidth || video.width) / (video.videoHeight || video.height);
      const distance = (p) => p ? Math.hypot((p.x - handWrist.x) * aspect, p.y - handWrist.y) : Infinity;
      const right = distance(lm[POSE.rightWrist]) < distance(lm[POSE.leftWrist]);
      const elbow = lm[right ? POSE.rightElbow : POSE.leftElbow];
      const wrist = lm[right ? POSE.rightWrist : POSE.leftWrist];
      if (!elbow || !wrist) return null;
      // Visibility / presence when available.
      if (elbow.visibility != null && elbow.visibility < 0.6) return null;
      if (wrist.visibility != null && wrist.visibility < 0.6) return null;
      if (distance(wrist) > 0.15) return null;
      const world = result.worldLandmarks?.[0];
      return {
        elbow, wrist,
        world: world ? [world[right ? POSE.rightElbow : POSE.leftElbow], world[right ? POSE.rightWrist : POSE.leftWrist]] : null,
      };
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
