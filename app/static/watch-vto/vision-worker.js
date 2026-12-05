// Classic worker: MediaPipe's WASM loader uses importScripts internally.
let hand, segmenter, copySkinMask, closeSegmentation, resultHands, skinIndex = 2;
let warning = "", lastTimestamp = -1;
let arm = null, armFailed = false, cachedArm = null, lastArmAt = -Infinity;
self.onmessage = async ({ data }) => {
  if (data.type === "init") {
    try {
      const [mp, skin, pipeline] = await Promise.all([
        import("/static/vendor/mediapipe/vision_bundle.mjs"),
        import("./skin-mask.js?v=24"),
        import("./vision-pipeline.js?v=24"),
      ]);
      ({ copySkinMask, closeSegmentation } = skin);
      ({ resultHands } = pipeline);
      const vision = await mp.FilesetResolver.forVisionTasks("/static/vendor/mediapipe/wasm");
      const buildHand = (delegate) => mp.HandLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: "/static/vendor/mediapipe/hand_landmarker.task", delegate },
        runningMode: "VIDEO", numHands: 2,
        minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5,
      });
      try { hand = await buildHand("GPU"); } catch { hand = await buildHand("CPU"); }
      try {
        segmenter = await mp.ImageSegmenter.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: "/static/vendor/mediapipe/selfie_multiclass_256x256.tflite", delegate: "CPU",
          },
          runningMode: "VIDEO", outputCategoryMask: true, outputConfidenceMasks: false,
        });
        skinIndex = skin.bodySkinIndex(segmenter.getLabels());
      } catch {
        warning = "Real qol maskası açıla bilmədi; süni silindr tətbiq edilmir.";
      }
      self.postMessage({ type: "ready", warning });
    } catch (error) {
      hand?.close();
      segmenter?.close();
      self.postMessage({ type: "fatal", message: error.message || String(error) });
    }
    return;
  }
  if (data.type !== "frame") return;
  const { frame, id, generation } = data;
  let timestamp = Math.max(data.timestamp, lastTimestamp + 1);
  lastTimestamp = timestamp;
  try {
    const hands = resultHands(hand.detectForVideo(frame, timestamp));
    if (data.useForearm && hands.length && !armFailed && timestamp - lastArmAt >= 125) {
      try {
        if (!arm) {
          const { createArmTracker } = await import("./arm-tracker.js?v=24");
          arm = await createArmTracker();
        }
        lastArmAt = timestamp;
        cachedArm = arm.detectForearm(frame, timestamp, hands[0].landmarks[0]);
      } catch {
        armFailed = true;
        cachedArm = null;
        warning = "Dirsək izləməsi açıla bilmədi; əl və qol konturu izlənir.";
      }
    }
    let skin = null;
    if (segmenter) {
      try {
        const output = segmenter.segmentForVideo(frame, timestamp);
        try { skin = copySkinMask(output, skinIndex); } finally { closeSegmentation(output); }
      } catch {
        segmenter.close();
        segmenter = null;
        warning = "Real qol maskası dayandı; süni örtülmə söndürüldü.";
      }
    }
    const forearm = data.useForearm && timestamp - lastArmAt < 220 ? cachedArm : null;
    self.postMessage({ type: "result", id, generation, timestamp: data.timestamp, frame, hands, skin, forearm, warning },
      skin ? [frame, skin.data.buffer] : [frame]);
  } catch (error) {
    frame.close();
    self.postMessage({ type: "result", id, generation, timestamp: data.timestamp, error: error.message || String(error) });
  }
};
