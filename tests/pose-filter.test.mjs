import test from "node:test";
import assert from "node:assert/strict";
import { createPoseFilter } from "../app/static/watch-vto/pose-filter.js";

const rotation = (degrees, axis = [0, 0, 1]) => {
  const half = degrees * Math.PI / 360;
  return [...axis.map((v) => v * Math.sin(half)), Math.cos(half)];
};
const pose = (position = [0, 0, 0], size = 1, degrees = 0) => ({
  position, size, rotation: rotation(degrees),
});
const distance = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
const angle = (a, b) => 2 * Math.acos(Math.min(1,
  Math.abs(a.reduce((sum, v, i) => sum + v * b[i], 0)))) * 180 / Math.PI;
const near = (a, b, tolerance = 1e-8) =>
  assert.ok(Math.abs(a - b) <= tolerance, `${a} should be within ${tolerance} of ${b}`);
const samePose = (a, b) => {
  assert.deepEqual(a.position, b.position);
  assert.deepEqual(a.rotation, b.rotation);
  assert.equal(a.size, b.size);
};

test("initializes immediately, normalizes quaternions, and isolates returned arrays", () => {
  const filter = createPoseFilter(), observation = pose([2, 3, 4], 20, 45);
  observation.rotation = observation.rotation.map((v) => v * 3);
  const first = filter.update(observation, 0);
  assert.equal(first.accepted, true);
  assert.deepEqual(first.position, [2, 3, 4]);
  near(first.size, 20);
  near(Math.hypot(...first.rotation), 1);
  first.position[0] = 900;
  first.rotation[3] = 900;
  observation.position[1] = 900;
  const next = filter.update(pose([2, 3, 4], 20, 45), 33);
  assert.deepEqual(next.position, [2, 3, 4]);
  near(Math.hypot(...next.rotation), 1);
});

for (const [name, spike] of [
  ["position", pose([8, -9, 6])],
  ["large scale", pose([0, 0, 0], 4)],
  ["small scale", pose([0, 0, 0], 0.25)],
  ["180-degree orientation", pose([0, 0, 0], 1, 180)],
]) {
  test(`rejects a single ${name} spike without poisoning the next frame`, () => {
    const filter = createPoseFilter();
    const before = filter.update(pose(), 0);
    const rejected = filter.update(spike, 33);
    assert.equal(rejected.accepted, false);
    samePose(rejected, before);
    const recovered = filter.update(pose([0.01, 0, 0]), 66);
    assert.equal(recovered.accepted, true);
    assert.ok(recovered.position[0] >= 0 && recovered.position[0] < 0.01);
    near(recovered.size, 1);
    near(angle(recovered.rotation, rotation(0)), 0);
  });
}

test("uses wrist widths, including depth, and never an outlier's inflated width", () => {
  for (const width of [0.002, 1, 300]) {
    const filter = createPoseFilter();
    const before = filter.update(pose([0, 0, 0], width), 0);
    assert.equal(filter.update(pose([0, 0, width * 1.21], width), 20).accepted, false);
    const huge = filter.update(pose([width * 50, 0, 0], width * 100), 40);
    assert.equal(huge.accepted, false);
    samePose(huge, before);
  }
});

test("quaternion signs and non-unit representations do not create false turns", () => {
  const filter = createPoseFilter();
  filter.update(pose([0, 0, 0], 1, 70), 0);
  for (let frame = 1; frame <= 100; frame++) {
    const observation = pose([0, 0, 0], 1, 70);
    observation.rotation = observation.rotation.map((v) => v * (frame % 2 ? -2 : 3));
    const result = filter.update(observation, frame * 16);
    assert.equal(result.accepted, true);
    assert.ok(angle(result.rotation, rotation(70)) < 1e-5);
  }
});

test("tracks a gradual full rotation through 180/360 without sticking or flipping", () => {
  const filter = createPoseFilter();
  let result = filter.update(pose(), 0);
  for (let degrees = 5; degrees <= 720; degrees += 5) {
    const observation = pose([0, 0, 0], 1, degrees);
    if (degrees % 10 === 0) observation.rotation = observation.rotation.map((v) => -v);
    const next = filter.update(observation, degrees * 4);
    assert.equal(next.accepted, true);
    assert.ok(angle(next.rotation, rotation(degrees)) < 14);
    assert.ok(angle(result.rotation, next.rotation) < 6);
    near(Math.hypot(...next.rotation), 1);
    result = next;
  }
});

test("confirms a sustained relocated pose on its third observation", () => {
  const filter = createPoseFilter();
  filter.update(pose(), 0);
  for (let frame = 1; frame <= 3; frame++) {
    const result = filter.update(pose([5, 0, 0]), frame * 33);
    assert.equal(result.accepted, frame === 3);
    if (frame < 3) near(result.position[0], 0);
    else assert.ok(result.position[0] > 4.9);
  }
  assert.equal(filter.update(pose([5.1, 0, 0]), 132).accepted, true);
});

