import test from "node:test";
import assert from "node:assert/strict";
import { makeHand } from "./fixtures/watch-glb.mjs";
import {
  estimateMobileWrist,
  createMobileAnatomy,
  createForearmState,
} from "../app/static/watch-vto/mobile-v32/wrist-pose.js";
import { createPoseFilter } from "../app/static/watch-vto/mobile-v32/pose-filter.js";

const view = { crop: { x: 1, y: 1 }, mirror: false, planeW: 640, planeH: 480 };

test("mobile wrist pose keeps scale and forearm axis stable across 0 -> 70 -> 180 degree turns", () => {
  const anatomy = createMobileAnatomy();
  const forearmState = createForearmState();
  const continuity = {};

  let flatPose = null;
  for (let i = 0; i < 5; i++) {
    const h = makeHand(0);
    flatPose = estimateMobileWrist(h, null, {
      ...view, anatomy: anatomy.update(h, view), continuity, forearmState, now: 1000 + i * 100,
    });
  }
  assert.ok(flatPose);
  const flatSize = flatPose.wristMm * flatPose.unitsPerMm;
  assert.ok(flatPose.basis.z[2] > 0.8);

  // Side turn with radial knuckle arch tilting lm[9] sideways and foreshortening 5-17.
  const sideHand = makeHand(72 * Math.PI / 180);
  for (const idx of [5, 17]) {
    sideHand.landmarks[idx].y = 0.6 + (sideHand.landmarks[idx].y - 0.6) * 0.55;
  }
  sideHand.landmarks[9].x += 0.07;
  const sidePose = estimateMobileWrist(sideHand, null, {
    ...view, anatomy: anatomy.update(sideHand, view), continuity, forearmState, now: 1700,
  });
  assert.ok(sidePose);
  const sideSize = sidePose.wristMm * sidePose.unitsPerMm;
  assert.ok(sideSize / flatSize > 0.85 && sideSize / flatSize < 1.15, `side/flat=${sideSize / flatSize}`);
  const axisDot = flatPose.basis.y[0] * sidePose.basis.y[0] + flatPose.basis.y[1] * sidePose.basis.y[1];
  assert.ok(axisDot > 0.92, `forearm axis dot=${axisDot}`);

  // Full palm-up turn reverses dial normal cleanly without collapsing scale.
  const palmHand = makeHand(Math.PI);
  const palmPose = estimateMobileWrist(palmHand, null, {
    ...view, anatomy: anatomy.update(palmHand, view), continuity, forearmState, now: 2000,
  });
  assert.ok(palmPose);
  assert.ok(palmPose.basis.z[2] < -0.8, `palm basisZ=${palmPose.basis.z[2]}`);
  const palmSize = palmPose.wristMm * palmPose.unitsPerMm;
  assert.ok(palmSize / flatSize > 0.85 && palmSize / flatSize < 1.15, `palm/flat=${palmSize / flatSize}`);
});

test("cold-entry side view without prior frames resists foreshortened worldLandmarks palm breadth", () => {
  const coldSide = makeHand(75 * Math.PI / 180);
  coldSide.worldLandmarks[5].x *= 0.68;
  coldSide.worldLandmarks[17].x *= 0.68;
  const pose = estimateMobileWrist(coldSide, null, {
    ...view, anatomy: null, continuity: {}, forearmState: null, now: 1000,
  });
  assert.ok(pose);
  assert.ok(pose.wristMm >= 48, `wristMm=${pose.wristMm}`);
});

test("shrinking MediaPipe worldLandmarks metric scale by 35% on dorsal view does not inflate watch size", () => {
  const base = makeHand(0);
  const shrunk = makeHand(0);
  shrunk.worldLandmarks = shrunk.worldLandmarks.map((p) => ({ x: p.x * 0.65, y: p.y * 0.65, z: p.z * 0.65 }));

  const poseA = estimateMobileWrist(base, null, { ...view, continuity: {}, now: 1000 });
  const poseB = estimateMobileWrist(shrunk, null, { ...view, continuity: {}, now: 1000 });
  const sizeA = poseA.wristMm * poseA.unitsPerMm;
  const sizeB = poseB.wristMm * poseB.unitsPerMm;
  assert.ok(Math.abs(sizeA - sizeB) / sizeA < 0.02, `sizeA=${sizeA}, sizeB=${sizeB}`);
});

test("flat 2D open palm bounds hallucinated 38-degree worldLandmarks Z roll", () => {
  const flat2D = makeHand(0);
  // Corrupt only worldLandmarks to mimic a 38-degree monocular depth hallucination.
  const twistedWorld = makeHand(38 * Math.PI / 180).worldLandmarks;
  flat2D.worldLandmarks = twistedWorld;
  const pose = estimateMobileWrist(flat2D, null, { ...view, continuity: {}, now: 1000 });
  assert.ok(pose);
  const rollDeg = Math.abs(Math.atan2(pose.basis.x[2], pose.basis.z[2]) * 180 / Math.PI);
  assert.ok(rollDeg < 18, `bounded rollDeg=${rollDeg}`);
});

