import * as THREE from "three";

// Only rendering geometry is exchanged. Compute fitting/alignment from the
// original root BEFORE activate(), and restore() before preview or export.
// One controller/build per root; dispose it when replacing a model.
const controllers = new WeakMap();
const yieldToBrowser = () => new Promise((resolve) => setTimeout(resolve, 0));
const loadSimplifier = () => import("../vendor/meshoptimizer/meshopt_simplifier.module.js");

function triangleCount(geometry) {
  return Math.floor((geometry.index?.count ?? geometry.attributes.position?.count ?? 0) / 3);
}

function describe(geometry, nodes) {
  if (nodes.some((node) => node.isSkinnedMesh)) return "skinned";
  if (nodes.some((node) => node.isInstancedMesh)) return "instanced";
  if (Object.values(geometry.morphAttributes).some((attributes) => attributes.length)) return "morph";
  if (geometry.isInstancedBufferGeometry) return "instanced";
  const position = geometry.attributes.position;
  if (!position || position.itemSize !== 3 || !position.count) return "attributes";
  for (const attribute of Object.values(geometry.attributes)) {
    if (attribute.count !== position.count || attribute.isInstancedBufferAttribute ||
        attribute.isGLBufferAttribute || attribute.isFloat16BufferAttribute ||
        !attribute.array && !attribute.isInterleavedBufferAttribute) return "attributes";
    const array = attribute.isInterleavedBufferAttribute ? attribute.data.array : attribute.array;
    if (!ArrayBuffer.isView(array) || array instanceof DataView ||
        array instanceof BigInt64Array || array instanceof BigUint64Array) return "attributes";
  }
  const count = geometry.index?.count ?? position.count;
  if (count % 3 || geometry.index && geometry.index.itemSize !== 1) return "topology";
  if (geometry.drawRange.start !== 0 ||
      geometry.drawRange.count !== Infinity && geometry.drawRange.count !== count) return "draw-range";
  // Only a contiguous, complete partition is safe. GLTFLoader uses this form.
  let end = 0;
  for (const group of geometry.groups) {
    if (!Number.isInteger(group.start) || !Number.isInteger(group.count) ||
        group.start !== end || group.count <= 0 || group.count % 3) return "groups";
    end += group.count;
  }
  if (geometry.groups.length && end !== count) return "groups";
  return null;
}

function attributeSources(geometry) {
  return Object.entries(geometry.attributes).map(([name, attribute]) => {
    const interleaved = attribute.isInterleavedBufferAttribute;
    const array = interleaved ? attribute.data.array : attribute.array;
    return {
      name, attribute, array,
      bytes: new Uint8Array(array.buffer, array.byteOffset, array.byteLength),
      stride: interleaved ? attribute.data.stride : attribute.itemSize,
      offset: interleaved ? attribute.offset : 0,
      width: array.BYTES_PER_ELEMENT,
    };
  });
}

// Exact full-attribute welding makes non-indexed GLBs simplify properly without
// welding UV, normal, color or tangent seams. Numeric hash buckets are bounded
// in allocation; verify collisions byte-for-byte, never trust the hash alone.
function weld(geometry, sources) {
  const count = geometry.attributes.position.count;
  const representatives = new Uint32Array(count);
  const buckets = new Map();
  function equal(a, b) {
    for (const source of sources) {
      const startA = (a * source.stride + source.offset) * source.width;
      const startB = (b * source.stride + source.offset) * source.width;
      for (let k = 0; k < source.attribute.itemSize * source.width; k++) {
        if (source.bytes[startA + k] !== source.bytes[startB + k]) return false;
      }
    }
    return true;
  }
  for (let vertex = 0; vertex < count; vertex++) {
    let hash = 2166136261;
    for (const source of sources) {
      const start = (vertex * source.stride + source.offset) * source.width;
      for (let k = 0; k < source.attribute.itemSize * source.width; k++) {
        hash = Math.imul(hash ^ source.bytes[start + k], 16777619);
      }
    }
    const bucket = buckets.get(hash);
    if (bucket === undefined) {
      buckets.set(hash, vertex);
      representatives[vertex] = vertex;
    } else if (typeof bucket === "number") {
      if (equal(vertex, bucket)) representatives[vertex] = bucket;
      else {
        buckets.set(hash, [bucket, vertex]);
        representatives[vertex] = vertex;
      }
    } else {
      const match = bucket.find((other) => equal(vertex, other));
      representatives[vertex] = match ?? vertex;
      if (match === undefined) bucket.push(vertex);
    }
  }
  const index = geometry.index;
  const indices = new Uint32Array(index?.count ?? count);
  const compact = new Uint32Array(count).fill(0xffffffff);
  const vertices = [];
  for (let i = 0; i < indices.length; i++) {
    const vertex = index ? index.getX(i) : i;
    if (!Number.isInteger(vertex) || vertex < 0 || vertex >= count) throw new Error("Invalid vertex index");
    const canonical = representatives[vertex];
    if (compact[canonical] === 0xffffffff) {
      compact[canonical] = vertices.length;
      vertices.push(canonical);
    }
    indices[i] = compact[canonical];
  }
  return { indices, vertices };
}

