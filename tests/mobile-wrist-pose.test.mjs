import test from "node:test";
import assert from "node:assert/strict";
import { makeHand } from "./fixtures/watch-glb.mjs";
import {
  estimateMobileWrist,
  createMobileAnatomy,
  createForearmState,
} from "../app/static/watch-vto/mobile-v32/wrist-pose.js";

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
  assert.ok(axisDot > 0.94, `forearm axis dot=${axisDot}`);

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
  // Simulate worldLandmarks under-reporting palm breadth in side view (45mm vs 90mm ray).
  coldSide.worldLandmarks[5].x *= 0.68;
  coldSide.worldLandmarks[17].x *= 0.68;
  const pose = estimateMobileWrist(coldSide, null, {
    ...view, anatomy: null, continuity: {}, forearmState: null, now: 1000,
  });
  assert.ok(pose);
  assert.ok(pose.wristMm >= 48, `wristMm=${pose.wristMm}`);
});
