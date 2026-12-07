// Classic worker: MediaPipe's WASM loader uses importScripts internally.
// Phone variant: the forearm silhouette comes from a point-prompted object
// segmenter; the selfie skin class is only a fallback when that cannot load.
let hand, armSegmenter, segmenter, copySkinMask, closeSegmentation, resultHands;
let segmentArm, segmentAt, armPrompt, followPrompt, armHint = null;
let cachedSkin = null, skinTick = 0;
const ARM_BRIDGE_MS = 3000;
let skinIndex = 2, warning = "", lastTimestamp = -1;
let arm = null, armFailed = false, cachedArm = null, lastArmAt = -Infinity;
let maskSource, lastHandAt = -Infinity, activeGeneration = -1;
const delegates = { hand: "", skin: "" };
let handCount = 1;
self.onmessage = async ({ data }) => {
  if (data.type === "init") {
    try {
      const [mp, skin, pipeline, armMask] = await Promise.all([
        import("/static/vendor/mediapipe/vision_bundle.mjs"),
        import("../skin-mask.js?v=26"),
        import("../vision-pipeline.js?v=29"),
        import("./arm-mask.js?v=31.7"),
      ]);
      ({ copySkinMask, closeSegmentation } = skin);
      ({ resultHands } = pipeline);
      ({ segmentArm, segmentAt, armPrompt, followPrompt } = armMask);
      maskSource = skin.createMaskSource(new OffscreenCanvas(1, 1));
      const vision = await mp.FilesetResolver.forVisionTasks("/static/vendor/mediapipe/wasm");
      const buildHand = (delegate) => mp.HandLandmarker.createFromOptions(vision, {
        canvas: new OffscreenCanvas(1, 1),
        baseOptions: { modelAssetPath: "/static/vendor/mediapipe/hand_landmarker.task", delegate },
        runningMode: "VIDEO", numHands: 1,
        // Lower floors keep a side-on or partly closed hand from dropping out.
        minHandDetectionConfidence: 0.35, minHandPresenceConfidence: 0.35, minTrackingConfidence: 0.35,
      });
      try { hand = await buildHand("GPU"); delegates.hand = "GPU"; }
      catch { hand = await buildHand("CPU"); delegates.hand = "CPU"; }
      try {
        const buildArm = (delegate) => mp.InteractiveSegmenter.createFromOptions(vision, {
          canvas: new OffscreenCanvas(1, 1),
          baseOptions: { modelAssetPath: "/static/vendor/mediapipe/magic_touch.tflite", delegate },
          outputCategoryMask: true, outputConfidenceMasks: false,
        });
        try { armSegmenter = await buildArm("GPU"); delegates.skin = "GPU"; }
        catch { armSegmenter = await buildArm("CPU"); delegates.skin = "CPU"; }
      } catch {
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
          warning = "Real qol maskası açıla bilmədi; süni silindr tətbiq edilmir.";
        }
      }
      self.postMessage({ type: "ready", warning, delegates });
    } catch (error) {
      hand?.close();
      armSegmenter?.close();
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
    armHint = null;
    cachedSkin = null;
    skinTick = 0;
  }
  let timestamp = Math.max(data.timestamp, lastTimestamp + 1);
  lastTimestamp = timestamp;
  try {
    const started = performance.now();
    const requiredHands = data.hand && data.hand !== "auto" ? 2 : 1;
    if (requiredHands !== handCount) {
      await hand.setOptions({ numHands: requiredHands });
      handCount = requiredHands;
    }
    const hands = resultHands(hand.detectForVideo(frame, timestamp));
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
        warning = "Dirsək izləməsi açıla bilmədi; əl və qol konturu izlənir.";
      }
    }
    let skin = null;
    const skinStarted = performance.now();
    if (armSegmenter && (hands.length || (armHint && timestamp - armHint.at <= ARM_BRIDGE_MS))) {
      try {
        if (hands.length) {
          const point = armPrompt(hands[0].landmarks);
          const moved = !armHint?.point || !point ||
            Math.hypot(point.x - armHint.point.x, point.y - armHint.point.y) > 0.02;
          skinTick++;
          // Reuse the last silhouette on alternate stable frames; the watch
          // still tracks landmarks every frame, so motion stays live.
          if (moved || skinTick % 3 === 1 || !cachedSkin) {
            skin = segmentArm(armSegmenter, frame, hands[0].landmarks);
            cachedSkin = skin ? {
              data: new Uint8Array(skin.data), width: skin.width, height: skin.height, area: skin.area,
            } : null;
          } else {
            skin = {
              data: new Uint8Array(cachedSkin.data),
              width: cachedSkin.width, height: cachedSkin.height, area: cachedSkin.area,
            };
          }
          armHint = skin && point ? { point, area: skin.area, at: timestamp } : null;
        } else {
          // Fingers out of view or a closed fist: keep segmenting the same
          // forearm. Losing the hand roughly halves the silhouette; anything
          // far smaller or larger is no longer that arm.
          skin = segmentAt(armSegmenter, frame, armHint.point);
          const point = skin && skin.area > armHint.area * 0.25 && skin.area < armHint.area * 2
            ? followPrompt(skin, armHint.point) : null;
          if (point) armHint.point = point;
          else { skin = null; armHint = null; }
        }
      } catch {
        armSegmenter.close();
        armSegmenter = null;
        warning = "Real qol maskası dayandı; süni örtülmə söndürüldü.";
      }
    } else if (segmenter && timestamp - lastHandAt <= 350) {
      try {
        const output = segmenter.segmentForVideo(maskSource(frame), timestamp);
        try { skin = copySkinMask(output, skinIndex); } finally { closeSegmentation(output); }
      } catch {
        segmenter.close();
        segmenter = null;
        warning = "Real qol maskası dayandı; süni örtülmə söndürüldü.";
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