test("mobile deadband pose filter suppresses 24fps handheld tremor while tracking sustained motion", () => {
  const filter = createPoseFilter();
  let prev = null;
  let stepSq = 0;
  for (let i = 0; i < 40; i++) {
    const out = filter.update({
      position: [1.6 * Math.sin(i * 2.1), 1.4 * Math.cos(i * 3.3), 0],
      rotation: [0, 0.03 * Math.sin(i * 4.1), 0, 1],
      size: 70 * (1 + 0.02 * Math.cos(i * 2.7)),
    }, i * 42);
    if (i >= 10) {
      stepSq += Math.hypot(out.position[0] - prev.position[0], out.position[1] - prev.position[1]) ** 2;
    }
    prev = out;
  }
  const rmsJitter = Math.sqrt(stepSq / 30);
  assert.ok(rmsJitter < 0.45, `rmsJitter=${rmsJitter}`);

  // Genuine rapid move still tracks swiftly without freezing.
  let moved = prev;
  for (let i = 40; i < 50; i++) {
    moved = filter.update({
      position: [(i - 39) * 14, 0, 0],
      rotation: [0, 0, 0, 1],
      size: 70,
    }, i * 42);
  }
  assert.ok(moved.position[0] > 95, `tracked fast motion x=${moved.position[0]}`);
});

test("forearmState updates immediately without feedback-loop freeze when forearm swings to a new angle", () => {
  const anatomy = createMobileAnatomy();
  const forearmState = createForearmState();
  const continuity = {};

  function rotatedHand(inPlaneDeg, rollRad = 0) {
    const h = makeHand(rollRad);
    const rad = inPlaneDeg * Math.PI / 180;
    const c = Math.cos(rad), s = Math.sin(rad);
    h.landmarks = h.landmarks.map((p) => {
      const dx = p.x - 0.5, dy = p.y - 0.6;
      return { x: 0.5 + dx * c - dy * s, y: 0.6 + dx * s + dy * c, z: p.z };
    });
    return h;
  }

  for (let i = 0; i < 6; i++) {
    const h = rotatedHand(-40, 0);
    estimateMobileWrist(h, null, { ...view, anatomy: anatomy.update(h, view), continuity, forearmState, now: 1000 + i * 60 });
  }
  let swung = null;
  for (let i = 0; i < 6; i++) {
    const h = rotatedHand(-5, 0);
    swung = estimateMobileWrist(h, null, { ...view, anatomy: anatomy.update(h, view), continuity, forearmState, now: 1400 + i * 60 });
  }
  const swungDeg = Math.atan2(swung.basis.y[1], swung.basis.y[0]) * 180 / Math.PI;
  // makeHand(0) points upward (+90 deg when rotatedHand(0)), so rotatedHand(-5) points ~95 deg vs rotatedHand(-40) ~130 deg
  const ref = rotatedHand(-5, 0);
  const cold = estimateMobileWrist(ref, null, { ...view, anatomy: null, continuity: {}, forearmState: null, now: 2000 });
  const coldDeg = Math.atan2(cold.basis.y[1], cold.basis.y[0]) * 180 / Math.PI;
  assert.ok(Math.abs(swungDeg - coldDeg) < 4, `swungDeg=${swungDeg}, coldDeg=${coldDeg}`);
});

test("edge-on temporal continuity suppresses single-frame 180-degree worldLandmarks roll inversion without blocking 360-degree turn", () => {
  const anatomy = createMobileAnatomy();
  const forearmState = createForearmState();
  const continuity = {};

  // Smooth 18-step 360-degree wrist rotation (20 deg per step at 60ms) never flips 180 deg.
  let prev = null;
  for (let step = 0; step <= 18; step++) {
    const angle = (step * 20) * Math.PI / 180;
    const h = makeHand(angle);
    const now = 1000 + step * 60;
    const pose = estimateMobileWrist(h, null, { ...view, anatomy: anatomy.update(h, view), continuity, forearmState, now });
    assert.ok(pose);
    if (prev) {
      const cosStep = 0.5 * (
        prev.basis.x[0] * pose.basis.x[0] + prev.basis.x[1] * pose.basis.x[1] + prev.basis.x[2] * pose.basis.x[2] +
        prev.basis.z[0] * pose.basis.z[0] + prev.basis.z[1] * pose.basis.z[1] + prev.basis.z[2] * pose.basis.z[2]
      );
      assert.ok(cosStep > 0.75, `step=${step} cosStep=${cosStep}`);
    }
    prev = pose;
  }

  // Inject a single-frame 180-degree worldLandmarks inversion at 88 deg edge-on: continuity suppresses it!
  const beforeEdge = makeHand(86 * Math.PI / 180);
  const pBefore = estimateMobileWrist(beforeEdge, null, { ...view, anatomy: anatomy.update(beforeEdge, view), continuity, forearmState, now: 2200 });
  const glitchedEdge = makeHand((88 + 180) * Math.PI / 180);
  glitchedEdge.landmarks = makeHand(88 * Math.PI / 180).landmarks;
  const pGlitched = estimateMobileWrist(glitchedEdge, null, { ...view, anatomy: anatomy.update(glitchedEdge, view), continuity, forearmState, now: 2260 });
  const cosRecovery = 0.5 * (
    pBefore.basis.x[0] * pGlitched.basis.x[0] + pBefore.basis.x[1] * pGlitched.basis.x[1] + pBefore.basis.x[2] * pGlitched.basis.x[2] +
    pBefore.basis.z[0] * pGlitched.basis.z[0] + pBefore.basis.z[1] * pGlitched.basis.z[1] + pBefore.basis.z[2] * pGlitched.basis.z[2]
  );
  assert.ok(cosRecovery > 0.9, `suppressed 180-deg edge-on glitch cosRecovery=${cosRecovery}`);
});

