import test from "node:test";
import assert from "node:assert/strict";
import { fillSkinSurface } from "../app/static/watch-vto/skin-surface.js";

const near = (actual, expected, tolerance = 2) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} should be near ${expected}`);
const encode = (offset, scale = 40) =>
  Math.round(128 + Math.max(-1, Math.min(1, offset / scale)) * 127);

// These masks are synthetic test observations, not altered user photographs.
// The helper only sees the rasterized binary silhouette and the tracked pose.
function fixture({
  width = 240, height = 220, center = [120, 110], roll = 0, twist = 0, tilt = 0,
  wrist = 40, ratio = 0.65, observedScale = 1, observedShift = 0,
  mirror = false, crop = { x: 1, y: 1 }, planeW = width, planeH = height,
  predicate, binary = 255,
} = {}) {
  const across = [Math.cos(roll), Math.sin(roll), 0];
  const along = [-Math.sin(roll) * Math.cos(tilt), Math.cos(roll) * Math.cos(tilt), Math.sin(tilt)];
  const dorsal = [Math.sin(roll) * Math.sin(tilt), -Math.cos(roll) * Math.sin(tilt), Math.cos(tilt)];
  const basis = {
    x: across.map((v, i) => v * Math.cos(twist) + dorsal[i] * Math.sin(twist)),
    y: along,
    z: dorsal.map((v, i) => v * Math.cos(twist) - across[i] * Math.sin(twist)),
  };
  const sign = mirror ? -1 : 1;
  const sx = sign * planeW / (crop.x * width), sy = -planeH / (crop.y * height);
  const length = Math.hypot(along[0] / sx, along[1] / sy);
  const axis = [along[0] / sx / length, along[1] / sy / length];
  const normal = [-axis[1], axis[0]];
  const pixelSize = Math.hypot(normal[0] * sx, normal[1] * sy);
  const n = [normal[0] * sx / pixelSize, normal[1] * sy / pixelSize];
  const a = basis.x[0] * n[0] + basis.x[1] * n[1];
  const b = basis.z[0] * n[0] + basis.z[1] * n[1];
  const expectedWidth = wrist * Math.hypot(a, ratio * b) / pixelSize;
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const dx = x - center[0], dy = y - center[1];
    const t = dx * axis[0] + dy * axis[1], s = dx * normal[0] + dy * normal[1];
    const skin = predicate ? predicate(t, s, x, y)
      : Math.abs(s - observedShift) < expectedWidth * observedScale / 2;
    data[y * width + x] = skin ? binary : 0;
  }
  const pixels = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i++) {
    pixels[i * 4] = data[i]; pixels[i * 4 + 1] = 17;
    pixels[i * 4 + 2] = i % 251; pixels[i * 4 + 3] = 211;
  }
  return {
    mask: { data, width, height }, pixels, center, axis, normal, expectedWidth,
    pose: {
      position: [(center[0] / width - 0.5) * planeW / crop.x * sign,
        (0.5 - center[1] / height) * planeH / crop.y, 37],
      basis, unitsPerMm: 1, wristMm: wrist, measuredForearm: true,
    },
    view: { crop, mirror, planeW, planeH, depthRatio: ratio },
  };
}
const run = (f) => fillSkinSurface(f.pixels, f.mask, f.pose, f.view);
function green(f, t = 0, s = 0) {
  const x = Math.round(f.center[0] + f.axis[0] * t + f.normal[0] * s);
  const y = Math.round(f.center[1] + f.axis[1] * t + f.normal[1] * s);
  return f.pixels[(y * f.mask.width + x) * 4 + 1];
}
function unchangedChannels(f, before) {
  for (let i = 0; i < f.mask.data.length; i++) {
    for (const channel of [0, 2, 3]) assert.equal(f.pixels[4 * i + channel], before[4 * i + channel]);
    if (!f.mask.data[i]) assert.equal(f.pixels[4 * i + 1], 128, "background must stay neutral");
  }
}
function unavailable(f) {
  const before = f.pixels.slice();
  const result = run(f);
  assert.equal(result.usable, false);
  assert.equal(result.sections, 0);
  for (let i = 1; i < f.pixels.length; i += 4) assert.equal(f.pixels[i], 128);
  unchangedChannels(f, before);
}

test("vertical and horizontal forearms have a front surface above their center plane", () => {
  for (const roll of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
    const f = fixture({ roll });
    const before = f.pixels.slice(), maskBefore = f.mask.data.slice();
    const poseBefore = structuredClone(f.pose), viewBefore = structuredClone(f.view);
    const result = run(f);
    assert.ok(result.usable && result.sections > 30 && result.filled > 0);
    near(green(f), encode(40 / 2 * 0.65));
    assert.ok(green(f) > 128);
    assert.ok(green(f, 0, 15) < green(f), "front ellipse falls away toward its observed edge");
    unchangedChannels(f, before);
    assert.deepEqual(f.mask.data, maskBefore);
    assert.deepEqual(f.pose, poseBefore);
    assert.deepEqual(f.view, viewBefore);
  }
});

test("rotated forearms use transverse edges instead of an axis-aligned bounding box", () => {
  for (const roll of [0.2, 0.7, 1.15, 2.4, -0.8]) {
    const f = fixture({ roll });
    assert.ok(run(f).usable);
    near(green(f), encode(13), 3);
    near(green(f, 10), green(f, -10), 3);
    assert.ok(green(f, 0, 15) < green(f));
  }
});

test("mirror and portrait cover crop map back to the original source mask", () => {
  for (const mirror of [false, true]) {
    const f = fixture({
      width: 320, height: 240, center: [207, 97], roll: 0.6,
      crop: { x: 0.5, y: 1 }, planeW: 160, planeH: 240, mirror,
    });
    assert.ok(run(f).usable);
    near(green(f), encode(13), 3);
    const wrongX = 320 - f.center[0];
    assert.equal(f.pixels[(97 * 320 + wrongX) * 4 + 1], 128);
  }
});

test("non-square source pixels and crop scales preserve the world-space width", () => {
  const f = fixture({
    width: 320, height: 180, roll: 0.5, center: [150, 90],
    crop: { x: 0.6, y: 0.9 }, planeW: 250, planeH: 280,
  });
  assert.ok(run(f).usable);
  near(green(f), encode(13), 3);
});

test("90-degree wrist twist preserves real twist: front depth becomes rx, not rz", () => {
  const flat = fixture(), twisted = fixture({ twist: Math.PI / 2 });
  assert.ok(run(flat).usable);
  assert.ok(run(twisted).usable);
  near(green(flat), encode(13));
  // The 26px projected silhouette rasterizes to 25 observed pixel centers.
  near(green(twisted), encode(20), 3);
  assert.ok(green(twisted) > green(flat) + 15);
});

test("intermediate twist includes the signed covariance term across the wrist", () => {
  const f = fixture({ twist: Math.PI / 4 });
  assert.ok(run(f).usable);
  const a = Math.SQRT1_2, b = -Math.SQRT1_2;
  const rx = 20, rz = 13;
  const A = rx * rx * a * a + rz * rz * b * b;
  const B = rx * rx * a * a + rz * rz * b * a;
  const C = rx * rx * a * a + rz * rz * a * a;
  for (const u of [-10, 0, 10]) {
    const surface = B / A * u + Math.sqrt((C - B * B / A) * (1 - u * u / A));
    near(green(f, 0, u), encode(surface), 3);
  }
  assert.ok(green(f, 0, 10) > green(f, 0, -10) + 10);
});

test("real observed widths and run midpoints determine the approximate profile", () => {
  const narrow = fixture({ observedScale: 0.65 });
  const wide = fixture({ observedScale: 1.4, observedShift: 7 });
  assert.ok(run(narrow).usable && run(wide).usable);
  near(green(narrow), encode(13 * 0.65));
  near(green(wide, 0, 7), encode(13 * 1.4));
  assert.ok(green(wide, 0, 7) > green(wide, 0, -7));
});

test("a one-pixel segmentation hole may support edges but is never painted", () => {
  const f = fixture({ predicate: (t, s) => Math.abs(s) < 20 && Math.round(s) !== 0, binary: 1 });
  const before = f.pixels.slice();
  assert.ok(run(f).usable);
  assert.equal(green(f), 128);
  assert.ok(green(f, 0, 1) > 128);
  unchangedChannels(f, before);
});

test("background gaps larger than one pixel cannot join separate skin runs", () => {
  unavailable(fixture({ predicate: (t, s) => Math.abs(s) < 20 && Math.abs(s) > 1 }));
});

test("nearby competing skin runs are rejected, but distant unrelated skin is ignored", () => {
  unavailable(fixture({ predicate: (t, s) => (s >= -8 && s <= 7) || (s >= 11 && s <= 29) }));
  const f = fixture({ predicate: (t, s) => Math.abs(s) < 20 || s > 50 });
  assert.ok(run(f).usable);
  near(green(f), encode(13));
  assert.equal(green(f, 0, 55), 128);
});

test("absent, all-foreground, implausible and off-center evidence stays neutral", () => {
  for (const options of [
    { predicate: () => false }, { predicate: () => true },
    { observedScale: 0.3 }, { observedScale: 2.1 },
    { observedShift: 18 }, { predicate: (t, s) => Math.abs(s - 55) < 15 },
    { predicate: (t, s) => Math.abs(s) < 20 && Math.abs(t % 10) < 1 },
  ]) unavailable(fixture(options));
});

test("image-truncated transverse runs never become invented skin surfaces", () => {
  for (const center of [[4, 110], [235, 110]]) unavailable(fixture({ center }));
  for (const center of [[120, 4], [120, 215]]) unavailable(fixture({ center, roll: Math.PI / 2 }));
});

test("pixels outside the local wrist ROI stay neutral even on the same skin run", () => {
  const f = fixture();
  assert.ok(run(f).usable);
  assert.ok(green(f, 15) > 128);
  assert.equal(green(f, 60), 128);
  assert.equal(green(f, -60), 128);
});

test("forearm tilt contributes signed longitudinal center-depth change", () => {
  const f = fixture({ tilt: Math.PI / 6 });
  assert.ok(run(f).usable);
  near(green(f, 10) - green(f, -10), 127 * 20 * Math.tan(Math.PI / 6) / 40, 2);
  assert.ok(green(f, 10) > green(f, -10));
  const unmeasured = fixture({ tilt: Math.PI / 6 });
  unmeasured.pose.measuredForearm = false;
  assert.ok(run(unmeasured).usable);
  near(green(unmeasured, 10), green(unmeasured, -10), 1);
});

test("offset encoding is signed, saturated, and independent of absolute wrist z", () => {
  const f = fixture({ tilt: Math.PI / 3 });
  assert.ok(run(f).usable);
  assert.equal(green(f, -30), 1);
  assert.equal(green(f, 30), 255);
  const first = f.pixels.slice();
  f.pose.position[2] = 600;
  assert.ok(run(f).usable);
  assert.deepEqual(f.pixels, first);
});

test("world scaling changes neither normalized encoding nor source-space support", () => {
  const f = fixture({ roll: 0.4, twist: 0.3, tilt: 0.2 });
  assert.ok(run(f).usable);
  const first = f.pixels.slice();
  f.pose.unitsPerMm *= 2.5;
  f.pose.position = f.pose.position.map((v) => v * 2.5);
  f.view.planeW *= 2.5;
  f.view.planeH *= 2.5;
  assert.ok(run(f).usable);
  assert.deepEqual(f.pixels, first);
});

test("each longitudinal section uses its own observed width rather than a global average", () => {
  const f = fixture({ predicate: (t, s) => Math.abs(s) < (40 + 0.4 * t) / 2 });
  assert.ok(run(f).usable);
  near(green(f, 20), encode(48 / 2 * 0.65));
  near(green(f, -20), encode(32 / 2 * 0.65));
  assert.ok(green(f, 20) > green(f, -20) + 10);
});

test("a failed retry clears stale green without changing mask or other channels", () => {
  const f = fixture();
  assert.ok(run(f).usable);
  f.pose.basis.y = [0, 0, 1];
  unavailable(f);
});

test("malformed and degenerate inputs fail closed and neutralize green", () => {
  for (const mutate of [
    (f) => { f.pose = null; },
    (f) => { f.view = null; },
    (f) => { f.mask = null; },
    (f) => { f.mask.data = new Float32Array(f.mask.data.length); },
    (f) => { f.mask.width = 3.5; },
    (f) => { f.mask.data = new Uint8Array(4); },
    (f) => { f.pose.position = [NaN, 0, 0]; },
    (f) => { f.pose.position[0] = 10000; },
    (f) => { f.pose.unitsPerMm = Infinity; },
    (f) => { f.pose.wristMm = 0; },
    (f) => { f.pose.basis.x = [0, 0, 0]; },
    (f) => { f.pose.basis.z = [1, 0, 0]; },
    (f) => { f.pose.basis.y = [0, 0, 0]; },
    (f) => { f.view.crop.x = 0; },
    (f) => { f.view.planeH = -1; },
    (f) => { f.view.depthRatio = NaN; },
    (f) => { f.view.depthRatio = 0; },
  ]) {
    const f = fixture(), before = f.pixels.slice();
    mutate(f);
    assert.equal(run(f).usable, false);
    for (let i = 0; i < f.pixels.length; i++) {
      assert.equal(f.pixels[i], i % 4 === 1 ? 128 : before[i]);
    }
  }
  assert.equal(fillSkinSurface(null, null, null, null).usable, false);
  const f = fixture();
  assert.equal(fillSkinSurface(new Uint8Array(3), f.mask, f.pose, f.view).usable, false);
});

test("clamped RGBA storage is supported and successive calls are deterministic", () => {
  const f = fixture({ roll: 0.6, twist: 0.4 });
  f.pixels = new Uint8ClampedArray(f.pixels);
  const first = run(f), pixels = f.pixels.slice();
  assert.ok(first.usable);
  assert.deepEqual(run(f), first);
  assert.deepEqual(f.pixels, pixels);
});
