import test from "node:test";
import assert from "node:assert/strict";
import { fitObservedForearm } from "../app/static/watch-vto/contour-fit.js";

const view = { crop: { x: 1, y: 1 }, mirror: false, planeW: 400, planeH: 400, depthRatio: 0.65 };
const pose = () => ({
  position: [18, 0, 0], basis: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] },
  wristMm: 50, unitsPerMm: 2,
});
function skin(center = 100, span = 50) {
  const width = 200, height = 200, data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (Math.abs(x - center) < span / 2) data[y * width + x] = 255;
  }
  return { data, width, height };
}
test("skin center and width replace biased hand-model attachment and scale", () => {
  const result = fitObservedForearm(pose(), skin(), view);
  assert.ok(result.contour);
  assert.ok(Math.abs(result.position[0]) < 2);
  assert.ok(Math.abs(result.unitsPerMm - 2) < 0.1);
  assert.equal(result.position[1], 0);
});
test("front-camera reflection is undone before measuring skin", () => {
  const p = pose(); p.position[0] = -30;
  const result = fitObservedForearm(p, skin(120), { ...view, mirror: true });
  assert.ok(result.contour);
  assert.ok(Math.abs(result.position[0] + 40) < 2);
});
test("cover-cropped portrait coordinates map to original mask pixels", () => {
  const p = pose(); p.position[0] = 0;
  const result = fitObservedForearm(p, skin(), {
    ...view, crop: { x: 0.5, y: 1 }, planeW: 200,
  });
  assert.ok(result.contour);
  assert.ok(Math.abs(result.unitsPerMm - 2) < 0.1);
});
test("edge-on wrist uses the projected depth of the ellipse, not a shrinking watch", () => {
  const p = pose();
  p.basis = { x: [0, 0, -1], y: [0, 1, 0], z: [1, 0, 0] };
  const result = fitObservedForearm(p, skin(100, 33), view);
  assert.ok(result.contour);
  assert.ok(Math.abs(result.unitsPerMm - 2) < 0.12);
});
test("missing or ambiguous skin never replaces the pose with a guessed cylinder", () => {
  const p = pose();
  assert.equal(fitObservedForearm(p, null, view), p);
  assert.equal(fitObservedForearm(p, skin(100, 190), view), p);
  assert.equal(fitObservedForearm(null, skin(), view), null);
});
