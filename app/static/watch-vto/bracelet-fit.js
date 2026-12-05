import * as THREE from "three";

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

// Inspect the actual empty strap opening, not the outer bounding box (which
// includes the dial and crown). The model must already use the canonical Y axis.
export function detectBraceletOpening(model) {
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
  const scan = () => Array.from({ length: 16 }, (_, i) => {
    const angle = i * Math.PI / 8;
    return hit(direction.set(Math.cos(angle), 0, Math.sin(angle)));
  });
  try {
    // A solid case/box is not a strap opening. Do not silently auto-fit it.
    if (!isOpenAlongArm()) return null;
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
    return { center: origin.toArray(), radiusX, radiusZ };
  } catch {
    // Unsupported/deformed geometry still remains usable in manual fit mode.
    return null;
  } finally {
    materials.forEach((side, material) => { material.side = side; });
  }
}
