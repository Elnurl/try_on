import test from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { repairForearmMask } from "../app/static/watch-vto/forearm-mask.js";
import { measureForearm } from "../app/static/watch-vto/forearm-contour.js";
import { fillSkinSurface } from "../app/static/watch-vto/skin-surface.js";

// Synthetic source observations, never modified camera photographs.
function fixture({
  width = 256, height = 256, wrist = [128, 100], roll = 0, twist = 0,
  mirror = false, crop = { x: 1, y: 1 }, planeW = width, planeH = height,
  wristMm = 40, binary = 255,
} = {}) {
  const across = [Math.cos(roll), Math.sin(roll), 0];
  const basis = {
    x: [across[0] * Math.cos(twist), across[1] * Math.cos(twist), Math.sin(twist)],
    y: [-Math.sin(roll), Math.cos(roll), 0],
    z: [-across[0] * Math.sin(twist), -across[1] * Math.sin(twist), Math.cos(twist)],
  };
  const view = { crop, mirror, planeW, planeH, depthRatio: 0.65 };
  const sx = (mirror ? -1 : 1) * planeW / (crop.x * width), sy = -planeH / (crop.y * height);
  const length = Math.hypot(basis.y[0] / sx, basis.y[1] / sy);
  const axis = [basis.y[0] / sx / length, basis.y[1] / sy / length];
  const normal = [-axis[1], axis[0]];
  const pixelSize = Math.hypot(normal[0] * sx, normal[1] * sy);
  const wx = normal[0] * sx / pixelSize, wy = normal[1] * sy / pixelSize;
  const W = wristMm * Math.hypot(
    basis.x[0] * wx + basis.x[1] * wy,
    view.depthRatio * (basis.z[0] * wx + basis.z[1] * wy),
  ) / pixelSize;
  const wristPosition = [(wrist[0] - width / 2) * sx, (wrist[1] - height / 2) * sy, 0];
  const pose = {
    wristPosition, position: wristPosition.map((v, i) => v - basis.y[i] * wristMm * 0.42),
    basis, unitsPerMm: 1, wristMm,
  };
  const data = new Uint8Array(width * height);
  const f = {
    mask: { data, width, height }, pose, view, axis, normal, W, wrist,
    point: (t, s = 0) => [
      Math.round(wrist[0] - axis[0] * t + normal[0] * s),
      Math.round(wrist[1] - axis[1] * t + normal[1] * s),
    ],
  };
  f.paint = (predicate, value = 0) => {
    let count = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const dx = x - wrist[0], dy = y - wrist[1];
      if (predicate(-dx * axis[0] - dy * axis[1], dx * normal[0] + dy * normal[1], x, y)) {
        data[y * width + x] = value; count++;
      }
    }
    return count;
  };
  f.paint((_t, s) => Math.abs(s) < W / 2, binary);
  return f;
}
const run = (f) => repairForearmMask(f.mask, f.pose, f.view);
const hole = (f, t = 0.45, s = 0, radius = 0.1, value = 0) =>
  f.paint((tt, ss) => Math.abs(tt - t * f.W) < radius * f.W &&
    Math.abs(ss - s * f.W) < radius * f.W, value);
const at = (mask, point) => mask.data[point[1] * mask.width + point[0]];

function assertExteriorUnchanged(before, after) {
  const { width, height, data } = before;
  const visited = new Uint8Array(data.length), queue = [];
  const add = (x, y) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const i = y * width + x;
    if (!visited[i] && data[i] < 128) { visited[i] = 1; queue.push(i); }
  };
  for (let x = 0; x < width; x++) { add(x, 0); add(x, height - 1); }
  for (let y = 0; y < height; y++) { add(0, y); add(width - 1, y); }
  for (let q = 0; q < queue.length; q++) {
    const i = queue[q], x = i % width, y = Math.floor(i / width);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) add(x + dx, y + dy);
  }
  for (let i = 0; i < data.length; i++) {
    if (visited[i] || data[i] >= 128) assert.equal(after.data[i], data[i], `observed edge/skin pixel ${i}`);
  }
}

test("small closed forearm holes repair immutably with exact per-call metadata", () => {
  const f = fixture();
  const count = hole(f) + hole(f, 1, 0.15, 0.07);
  f.mask.frame = 73;
  const before = f.mask.data.slice(), pose = structuredClone(f.pose), view = structuredClone(f.view);
  const result = run(f);
  assert.notEqual(result, f.mask);
  assert.notEqual(result.data, f.mask.data);
  assert.equal(result.repairedPixels, count);
  assert.equal(result.frame, 73);
  assert.deepEqual(f.mask.data, before);
  assert.deepEqual(f.pose, pose);
  assert.deepEqual(f.view, view);
  assert.equal(at(result, f.point(0.45 * f.W)), 255);
  assertExteriorUnchanged(f.mask, result);
  assert.equal(repairForearmMask(result, f.pose, f.view), result, "idempotent identity");
});

