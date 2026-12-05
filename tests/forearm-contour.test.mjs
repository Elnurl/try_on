import test from "node:test";
import assert from "node:assert/strict";
import { measureForearm } from "../app/static/watch-vto/forearm-contour.js";

const near = (actual, expected, tolerance = 1.5) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} should be near ${expected}`);

// Rasterize test observations directly. Production code has no access to this
// shape generator, only the resulting segmentation pixels.
function makeMask({
  width = 240, height = 220, center = [120, 110], angle = Math.PI / 2,
  armWidth = 40, taper = 0, noise = false, float = false, predicate,
} = {}) {
  const mask = float ? new Float32Array(width * height) : new Uint8Array(width * height);
  const direction = [Math.cos(angle), Math.sin(angle)];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const rx = x - center[0], ry = y - center[1];
      const t = rx * direction[0] + ry * direction[1];
      const s = -rx * direction[1] + ry * direction[0];
      const jitter = noise ? 1.3 * Math.sin(t * 0.63) + 0.7 * Math.cos(t * 1.71) : 0;
      const foreground = predicate ? predicate(x, y, t, s) :
        Math.abs(t) < 0.45 * Math.max(width, height) &&
        Math.abs(s) <= (armWidth + taper * t) / 2 + jitter;
      mask[y * width + x] = foreground ? (float ? 0.9 : 255) : (float ? 0.1 : 0);
    }
  }
  return { mask, width, height, center, along: direction, expectedWidth: armWidth };
}
const measure = (a, options = {}) => measureForearm(a.mask, a.width, a.height, {
  center: a.center, along: a.along, expectedWidth: a.expectedWidth, ...options,
});
function check(a, options = {}, tolerance = 2) {
  const result = measure(a, options);
  assert.ok(result, "expected a supported cross-section");
  near(result.width, a.expectedWidth, tolerance);
  near(result.center[0], a.center[0], tolerance);
  near(result.center[1], a.center[1], tolerance);
  near(Math.hypot(...result.along), 1, 1e-10);
  assert.ok(result.along[0] * a.along[0] + result.along[1] * a.along[1] > 0.99);
  assert.ok(result.confidence > 0.5 && result.confidence <= 1);
  return result;
}

test("measures centered and translated skin in mask pixels", () => {
  check(makeMask());
  check(makeMask({ center: [74, 151], armWidth: 31 }));
});

test("measures rotated forearms without axis/aspect assumptions", () => {
  for (const angle of [0, 0.2, 0.7, 1.2, 2.4, -0.8]) {
    check(makeMask({ angle }));
  }
});

test("refines a tilted centerline and preserves the supplied sign", () => {
  for (const angle of [0.6, 0.9, 1.05]) {
    const a = makeMask({ angle });
    check(a, { along: [4, 0] });
    const reversed = measure(a, { along: [-4, 0] });
    assert.ok(reversed);
    assert.ok(reversed.along[0] * a.along[0] + reversed.along[1] * a.along[1] < -0.99);
    near(reversed.width, a.expectedWidth, 2);
  }
});

test("allows a moderately biased center and a nearby off-mask seed", () => {
  const a = makeMask();
  check(a, { center: [132, 110] });
  // Expected width can differ from actual observed width. The seed lies two
  // pixels outside the narrower observed arm, but within the local search.
  const b = makeMask({ armWidth: 24 });
  const result = measure(b, { center: [135, 110], expectedWidth: 40 });
  assert.ok(result);
  near(result.width, 24);
  near(result.center[0], 120);
});

test("allows gradual taper instead of demanding a constant cylinder width", () => {
  check(makeMask({ taper: 0.35, angle: 0.6 }));
  check(makeMask({ taper: -0.45, angle: 2 }));
});

test("works at different source resolutions and portrait/landscape aspect ratios", () => {
  for (const [width, height, armWidth] of [[96, 320, 18], [640, 128, 28], [960, 720, 120]]) {
    check(makeMask({ width, height, armWidth, center: [width / 2, height / 2], angle: 0.8 }));
  }
});

test("accepts Float32 probabilities and includes the exact foreground threshold", () => {
  check(makeMask({ float: true }));
  for (const float of [true, false]) {
    const a = makeMask({ float });
    for (let i = 0; i < a.mask.length; i++) {
      a.mask[i] = a.mask[i] > 0.5 ? (float ? 0.5 : 128) : (float ? 0.499 : 127);
    }
    check(a);
  }
});

test("rejects predicted crops outside the supplied mask", () => {
  const a = makeMask();
  for (const center of [[-1, 100], [240, 100], [100, -1], [100, 220], [-1000, -1000]]) {
    assert.equal(measure(a, { center }), null);
  }
});

test("rejects absent skin, distant blobs and oversized body regions", () => {
  assert.equal(measure(makeMask({ predicate: () => false })), null);
  assert.equal(measure(makeMask({ predicate: (x, y) => Math.hypot(x - 180, y - 110) < 19 })), null);
  assert.equal(measure(makeMask({ armWidth: 100 }), { expectedWidth: 40 }), null);
  assert.equal(measure(makeMask({ predicate: () => true })), null);
  assert.equal(measure(makeMask({ armWidth: 12 }), { expectedWidth: 40 }), null);
});

test("rejects excessive center corrections even when the seed touches skin", () => {
  const a = makeMask({ armWidth: 70 });
  assert.equal(measure(a, { expectedWidth: 40, center: [151, 110] }), null);
});

test("rejects cross-sections truncated at any image boundary", () => {
  for (const center of [[7, 110], [233, 110]]) {
    assert.equal(measure(makeMask({ center })), null);
  }
  for (const center of [[120, 7], [120, 213]]) {
    assert.equal(measure(makeMask({ center, angle: 0 })), null);
  }
  assert.equal(measure(makeMask({ center: [120, 3] })), null);
});

test("does not join adjacent unrelated foreground runs", () => {
  const ambiguous = makeMask({
    predicate: (x) => (x >= 94 && x <= 113) || (x >= 127 && x <= 146),
  });
  assert.equal(measure(ambiguous), null);
  // Distant unrelated skin does not affect a genuine local cross-section.
  const separate = makeMask({ predicate: (x) => Math.abs(x - 120) <= 20 || x > 180 });
  check(separate);
});

test("rejects disconnected slices and strongly inconsistent local widths", () => {
  const disjoint = makeMask({
    predicate: (x, y, t, s) => Math.abs(s) <= 20 &&
      [-16, -8, 0, 8, 16].some((offset) => Math.abs(t - offset) <= 1),
  });
  assert.equal(measure(disjoint), null);
  const uneven = makeMask({
    predicate: (x, y, t, s) => Math.abs(s) <= (Math.abs(t) < 4 ? 35 : 12),
  });
  assert.equal(measure(uneven), null);
});

test("tolerates moderate boundary noise without changing input", () => {
  for (const float of [false, true]) {
    const a = makeMask({ angle: 0.7, noise: true, float });
    const original = a.mask.slice();
    const center = [...a.center], along = [...a.along];
    check(a, {}, 3);
    assert.deepEqual(a.mask, original);
    assert.deepEqual(a.center, center);
    assert.deepEqual(a.along, along);
  }
});

test("isolated interior mask pinholes do not change fitted width or paint over input", () => {
  for (const float of [false, true]) {
    const a = makeMask({ float });
    const before = check(a);
    for (const y of [94, 102, 110, 118, 126]) a.mask[y * a.width + 120] = 0;
    const pixels = a.mask.slice();
    const after = check(a);
    near(after.width, before.width, .01);
    near(after.center[0], before.center[0], .01);
    assert.deepEqual(a.mask, pixels, "measurement must not invent skin in shader input");
  }
});

test("a full background split is not mistaken for an isolated missing pixel", () => {
  const a = makeMask({ predicate: (x) => Math.abs(x - 120) <= 20 && x !== 120 });
  assert.equal(measure(a), null);
});

test("returns null for malformed and degenerate inputs", () => {
  const a = makeMask();
  for (const options of [
    { along: [0, 0] }, { along: [NaN, 1] }, { along: [Infinity, 1] },
    { center: [NaN, 1] }, { expectedWidth: -1 }, { expectedWidth: Infinity },
    { expectedWidth: 0 }, { expectedWidth: 2 }, { center: [] },
  ]) assert.equal(measure(a, options), null);
  assert.equal(measureForearm(null, 10, 10, {}), null);
  assert.equal(measureForearm([], 10, 10, {}), null);
  assert.equal(measureForearm(a.mask, 1.5, 220, a), null);
  assert.equal(measureForearm(a.mask, 240, 221, a), null);
  assert.equal(measureForearm(a.mask, 240, 220), null);
});
