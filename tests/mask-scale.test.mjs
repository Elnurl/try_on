import test from "node:test";
import assert from "node:assert/strict";
import { seedScaleFromMask } from "../app/static/watch-vto/mobile-v31/mask-scale.js";

const view = { crop: { x: 1, y: 1 }, mirror: false, planeW: 100, planeH: 100, depthRatio: 0.65 };
const basis = { x: [0, -1, 0], y: [1, 0, 0], z: [0, 0, 1] };
// Watch centre at mask pixel (50, 50); the arm runs along +x.
const pose = (unitsPerMm) => ({ basis, unitsPerMm, wristMm: 50, position: [0, 0, 0], wristPosition: [10, 0, 0] });

function band(top, bottom) {
  const data = new Uint8Array(100 * 100);
  for (let y = top; y <= bottom; y++) data.fill(255, y * 100, y * 100 + 100);
  return { data, width: 100, height: 100 };
}

test("a wrong landmark size is re-seeded from the observed silhouette width", () => {
  const seeded = seedScaleFromMask(pose(0.2), band(35, 64), view);
  // Expected 0.2 * 50 = 10 px; observed 30 px.
  assert.ok(Math.abs(seeded.unitsPerMm - 0.6) < 1e-12);
  assert.ok(Math.abs(seeded.position[0] - (10 - 10 * 3)) < 1e-9);
});

test("no seed when the centre is off the arm or the run is clipped by the frame", () => {
  const raw = pose(0.2);
  assert.equal(seedScaleFromMask(raw, band(70, 90), view), raw);
  assert.equal(seedScaleFromMask(raw, band(0, 64), view), raw);
  assert.equal(seedScaleFromMask(raw, null, view), raw);
});
