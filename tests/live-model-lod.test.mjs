// Real pinned Three and Meshopt WASM; no GPU/DOM or npm project required.
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const threeUrl = new URL("../app/static/vendor/three/build/three.module.js", import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "three") return { url: threeUrl, shortCircuit: true };
    return next(specifier, context);
  },
});
const THREE = await import(threeUrl);
const realModule = await import("../app/static/vendor/meshoptimizer/meshopt_simplifier.module.js");
await realModule.MeshoptSimplifier.ready;
const { createLiveModelLod, prepareLiveModelLod } = await import("../app/static/watch-vto/live-model-lod.js");
const material = new THREE.MeshStandardMaterial();
const plane = (n = 64) => new THREE.PlaneGeometry(10, 10, n, n);
const model = (geometry = plane()) => {
  const root = new THREE.Group();
  const mesh = new THREE.Mesh(geometry, material);
  root.add(mesh);
  return { root, mesh, geometry };
};
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
};
const nextTurn = () => new Promise((resolve) => setTimeout(resolve, 5));

function assertAttributesFromOriginal(original, generated) {
  const lookup = new Map();
  const p = original.attributes.position;
  for (let i = 0; i < p.count; i++) lookup.set(`${p.getX(i)},${p.getY(i)},${p.getZ(i)}`, i);
  const q = generated.attributes.position;
  for (let i = 0; i < q.count; i++) {
    const source = lookup.get(`${q.getX(i)},${q.getY(i)},${q.getZ(i)}`);
    assert.notEqual(source, undefined);
    for (const [name, attribute] of Object.entries(generated.attributes)) {
      const before = original.attributes[name];
      assert.equal(attribute.itemSize, before.itemSize);
      assert.equal(attribute.normalized, before.normalized);
      assert.equal(attribute.array.constructor,
        (before.isInterleavedBufferAttribute ? before.data.array : before.array).constructor);
      for (let k = 0; k < attribute.itemSize; k++) {
        const array = before.isInterleavedBufferAttribute ? before.data.array : before.array;
        const stride = before.isInterleavedBufferAttribute ? before.data.stride : before.itemSize;
        const offset = before.isInterleavedBufferAttribute ? before.offset : 0;
        assert.equal(attribute.array[i * attribute.itemSize + k],
          array[source * stride + offset + k], `${name}[${i},${k}]`);
      }
    }
  }
}

