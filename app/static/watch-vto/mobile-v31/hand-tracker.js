import { createFrameClient } from "../vision-pipeline.js?v=29";
import { createHandTracker as createSharedHandTracker } from "../hand-tracker.js?v=29";

// Phone worker with the point-prompted forearm segmenter. Browsers without a
// usable worker keep the shared inline tracker and its selfie skin mask.
async function createArmWorkerTracker() {
  if (typeof Worker === "undefined" || typeof createImageBitmap === "undefined" ||
      typeof OffscreenCanvas === "undefined") throw new Error("Worker video API yoxdur.");
  const worker = new Worker(new URL("./vision-worker.js?v=31.7", import.meta.url));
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

export async function createHandTracker() {
  try {
    const tracker = await createArmWorkerTracker();
    if (tracker.delegates?.skin !== "CPU") return tracker;
    tracker.close();
  } catch { /* Fall back to the shared tracker. */ }
  return createSharedHandTracker();
}