function simplifyGeometry(original, ratio, maxError, simplifier) {
  const sources = attributeSources(original);
  const position = original.attributes.position;
  const { indices, vertices: weldedVertices } = weld(original, sources);
  // Remove unused duplicate positions BEFORE simplification as well: Meshopt's
  // position-wedge topology classification considers the entire vertex buffer.
  const positions = new Float32Array(weldedVertices.length * 3);
  for (let i = 0; i < weldedVertices.length; i++) {
    const vertex = weldedVertices[i];
    positions[i * 3] = position.getX(vertex);
    positions[i * 3 + 1] = position.getY(vertex);
    positions[i * 3 + 2] = position.getZ(vertex);
  }
  if (!positions.every(Number.isFinite)) throw new Error("Invalid vertex position");
  const groups = original.groups.length ? original.groups : [{ start: 0, count: indices.length, materialIndex: 0 }];
  const pieces = [];
  let length = 0, achievedError = 0;
  for (const group of groups) {
    const target = Math.min(group.count, Math.max(3, Math.floor(group.count / 3 * ratio) * 3));
    // Independent groups must retain their shared boundary vertices. The
    // regular simplifier preserves attribute discontinuities; no Sloppy/Prune.
    const [result, error] = simplifier.simplify(
      indices.subarray(group.start, group.start + group.count),
      positions, 3, target, maxError, ["LockBorder"],
    );
    if (!(result instanceof Uint32Array) || result.length < 3 || result.length % 3 ||
        result.length > group.count || !Number.isFinite(error) || error > maxError + 1e-7) {
      throw new Error("Invalid simplifier result");
    }
    for (const vertex of result) {
      if (vertex >= weldedVertices.length) throw new Error("Invalid simplified index");
    }
    pieces.push({ result, start: length, materialIndex: group.materialIndex });
    length += result.length;
    achievedError = Math.max(achievedError, error);
  }
  if (length >= indices.length) return null;

  // Compact all attribute streams together, copying original raw values (also
  // normalized integers and interleaved streams). No original buffers are owned.
  const remap = new Uint32Array(weldedVertices.length).fill(0xffffffff);
  const vertices = [];
  const compact = new Uint32Array(length);
  let cursor = 0;
  for (const piece of pieces) {
    for (const vertex of piece.result) {
      if (remap[vertex] === 0xffffffff) {
        remap[vertex] = vertices.length;
        vertices.push(weldedVertices[vertex]);
      }
      compact[cursor++] = remap[vertex];
    }
  }
  const geometry = new THREE.BufferGeometry();
  try {
    geometry.name = original.name ? `${original.name} (live LOD)` : "live LOD";
    for (const source of sources) {
      const { attribute, array } = source;
      const data = new array.constructor(vertices.length * attribute.itemSize);
      for (let i = 0; i < vertices.length; i++) {
        const start = vertices[i] * source.stride + source.offset;
        for (let k = 0; k < attribute.itemSize; k++) data[i * attribute.itemSize + k] = array[start + k];
      }
      const copy = new THREE.BufferAttribute(data, attribute.itemSize, attribute.normalized);
      copy.name = attribute.name;
      copy.setUsage(attribute.usage ?? attribute.data?.usage ?? THREE.StaticDrawUsage);
      if (attribute.gpuType !== undefined) copy.gpuType = attribute.gpuType;
      geometry.setAttribute(source.name, copy);
    }
    geometry.setIndex(new THREE.BufferAttribute(
      vertices.length <= 65535 ? new Uint16Array(compact) : compact, 1,
    ));
    if (original.groups.length) {
      for (const piece of pieces) geometry.addGroup(piece.start, piece.result.length, piece.materialIndex);
    }
    // Conservative original bounds avoid changing culling/fit assumptions.
    geometry.boundingBox = original.boundingBox?.clone() ?? new THREE.Box3().setFromBufferAttribute(position);
    geometry.boundingSphere = original.boundingSphere?.clone() ??
      geometry.boundingBox.getBoundingSphere(new THREE.Sphere());
    return { geometry, error: achievedError };
  } catch (error) {
    geometry.dispose();
    throw error;
  }
}

/**
 * Synchronous cancellable handle. `ready` always resolves to this controller.
 * Options: targetTriangles (125000), maxError (0.002, relative mesh extent),
 * signal (AbortSignal), loadSimplifier (async module loader, test seam).
 * activate() may precede ready; restore() cancels that pending activation.
 * Repeated creation for the same root returns the same controller (first
 * options win). A disposed root may be prepared afresh.
 */