test("confirms continuous fast motion, not only a stationary candidate cluster", () => {
  const filter = createPoseFilter();
  filter.update(pose(), 0);
  for (let frame = 1; frame <= 12; frame++) {
    const result = filter.update(pose([frame * 2, frame, 0]), frame * 30);
    if (frame < 3) assert.equal(result.accepted, false);
    else {
      assert.equal(result.accepted, true);
      assert.ok(distance(result.position, [frame * 2, frame, 0]) < 0.3);
    }
  }
});

test("confirms a sustained large turn and large scale change without freezing", () => {
  for (const target of [pose([0, 0, 0], 1, 180), pose([0, 0, 0], 2.2)]) {
    const filter = createPoseFilter();
    filter.update(pose(), 0);
    for (let frame = 1; frame <= 20; frame++) {
      const result = filter.update(target, frame * 30);
      assert.equal(result.accepted, frame >= 3);
      if (frame === 20) {
        assert.ok(angle(result.rotation, target.rotation) < 0.1);
        near(result.size, target.size, 0.02);
      }
    }
  }
});

test("accepts coherent fast turns exceeding the per-frame angular gate", () => {
  const filter = createPoseFilter();
  filter.update(pose(), 0);
  for (let frame = 1; frame <= 6; frame++) {
    const result = filter.update(pose([0, 0, 0], 1, frame * 90), frame * 20);
    assert.equal(result.accepted, frame >= 3);
  }
});

test("confirmed fast motion still rejects unrelated position, turn and scale spikes", () => {
  for (const spike of [
    pose([-20, 15, 0]), pose([8, 0, 0], 1, 180), pose([8, 0, 0], 4),
  ]) {
    const filter = createPoseFilter();
    filter.update(pose(), 0);
    for (let frame = 1; frame <= 3; frame++) {
      filter.update(pose([frame * 2, 0, 0]), frame * 30);
    }
    const before = filter.update(pose([8, 0, 0]), 120);
    const result = filter.update(spike, 150);
    assert.equal(result.accepted, false);
    samePose(result, before);
    assert.equal(filter.update(pose([10, 0, 0]), 180).accepted, true);
  }
});

test("inconsistent large observations cannot confirm one another", () => {
  const filter = createPoseFilter();
  const initial = filter.update(pose(), 0);
  const candidates = [[5, 0, 0], [-9, 2, 0], [8, -6, 0], [-4, -8, 0], [6, 9, 0]];
  for (let i = 0; i < candidates.length; i++) {
    const result = filter.update(pose(candidates[i]), (i + 1) * 20);
    assert.equal(result.accepted, false);
    samePose(result, initial);
  }
  assert.equal(filter.update(pose(), 120).accepted, true);
});

test("stationary filtering suppresses position, angular and scale jitter", () => {
  const filter = createPoseFilter();
  filter.update(pose(), 0);
  let sum = 0, angularSum = 0, scaleSum = 0;
  for (let frame = 1; frame <= 180; frame++) {
    const sign = frame % 2 ? 1 : -1;
    const result = filter.update(pose([sign * 0.025, 0, 0], Math.exp(sign * 0.08), sign * 2),
      frame * 1000 / 60);
    assert.equal(result.accepted, true);
    if (frame > 60) {
      sum += result.position[0] ** 2;
      angularSum += angle(result.rotation, rotation(0)) ** 2;
      scaleSum += Math.log(result.size) ** 2;
    }
  }
  assert.ok(Math.sqrt(sum / 120) < 0.006);
  assert.ok(Math.sqrt(angularSum / 120) < 0.4);
  assert.ok(Math.sqrt(scaleSum / 120) < 0.02);
});

test("single sub-gate 25% scale impulses never accumulate drift", () => {
  const filter = createPoseFilter();
  filter.update(pose(), 0);
  for (let frame = 1; frame <= 600; frame++) {
    const result = filter.update(pose([0, 0, 0], frame % 10 === 3 ? 1.25 : 1), frame * 16);
    assert.equal(result.accepted, true);
    near(result.size, 1);
  }
});

test("absolute log-scale smoothing converges to a persistent new size", () => {
  const filter = createPoseFilter();
  filter.update(pose([0, 0, 0], 5), 0);
  let result;
  for (let frame = 1; frame <= 300; frame++) {
    result = filter.update(pose([0, 0, 0], 6.25), frame * 16);
    assert.equal(result.accepted, true);
    assert.ok(result.size >= 5 && result.size <= 6.25 + 1e-10);
  }
  near(result.size, 6.25, 1e-6);
});

