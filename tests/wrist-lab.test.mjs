import test from "node:test";
import assert from "node:assert/strict";
import { measureWristMask, wristRegion } from "../app/static/watch-vto/wrist-lab/measurement.js";
import { wristPlacement } from "../app/static/watch-vto/wrist-lab/placement.js";
import { promptComponent, segmentWrist, wristPrompt } from "../app/static/watch-vto/wrist-lab/foreground.js";

function hand(width, height, x = 340, y = 160) {
  const landmarks = [];
  landmarks[0] = { x: x / width, y: y / height };
  landmarks[5] = { x: (x - 30) / width, y: (y - 65) / height };
  landmarks[17] = { x: (x + 30) / width, y: (y - 65) / height };
  return landmarks;
}

function maskFor(region, left, right, side = 256) {
  const data = new Uint8Array(side * side);
  for (let x = 0; x < side; x++) {
    const sourceX = region.x + (x + 0.5) * region.size / side;
    if (sourceX >= left && sourceX < right) {
      for (let y = 0; y < side; y++) data[y * side + x] = 255;
    }
  }
  return { data, width: side, height: side };
}

test("crop mask measures cross-section back in source pixels, including a shifted contour", () => {
  const region = wristRegion(hand(640, 360), 640, 360);
  assert.deepEqual(region.along, [0, -1]);
  assert.ok(region.center[1] > 160);
  for (const width of [44, 64]) {
    const fit = measureWristMask(maskFor(region, 349 - width / 2, 349 + width / 2), region);
    assert.ok(fit);
    assert.ok(Math.abs(fit.width - width) < 2);
    assert.ok(Math.abs(fit.center[0] - 349) < 2);
  }
});

test("off-frame edges and empty masks do not produce a width", () => {
  const region = wristRegion(hand(640, 360, 20), 640, 360);
  assert.equal(region.x, 0);
  assert.equal(measureWristMask(maskFor(region, -8, 50), region), null);
  assert.equal(measureWristMask(maskFor(region, -10, -5), region), null);
});

test("an edge-on hand still gets a search region without inventing a width", () => {
  const landmarks = hand(640, 360);
  landmarks[5].x = 339 / 640;
  landmarks[17].x = 341 / 640;
  const region = wristRegion(landmarks, 640, 360);
  assert.ok(region.expected >= 25);
  assert.equal(measureWristMask(null, region), null);
});

test("Pose can orient the crop but a wrist from the other arm is ignored", () => {
  const landmarks = hand(360, 640, 190, 220);
  const norm = (x, y) => ({ x: x / 360, y: y / 640 });
  const matched = wristRegion(landmarks, 360, 640, { wrist: norm(190, 220), elbow: norm(250, 300) });
  assert.ok(Math.abs(matched.along[0] + 0.6) < 1e-10);
  assert.ok(Math.abs(matched.along[1] + 0.8) < 1e-10);
  assert.deepEqual(wristRegion(landmarks, 360, 640, {
    wrist: norm(70, 220), elbow: norm(40, 300),
  }).along, [0, -1]);
  assert.equal(wristRegion([], 360, 640), null);
});

test("the observed ellipse stays the same physical size when rolling edge-on", () => {
  const front = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
  const edge = { x: [0, 0, -1], y: [0, 1, 0], z: [1, 0, 0] };
  const along = [0, -1];
  assert.equal(wristPlacement({ width: 120, along }, front, 60, 0.6).pixelsPerMm, 2);
  assert.equal(wristPlacement({ width: 72, along }, edge, 60, 0.6).pixelsPerMm, 2);
  assert.equal(wristPlacement({ width: 72, along }, edge, 48, 0.6).pixelsPerMm, 2.5);
  assert.equal(wristPlacement({ width: 72, along }, edge, NaN, 0.6), null);
  assert.equal(wristPlacement(null, front, 60, 0.6), null);
});

test("contour corrects the screen direction without flattening the arm tilt", () => {
  const basis = { x: [1, 0, 0], y: [0, 0.8, 0.6], z: [0, -0.6, 0.8] };
  const pose = wristPlacement({ width: 100, along: [1, 0] }, basis, 50, 0.65);
  assert.ok(Math.abs(pose.y[0] - 0.8) < 1e-10);
  assert.ok(Math.abs(pose.y[1]) < 1e-10);
  assert.equal(pose.y[2], 0.6);
  assert.equal(pose.pixelsPerMm, 2);
});

test("the object prompt is crop-relative and a clipped watch seat is rejected", () => {
  const region = { x: 25, y: 75, size: 100, center: [50, 125] };
  assert.deepEqual(wristPrompt(region), { x: 0.25, y: 0.5 });
  assert.equal(wristPrompt({ ...region, center: [124, 175] }), null);
});

test("only foreground connected to the watch seat contributes to its mask", () => {
  const categories = Uint8Array.of(
    0, 1, 0, 1,
    0, 1, 0, 1,
    1, 1, 0, 1,
  );
  const mask = promptComponent(categories, 4, 3, { x: 0.3, y: 0.5 });
  assert.deepEqual([...mask.data], [0, 255, 0, 0, 0, 255, 0, 0, 255, 255, 0, 0]);
  assert.equal(promptComponent(categories, 4, 3, { x: 0.6, y: 0.5 }), null);
});

test("prompted model output is copied before the MediaPipe callback returns", () => {
  const pixels = Uint8Array.of(0, 1, 0, 1, 0, 1, 0, 1, 0);
  const model = { segment(_frame, roi, callback) {
    assert.deepEqual(roi, { keypoint: { x: 0.5, y: 0.25 } });
    callback({ categoryMask: { width: 3, height: 3, getAsUint8Array: () => pixels } });
    pixels.fill(0);
  } };
  assert.deepEqual([...segmentWrist(model, {}, { x: 0, y: 0, size: 100, center: [50, 25] }).data],
    [0, 255, 0, 0, 0, 0, 0, 0, 0]);
});
