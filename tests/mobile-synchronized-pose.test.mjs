import test from "node:test";
import assert from "node:assert/strict";
import { createPoseFilter } from "../app/static/watch-vto/mobile-v32/pose-filter.js";

const frame = { synchronizedFrame: true };
const pose = (x, size) => ({ position: [x, 0, 0], size, rotation: [0, 0, 0, 1] });

test("rear-camera smoothing keeps a moving overlay near the current frame's observation", () => {
  const filter = createPoseFilter();
  filter.update(pose(0, 60), 100, frame);
  for (const [i, x, size] of [[1, 25, 72], [2, 55, 86], [3, 80, 104]]) {
    const result = filter.update(pose(x, size), 100 + i * 50, frame);
    assert.equal(result.accepted, true);
    assert.ok(Math.abs(result.position[0] - x) <= size * 0.12 + 1e-8);
    assert.ok(Math.max(result.size / size, size / result.size) <= 1.12 + 1e-8);
  }
});

test("a confirmed rear-camera jump reanchors immediately without accepting an isolated spike", () => {
  const filter = createPoseFilter();
  filter.update(pose(0, 60), 100, frame);
  assert.equal(filter.update(pose(180, 95), 150, frame).accepted, false);
  assert.equal(filter.update(pose(0, 60), 200, frame).position[0], 0);
  assert.equal(filter.update(pose(180, 95), 250, frame).accepted, false);
  const confirmed = filter.update(pose(195, 100), 300, frame);
  assert.equal(confirmed.accepted, true);
  assert.deepEqual(confirmed.position, [195, 0, 0]);
  assert.ok(Math.abs(confirmed.size - 100) < 1e-8);
});
