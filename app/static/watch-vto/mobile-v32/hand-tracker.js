import { resultHands } from "../vision-pipeline.js?v=29";
import { bodySkinIndex, copySkinMask, closeSegmentation, createMaskSource } from "../skin-mask.js?v=26";
import { createRearHandInput } from "./hand-input.js?v=32.6";

const MODULE = "/static/vendor/mediapipe/vision_bundle.mjs";
const WASM_BASE = "/static/vendor/mediapipe/wasm";
const MODEL_URL = "/static/vendor/mediapipe/hand_landmarker.task";

function createMobileFrameClient(worker, capture) {
  let closed = false, busy = false, pending = null, terminalError = null, generation = 0, sequence = 0;
  let requestId = 0, readyResolve, readyReject, requestTiming = null;
  const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  const timeout = setTimeout(() => fail(new Error("Əl izləməsi vaxtında açıla bilmədi.")), 30000);
  const client = {
    ready, warning: "",
    submitFrame(source, timestamp, options = {}) {
      if (closed || busy || pending) return false;
      busy = true;
      const epoch = generation, id = ++sequence;
      requestId = id;
      const submittedAt = performance.now();
      requestTiming = { id, submittedAt, captureMs: 0 };
      Promise.resolve().then(() => capture(source)).then((frame) => {
        if (closed || epoch !== generation) {
          frame.close?.();
          if (id === requestId) busy = false;
          return;
        }
        requestTiming.captureMs = performance.now() - submittedAt;
        try {
          worker.postMessage({
            type: "frame", id, generation: epoch, timestamp, frame,
            useForearm: !!options.useForearm,
            hand: options.hand || "auto",
            rear: !!options.rear,
            needSkin: options.needSkin !== false,
          }, [frame]);
        } catch (error) {
          frame.close?.();
          throw error;
        }
      }).catch((error) => {
        if (id === requestId) busy = false;
        if (!closed && epoch === generation) pending = { error: error.message || String(error), timestamp };
      });
      return true;
    },
    takeFrame() {
      const result = pending || terminalError;
      pending = null;
      terminalError = null;
      return result;
    },
    discardFrames() {
      generation++;
      pending?.frame?.close?.();
      pending = null;
    },
    close() {
      if (closed) return;
      closed = true;
      clearTimeout(timeout);
      client.discardFrames();
      worker.terminate();
      readyReject(new Error("İzləmə bağlanıb."));
    },
  };
  function fail(error) {
    clearTimeout(timeout);
    readyReject(error);
    client.close();
  }
  worker.addEventListener("message", ({ data }) => {
    if (closed) { data.frame?.close?.(); return; }
    if (data.type === "ready") {
      clearTimeout(timeout);
      client.warning = data.warning || "";
      client.delegates = data.delegates;
      readyResolve(client);
    } else if (data.type === "fatal") fail(new Error(data.message));
    else if (data.type === "result") {
      if (data.id === requestId) busy = false;
      if (data.generation !== generation) { data.frame?.close?.(); return; }
      if (requestTiming?.id === data.id) data.timing = {
        ...data.timing, captureMs: requestTiming.captureMs,
        roundTripMs: performance.now() - requestTiming.submittedAt,
      };
      pending?.frame?.close?.();
      pending = data;
    }
  });
  worker.addEventListener("error", (event) => {
    const error = new Error(event.message || "İzləmə prosesi dayandı.");
    if (!closed) {
      fail(error);
      terminalError = { error: error.message, fatal: true, timestamp: performance.now() };
    }
  });
  worker.postMessage({ type: "init" });
  return client;
}

async function createMobileWorkerTracker() {
  if (typeof Worker === "undefined" || typeof createImageBitmap === "undefined" ||
      typeof OffscreenCanvas === "undefined") throw new Error("Worker video API yoxdur.");
  const worker = new Worker(new URL("./vision-worker.js?v=32.6", import.meta.url));
  const client = createMobileFrameClient(worker, (source) => {
    const w = source.videoWidth || source.width, h = source.videoHeight || source.height;
    const factor = Math.min(1, 640 / Math.max(w, h));
    return createImageBitmap(source, {
      resizeWidth: Math.max(1, Math.round(w * factor)),
      resizeHeight: Math.max(1, Math.round(h * factor)),
      resizeQuality: "low",
    });
  });
  return client.ready;
}

