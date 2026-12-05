import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const data = (code) => "data:text/javascript," + encodeURIComponent(code);
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.includes("vision-pipeline.js?")) return {
      shortCircuit: true,
      url: data(`
        export async function createWorkerTracker() {
          if (globalThis.__tracker.failWorker) throw Error("worker GPU unavailable");
          return globalThis.__tracker.worker;
        }
        export function createInlineTracker(...args) {
          globalThis.__tracker.inlineArgs = args;
          return { inline: true };
        }
      `),
    };
    if (specifier.endsWith("/vision_bundle.mjs")) return {
      shortCircuit: true,
      url: data(`
        export const FilesetResolver = { forVisionTasks: async () => ({}) };
        function create(kind, options) {
          const state = globalThis.__tracker;
          state.builds.push({ kind, options });
          if (options.baseOptions.delegate === "GPU" &&
              (state.failPageGpu || options.canvas?.kind !== "html-canvas"))
            throw Error("Offscreen GPU path unavailable");
          return { kind, getLabels: () => ["background", "hair", "body-skin"], close() {} };
        }
        export const HandLandmarker = { createFromOptions: async (_, options) => create("hand", options) };
        export const ImageSegmenter = { createFromOptions: async (_, options) => create("skin", options) };
      `),
    };
    return next(specifier, context);
  },
});
const { createHandTracker } = await import("../app/static/watch-vto/hand-tracker.js?v=29");

async function setup(options, run) {
  const previous = globalThis.document;
  const state = { builds: [], closed: 0, ...options };
  state.worker = { delegates: { hand: "GPU", skin: options.workerSkin || "GPU" },
    close() { state.closed++; } };
  globalThis.__tracker = state;
  globalThis.document = { createElement: () => ({
    kind: "html-canvas", getContext: () => ({ drawImage() {} }),
  }) };
  try { await run(state); } finally { globalThis.document = previous; }
}
test("working worker GPU tracking does not initialize duplicate page tasks", async () => {
  await setup({}, async (s) => {
    assert.equal(await createHandTracker(), s.worker);
    assert.equal(s.closed, 0);
    assert.deepEqual(s.builds, []);
  });
});
test("CPU worker skin falls back to actual page canvases, not the failed OffscreenCanvas default", async () => {
  await setup({ workerSkin: "CPU" }, async (s) => {
    const tracker = await createHandTracker();
    assert.equal(s.closed, 1);
    assert.equal(tracker.inline, true);
    assert.deepEqual(tracker.delegates, { hand: "GPU", skin: "GPU" });
    assert.equal(s.builds.length, 2, "both page GPU tasks succeed without CPU retries");
    for (const { options } of s.builds) assert.equal(options.canvas.kind, "html-canvas");
    assert.notEqual(s.builds[0].options.canvas, s.builds[1].options.canvas);
  });
});
test("unavailable workers still reach page GPU tracking", async () => {
  await setup({ failWorker: true }, async (s) => {
    const tracker = await createHandTracker();
    assert.deepEqual(tracker.delegates, { hand: "GPU", skin: "GPU" });
    assert.equal(s.closed, 0);
  });
});
test("genuine page GPU failure retains honest CPU fallback and both initialized tasks", async () => {
  await setup({ workerSkin: "CPU", failPageGpu: true }, async (s) => {
    const tracker = await createHandTracker();
    assert.deepEqual(tracker.delegates, { hand: "CPU", skin: "CPU" });
    assert.deepEqual(s.builds.map((b) => b.options.baseOptions.delegate), ["GPU", "CPU", "GPU", "CPU"]);
    assert.equal(s.inlineArgs[0].kind, "hand");
    assert.equal(s.inlineArgs[1].kind, "skin");
  });
});