test("15/30/60fps give similar low-lag motion and scale responses", () => {
  const results = [];
  for (const fps of [15, 30, 60]) {
    const filter = createPoseFilter();
    filter.update(pose(), 0);
    let result;
    for (let frame = 1; frame <= fps * 2; frame++) {
      const seconds = frame / fps;
      result = filter.update(pose([seconds * 3, 0, 0], Math.exp(0.2 * seconds),
        seconds * 90), seconds * 1000);
      assert.equal(result.accepted, true);
    }
    assert.ok(6 - result.position[0] < 0.14);
    assert.ok(angle(result.rotation, rotation(180)) < 7);
    assert.ok(Math.abs(Math.log(result.size) - 0.4) < 0.06);
    results.push(result);
  }
  for (const result of results.slice(1)) {
    assert.ok(distance(results[0].position, result.position) < 0.1);
    assert.ok(angle(results[0].rotation, result.rotation) < 5);
    assert.ok(Math.abs(Math.log(results[0].size / result.size)) < 0.03);
  }
});

test("short loss preserves prior smoothing and confirms displaced reacquisition", () => {
  const filter = createPoseFilter();
  filter.update(pose(), 0);
  const before = filter.update(pose([0.1, 0, 0], 1.1, 10), 30);
  const observation = pose([0.6, 0, 0], 1.15, 20);
  for (const timestamp of [400, 430]) {
    const waiting = filter.update(observation, timestamp);
    assert.equal(waiting.accepted, false);
    samePose(waiting, before);
  }
  const recovered = filter.update(observation, 460);
  assert.equal(recovered.accepted, true);
  assert.ok(recovered.position[0] > before.position[0] && recovered.position[0] < 0.6);
  assert.ok(recovered.size > before.size && recovered.size < 1.15);
  assert.ok(angle(recovered.rotation, observation.rotation) > 0.1);
  assert.ok(angle(recovered.rotation, observation.rotation) <
    angle(before.rotation, observation.rotation));
});

test("slow but continuous 4/6fps observations do not repeatedly trigger loss recovery", () => {
  for (const fps of [4, 6]) {
    const filter = createPoseFilter();
    filter.update(pose(), 0);
    for (let frame = 1; frame <= 20; frame++) {
      const result = filter.update(pose([frame * 0.02, 0, 0], 1, frame), frame * 1000 / fps);
      assert.equal(result.accepted, true);
    }
  }
});

test("after a long loss, confirm a new pose before reinitializing smoothing", () => {
  const filter = createPoseFilter();
  filter.update(pose(), 0);
  assert.equal(filter.update(pose([3, 0, 0]), 50).accepted, false);
  const target = pose([8, 6, 4], 5, 170);
  assert.equal(filter.update(target, 1201).accepted, false);
  assert.equal(filter.update(target, 1234).accepted, false);
  const result = filter.update(target, 1267);
  assert.equal(result.accepted, true);
  assert.deepEqual(result.position, target.position);
  near(result.size, target.size);
  assert.ok(angle(result.rotation, target.rotation) < 1e-5);
  assert.equal(filter.update(target, 1300).accepted, true);
});

test("reset starts a completely independent tracking session", () => {
  const filter = createPoseFilter();
  filter.update(pose(), 500);
  filter.update(pose([8, 0, 0]), 530);
  filter.reset();
  const result = filter.update(pose([10, 0, 0], 9, 180), 0);
  assert.equal(result.accepted, true);
  assert.deepEqual(result.position, [10, 0, 0]);
  near(result.size, 9);
});

test("invalid inputs and non-increasing time return null without altering state", () => {
  const invalid = [
    null, undefined, {}, { ...pose(), position: [1, 2] },
    { ...pose(), position: [NaN, 0, 0] }, { ...pose(), position: [Infinity, 0, 0] },
    { ...pose(), position: ["0", 0, 0] }, { ...pose(), rotation: [0, 0, 0, 0] },
    { ...pose(), rotation: [0, 0, 0] }, { ...pose(), rotation: [0, 0, Infinity, 1] },
    { ...pose(), rotation: [0, NaN, 0, 1] }, { ...pose(), size: 0 },
    { ...pose(), size: -1 }, { ...pose(), size: NaN }, { ...pose(), size: Infinity },
    { ...pose(), size: "1" },
  ];
  const filter = createPoseFilter(), control = createPoseFilter();
  filter.update(pose(), 100);
  control.update(pose(), 100);
  for (const bad of invalid) assert.equal(filter.update(bad, 2000), null);
  for (const badTime of [NaN, Infinity, undefined, null, "120", -1, 100, 99]) {
    assert.equal(filter.update(pose([99, 0, 0]), badTime), null);
  }
  assert.deepEqual(filter.update(pose([0.1, 0, 0]), 133),
    control.update(pose([0.1, 0, 0]), 133));
});

test("accepts typed-array observations without retaining mutable inputs", () => {
  const filter = createPoseFilter();
  const observation = {
    position: new Float32Array([1, 2, 3]),
    rotation: new Float32Array([0, 0, 0, 1]),
    size: 0.5,
  };
  const result = filter.update(observation, 0);
  assert.equal(result.accepted, true);
  observation.position.fill(99);
  assert.deepEqual(result.position, [1, 2, 3]);
});
