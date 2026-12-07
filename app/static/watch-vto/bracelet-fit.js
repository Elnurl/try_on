import * as THREE from "three";

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

// Build one planar section instead of raycasting every million-triangle mesh
// dozens of times. Radial queries below operate only on these 2D segments.
function crossSection(model, planeY) {
  const segments = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  model.traverse((node) => {
    if (!node.isMesh || node.isSkinnedMesh) return;
    const position = node.geometry.attributes.position, index = node.geometry.index;
    if (!position) return;
    const count = index?.count || position.count;
    for (let i = 0; i + 2 < count; i += 3) {
      a.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(node.matrixWorld);
      b.fromBufferAttribute(position, index ? index.getX(i + 1) : i + 1).applyMatrix4(node.matrixWorld);
      c.fromBufferAttribute(position, index ? index.getX(i + 2) : i + 2).applyMatrix4(node.matrixWorld);
      if ((a.y > planeY && b.y > planeY && c.y > planeY) ||
          (a.y < planeY && b.y < planeY && c.y < planeY)) continue;
      const points = [];
      for (const [p, q] of [[a, b], [b, c], [c, a]]) {
        const dp = p.y - planeY, dq = q.y - planeY;
        if ((dp <= 0 && dq > 0) || (dp > 0 && dq <= 0)) {
          const t = dp / (dp - dq);
          points.push(p.x + (q.x - p.x) * t, p.z + (q.z - p.z) * t);
        }
      }
      if (points.length === 4) segments.push(...points);
    }
  });
  return segments;
}

function dialDirection(model, opening) {
  const bounds = new THREE.Box3().setFromObject(model);
  const size = bounds.getSize(new THREE.Vector3()), center = bounds.getCenter(new THREE.Vector3());
  const openingCenter = new THREE.Vector3(...opening.center);
  const point = new THREE.Vector3(), mean = new THREE.Vector3();
  let count = 0;
  // The case is wider along the forearm axis than the strap. Both axial
  // extremes isolate the case without relying on GLB mesh/material names.
  model.traverse((node) => {
    if (!node.isMesh) return;
    const position = node.geometry.attributes.position;
    for (let i = 0; i < position.count; i += Math.max(1, Math.floor(position.count / 30000))) {
      point.fromBufferAttribute(position, i).applyMatrix4(node.matrixWorld);
      if (Math.abs(point.y - center.y) > size.y * 0.35) { mean.add(point); count++; }
    }
  });
  if (count < 6) return null;
  mean.multiplyScalar(1 / count).sub(openingCenter);
  mean.y = 0;
  if (mean.length() < Math.min(opening.radiusX, opening.radiusZ) * 0.4) return null;
  mean.normalize();
  // Use dominant case-surface normals, not just its radial position: scanned
  // watch cases can be tilted relative to the bracelet's center.
  const bins = Array.from({ length: 64 }, () => ({ area: 0, normal: new THREE.Vector3() }));
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const n = new THREE.Vector3(), edge = new THREE.Vector3(), radial = new THREE.Vector3();
  model.traverse((node) => {
    if (!node.isMesh) return;
    const position = node.geometry.attributes.position, index = node.geometry.index;
    const total = index?.count || position.count;
    for (let i = 0; i + 2 < total; i += 3) {
      a.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(node.matrixWorld);
      b.fromBufferAttribute(position, index ? index.getX(i + 1) : i + 1).applyMatrix4(node.matrixWorld);
      c.fromBufferAttribute(position, index ? index.getX(i + 2) : i + 2).applyMatrix4(node.matrixWorld);
      radial.copy(a).add(b).add(c).multiplyScalar(1 / 3).sub(openingCenter);
      radial.y = 0;
      if (radial.dot(mean) < Math.min(opening.radiusX, opening.radiusZ) * 0.8) continue;
      n.copy(b).sub(a).cross(edge.copy(c).sub(a));
      const area = n.length();
      if (area < 1e-12) continue;
      n.multiplyScalar(1 / area);
      if (Math.abs(n.y) > 0.35) continue;
      if (n.dot(mean) < 0) n.negate();
      if (n.dot(mean) < 0.65) continue;
      const angle = Math.atan2(n.x, n.z);
      const bin = ((Math.round(angle * 32 / Math.PI) % 64) + 64) % 64;
      bins[bin].area += area;
      bins[bin].normal.addScaledVector(n, area);
    }
  });
  const peak = bins.reduce((best, bin, i) => bin.area > bins[best].area ? i : best, 0);
  const normal = new THREE.Vector3();
  for (const delta of [-1, 0, 1]) normal.add(bins[(peak + delta + 64) % 64].normal);
  normal.y = 0;
  return normal.lengthSq() > 1e-10 ? normal.normalize() : mean;
}

