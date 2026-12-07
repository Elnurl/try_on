import test from "node:test";
import assert from "node:assert/strict";
import { createRearHandInput } from "../app/static/watch-vto/mobile-v32/hand-input.js";
import { createSideFit } from "../app/static/watch-vto/mobile-v32/side-fit.js";

test("rear inference padding maps landmarks back without touching world coordinates or the camera frame", () => {
  const draws = [];
  const canvas = { getContext: () => ({ fillRect() {}, drawImage: (...args) => draws.push(args) }) };
  const input = createRearHandInput(canvas);
  const source = { width: 640, height: 360 };
  assert.equal(input.frame(source, true), canvas);
  assert.deepEqual(draws, [[source, 77, 77]]);
  const worldLandmarks = [];
  const result = [{
    worldLandmarks,
    landmarks: [{ x: (77 + 650) / 794, y: (77 + 180) / 514, z: -64 / 794 }],
  }];
  const [hand] = input.restore(result);
  assert.deepEqual(hand.landmarks[0], { x: 650 / 640, y: 0.5, z: -0.1 });
  assert.equal(hand.worldLandmarks, worldLandmarks);
  assert.equal(input.frame(source, false), source);
  assert.equal(input.restore(result), result);
  for (let i = 0; i < 2; i++) {
    assert.equal(input.frame(source, true), canvas);
    input.restore([]);
  }
  assert.equal(input.frame(source, true), source);
  input.restore(result);
  assert.equal(input.frame(source, true), canvas);
  input.restore([]);
  input.reset();
  assert.equal(input.frame(source, true), canvas);
});

test("side fit uses both forearm edges, bounds scale and preserves the axial anchor", () => {
  const original = globalThis.document;
  const data = new Uint8ClampedArray(96 * 5 * 4);
  let reads = 0;
  for (let y = 0; y < 5; y++) for (let x = 0; x < 96; x++) {
    data.set(x >= 27 && x <= 79 ? [147, 96, 60, 255] : [183, 195, 205, 255], (y * 96 + x) * 4);
  }
  globalThis.document = { createElement: () => ({
    getContext: () => ({ setTransform() {}, drawImage() {}, getImageData() { reads++; return { data }; } }),
  }) };
  try {
    const side = createSideFit();
    const pose = { position: [0, 0, 0], unitsPerMm: 1, wristMm: 50,
      basis: { x: [0, 0, -1], y: [0, 1, 0], z: [1, 0, 0] } };
    const frame = { width: 320, height: 240 };
    const view = { crop: { x: 1, y: 1 }, planeW: 320, planeH: 240, depthRatio: 0.6 };
    const fitted = side.fit(pose, frame, view, "Left", 0);
    assert.ok(Math.abs(fitted.position[0]) > 1 && Math.abs(fitted.position[0]) <= 6.5);
    assert.equal(fitted.position[1], 0);
    assert.equal(fitted.unitsPerMm, 1.12);
    assert.equal(fitted.basis, pose.basis);
    assert.equal(reads, 1);
    const flat = { ...pose, basis: { ...pose.basis, z: [0, 0, 1] } };
    assert.equal(side.fit(flat, frame, view, "Left", 10), flat);
    data.fill(0);
    assert.equal(side.fit(pose, frame, view, "Left", 20), pose);
  } finally { globalThis.document = original; }
});
