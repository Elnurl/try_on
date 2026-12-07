import test from "node:test";
import assert from "node:assert/strict";
import { rollStableScale } from "../app/static/watch-vto/mobile-v31/roll-scale.js";

const view = { crop: { x: 1, y: 1 }, planeW: 100, planeH: 100 };

// Hand pointing +x in the image. `roll` squeezes the knuckle breadth (y),
// as when the wrist turns thumb-up; the wrist→middle-knuckle axis is unchanged.
function hand(roll) {
  const lm = [];
  lm[0] = { x: 0.3, y: 0.5 };
  lm[5] = { x: 0.5, y: 0.5 - 0.1 * roll };
  lm[9] = { x: 0.5, y: 0.5 };
  lm[17] = { x: 0.5, y: 0.5 + 0.1 * roll };
  return lm;
}
const pose = (unitsPerMm) => ({ unitsPerMm, position: [10, 0, 0], wristPosition: [20, 0, 0] });

test("edge-on palm breadth no longer shrinks the watch after calibration", () => {
  const track = {};
  const front = rollStableScale(pose(0.25), hand(1), view, track);
  assert.equal(front.unitsPerMm, 0.25);
  const edge = rollStableScale(pose(0.08), hand(0.05), view, track);
  assert.ok(Math.abs(edge.unitsPerMm - 0.25) < 1e-12);
  assert.ok(Math.abs(edge.position[0] - (20 - 10 * 0.25 / 0.08)) < 1e-9);
});

test("before any palm-facing frame the raw estimate is kept", () => {
  const raw = pose(0.08);
  assert.equal(rollStableScale(raw, hand(0.05), view, {}), raw);
  assert.equal(rollStableScale(null, hand(1), view, {}), null);
  assert.equal(rollStableScale(raw, [], view, {}), raw);
});
