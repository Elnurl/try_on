// One frame in flight, no growing inference queue. Results carry their exact
// source bitmap so video, landmarks and skin mask can be presented together.
export function createFrameClient(worker, capture) {
  let closed = false, busy = false, pending = null, terminalError = null, generation = 0, sequence = 0;
  let requestId = 0, readyResolve, readyReject;
  const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  const timeout = setTimeout(() => fail(new Error("Əl/qol izləməsi vaxtında açıla bilmədi.")), 30000);
  const client = {
    ready, warning: "",
    submitFrame(source, timestamp, options = {}) {
      if (closed || busy || pending) return false;
      busy = true;
      const epoch = generation, id = ++sequence;
      requestId = id;
      Promise.resolve().then(() => capture(source)).then((frame) => {
        if (closed || epoch !== generation) {
          frame.close?.();
          if (id === requestId) busy = false;
          return;
        }
        try {
          worker.postMessage({ type: "frame", id, generation: epoch, timestamp, frame,
            useForearm: !!options.useForearm }, [frame]);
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
      readyResolve(client);
    } else if (data.type === "fatal") fail(new Error(data.message));
    else if (data.type === "result") {
      if (data.id === requestId) busy = false;
      if (data.generation !== generation) { data.frame?.close?.(); return; }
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

export async function createWorkerTracker() {
  if (typeof Worker === "undefined" || typeof createImageBitmap === "undefined" ||
      typeof OffscreenCanvas === "undefined") throw new Error("Worker video API yoxdur.");
  const worker = new Worker(new URL("./vision-worker.js?v=24", import.meta.url));
  const client = createFrameClient(worker, (source) => {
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

// Old browsers retain the same frame-synchronous behavior, but run inference
// inline. No synthetic arm occluder is introduced if segmentation is unavailable.
export function createInlineTracker(hand, segmenter, copyMask, closeMask, skinIndex, warning = "") {
  const source = document.createElement("canvas");
  const context = source.getContext("2d", { alpha: false });
  let pending = null, closed = false;
  return {
    warning, inline: true,
    submitFrame(video, timestamp) {
      if (closed || pending || !video.videoWidth) return false;
      const factor = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
      source.width = Math.round(video.videoWidth * factor);
      source.height = Math.round(video.videoHeight * factor);
      context.drawImage(video, 0, 0, source.width, source.height);
      try {
        const result = hand.detectForVideo(source, timestamp);
        let skin = null;
        if (segmenter) {
          try {
            const output = segmenter.segmentForVideo(source, timestamp);
            try { skin = copyMask(output, skinIndex); } finally { closeMask(output); }
          } catch {
            try { segmenter.close(); } catch { /* Failed GPU/CPU resource already gone. */ }
            segmenter = null;
            warning = "Real qol maskası dayandı; süni örtülmə söndürüldü.";
          }
        }
        pending = { hands: resultHands(result), skin, frame: source, timestamp, warning };
      } catch (error) {
        pending = { error: error.message || String(error), timestamp };
      }
      return true;
    },
    takeFrame() { const result = pending; pending = null; return result; },
    discardFrames() { pending = null; },
    close() {
      if (closed) return;
      closed = true;
      pending = null;
      try { hand.close(); } finally { segmenter?.close(); }
    },
  };
}

export function resultHands(result) {
  return (result.landmarks || []).map((landmarks, i) => ({
    landmarks,
    worldLandmarks: result.worldLandmarks?.[i],
    handedness: (result.handednesses || result.handedness)?.[i]?.[0]?.categoryName || "Right",
    score: (result.handednesses || result.handedness)?.[i]?.[0]?.score || 0,
  }));
}
