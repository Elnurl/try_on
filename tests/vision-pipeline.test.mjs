import test from "node:test";
import assert from "node:assert/strict";
import { createFrameClient, createInlineTracker, resultHands } from "../app/static/watch-vto/vision-pipeline.js";
import { bodySkinIndex, copySkinMask, closeSegmentation, createMaskSource } from "../app/static/watch-vto/skin-mask.js";

class WorkerStub extends EventTarget {
  sent = [];
  postMessage(data) { this.sent.push(data); }
  terminate() { this.terminated = true; }
  emit(data) { this.dispatchEvent(new MessageEvent("message", { data })); }
}
const settle = () => new Promise((resolve) => setImmediate(resolve));
async function setup(capture = async (frame) => frame) {
  const worker = new WorkerStub();
  const client = createFrameClient(worker, capture);
  worker.emit({ type: "ready" });
  await client.ready;
  return { worker, client };
}
const frame = () => ({ closes: 0, close() { this.closes++; } });

test("one frame in flight and one unconsumed result: no latency queue", async () => {
  const { worker: w, client: c } = await setup();
  try {
    const bitmap = frame();
    assert.equal(c.submitFrame(bitmap, 100), true);
    assert.equal(c.submitFrame(frame(), 110), false);
    await settle();
    const request = w.sent[1];
    assert.equal(request.frame, bitmap);
    w.emit({ ...request, type: "result", hands: [], skin: { data: new Uint8Array([255]) } });
    assert.equal(c.submitFrame(frame(), 120), false, "do not overwrite an undisplayed frame");
    const packet = c.takeFrame();
    assert.equal(packet.frame, bitmap);
    assert.equal(packet.timestamp, 100);
    assert.equal(packet.skin.data[0], 255);
    assert.ok(packet.timing.captureMs >= 0);
    assert.ok(packet.timing.roundTripMs >= packet.timing.captureMs);
    assert.equal(c.submitFrame(frame(), 130), true);
  } finally { c.close(); }
});
test("camera restart discards late results, closing their bitmap", async () => {
  const { worker: w, client: c } = await setup();
  try {
    const bitmap = frame();
    c.submitFrame(bitmap, 100); await settle();
    c.discardFrames();
    w.emit({ ...w.sent[1], type: "result", hands: [] });
    assert.equal(bitmap.closes, 1);
    assert.equal(c.takeFrame(), null);
    assert.equal(c.submitFrame(frame(), 200), true);
  } finally { c.close(); }
});
test("cancellation during asynchronous capture never posts a stale frame", async () => {
  let release;
  const { worker: w, client: c } = await setup(() => new Promise((resolve) => { release = resolve; }));
  const bitmap = frame();
  c.submitFrame({}, 100); await settle();
  c.discardFrames(); release(bitmap); await settle();
  assert.equal(w.sent.length, 1);
  assert.equal(bitmap.closes, 1);
  c.close();
});
test("disposing a pending displayed result releases it exactly once", async () => {
  const { worker: w, client: c } = await setup();
  const bitmap = frame();
  c.submitFrame(bitmap, 100); await settle();
  w.emit({ ...w.sent[1], type: "result" });
  c.close(); c.close();
  assert.equal(bitmap.closes, 1);
  assert.equal(w.terminated, true);
});
test("capture failure is surfaced and does not deadlock subsequent frames", async () => {
  let fail = true;
  const { client: c } = await setup(async (v) => {
    if (fail) throw new Error("capture failed");
    return v;
  });
  try {
    c.submitFrame({}, 100); await settle();
    assert.match(c.takeFrame().error, /capture failed/);
    fail = false;
    assert.equal(c.submitFrame(frame(), 200), true);
  } finally { c.close(); }
});
test("a failed worker transfer releases the captured bitmap", async () => {
  const { worker: w, client: c } = await setup();
  const bitmap = frame();
  try {
    w.postMessage = () => { throw new Error("transfer failed"); };
    c.submitFrame(bitmap, 100); await settle();
    assert.match(c.takeFrame().error, /transfer failed/);
    assert.equal(bitmap.closes, 1);
  } finally { c.close(); }
});
test("inline fallback infers the captured frame and survives segmentation failure", () => {
  const previous = globalThis.document;
  const canvas = { width: 0, height: 0, getContext: () => ({ drawImage() {} }) };
  globalThis.document = { createElement: () => canvas };
  let segmentCalls = 0, handCalls = 0, closes = 0;
  const tracker = createInlineTracker({
    detectForVideo(source) { assert.equal(source, canvas); handCalls++; return { landmarks: [[]] }; },
    close() { closes++; },
  }, {
    segmentForVideo() { segmentCalls++; throw new Error("mask model failed"); },
    close() { closes++; },
  }, copySkinMask, closeSegmentation, 2);
  try {
    const video = { videoWidth: 1280, videoHeight: 720 };
    assert.equal(tracker.submitFrame(video, 100), true);
    assert.equal(tracker.submitFrame(video, 110), false);
    const result = tracker.takeFrame();
    assert.equal(result.frame, canvas);
    assert.equal(result.skin, null);
    assert.equal(result.error, undefined);
    assert.match(result.warning, /maskası dayandı/);
    assert.equal(canvas.width, 640);
    assert.equal(canvas.height, 360);
    tracker.submitFrame(video, 130); tracker.takeFrame();
    assert.equal(handCalls, 2);
    assert.equal(segmentCalls, 1);
  } finally { tracker.close(); globalThis.document = previous; }
  assert.equal(closes, 2);
});
test("worker crash after startup returns a fatal packet instead of hanging silently", async () => {
  const { worker: w, client: c } = await setup();
  const error = new Event("error");
  error.message = "GPU lost";
  w.dispatchEvent(error);
  assert.equal(c.takeFrame().fatal, true);
  assert.equal(w.terminated, true);
});
test("inline auto tracks one hand and switches asynchronously to explicit two-hand selection", async () => {
  const previous = globalThis.document;
  const canvas = { width: 0, height: 0, getContext: () => ({ drawImage() {} }) };
  globalThis.document = { createElement: () => canvas };
  const counts = [];
  let detected = 0;
  const tracker = createInlineTracker({
    async setOptions({ numHands }) { counts.push(numHands); },
    detectForVideo() { detected++; return { landmarks: [] }; },
    close() {},
  }, null, copySkinMask, closeSegmentation, 2);
  const video = { videoWidth: 640, videoHeight: 360 };
  try {
    assert.equal(tracker.submitFrame(video, 100, { hand: "auto" }), true);
    const first = tracker.takeFrame();
    assert.ok(first.timing.totalMs >= first.timing.handMs);
    assert.deepEqual(counts, []);
    assert.equal(tracker.submitFrame(video, 133, { hand: "Left" }), false);
    assert.equal(tracker.takeFrame(), null);
    await settle();
    assert.deepEqual(counts, [2]);
    assert.equal(tracker.submitFrame(video, 166, { hand: "Left" }), true);
    tracker.takeFrame();
    assert.equal(detected, 2);
    assert.equal(tracker.submitFrame(video, 200, { hand: "auto" }), false);
    await settle();
    assert.deepEqual(counts, [2, 1]);
    assert.equal(tracker.submitFrame(video, 233), true);
  } finally { tracker.close(); globalThis.document = previous; }
});
test("body skin is not face skin and follows metadata label order", () => {
  assert.equal(bodySkinIndex(), 2);
  assert.equal(bodySkinIndex(["background", "hair", "body-skin", "face-skin"]), 2);
  assert.equal(bodySkinIndex(["background", "face-skin", "body skin"]), 2);
  assert.equal(bodySkinIndex(["body_skin", "face_skin"]), 0);
  const mask = copySkinMask({ categoryMask: {
    width: 3, height: 2, getAsUint8Array: () => new Uint8Array([0, 1, 2, 3, 4, 2]),
  } });
  assert.deepEqual([...mask.data], [0, 0, 255, 0, 0, 255]);
});
test("copy mask before MediaPipe releases it; close every output", () => {
  let closes = 0;
  const buffer = new Float32Array([0.1, 0.9]);
  const masks = Array.from({ length: 3 }, () => ({
    width: 2, height: 1, getAsFloat32Array: () => buffer, close() { closes++; },
  }));
  const result = { confidenceMasks: masks };
  const copied = copySkinMask(result);
  buffer.fill(0);
  closeSegmentation(result);
  assert.deepEqual([...copied.data], [26, 229]);
  assert.equal(closes, 3);
  assert.equal(copySkinMask({}), null);
});
test("observation packing retains independent hands and world coordinates", () => {
  const lm = [{ x: 0.5 }];
  const hands = resultHands({ landmarks: [lm], worldLandmarks: [lm],
    handedness: [[{ categoryName: "Left", score: 0.9 }]] });
  assert.equal(hands[0].landmarks, lm);
  assert.equal(hands[0].handedness, "Left");
  assert.equal(hands[0].score, 0.9);
});
test("segmentation input stays at native model resolution without resetting its canvas each frame", () => {
  let w = 1, h = 1, resizes = 0, draws = 0;
  const canvas = {
    get width() { return w; }, set width(v) { w = v; resizes++; },
    get height() { return h; }, set height(v) { h = v; resizes++; },
    getContext: () => ({ drawImage() { draws++; } }),
  };
  const prepare = createMaskSource(canvas);
  const video = { videoWidth: 1280, videoHeight: 720 };
  assert.equal(prepare(video), canvas);
  assert.deepEqual([w, h], [256, 144]);
  prepare(video);
  assert.equal(resizes, 2, "same dimensions must not reallocate the drawing surface");
  assert.equal(draws, 2);
  prepare({ width: 720, height: 1280 });
  assert.deepEqual([w, h], [144, 256]);
  assert.deepEqual(video, { videoWidth: 1280, videoHeight: 720 });
});
test("no-hand video skips expensive segmentation, retaining it only for short loss bridging", () => {
  const previous = globalThis.document;
  globalThis.document = { createElement: () => ({ width: 1, height: 1, getContext: () => ({ drawImage() {} }) }) };
  let hasHand = false, calls = 0;
  const tracker = createInlineTracker({
    detectForVideo: () => ({ landmarks: hasHand ? [[]] : [] }), close() {},
  }, {
    segmentForVideo() { calls++; return {}; }, close() {},
  }, copySkinMask, closeSegmentation, 2);
  const video = { videoWidth: 1280, videoHeight: 720 };
  const tick = (t) => { tracker.submitFrame(video, t); return tracker.takeFrame(); };
  try {
    tick(100); assert.equal(calls, 0);
    hasHand = true; tick(130); assert.equal(calls, 1);
    hasHand = false; tick(200); assert.equal(calls, 2);
    tick(600); assert.equal(calls, 2);
    tracker.discardFrames(); tick(700); assert.equal(calls, 2);
  } finally { tracker.close(); globalThis.document = previous; }
});
