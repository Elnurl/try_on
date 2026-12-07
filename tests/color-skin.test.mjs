import test from "node:test";
import assert from "node:assert/strict";
import { classifySkin } from "../app/static/watch-vto/mobile-v31/color-skin.js";
import { measureForearm } from "../app/static/watch-vto/forearm-contour.js";

const SKIN = [214, 160, 130], DESK = [235, 235, 232], KEYS = [30, 30, 34];

// Horizontal forearm (rows 40..69) entering a hand on the right; desk above,
// dark keyboard below, like the reported phone screenshots.
function scene(width = 200, height = 120) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const arm = y >= 40 && y < 70 && x < 150;
      const hand = x >= 120 && y >= 30 && y < 85;
      const colour = arm || hand ? SKIN : y < 40 ? DESK : KEYS;
      pixels.set([...colour, 255], (y * width + x) * 4);
    }
  }
  const at = (x, y) => ({ x: x / width, y: y / height });
  const landmarks = [];
  landmarks[0] = at(122, 55);
  landmarks[5] = at(160, 36);
  landmarks[9] = at(165, 48);
  landmarks[13] = at(165, 62);
  landmarks[17] = at(160, 78);
  return { pixels, width, height, landmarks };
}

test("palm-sampled colour separates the forearm from desk and keyboard", () => {
  const s = scene();
  const mask = classifySkin(s.pixels, s.width, s.height, s.landmarks);
  assert.ok(mask);
  assert.equal(mask.data[55 * s.width + 100], 255);
  assert.equal(mask.data[20 * s.width + 100], 0);
  assert.equal(mask.data[100 * s.width + 100], 0);
  const measured = measureForearm(mask.data, s.width, s.height, {
    center: [100, 55], along: [1, 0], expectedWidth: 38,
  });
  assert.ok(measured);
  assert.ok(Math.abs(measured.width - 30) <= 2);
  assert.ok(Math.abs(measured.center[1] - 54.5) <= 1.5);
});

test("a grey sample or missing landmarks never produce a mask", () => {
  const s = scene();
  for (let i = 0; i < s.pixels.length; i += 4) s.pixels.set([128, 128, 128], i);
  assert.equal(classifySkin(s.pixels, s.width, s.height, s.landmarks), null);
  assert.equal(classifySkin(s.pixels, s.width, s.height, []), null);
});