test("closed-hole repair restores measurement and a usable skin front without moving exterior edges", () => {
  const f = fixture(), center = f.point(0.42 * f.W);
  hole(f, 0.42, 0, 0.12);
  const options = { center, along: f.axis, expectedWidth: f.W };
  assert.equal(measureForearm(f.mask.data, 256, 256, options), null);
  const repaired = run(f);
  const measured = measureForearm(repaired.data, 256, 256, options);
  assert.ok(measured && measured.confidence > 0.9);
  assert.ok(Math.abs(measured.width - f.W) < 2);
  const rgba = new Uint8Array(256 * 256 * 4);
  for (let i = 0; i < repaired.data.length; i++) rgba[i * 4] = repaired.data[i];
  const surface = fillSkinSurface(rgba, repaired, f.pose, f.view);
  assert.ok(surface.usable && surface.sections > 20);
  assert.ok(rgba[(center[1] * 256 + center[0]) * 4 + 1] > 128);
  assertExteriorUnchanged(f.mask, repaired);
});

test("source rotation, mirrored views, roll-dependent width and cover cropping agree", () => {
  for (const roll of [0, 0.35, 0.8, 1.57, 2.8, -1.1]) {
    for (const mirror of [false, true]) {
      for (const twist of [0, 0.8, Math.PI / 2]) {
        const f = fixture({
          roll, mirror, twist, crop: { x: 0.55, y: 0.9 }, planeW: 180, planeH: 280,
          width: 320, height: 240, wrist: [180, 110],
        });
        const count = hole(f);
        const result = run(f);
        assert.equal(result.repairedPixels, count, `roll ${roll}, mirror ${mirror}, twist ${twist}`);
        assertExteriorUnchanged(f.mask, result);
      }
    }
  }
});

test("legacy poses infer the wrist from the anatomical offset, including edge-on twist", () => {
  for (const twist of [0, Math.PI / 2]) {
    const f = fixture({ twist, roll: 0.6, mirror: true });
    const count = hole(f);
    hole(f, -0.15, 0, 0.08);
    delete f.pose.wristPosition;
    const result = run(f);
    assert.equal(result.repairedPixels, count);
    assert.equal(at(result, f.point(-0.15 * f.W)), 0, "palm hole stays background");
  }
});

test("palm, finger, joint-straddling, and out-of-ROI holes are never filled", () => {
  for (const [t, s, radius] of [
    [-0.5, 0, 0.1], [0, 0, 0.08], [0.04, 0, 0.08], [1.38, 0, 0.08], [1.65, 0, 0.1],
  ]) {
    const f = fixture();
    hole(f, t, s, radius);
    assert.equal(run(f), f.mask, `t=${t}`);
  }
  const f = fixture();
  f.paint((_t, s) => Math.abs(s) < f.W * 0.95, 255);
  hole(f, 0.5, 0.8, 0.1);
  assert.equal(run(f), f.mask, "a broad body region is not a supported forearm");
});

test("open silhouette notches, separated-arm gaps and diagonal escape channels stay open", () => {
  for (const channel of [
    (t, s, W) => Math.abs(t - 0.45 * W) < 2 && s > -2,
    (_t, s) => Math.abs(s) < 3,
    (t, s, W) => Math.abs(t - 0.45 * W - s) < 0.6 && s >= 0,
  ]) {
    const f = fixture();
    hole(f);
    f.paint((t, s) => channel(t, s, f.W));
    assert.equal(run(f), f.mask);
  }
});

test("flooding never closes a component that exits the ROI then closes elsewhere", () => {
  const f = fixture();
  hole(f, 1.25, 0, 0.08);
  f.paint((t, s) => t > 1.2 * f.W && t < 1.7 * f.W && Math.abs(s) < 1.5);
  assert.equal(run(f), f.mask);
});

test("oversized area, elongated boxes and weak skin collars are rejected", () => {
  for (const predicate of [
    (t, s, W) => Math.abs(t - 0.6 * W) < 0.19 * W && Math.abs(s) < 0.19 * W,
    (t, s, W) => Math.abs(t - 0.6 * W) < 0.29 * W && Math.abs(s) < 1,
    (t, s, W) => Math.abs(t - 0.6 * W) < 0.1 * W && Math.abs(s - 0.43 * W) < 0.04 * W,
  ]) {
    const f = fixture();
    f.paint((t, s) => predicate(t, s, f.W));
    assert.equal(run(f), f.mask);
  }
});