export function createLiveModelLod(root, options = {}) {
  if (!root?.traverse) throw new TypeError("LOD root must be a Three.js Object3D");
  const existing = controllers.get(root);
  if (existing) return existing;
  const targetTriangles = Math.max(1, Math.floor(
    Number.isFinite(options.targetTriangles) ? options.targetTriangles : 125000,
  ));
  const maxError = Math.min(0.002, Math.max(0,
    Number.isFinite(options.maxError) ? options.maxError : 0.002,
  ));
  const entries = new Map();
  root.traverse((node) => {
    if (!node.isMesh || !node.geometry) return;
    let entry = entries.get(node.geometry);
    if (!entry) {
      entry = { original: node.geometry, nodes: [], generated: null };
      entries.set(node.geometry, entry);
    }
    entry.nodes.push(node);
  });
  let disposed = false, active = false;
  const stats = {
    status: "preparing", targetTriangles, maxError, achievedError: 0,
    originalTriangles: 0, liveTriangles: 0, originalVertices: 0, liveVertices: 0,
    uniqueGeometries: entries.size, simplifiedGeometries: 0,
    skippedGeometries: 0, skipped: {}, errors: [], buildMilliseconds: 0,
  };
  function skip(reason) {
    stats.skippedGeometries++;
    stats.skipped[reason] = (stats.skipped[reason] ?? 0) + 1;
  }
  for (const entry of entries.values()) {
    entry.weight = entry.nodes.reduce((sum, node) => sum + (node.isInstancedMesh ? node.count : 1), 0);
    entry.triangles = triangleCount(entry.original);
    stats.originalTriangles += entry.triangles * entry.weight;
    stats.originalVertices += (entry.original.attributes.position?.count ?? 0) * entry.weight;
    entry.reason = describe(entry.original, entry.nodes);
  }
  stats.liveTriangles = stats.originalTriangles;
  stats.liveVertices = stats.originalVertices;

  const controller = {
    ready: null,
    get stats() {
      return { ...stats, active, disposed, skipped: { ...stats.skipped }, errors: [...stats.errors] };
    },
    activate() {
      if (disposed) return false;
      active = true;
      for (const entry of entries.values()) {
        if (!entry.generated) continue;
        for (const node of entry.nodes) {
          if (node.geometry === entry.original) node.geometry = entry.generated;
        }
      }
      return stats.simplifiedGeometries > 0;
    },
    restore() {
      active = false;
      for (const entry of entries.values()) {
        if (!entry.generated) continue;
        for (const node of entry.nodes) {
          if (node.geometry === entry.generated) node.geometry = entry.original;
        }
      }
    },
    dispose() {
      if (disposed) return;
      controller.restore();
      disposed = true;
      stats.status = "disposed";
      options.signal?.removeEventListener("abort", controller.dispose);
      for (const entry of entries.values()) {
        entry.generated?.dispose();
        entry.generated = null;
      }
      if (controllers.get(root) === controller) controllers.delete(root);
    },
  };
  controllers.set(root, controller);
  options.signal?.addEventListener("abort", controller.dispose, { once: true });
  if (options.signal?.aborted) controller.dispose();

  controller.ready = (async () => {
    const start = performance.now();
    try {
      await yieldToBrowser();
      if (disposed) return controller;
      if (stats.originalTriangles <= targetTriangles) {
        stats.status = "unchanged";
        return controller;
      }
      let eligibleTriangles = 0;
      for (const entry of entries.values()) {
        if (entry.reason) skip(entry.reason);
        else eligibleTriangles += entry.triangles * entry.weight;
      }
      if (!eligibleTriangles) {
        stats.status = "unchanged";
        return controller;
      }
      const module = await (options.loadSimplifier ?? loadSimplifier)();
      if (disposed) return controller;
      const simplifier = module.MeshoptSimplifier;
      if (!simplifier?.supported) throw new Error("MeshoptSimplifier unavailable");
      await simplifier.ready;
      if (disposed) return controller;
      const fixedTriangles = stats.originalTriangles - eligibleTriangles;
      const ratio = Math.max(0, Math.min(1, (targetTriangles - fixedTriangles) / eligibleTriangles));
      for (const entry of entries.values()) {
        if (entry.reason) continue;
        await yieldToBrowser();
        if (disposed) return controller;
        try {
          const result = simplifyGeometry(entry.original, ratio, maxError, simplifier);
          if (!result) {
            skip("error-or-topology-limit");
            continue;
          }
          entry.generated = result.geometry;
          stats.simplifiedGeometries++;
          stats.achievedError = Math.max(stats.achievedError, result.error);
          stats.liveTriangles -= (entry.triangles - triangleCount(entry.generated)) * entry.weight;
          stats.liveVertices -= (entry.original.attributes.position.count -
            entry.generated.attributes.position.count) * entry.weight;
        } catch (error) {
          skip("simplification-error");
          stats.errors.push(String(error?.message ?? error));
        }
      }
      if (!disposed) {
        stats.status = stats.simplifiedGeometries ? "ready" : "unchanged";
        if (active) controller.activate();
      }
    } catch (error) {
      if (!disposed) {
        stats.status = "unavailable";
        stats.errors.push(String(error?.message ?? error));
      }
    } finally {
      stats.buildMilliseconds = performance.now() - start;
    }
    return controller;
  })();
  return controller;
}

/** Convenience API when cancellation before ready is not needed. */
export async function prepareLiveModelLod(root, options) {
  const controller = createLiveModelLod(root, options);
  await controller.ready;
  return controller;
}