function assertPlaneHasNoHoles(geometry) {
  const edges = new Map();
  const index = geometry.index.array;
  const p = geometry.attributes.position;
  let area = 0;
  for (let i = 0; i < index.length; i += 3) {
    const [a, b, c] = index.subarray(i, i + 3);
    const cross = (p.getX(b) - p.getX(a)) * (p.getY(c) - p.getY(a)) -
      (p.getY(b) - p.getY(a)) * (p.getX(c) - p.getX(a));
    assert.ok(cross > 0, "winding and nondegenerate faces retained");
    area += cross / 2;
    for (const [x, y] of [[a, b], [b, c], [c, a]]) {
      const key = x < y ? `${x},${y}` : `${y},${x}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  assert.ok(Math.abs(area - 100) < 1e-4, `surface area retained: ${area}`);
  for (const [key, count] of edges) {
    assert.ok(count === 1 || count === 2, "manifold edge");
    if (count === 2) continue;
    const [a, b] = key.split(",").map(Number);
    assert.ok(
      p.getX(a) === p.getX(b) && Math.abs(p.getX(a)) === 5 ||
      p.getY(a) === p.getY(b) && Math.abs(p.getY(a)) === 5,
      "no new interior boundary/hole",
    );
  }
}

test("real indexed simplification preserves full originals, UVs/normals, bounds and surface topology", async () => {
  const { root, mesh, geometry } = model();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  const attributes = Object.fromEntries(Object.entries(geometry.attributes).map(([name, a]) => [name, a.array.slice()]));
  const index = geometry.index.array.slice();
  const originalBox = geometry.boundingBox.clone();
  let originalDisposed = 0;
  geometry.addEventListener("dispose", () => originalDisposed++);
  const controller = await prepareLiveModelLod(root, { targetTriangles: 1000 });
  assert.equal(mesh.geometry, geometry, "prepare never changes fitting input");
  assert.equal(controller.stats.status, "ready");
  assert.ok(controller.stats.liveTriangles <= 1100);
  assert.ok(controller.stats.achievedError <= 0.002);
  assert.equal(controller.activate(), true);
  const generated = mesh.geometry;
  assert.notEqual(generated, geometry);
  assert.equal(mesh.material, material);
  assert.ok(generated.boundingBox.equals(originalBox));
  assertAttributesFromOriginal(geometry, generated);
  assertPlaneHasNoHoles(generated);
  assert.deepEqual(geometry.index.array, index);
  for (const [name, data] of Object.entries(attributes)) assert.deepEqual(geometry.attributes[name].array, data);
  let generatedDisposed = 0;
  generated.addEventListener("dispose", () => generatedDisposed++);
  controller.restore();
  assert.equal(mesh.geometry, geometry);
  controller.activate();
  assert.equal(mesh.geometry, generated, "reuse the cached LOD");
  controller.dispose();
  controller.dispose();
  assert.equal(mesh.geometry, geometry);
  assert.equal(originalDisposed, 0);
  assert.equal(generatedDisposed, 1);
  assert.equal(controller.activate(), false);
});

test("nonindexed triangle soup is welded only across identical attributes", async () => {
  const { root, mesh, geometry } = model(plane().toNonIndexed());
  const originalVertices = geometry.attributes.position.count;
  const controller = await prepareLiveModelLod(root, { targetTriangles: 900 });
  controller.activate();
  assert.ok(mesh.geometry.index);
  assert.ok(mesh.geometry.attributes.position.count < originalVertices / 3);
  assertAttributesFromOriginal(geometry, mesh.geometry);
  assertPlaneHasNoHoles(mesh.geometry);
  assert.equal(geometry.index, null);
  controller.dispose();
});

test("normalized integer colors and interleaved streams are copied losslessly", async () => {
  const geometry = plane();
  const count = geometry.attributes.position.count;
  const interleaved = new Float32Array(count * 8);
  for (let i = 0; i < count; i++) {
    interleaved.set([
      geometry.attributes.position.getX(i), geometry.attributes.position.getY(i), 0,
      0, 0, 1, geometry.attributes.uv.getX(i), geometry.attributes.uv.getY(i),
    ], i * 8);
  }
  const buffer = new THREE.InterleavedBuffer(interleaved, 8);
  geometry.setAttribute("position", new THREE.InterleavedBufferAttribute(buffer, 3, 0));
  geometry.setAttribute("normal", new THREE.InterleavedBufferAttribute(buffer, 3, 3));
  geometry.setAttribute("uv", new THREE.InterleavedBufferAttribute(buffer, 2, 6));
  geometry.setAttribute("color", new THREE.BufferAttribute(new Uint8Array(count * 3).fill(191), 3, true));
  const { root, mesh } = model(geometry);
  const controller = await prepareLiveModelLod(root, { targetTriangles: 1000 });
  controller.activate();
  assertAttributesFromOriginal(geometry, mesh.geometry);
  assert.equal(geometry.attributes.position.data.array, interleaved);
  controller.dispose();
});

test("groups are simplified independently without changing materials or opening their shared boundary", async () => {
  const geometry = plane();
  const half = geometry.index.count / 2;
  geometry.addGroup(0, half, 1);
  geometry.addGroup(half, half, 0);
  const before = structuredClone(geometry.groups);
  const { root, mesh } = model(geometry);
  mesh.material = [material, new THREE.MeshBasicMaterial()];
  const materials = mesh.material;
  const controller = await prepareLiveModelLod(root, { targetTriangles: 1200 });
  controller.activate();
  assert.equal(mesh.material, materials);
  assert.deepEqual(mesh.geometry.groups.map((g) => g.materialIndex), [1, 0]);
  assert.equal(mesh.geometry.groups[1].start, mesh.geometry.groups[0].count);
  assert.deepEqual(geometry.groups, before);
  assertPlaneHasNoHoles(mesh.geometry);
  controller.dispose();
});

test("discontinuous UV and normal seams remain split", async () => {
  const geometry = plane(48).toNonIndexed();
  const positions = geometry.attributes.position;
  // A UV/normal seam across y=0, splitting the two contiguous triangle halves.
  const half = positions.count / 2;
  for (let i = half; i < positions.count; i++) {
    geometry.attributes.uv.setX(i, geometry.attributes.uv.getX(i) + 2);
    geometry.attributes.normal.setXYZ(i, 0, 0.6, 0.8);
  }
  const { root, mesh } = model(geometry);
  const controller = await prepareLiveModelLod(root, { targetTriangles: 800 });
  controller.activate();
  assert.notEqual(mesh.geometry, geometry);
  const g = mesh.geometry;
  const seam = new Map();
  for (let i = 0; i < g.attributes.position.count; i++) {
    const p = g.attributes.position;
    if (p.getY(i) !== 0) continue;
    const key = p.getX(i);
    const sides = seam.get(key) ?? new Set();
    sides.add(g.attributes.uv.getX(i) > 1 ? "lower" : "upper");
    seam.set(key, sides);
  }
  assert.ok([...seam.values()].filter((sides) => sides.size === 2).length > 2);
  for (let i = 0; i < g.index.count; i += 3) {
    const sides = [0, 1, 2].map((k) => g.attributes.uv.getX(g.index.getX(i + k)) > 1);
    assert.equal(new Set(sides).size, 1, "no triangle crosses a material-attribute seam");
  }
  controller.dispose();
});

test("shared geometry is built once, triangle budget counts both rendered instances", async () => {
  const { root, mesh, geometry } = model();
  const second = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  root.add(second);
  let loads = 0, calls = 0;
  const controller = createLiveModelLod(root, {
    targetTriangles: 1600,
    loadSimplifier: async () => {
      loads++;
      return { MeshoptSimplifier: {
        ...realModule.MeshoptSimplifier,
        simplify(...args) { calls++; return realModule.MeshoptSimplifier.simplify(...args); },
      } };
    },
  });
  assert.equal(createLiveModelLod(root), controller);
  assert.equal(await prepareLiveModelLod(root), controller);
  assert.equal(await controller.ready, controller);
  assert.equal(loads, 1);
  assert.equal(calls, 1);
  assert.equal(controller.stats.uniqueGeometries, 1);
  assert.equal(controller.stats.simplifiedGeometries, 1);
  controller.activate();
  assert.equal(mesh.geometry, second.geometry);
  assert.ok(controller.stats.liveTriangles <= 1700);
  controller.restore();
  assert.equal(mesh.geometry, geometry);
  assert.equal(second.geometry, geometry);
  controller.dispose();
});

test("skinning, morphs, instancing, partial draw ranges and unsafe groups stay untouched", async () => {
  const root = new THREE.Group();
  const sharedSkin = plane(16);
  const skin = new THREE.SkinnedMesh(sharedSkin, material);
  const ordinaryShared = new THREE.Mesh(sharedSkin, material);
  const morphGeometry = plane(16);
  morphGeometry.morphAttributes.position = [morphGeometry.attributes.position.clone()];
  const morph = new THREE.Mesh(morphGeometry, material);
  const instanced = new THREE.InstancedMesh(plane(16), material, 3);
  const partialGeometry = plane(16);
  partialGeometry.setDrawRange(3, 12);
  const partial = new THREE.Mesh(partialGeometry, material);
  const groupsGeometry = plane(16);
  groupsGeometry.addGroup(3, groupsGeometry.index.count - 3, 0);
  const groups = new THREE.Mesh(groupsGeometry, material);
  root.add(skin, ordinaryShared, morph, instanced, partial, groups);
  const originals = root.children.map((mesh) => mesh.geometry);
  let loads = 0;
  const controller = await prepareLiveModelLod(root, {
    targetTriangles: 10, loadSimplifier: async () => { loads++; throw new Error("should not load"); },
  });
  controller.activate();
  assert.deepEqual(root.children.map((mesh) => mesh.geometry), originals);
  assert.equal(loads, 0);
  assert.deepEqual(controller.stats.skipped, { skinned: 1, morph: 1, instanced: 1, "draw-range": 1, groups: 1 });
  assert.equal(controller.stats.status, "unchanged");
  controller.dispose();
});

test("small models avoid loading the dependency", async () => {
  const { root, mesh, geometry } = model(new THREE.BoxGeometry());
  const controller = await prepareLiveModelLod(root, {
    loadSimplifier: () => { throw new Error("not needed"); },
  });
  assert.equal(controller.stats.status, "unchanged");
  assert.equal(controller.activate(), false);
  assert.equal(mesh.geometry, geometry);
  controller.dispose();
});

test("network, WASM and unsupported dependency failures preserve the original", async () => {
  for (const loadSimplifier of [
    async () => { throw new Error("network offline"); },
    async () => ({ MeshoptSimplifier: { supported: false } }),
    async () => ({ MeshoptSimplifier: { supported: true, get ready() { return Promise.reject(new Error("WASM blocked")); } } }),
  ]) {
    const { root, mesh, geometry } = model();
    const controller = createLiveModelLod(root, { targetTriangles: 100, loadSimplifier });
    controller.activate();
    await controller.ready;
    assert.equal(controller.stats.status, "unavailable");
    assert.equal(controller.stats.errors.length, 1);
    assert.equal(mesh.geometry, geometry);
    controller.dispose();
  }
});

test("restore during preparation cancels pending activation; later activate is synchronous", async () => {
  const waiting = deferred();
  const { root, mesh, geometry } = model();
  const controller = createLiveModelLod(root, { targetTriangles: 900, loadSimplifier: () => waiting.promise });
  controller.activate();
  await nextTurn();
  controller.restore();
  waiting.resolve(realModule);
  await controller.ready;
  assert.equal(mesh.geometry, geometry);
  controller.activate();
  assert.notEqual(mesh.geometry, geometry);
  controller.dispose();
});

test("pending activation publishes only after preparation completes", async () => {
  const { root, mesh, geometry } = model();
  const controller = createLiveModelLod(root, { targetTriangles: 1000 });
  assert.equal(controller.activate(), false);
  assert.equal(mesh.geometry, geometry);
  await controller.ready;
  assert.notEqual(mesh.geometry, geometry);
  const snapshot = controller.stats;
  snapshot.skipped.modified = true;
  snapshot.errors.push("external");
  assert.equal(controller.stats.skipped.modified, undefined);
  assert.deepEqual(controller.stats.errors, []);
  controller.dispose();
});

test("cancellation between geometry builds releases partial LODs without ever publishing them", async () => {
  const { root, mesh, geometry } = model();
  const second = new THREE.Mesh(plane(), material);
  root.add(second);
  const secondOriginal = second.geometry;
  let controller, calls = 0, generatedDisposed = 0;
  const dispose = THREE.BufferGeometry.prototype.dispose;
  THREE.BufferGeometry.prototype.dispose = function () {
    if (this.name === "live LOD") generatedDisposed++;
    return dispose.call(this);
  };
  try {
    controller = createLiveModelLod(root, {
      targetTriangles: 2000,
      loadSimplifier: async () => ({ MeshoptSimplifier: {
        ...realModule.MeshoptSimplifier,
        simplify(...args) {
          calls++;
          const result = realModule.MeshoptSimplifier.simplify(...args);
          queueMicrotask(() => controller.dispose());
          return result;
        },
      } }),
    });
    controller.activate();
    await controller.ready;
    assert.equal(calls, 1);
    assert.equal(generatedDisposed, 1);
    assert.equal(mesh.geometry, geometry);
    assert.equal(second.geometry, secondOriginal);
    assert.equal(controller.stats.status, "disposed");
  } finally {
    THREE.BufferGeometry.prototype.dispose = dispose;
    controller?.dispose();
  }
});

test("superseded/disposed tasks never replace meshes, and the same root can be rebuilt", async () => {
  const waiting = deferred();
  const { root, mesh, geometry } = model();
  const old = createLiveModelLod(root, { targetTriangles: 900, loadSimplifier: () => waiting.promise });
  old.activate();
  await nextTurn();
  old.dispose();
  const replacement = await prepareLiveModelLod(root, { targetTriangles: 700 });
  replacement.activate();
  const replacementGeometry = mesh.geometry;
  waiting.resolve(realModule);
  await old.ready;
  assert.notEqual(replacementGeometry, geometry);
  assert.equal(mesh.geometry, replacementGeometry);
  assert.equal(old.stats.status, "disposed");
  replacement.dispose();
  assert.equal(mesh.geometry, geometry);
});

test("abort cancels preparation and external geometry replacements are never overwritten", async () => {
  const waiting = deferred();
  const { root, mesh, geometry } = model();
  const abort = new AbortController();
  const controller = createLiveModelLod(root, {
    signal: abort.signal, targetTriangles: 1000, loadSimplifier: () => waiting.promise,
  });
  controller.activate();
  await nextTurn();
  abort.abort();
  waiting.resolve(realModule);
  await controller.ready;
  assert.equal(controller.stats.disposed, true);
  assert.equal(mesh.geometry, geometry);
  const next = await prepareLiveModelLod(root, { targetTriangles: 1000 });
  const external = plane(8);
  mesh.geometry = external;
  next.activate();
  next.restore();
  next.dispose();
  assert.equal(mesh.geometry, external);
});

test("bad geometry or simplifier exceptions fail per geometry without damaging other meshes", async () => {
  const { root, mesh, geometry } = model();
  const broken = plane();
  broken.attributes.position.setX(0, NaN);
  const brokenMesh = new THREE.Mesh(broken, material);
  root.add(brokenMesh);
  const controller = await prepareLiveModelLod(root, { targetTriangles: 1600 });
  controller.activate();
  assert.notEqual(mesh.geometry, geometry);
  assert.equal(brokenMesh.geometry, broken);
  assert.equal(controller.stats.errors.length, 1);
  controller.dispose();
  for (const simplify of [
    () => { throw new Error("simplification failed"); },
    () => [new Uint32Array([0, 1, 2]), 0.5],
    () => [new Uint32Array([0, 1, 0xffffffff]), 0],
  ]) {
    const sample = model();
    const failed = await prepareLiveModelLod(sample.root, {
      targetTriangles: 1000,
      loadSimplifier: async () => ({ MeshoptSimplifier: { ...realModule.MeshoptSimplifier, simplify } }),
    });
    failed.activate();
    assert.equal(sample.mesh.geometry, sample.geometry);
    assert.equal(failed.stats.skipped["simplification-error"], 1);
    failed.dispose();
  }
});

test("curved fixtures respect the error bound even when the target is unreachable", async () => {
  const { root, mesh, geometry } = model(new THREE.TorusGeometry(3, 1, 96, 192));
  const controller = await prepareLiveModelLod(root, { targetTriangles: 100, maxError: 0.0001 });
  controller.activate();
  assert.ok(controller.stats.achievedError <= 0.0001 + 1e-7);
  assert.ok(controller.stats.liveTriangles > 100, "quality wins over an unsafe count");
  assert.ok(controller.stats.liveTriangles < controller.stats.originalTriangles);
  assertAttributesFromOriginal(geometry, mesh.geometry);
  controller.dispose();
});

test("multimillion-triangle fixture reaches the live budget with real WASM", async (t) => {
  const { root, mesh } = model(plane(1000)); // 1,002,001 vertices / 2,000,000 triangles
  const controller = await prepareLiveModelLod(root);
  assert.equal(controller.stats.originalTriangles, 2000000);
  assert.equal(controller.stats.originalVertices, 1002001);
  assert.equal(controller.stats.targetTriangles, 125000);
  assert.ok(controller.stats.liveTriangles >= 100000);
  assert.ok(controller.stats.liveTriangles <= 150000);
  controller.activate();
  assert.ok(mesh.geometry.attributes.position.count < 150000);
  t.diagnostic(JSON.stringify(controller.stats));
  controller.dispose();
});