test("floating rings and disconnected foreground blobs are not treated as arm support", () => {
  for (const predicate of [
    (t, s, W) => Math.abs(t - 0.55 * W) < 0.2 * W && Math.abs(s) < 0.2 * W,
    (t, s, W) => t > 0.08 * W && t < 1.32 * W && Math.abs(s) < 0.5 * W,
    (t, s, W) => Math.abs(s) < 0.5 * W && (t < 0.65 * W || t > 0.8 * W),
  ]) {
    const f = fixture();
    f.mask.data.fill(0);
    f.paint((t, s) => predicate(t, s, f.W), 255);
    hole(f, 0.4, 0, 0.08);
    assert.equal(run(f), f.mask);
  }
});

test("clipped image contours cannot authorize repairs", () => {
  for (const [wrist, roll] of [[[7, 100], 0], [[249, 100], 0], [[100, 7], Math.PI / 2]]) {
    const f = fixture({ wrist, roll });
    hole(f);
    assert.equal(run(f), f.mask);
  }
});

test("Uint8 foreground threshold is 128 and untouched input bytes remain exact", () => {
  const f = fixture({ binary: 128 });
  const count = hole(f, 0.45, 0, 0.1, 127);
  const result = run(f);
  assert.equal(result.repairedPixels, count);
  assert.equal(at(result, f.point(0.45 * f.W)), 255);
  assertExteriorUnchanged(f.mask, result);
  const weak = fixture({ binary: 127 });
  hole(weak);
  assert.equal(run(weak), weak.mask);
});

test("unchanged identity, no stale-frame state, and independent output storage", () => {
  const f = fixture();
  assert.equal(run(f), f.mask);
  hole(f);
  const repaired = run(f), before = repaired.data.slice();
  f.paint((t, s) => t > 0.4 * f.W && t < 0.5 * f.W && s > 0);
  assert.equal(run(f), f.mask, "a later open frame must not inherit a closed repair");
  assert.deepEqual(repaired.data, before);
  const absent = fixture(); absent.mask.data.fill(0);
  assert.equal(run(absent), absent.mask);
});

test("malformed masks, poses and projections fail closed without throwing", () => {
  for (const mutate of [
    (f) => { f.mask = null; }, (f) => { f.mask = undefined; },
    (f) => { f.pose = null; }, (f) => { f.view = null; },
    (f) => { f.mask.width = 3.2; }, (f) => { f.mask.height = -1; },
    (f) => { f.mask.data = new Uint8Array(4); },
    (f) => { f.mask.data = new Float32Array(256 * 256); },
    (f) => { f.pose.position = [NaN, 0, 0]; },
    (f) => { f.pose.position = [1e9, 0, 0]; },
    (f) => { f.pose.wristPosition = [0, Infinity, 0]; },
    (f) => { f.pose.wristPosition = null; },
    (f) => { f.pose.wristPosition = [0, 0]; },
    (f) => { f.pose.unitsPerMm = Infinity; }, (f) => { f.pose.wristMm = 0; },
    (f) => { f.pose.basis = null; },
    (f) => { f.pose.basis.x = [0, 0, 0]; },
    (f) => { f.pose.basis.z = f.pose.basis.x; },
    (f) => { f.pose.basis.y = [0, 0, 1]; },
    (f) => { f.view.crop.x = 0; }, (f) => { f.view.crop.y = NaN; },
    (f) => { f.view.planeH = -1; }, (f) => { f.view.planeW = Infinity; },
    (f) => { f.view.depthRatio = NaN; }, (f) => { f.view.depthRatio = 0; },
    (f) => { f.view.mirror = "false"; },
  ]) {
    const f = fixture(); hole(f);
    mutate(f);
    assert.equal(run(f), f.mask);
  }
  assert.equal(repairForearmMask(null, null, null), null);
});

test("256-square masks repair in less than a few milliseconds per frame", () => {
  const f = fixture({ wristMm: 64, roll: 0.6 });
  hole(f);
  for (let i = 0; i < 80; i++) assert.ok(run(f).repairedPixels > 0);
  const iterations = 300, start = performance.now();
  for (let i = 0; i < iterations; i++) run(f);
  const ms = (performance.now() - start) / iterations;
  console.log(`repairForearmMask 256x256, W=64: ${ms.toFixed(3)} ms/frame`);
  assert.ok(ms < 4, `${ms.toFixed(3)} ms/frame exceeds 4 ms budget`);
});
