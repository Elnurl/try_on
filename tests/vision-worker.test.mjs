import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "/static/vendor/mediapipe/vision_bundle.mjs") {
      return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(`
        export const FilesetResolver = { forVisionTasks: async () => ({}) };
        export const HandLandmarker = { createFromOptions: async (_, options) => {
          globalThis.__vision.handOptions = options;
          return {
            detectForVideo() { return {landmarks:globalThis.__vision.hasHand?[[]]:[]}; },
            async setOptions(value) { globalThis.__vision.counts.push(value.numHands); },
            close() {},
          };
        }};
        export const ImageSegmenter = { createFromOptions: async (_, options) => {
          globalThis.__vision.skinOptions = options;
          return {
            getLabels:()=>["background","hair","body-skin"],
            segmentForVideo(source) {
              globalThis.__vision.skinCalls++;
              globalThis.__vision.skinSize = [source.width,source.height];
              return {categoryMask:{width:source.width,height:source.height,
                getAsUint8Array:()=>new Uint8Array(source.width*source.height).fill(2),close(){}}};
            },
            close() {},
          };
        }};
      `) };
    }
    return next(specifier, context);
  },
});

test("worker uses explicit GPU canvases, native masks and adaptive one/two-hand tracking", async () => {
  const state = { hasHand: false, counts: [], skinCalls: 0 };
  globalThis.__vision = state;
  globalThis.OffscreenCanvas = class {
    constructor(width, height) { this.width = width; this.height = height; }
    getContext() { return { drawImage() {} }; }
  };
  let packet;
  globalThis.self = { postMessage(data) { packet = data; } };
  await import("../app/static/watch-vto/vision-worker.js");
  await self.onmessage({ data: { type: "init" } });
  assert.equal(packet.type, "ready");
  assert.deepEqual(packet.delegates, { hand: "GPU", skin: "GPU" });
  assert.ok(state.handOptions.canvas instanceof OffscreenCanvas);
  assert.ok(state.skinOptions.canvas instanceof OffscreenCanvas);
  assert.notEqual(state.handOptions.canvas, state.skinOptions.canvas);
  assert.equal(state.handOptions.numHands, 1);
  const send = async (timestamp, hand = "auto", generation = 0) => {
    await self.onmessage({ data: {
      type: "frame", id: timestamp, timestamp, generation, hand,
      frame: { width: 640, height: 360, close() {} },
    } });
    assert.equal(packet.error, undefined);
  };
  await send(1000);
  assert.equal(state.skinCalls, 0, "a face-only frame must not run the expensive skin network");
  state.hasHand = true;
  await send(1033);
  assert.equal(state.skinCalls, 1);
  assert.deepEqual(state.skinSize, [256, 144]);
  assert.equal(packet.skin.data[0], 255);
  await send(1066, "Left");
  await send(1100, "Left");
  await send(1133);
  assert.deepEqual(state.counts, [2, 1], "reconfigure only on explicit hand-mode changes");
  state.hasHand = false;
  await send(1166);
  const calls = state.skinCalls;
  await send(1600);
  assert.equal(state.skinCalls, calls);
  state.hasHand = true;
  await send(1633);
  state.hasHand = false;
  await send(1666, "auto", 1);
  assert.equal(packet.skin, null, "camera restart cannot reuse old hand presence");
});
