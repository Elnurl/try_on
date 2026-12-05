import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PROFILE, inspectGlb, prepareGlb, validateProfile, resolveModelProfile } from "../app/static/watch-vto/model-profile.js";
import { coverTransform, imagePoint, wristBasis, estimateWrist, smoothingAlpha, createAnatomyCalibration } from "../app/static/watch-vto/wrist-math.js";
import { makeGlb, makeHand } from "./fixtures/watch-glb.mjs";

const near = (a, b, epsilon = 1e-6) => assert.ok(Math.abs(a - b) < epsilon, `${a} ≠ ${b}`);
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const poseOptions = { crop: { x: 1, y: 1 }, planeW: 400, planeH: 300 };

test("cover crop keeps video proportions in portrait and landscape", () => {
  const c = coverTransform(1280, 720, 360, 640);
  near(c.x, 0.31640625);
  near(c.y, 1);
  assert.deepEqual(imagePoint({ x: 0.5, y: 0.5 }, c), [0.5, 0.5]);
  near(imagePoint({ x: 0.5 + c.x / 2, y: 0.5 }, c)[0], 1);
  const landscape = coverTransform(720, 1280, 640, 360);
  near(landscape.x, 1);
  assert.ok(landscape.y < 1);
});
test("front-camera landmarks mirror exactly once around the center", () => {
  const p = { x: 0.6, y: 0.4 }, c = { x: 0.7, y: 1 };
  near(imagePoint(p, c)[0] + imagePoint(p, c, true)[0], 1);
  near(imagePoint(p, c)[1], imagePoint(p, c, true)[1]);
});
for (const left of [false, true]) {
  for (const mirrored of [false, true]) {
    for (const angle of [0, Math.PI / 2, Math.PI]) {
      test(`3D frame is orthonormal: left=${left} mirror=${mirrored} angle=${angle}`, () => {
        const hand = makeHand(angle, left);
        const basis = wristBasis(hand.worldLandmarks, hand.handedness, mirrored);
        assert.ok(basis);
        for (const axis of [basis.x, basis.y, basis.z]) near(Math.hypot(...axis), 1);
        near(dot(basis.x, basis.y), 0);
        near(dot(basis.y, basis.z), 0);
        near(dot(basis.x, basis.z), 0);
        near(dot(cross(basis.x, basis.y), basis.z), 1);
      });
    }
  }
}
test("palm-up reverses dial normal; it is never forced toward the camera", () => {
  const back = makeHand(0), palm = makeHand(Math.PI);
  const a = wristBasis(back.worldLandmarks, "Right");
  const b = wristBasis(palm.worldLandmarks, "Right");
  assert.ok(a.z[2] > 0.9);
  assert.ok(b.z[2] < -0.9);
});
test("both anatomical hands place dial on the dorsal side", () => {
  for (const left of [false, true]) {
    const h = makeHand(0, left);
    assert.ok(wristBasis(h.worldLandmarks, h.handedness).z[2] > 0.9);
  }
});
for (const mirror of [false, true]) {
  for (const palmUp of [false, true]) {
    test(`clear image winding corrects a flipped world normal (mirror=${mirror}, palmUp=${palmUp})`, () => {
      const hand = makeHand(palmUp ? Math.PI : 0);
      hand.worldLandmarks = hand.worldLandmarks.map((p) => ({ ...p, x: -p.x }));
      const pose = estimateWrist(hand, null, { ...poseOptions, mirror });
      assert.ok(palmUp ? pose.basis.z[2] < -0.9 : pose.basis.z[2] > 0.9);
      near(dot(cross(pose.basis.x, pose.basis.y), pose.basis.z), 1);
    });
  }
}
test("scale stays stable when the palm turns edge-on", () => {
  const frontal = estimateWrist(makeHand(0), null, poseOptions);
  const edge = estimateWrist(makeHand(Math.PI / 2), null, poseOptions);
  assert.ok(frontal && edge);
  near(frontal.unitsPerMm, 1.2);
  near(edge.unitsPerMm, frontal.unitsPerMm);
  near(edge.wristMm, frontal.wristMm);
});
test("calibrated palm dimensions do not grow when the world model's metric size drifts", () => {
  const calibration = createAnatomyCalibration();
  for (let i = 0; i < 12; i++) calibration.update(makeHand());
  const normal = estimateWrist(makeHand(), null, { ...poseOptions, anatomy: calibration.update(makeHand()) });
  const drifted = makeHand();
  drifted.worldLandmarks = drifted.worldLandmarks.map((p) => ({ x: p.x * 1.8, y: p.y * 1.8, z: p.z * 1.8 }));
  const stable = estimateWrist(drifted, null, { ...poseOptions, anatomy: calibration.update(drifted) });
  near(stable.unitsPerMm, normal.unitsPerMm);
  near(stable.wristMm, normal.wristMm);
  drifted.landmarks = drifted.landmarks.map((p) => ({ x: 0.5 + (p.x - 0.5) / 2, y: 0.6 + (p.y - 0.6) / 2, z: p.z }));
  const farther = estimateWrist(drifted, null, { ...poseOptions, anatomy: calibration.update(drifted) });
  near(farther.unitsPerMm, normal.unitsPerMm / 2);
});
test("wrist is placed toward the elbow, not the fingers", () => {
  const p = estimateWrist(makeHand(), null, poseOptions);
  assert.ok(p.position[1] < -30);
});
for (const mirror of [false, true]) {
  test(`screen roll follows image landmarks despite world-roll error (mirror=${mirror})`, () => {
    const hand = makeHand();
    // Rotate only the image by 90°, simulating a world/image roll disagreement.
    hand.landmarks = hand.landmarks.map((p) => ({
      x: 0.5 + (p.y - 0.6) * 0.75,
      y: 0.6 - (p.x - 0.5) / 0.75,
      z: p.z,
    }));
    const pose = estimateWrist(hand, null, { ...poseOptions, mirror });
    const direction = pose.basis.y;
    near(direction[0], mirror ? 1 : -1);
    near(direction[1], 0);
    near(pose.basis.z[2], 1);
    near(dot(cross(pose.basis.x, direction), pose.basis.z), 1);
  });
}
test("palm flexion alone does not foreshorten the forearm attachment", () => {
  const hand = makeHand();
  const angle = Math.PI / 3;
  hand.worldLandmarks = hand.worldLandmarks.map((p) => ({
    x: p.x, y: p.y * Math.cos(angle), z: p.y * Math.sin(angle),
  }));
  hand.landmarks = hand.worldLandmarks.map((p) => ({ x: 0.5 + p.x * 3, y: 0.6 + p.y * 4, z: p.z }));
  const tilted = estimateWrist(hand, null, poseOptions);
  const flat = estimateWrist(makeHand(), null, poseOptions);
  near(tilted.position[1], flat.position[1]);
  near(tilted.basis.y[2], 0);
  assert.ok(tilted.basis.z[2] > 0.99);
  const forearm = {
    elbow: { x: 0.5, y: 1, z: 0 }, wrist: hand.landmarks[0],
    world: [
      { x: 0, y: 0.2 * Math.cos(angle), z: 0.2 * Math.sin(angle) },
      { x: 0, y: 0, z: 0 },
    ],
  };
  const measured = estimateWrist(hand, forearm, poseOptions);
  near((measured.position[1] + 30) / (flat.position[1] + 30), Math.cos(angle));
  assert.equal(measured.measuredForearm, true);
});
test("mobile palm-depth errors cannot expose a camera-facing ring or resize a stationary wrist", () => {
  for (const left of [false, true]) for (const mirror of [false, true]) {
    const continuity = {};
    const baseline = estimateWrist(makeHand(0, left), null, { ...poseOptions, mirror });
    for (const degrees of [0, 20, 40, 60, 75, 88, 90, 100, 120, 160, 120, 88, 60, 0]) {
      const hand = makeHand(0, left), angle = degrees * Math.PI / 180;
      // Same observed wrist and forearm; only the network's palm depth changes.
      hand.worldLandmarks = hand.worldLandmarks.map((p) => ({
        x: p.x, y: p.y * Math.cos(angle), z: p.y * Math.sin(angle),
      }));
      const result = estimateWrist(hand, null, { ...poseOptions, mirror, continuity });
      assert.ok(result);
      near(result.basis.y[2], 0);
      assert.ok(result.basis.z[2] > 0.99);
      near(dot(cross(result.basis.x, result.basis.y), result.basis.z), 1);
      assert.ok(Math.abs(result.unitsPerMm / baseline.unitsPerMm - 1) < 0.02,
        `palm-depth error ${degrees}° must not enlarge the watch`);
      assert.ok(Math.hypot(...result.position.map((v, i) => v - baseline.position[i])) <
        baseline.unitsPerMm * baseline.wristMm * 0.02);
    }
  }
});
test("closing finger joints does not alter the forearm attachment", () => {
  const baseline = estimateWrist(makeHand(), null, poseOptions);
  const hand = makeHand();
  for (const index of [6, 7, 8, 10, 11, 12, 14, 15, 16, 18, 19, 20]) {
    hand.landmarks[index] = { x: 0.5, y: 0.55, z: -0.02 };
    hand.worldLandmarks[index] = { x: 0, y: -0.02, z: -0.03 };
  }
  const closed = estimateWrist(hand, null, poseOptions);
  assert.deepEqual(closed.position, baseline.position);
  assert.deepEqual(closed.basis, baseline.basis);
  near(closed.unitsPerMm, baseline.unitsPerMm);
});
test("degenerate or missing world landmarks do not generate transforms", () => {
  assert.equal(wristBasis([], "Right"), null);
  const h = makeHand();
  h.worldLandmarks[17] = h.worldLandmarks[5];
  assert.equal(estimateWrist(h, null, poseOptions), null);
  h.worldLandmarks[17] = { x: NaN, y: 0, z: 0 };
  assert.equal(estimateWrist(h, null, poseOptions), null);
});
test("invalid forearm direction does not flip the hand frame", () => {
  const h = makeHand();
  const a = wristBasis(h.worldLandmarks, "Right");
  const b = wristBasis(h.worldLandmarks, "Right", false, [{ x: 0, y: -1, z: 0 }, { x: 0, y: 0, z: 0 }]);
  near(dot(a.y, b.y), 1);
});
test("normal correction persists through the former winding-quality threshold", () => {
  for (const mirror of [false, true]) {
    const continuity = {};
    const estimate = (angle) => {
      const hand = makeHand(angle);
      hand.worldLandmarks = hand.worldLandmarks.map((p) => ({ ...p, x: -p.x }));
      return estimateWrist(hand, null, { ...poseOptions, mirror, continuity });
    };
    estimate(0); // Establish the reliable image/world normal relationship.
    const before = estimate(1.30), after = estimate(1.35);
    assert.ok(dot(before.basis.z, after.basis.z) > 0.99, "no former 177-degree branch jump");
  }
});
test("normal continuity still permits a complete genuine palm-up turn", () => {
  for (const mirror of [false, true]) {
    const continuity = {};
    let previous;
    for (let step = 0; step <= 120; step++) {
      const hand = makeHand(step * Math.PI / 120);
      const result = estimateWrist(hand, null, { ...poseOptions, mirror, continuity });
      assert.ok(result);
      if (previous) assert.ok(dot(previous.basis.z, result.basis.z) > 0.99);
      previous = result;
    }
    assert.ok(previous.basis.z[2] < -0.99, "normal is not forced toward the camera");
  }
});
test("fixed forearm attachment does not move when palm flexion crosses 69/70 degrees", () => {
  const forearm = {
    elbow: { x: 0.5, y: 0.9, z: 0 }, wrist: { x: 0.5, y: 0.6, z: 0 },
    world: [{ x: 0, y: 0.2, z: 0 }, { x: 0, y: 0, z: 0 }],
  };
  let previous;
  for (const degrees of [60, 69, 70, 80, 90, 100]) {
    const angle = degrees * Math.PI / 180, hand = makeHand();
    hand.worldLandmarks = hand.worldLandmarks.map((p) => ({
      x: p.x, y: p.y * Math.cos(angle), z: p.y * Math.sin(angle),
    }));
    hand.landmarks = hand.worldLandmarks.map((p) => ({
      x: 0.5 + p.x * 3, y: 0.6 + p.y * 4, z: p.z,
    }));
    const result = estimateWrist(hand, forearm, poseOptions);
    assert.ok(result);
    near(result.basis.y[1], 1);
    if (previous) result.position.forEach((v, i) => near(v, previous.position[i]));
    previous = result;
  }
});
test("smoothing has the same response at 15 and 60 FPS", () => {
  const residual = (fps) => (1 - smoothingAlpha(1 / fps, 0.065)) ** fps;
  near(residual(15), residual(60));
});
test("profiles clone arrays and reject non-finite/out-of-range input", () => {
  const a = validateProfile(DEFAULT_PROFILE);
  a.rotation[0] = 90;
  assert.equal(DEFAULT_PROFILE.rotation[0], 0);
  for (const changes of [{ version: 2 }, { alignmentVersion: 2 }, { autoFit: "yes" }, { modelWidthMm: 0 }, { wristWidthMm: 200 }, { pivot: [0, NaN, 0] }, { rotation: [0, 0] }, { wristDepthRatio: 2 }]) {
    assert.throws(() => validateProfile({ ...DEFAULT_PROFILE, ...changes }));
  }
});
test("legacy local rotations migrate once while preserving other product settings", () => {
  const aligned = { ...DEFAULT_PROFILE, rotation: [0, 33, 90], alignmentVersion: 1 };
  const legacy = { ...DEFAULT_PROFILE, rotation: [0, 0, 90], pivot: [0.1, 0, 0], offsetMm: -8 };
  const fixed = resolveModelProfile(aligned, legacy);
  assert.deepEqual(fixed.rotation, aligned.rotation);
  assert.equal(fixed.offsetMm, -8);
  assert.equal(fixed.alignmentVersion, 1);
  assert.deepEqual(legacy.rotation, [0, 0, 90], "input metadata not mutated");
  const manual = { ...fixed, rotation: [0, 45, 90] };
  assert.deepEqual(resolveModelProfile(aligned, manual), manual, "subsequent deliberate corrections are respected");
});
test("unprepared legacy GLB is accepted; prepared GLB carries its setup", () => {
  const raw = makeGlb();
  assert.equal(inspectGlb(raw), null);
  const profile = validateProfile({ ...DEFAULT_PROFILE, rotation: [90, 0, 180], pivot: [0, 0, -0.12], modelWidthMm: 62 });
  const prepared = prepareGlb(raw, profile);
  assert.deepEqual(inspectGlb(prepared), profile);
  assert.equal(inspectGlb(raw), null, "original upload is not mutated");
  const view = new DataView(prepared);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(prepared, 20, view.getUint32(12, true))));
  assert.equal(json.asset.extras.existing, "preserved");
  assert.deepEqual(
    new Uint8Array(prepared, 20 + view.getUint32(12, true)),
    new Uint8Array(raw, 20 + new DataView(raw).getUint32(12, true)),
    "entire BIN chunk preserved",
  );
});
test("exporting a prepared GLB again replaces metadata without multiplying transforms", () => {
  const first = prepareGlb(makeGlb(), DEFAULT_PROFILE);
  const changed = { ...DEFAULT_PROFILE, modelWidthMm: 70 };
  assert.deepEqual(inspectGlb(prepareGlb(first, changed)), validateProfile(changed));
});
test("product export never embeds a customer's wrist measurement", () => {
  const prepared = prepareGlb(makeGlb(), { ...DEFAULT_PROFILE, wristWidthMm: 58 });
  assert.equal(inspectGlb(prepared).wristWidthMm, 0);
});
test("malformed/truncated GLB cannot be loaded or exported", () => {
  const b = makeGlb();
  assert.throws(() => inspectGlb(b.slice(0, 15)));
  assert.throws(() => inspectGlb(b.slice(0, -4)));
  const invalid = b.slice(0);
  new DataView(invalid).setUint32(12, 0x7ffffffc, true);
  assert.throws(() => prepareGlb(invalid, DEFAULT_PROFILE));
  const chunk = b.slice(0);
  const view = new DataView(chunk);
  view.setUint32(20 + view.getUint32(12, true), 0x7ffffffc, true);
  assert.throws(() => inspectGlb(chunk));
});
test("a GLB cannot fetch external texture or buffer URLs", () => {
  assert.throws(() => inspectGlb(makeGlb({ images: [{ uri: "https://example.com/image.jpg" }] })));
  assert.throws(() => inspectGlb(makeGlb({ buffers: [{ uri: "../buffer.bin" }] })));
  assert.equal(inspectGlb(makeGlb({ images: [{ uri: "data:image/png;base64,AAAA" }] })), null);
});
