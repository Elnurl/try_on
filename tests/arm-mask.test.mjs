import test from "node:test";
import assert from "node:assert/strict";
import { armPrompt, followPrompt, promptedComponent, segmentArm } from "../app/static/watch-vto/mobile-v31/arm-mask.js";

const hand = (wrist, middle) => {
  const lm = [];
  lm[0] = { x: wrist[0], y: wrist[1] };
  lm[9] = { x: middle[0], y: middle[1] };
  return lm;
};

test("prompt sits on the forearm just past the wrist, away from the fingers", () => {
  const p = armPrompt(hand([0.5, 0.5], [0.7, 0.5]));
  assert.ok(Math.abs(p.x - 0.46) < 1e-12);
  assert.equal(p.y, 0.5);
  assert.deepEqual(armPrompt(hand([0.02, 0.5], [0.3, 0.5])), { x: 0.02, y: 0.5 });
  assert.equal(armPrompt([]), null);
});

test("only the segment under the prompt is kept", () => {
  const categories = Uint8Array.of(
    1, 1, 0, 1,
    0, 1, 0, 1,
    0, 1, 1, 0,
  );
  const mask = promptedComponent(categories, 4, 3, { x: 0.3, y: 0.4 });
  assert.deepEqual([...mask.data], [255, 255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 0]);
  // MediaPipe 0.10.21 labels the prompted object 0 against a 255 background.
  const zeroLabel = promptedComponent(categories, 4, 3, { x: 0.6, y: 0.4 });
  assert.deepEqual([...zeroLabel.data], [0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 0]);
  assert.equal(promptedComponent(new Uint8Array(12), 4, 3, { x: 0.5, y: 0.5 }), null);
  assert.equal(promptedComponent(categories, 4, 3, null), null);
});

test("holes enclosed by the arm are filled, open notches are not", () => {
  const categories = Uint8Array.of(
    0, 0, 0, 0, 0,
    0, 1, 1, 1, 0,
    0, 1, 0, 1, 0,
    0, 1, 1, 1, 0,
    0, 1, 0, 1, 0,
  );
  const mask = promptedComponent(categories, 5, 5, { x: 0.3, y: 0.3 });
  assert.equal(mask.data[2 * 5 + 2], 255);
  assert.equal(mask.data[4 * 5 + 2], 0);
  assert.equal(mask.area, 11);
});

test("the mask is copied inside the segmenter callback", () => {
  const raw = Uint8Array.of(0, 1, 1, 0, 1, 1, 0, 0, 0);
  const segmenter = {
    segment(frame, roi, callback) {
      assert.ok(roi.keypoint);
      callback({ categoryMask: { width: 3, height: 3, getAsUint8Array: () => raw } });
      raw.fill(0);
    },
  };
  const mask = segmentArm(segmenter, {}, hand([0.6, 0.3], [0.9, 0.3]));
  assert.deepEqual([...mask.data], [0, 255, 255, 0, 255, 255, 0, 0, 0]);
  assert.equal(mask.area, 4);
});

test("a hand-less prompt re-centres on the arm band it segmented", () => {
  const data = new Uint8Array(100 * 100);
  for (let y = 40; y < 60; y++) data.fill(255, y * 100, y * 100 + 100);
  let p = { x: 0.5, y: 0.41 };
  for (let i = 0; i < 6; i++) p = followPrompt({ data, width: 100, height: 100 }, p);
  assert.ok(Math.abs(p.x - 0.5) < 0.002);
  assert.ok(p.y > 0.46 && p.y < 0.54);
  assert.equal(followPrompt({ data, width: 100, height: 100 }, { x: 0.5, y: 0.05 }), null);
});