function createMobileInlineTracker(hand, segmenter, skinIndex, warning = "", maskSource = (v) => v) {
  const source = document.createElement("canvas");
  const context = source.getContext("2d", { alpha: false });
  const handInput = createRearHandInput(document.createElement("canvas"));
  let pending = null, closed = false, lastHandAt = -Infinity;
  let handCount = 1, changingHandCount = null;
  return {
    warning, inline: true,
    submitFrame(video, timestamp, options = {}) {
      if (closed || pending || !video.videoWidth) return false;
      const requiredHands = options.hand && options.hand !== "auto" ? 2 : 1;
      if (changingHandCount) return false;
      if (requiredHands !== handCount && typeof hand.setOptions === "function") {
        changingHandCount = Promise.resolve().then(() => {
          if (!closed) return hand.setOptions({ numHands: requiredHands });
        }).then(() => { handCount = requiredHands; }).catch((error) => {
          if (!closed) pending = { error: error.message || String(error), timestamp };
        }).finally(() => { changingHandCount = null; });
        return false;
      }
      const factor = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
      const w = Math.round(video.videoWidth * factor), h = Math.round(video.videoHeight * factor);
      if (source.width !== w || source.height !== h) { source.width = w; source.height = h; }
      context.drawImage(video, 0, 0, source.width, source.height);
      try {
        const started = performance.now();
        const hands = handInput.restore(resultHands(hand.detectForVideo(handInput.frame(source, options.rear), timestamp)));
        const handMs = performance.now() - started;
        if (hands.length) lastHandAt = timestamp;
        let skin = null;
        if (options.needSkin !== false && segmenter && timestamp - lastHandAt <= 350) {
          try {
            const output = segmenter.segmentForVideo(maskSource(source), timestamp);
            try { skin = copySkinMask(output, skinIndex); } finally { closeSegmentation(output); }
          } catch {
            try { segmenter.close(); } catch { /* ignore */ }
            segmenter = null;
          }
        }
        const totalMs = performance.now() - started;
        pending = { hands, skin, frame: source, timestamp, warning,
          timing: { handMs, skinMs: totalMs - handMs, totalMs } };
      } catch (error) {
        pending = { error: error.message || String(error), timestamp };
      }
      return true;
    },
    takeFrame() { const result = pending; pending = null; return result; },
    discardFrames() { pending = null; lastHandAt = -Infinity; handInput.reset(); },
    close() {
      if (closed) return;
      closed = true;
      pending = null;
      try { hand.close(); } finally { segmenter?.close(); }
    },
  };
}

export async function createHandTracker() {
  const delegates = { hand: "", skin: "" };
  try {
    const tracker = await createMobileWorkerTracker();
    if (tracker.delegates?.skin !== "CPU") return tracker;
    tracker.close();
  } catch { /* Fallback to inline inference on older mobile WebViews. */ }
  const mp = await import(MODULE);
  const vision = await mp.FilesetResolver.forVisionTasks(WASM_BASE);
  const build = (delegate) => mp.HandLandmarker.createFromOptions(vision, {
    canvas: document.createElement("canvas"),
    baseOptions: { modelAssetPath: MODEL_URL, delegate },
    runningMode: "VIDEO",
    numHands: 1,
    minHandDetectionConfidence: 0.14,
    minHandPresenceConfidence: 0.18,
    minTrackingConfidence: 0.22,
  });
  let landmarker;
  try { landmarker = await build("GPU"); delegates.hand = "GPU"; }
  catch { landmarker = await build("CPU"); delegates.hand = "CPU"; }
  let segmenter = null;
  try {
    const buildSkin = (delegate) => mp.ImageSegmenter.createFromOptions(vision, {
      canvas: document.createElement("canvas"),
      baseOptions: { modelAssetPath: "/static/vendor/mediapipe/selfie_multiclass_256x256.tflite", delegate },
      runningMode: "VIDEO", outputCategoryMask: true, outputConfidenceMasks: false,
    });
    try { segmenter = await buildSkin("GPU"); delegates.skin = "GPU"; }
    catch { segmenter = await buildSkin("CPU"); delegates.skin = "CPU"; }
  } catch { /* Geometric wrist occlusion remains active without selfie segmentation. */ }
  const tracker = createMobileInlineTracker(landmarker, segmenter,
    bodySkinIndex(segmenter?.getLabels()), "", createMaskSource(document.createElement("canvas")));
  tracker.delegates = delegates;
  return tracker;
}
