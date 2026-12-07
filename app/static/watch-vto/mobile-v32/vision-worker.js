// Mobile worker: keeps side-turned hands tracked and skips selfie-skin
// inference on rear camera when geometric wrist occlusion is active.
let hand, segmenter, copySkinMask, closeSegmentation, resultHands, skinIndex = 2;
let handInput;
let warning = "", lastTimestamp = -1;
let arm = null, armFailed = false, cachedArm = null, lastArmAt = -Infinity;
let maskSource, lastHandAt = -Infinity, activeGeneration = -1;
const delegates = { hand: "", skin: "" };
let handCount = 1;

self.onmessage = async ({ data }) => {
  if (data.type === "init") {
    try {
      const [mp, skin, pipeline, input] = await Promise.all([
        import("/static/vendor/mediapipe/vision_bundle.mjs"),
        import("../skin-mask.js?v=26"),
        import("../vision-pipeline.js?v=29"),
        import("./hand-input.js?v=32.6"),
      ]);
      handInput = input.createRearHandInput(new OffscreenCanvas(1, 1));
      ({ copySkinMask, closeSegmentation } = skin);
      ({ resultHands } = pipeline);
      maskSource = skin.createMaskSource(new OffscreenCanvas(1, 1));
      const vision = await mp.FilesetResolver.forVisionTasks("/static/vendor/mediapipe/wasm");
      const buildHand = (delegate) => mp.HandLandmarker.createFromOptions(vision, {
        canvas: new OffscreenCanvas(1, 1),
        baseOptions: { modelAssetPath: "/static/vendor/mediapipe/hand_landmarker.task", delegate },
        runningMode: "VIDEO",
        numHands: 1,
        minHandDetectionConfidence: 0.14,
        minHandPresenceConfidence: 0.18,
        minTrackingConfidence: 0.22,
      });
      try { hand = await buildHand("GPU"); delegates.hand = "GPU"; }
      catch { hand = await buildHand("CPU"); delegates.hand = "CPU"; }
      try {
        const buildSkin = (delegate) => mp.ImageSegmenter.createFromOptions(vision, {
          canvas: new OffscreenCanvas(1, 1),
          baseOptions: {
            modelAssetPath: "/static/vendor/mediapipe/selfie_multiclass_256x256.tflite", delegate,
          },
          runningMode: "VIDEO", outputCategoryMask: true, outputConfidenceMasks: false,
        });
        try { segmenter = await buildSkin("GPU"); delegates.skin = "GPU"; }
        catch { segmenter = await buildSkin("CPU"); delegates.skin = "CPU"; }
        skinIndex = skin.bodySkinIndex(segmenter.getLabels());
      } catch {
        warning = "Real qol maskası açıla bilmədi; həndəsi bilək örtülməsi işləyir.";
      }
      self.postMessage({ type: "ready", warning, delegates });
    } catch (error) {
      hand?.close();
      segmenter?.close();
      self.postMessage({ type: "fatal", message: error.message || String(error) });
    }
    return;
  }
  if (data.type !== "frame") return;
  const { frame, id, generation } = data;
  if (generation !== activeGeneration) {
    activeGeneration = generation;
    lastHandAt = -Infinity;
    cachedArm = null;
    handInput.reset();
  }
  const timestamp = Math.max(data.timestamp, lastTimestamp + 1);
  lastTimestamp = timestamp;
  try {
    const started = performance.now();
    const requiredHands = data.hand && data.hand !== "auto" ? 2 : 1;
    if (requiredHands !== handCount) {
      await hand.setOptions({ numHands: requiredHands });
      handCount = requiredHands;
    }
    const hands = handInput.restore(resultHands(hand.detectForVideo(handInput.frame(frame, data.rear), timestamp)));
    const handMs = performance.now() - started;
    if (hands.length) lastHandAt = timestamp;
    if (data.useForearm && hands.length && !armFailed && timestamp - lastArmAt >= 125) {
      try {
        if (!arm) {
          const { createArmTracker } = await import("../arm-tracker.js?v=24");
          arm = await createArmTracker();
        }
        lastArmAt = timestamp;
        cachedArm = arm.detectForearm(frame, timestamp, hands[0].landmarks[0]);
      } catch {
        armFailed = true;
        cachedArm = null;
        warning = "Dirsək izləməsi açıla bilmədi; əl izləməsi davam edir.";
      }
    }
    let skin = null;
    const skinStarted = performance.now();
    if (data.needSkin !== false && segmenter && timestamp - lastHandAt <= 350) {
      try {
        const output = segmenter.segmentForVideo(maskSource(frame), timestamp);
        try { skin = copySkinMask(output, skinIndex); } finally { closeSegmentation(output); }
      } catch {
        segmenter.close();
        segmenter = null;
        warning = "Real qol maskası dayandı; həndəsi bilək örtülməsi işləyir.";
      }
    }
    const forearm = data.useForearm && timestamp - lastArmAt < 220 ? cachedArm : null;
    const timing = { handMs, skinMs: performance.now() - skinStarted, totalMs: performance.now() - started };
    self.postMessage({ type: "result", id, generation, timestamp: data.timestamp, frame, hands, skin, forearm, warning, timing },
      skin ? [frame, skin.data.buffer] : [frame]);
  } catch (error) {
    frame.close();
    self.postMessage({ type: "result", id, generation, timestamp: data.timestamp, error: error.message || String(error) });
  }
};
