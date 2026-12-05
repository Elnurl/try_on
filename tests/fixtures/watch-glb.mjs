export function makeGlb(extra = {}, geometry = {}) {
  const positions = geometry.positions || new Float32Array([
    -1, -0.5, -1.5, 1, -0.5, -1.5, 1, 0.5, -1.5, -1, 0.5, -1.5,
    -1, -0.5, 1.5, 1, -0.5, 1.5, 1, 0.5, 1.5, -1, 0.5, 1.5,
  ]);
  const indices = geometry.indices || new Uint16Array([
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2,
    0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
  ]);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  positions.forEach((v, i) => { min[i % 3] = Math.min(min[i % 3], v); max[i % 3] = Math.max(max[i % 3], v); });
  const binLength = positions.byteLength + indices.byteLength;
  const json = {
    asset: { version: "2.0", extras: { existing: "preserved" } },
    scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    buffers: [{ byteLength: binLength }],
    bufferViews: [
      { buffer: 0, byteLength: positions.byteLength },
      { buffer: 0, byteOffset: positions.byteLength, byteLength: indices.byteLength },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: positions.length / 3, type: "VEC3", min, max },
      { bufferView: 1, componentType: 5123, count: indices.length, type: "SCALAR" },
    ],
    ...extra,
  };
  const bytes = new TextEncoder().encode(JSON.stringify(json));
  const size = Math.ceil(bytes.length / 4) * 4;
  const buffer = new ArrayBuffer(20 + size + 8 + binLength);
  const view = new DataView(buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, buffer.byteLength, true);
  view.setUint32(12, size, true);
  view.setUint32(16, 0x4e4f534a, true);
  new Uint8Array(buffer, 20, size).fill(32);
  new Uint8Array(buffer, 20, bytes.length).set(bytes);
  view.setUint32(20 + size, binLength, true);
  view.setUint32(24 + size, 0x004e4942, true);
  new Uint8Array(buffer, 28 + size, positions.byteLength).set(new Uint8Array(positions.buffer));
  new Uint8Array(buffer, 28 + size + positions.byteLength).set(new Uint8Array(indices.buffer));
  return buffer;
}

export function makeBraceletGlb(extra = {}) {
  const vertices = [], faces = [], segments = 64, tube = 12;
  for (let i = 0; i < segments; i++) {
    for (let j = 0; j < tube; j++) {
      const theta = i * 2 * Math.PI / segments, phi = j * 2 * Math.PI / tube;
      const r = 0.4 + 0.04 * Math.cos(phi);
      vertices.push(r * Math.cos(theta), 0.04 * Math.sin(phi), r * Math.sin(theta) + 0.12);
      const a = i * tube + j, b = ((i + 1) % segments) * tube + j;
      const c = ((i + 1) % segments) * tube + (j + 1) % tube, d = i * tube + (j + 1) % tube;
      faces.push(a, b, d, b, c, d);
    }
  }
  // An asymmetric watch case moves the bounding box away from the real hole.
  const base = vertices.length / 3;
  vertices.push(-0.15, -0.06, 0.55, 0.15, -0.06, 0.55, 0.15, 0.06, 0.55, -0.15, 0.06, 0.55,
    -0.15, -0.06, 0.7, 0.15, -0.06, 0.7, 0.15, 0.06, 0.7, -0.15, 0.06, 0.7);
  faces.push(...[0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5].map((v) => v + base));
  return makeGlb(extra, { positions: new Float32Array(vertices), indices: new Uint16Array(faces) });
}

export function makeHand(angle = 0, mirrorWorld = false) {
  const points = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));
  points[5] = { x: -0.035, y: -0.075, z: 0 };
  points[9] = { x: 0, y: -0.09, z: 0 };
  points[17] = { x: 0.035, y: -0.065, z: 0 };
  const world = points.map((p) => ({
    x: (mirrorWorld ? -1 : 1) * (p.x * Math.cos(angle) + p.z * Math.sin(angle)),
    y: p.y,
    z: -p.x * Math.sin(angle) + p.z * Math.cos(angle),
  }));
  return {
    handedness: mirrorWorld ? "Left" : "Right", score: 0.99,
    worldLandmarks: world,
    landmarks: world.map((p) => ({ x: 0.5 + p.x * 3, y: 0.6 + p.y * 4, z: p.z })),
  };
}