// Infer both independent axes. A quarter turn that fixes the hole alone does
// not guarantee that the dial faces out of the wrist.
export function inferWatchAlignment(source) {
  const parent = source.parent;
  const group = new THREE.Group();
  group.add(source);
  try {
    for (const rotation of [[0, 0, 0], [90, 0, 0], [0, 0, 90]]) {
      group.position.set(0, 0, 0); group.scale.setScalar(1);
      group.rotation.set(...rotation.map(THREE.MathUtils.degToRad));
      group.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(group);
      const size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3());
      if (size.x < 1e-8) continue;
      group.scale.setScalar(1 / size.x);
      group.position.copy(center).multiplyScalar(-1 / size.x);
      const opening = detectBraceletOpening(group);
      if (!opening) continue;
      const outward = dialDirection(group, opening);
      if (!outward) continue;
      const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(-outward.x, outward.z));
      const euler = new THREE.Euler().setFromQuaternion(turn.multiply(group.quaternion), "XYZ");
      return { rotation: [euler.x, euler.y, euler.z].map(THREE.MathUtils.radToDeg) };
    }
    return null;
  } finally {
    group.remove(source);
    if (parent) parent.add(source);
  }
}

// Inspect the actual empty strap opening, not the outer bounding box (which
// includes the dial and crown). The model must already use the canonical Y axis.
export function detectBraceletOpening(model, { contactProfile = false } = {}) {
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  if (box.isEmpty() || !Number.isFinite(size.length())) return null;
  const ray = new THREE.Raycaster();
  ray.near = 0.0001;
  ray.far = Math.max(size.x, size.y, size.z) * 3;
  const materials = new Map();
  model.traverse((node) => {
    if (!node.isMesh) return;
    for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
      if (material && !materials.has(material)) {
        materials.set(material, material.side);
        material.side = THREE.DoubleSide;
      }
    }
  });
  if (!materials.size) return null;
  const origin = box.getCenter(new THREE.Vector3());
  const direction = new THREE.Vector3();
  const hit = (dir) => {
    ray.set(origin, dir);
    return ray.intersectObject(model, true)[0]?.point || null;
  };
  const isOpenAlongArm = () => !hit(direction.set(0, 1, 0)) && !hit(direction.set(0, -1, 0));
  let section = null;
  const radialHit = (dx, dz) => {
    let distance = Infinity;
    for (let i = 0; i < section.length; i += 4) {
      const sx = section[i + 2] - section[i], sz = section[i + 3] - section[i + 1];
      const denominator = dx * sz - dz * sx;
      if (Math.abs(denominator) < 1e-10) continue;
      const qx = section[i] - origin.x, qz = section[i + 1] - origin.z;
      const t = (qx * sz - qz * sx) / denominator;
      const u = (qx * dz - qz * dx) / denominator;
      if (t > ray.near && t < distance && u >= -1e-7 && u <= 1 + 1e-7) distance = t;
    }
    return Number.isFinite(distance) ? new THREE.Vector3(origin.x + dx * distance, origin.y, origin.z + dz * distance) : null;
  };
  const scan = () => Array.from({ length: 16 }, (_, i) => {
    const angle = i * Math.PI / 8;
    return radialHit(Math.cos(angle), Math.sin(angle));
  });
  try {
    // A solid case/box is not a strap opening. Do not silently auto-fit it.
    if (!isOpenAlongArm()) return null;
    section = crossSection(model, origin.y);
    if (section.length < 24) return null;
    for (let iteration = 0; iteration < 3; iteration++) {
      const points = scan();
      const midpoints = [];
      for (let i = 0; i < 8; i++) {
        if (points[i] && points[i + 8]) midpoints.push(points[i].clone().add(points[i + 8]).multiplyScalar(0.5));
      }
      if (midpoints.length < 6) return null;
      // Opposite cardinal chords locate an aligned ellipse's center exactly,
      // even when the dial has shifted the starting bounding-box center.
      origin.x = points[0] && points[8] ? (points[0].x + points[8].x) / 2 : median(midpoints.map((p) => p.x));
      origin.z = points[4] && points[12] ? (points[4].z + points[12].z) / 2 : median(midpoints.map((p) => p.z));
    }
    if (!isOpenAlongArm()) return null;
    const points = scan();
    if ([0, 4, 8, 12].some((i) => !points[i])) return null;
    const radiusX = (points[0].x - points[8].x) / 2;
    const radiusZ = (points[4].z - points[12].z) / 2;
    if (radiusX < size.x * 0.12 || radiusZ < size.z * 0.12) return null;
    const errors = points.filter(Boolean).map((p) => Math.abs(
      Math.hypot((p.x - origin.x) / radiusX, (p.z - origin.z) / radiusZ) - 1,
    ));
    if (errors.length < 12 || median(errors) > 0.15) return null;
    // Desktop/inferred alignment retains the original v32 result and work.
    if (!contactProfile) return { center: origin.toArray(), radiusX, radiusZ };
    // Keep the ACTUAL inner contact profile, not the metal's outer thickness.
    // It lets the renderer distinguish a loose shoulder from a thick clasp.
    const contactRadii = Array.from({ length: 32 }, (_, i) => {
      const angle = i * Math.PI / 16;
      const p = radialHit(radiusX * Math.cos(angle), radiusZ * Math.sin(angle));
      return p ? Math.hypot((p.x - origin.x) / radiusX, (p.z - origin.z) / radiusZ) : NaN;
    });
    // A broad, nearly flat inner roof identifies the rigid caseback. A round
    // bangle has no such roof and must not receive case/band visibility cuts.
    const backZ = points[4].z, step = radiusX / 32;
    const roof = Array.from({ length: 65 }, (_, i) => {
      const x = origin.x + (i - 32) * step;
      let z = Infinity;
      for (let j = 0; j < section.length; j += 4) {
        const x1 = section[j], z1 = section[j + 1], x2 = section[j + 2], z2 = section[j + 3];
        if (Math.abs(x2 - x1) < 1e-10) continue;
        const t = (x - x1) / (x2 - x1), hitZ = z1 + t * (z2 - z1);
        if (t >= 0 && t <= 1 && hitZ > origin.z && hitZ < z) z = hitZ;
      }
      return Math.abs(z - backZ) <= .02 * radiusZ;
    });
    let left = 32, right = 32;
    if (roof[32]) {
      while (left > 0 && roof[left - 1]) left--;
      while (right < 64 && roof[right + 1]) right++;
    }
    const caseRegion = roof[32] && (right - left) * step >= radiusX && left > 0 && right < 64
      ? { minX: origin.x + (left - 32) * step - .18 * radiusX,
        maxX: origin.x + (right - 32) * step + .18 * radiusX,
        backZ: backZ - .03 * radiusZ } : null;
    return { center: origin.toArray(), radiusX, radiusZ,
      ...(caseRegion && contactRadii.every((r) => Number.isFinite(r) && r > .5 && r < 2)
        ? { caseRegion, contactRadii } : {}) };
  } catch {
    // Unsupported/deformed geometry still remains usable in manual fit mode.
    return null;
  } finally {
    materials.forEach((side, material) => { material.side = side; });
  }
}
