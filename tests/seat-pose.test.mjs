import test from "node:test";
import assert from "node:assert/strict";
import { seatPastWrist } from "../app/static/watch-vto/mobile-v31/seat-pose.js";

const base = {
  wristMm: 50, unitsPerMm: 1,
  wristPosition: [0, 0, 0],
  basis: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] },
};

test("a watch that slid toward the fingers is pulled back past the crease", () => {
  const seated = seatPastWrist({ ...base, position: [0, 12, 0] });
  assert.ok(seated.position[1] <= 0);
  assert.ok(seated.position[1] >= -50 * 0.42 * 1.35);
});

test("a watch already toward the elbow is left alone", () => {
  const raw = { ...base, position: [0, -18, 0] };
  assert.equal(seatPastWrist(raw), raw);
});
