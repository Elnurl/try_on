import { measureForearm } from "./forearm-contour.js?v=24";

// Refine in source-mask coordinates, before cover cropping / front-camera
// reflection. Wrist thickness is still an approximate monocular depth ratio.
export function fitObservedForearm(pose, skin, { crop, mirror, planeW, planeH, depthRatio }) {
  if (!skin || !pose) return pose;
  const { width, height, data } = skin;
  const sign = mirror ? -1 : 1;
  const toMask = (p) => [
    (0.5 + sign * p[0] / planeW * crop.x) * width,
    (0.5 - p[1] / planeH * crop.y) * height,
  ];
  const center = toMask(pose.position);
  const along = [
    sign * pose.basis.y[0] / planeW * crop.x * width,
    -pose.basis.y[1] / planeH * crop.y * height,
  ];
  const alongLength = Math.hypot(...along);
  if (alongLength < 1e-8) return pose;
  const normal = [-along[1] / alongLength, along[0] / alongLength];
  const normalWorld = [
    sign * normal[0] * planeW / (crop.x * width),
    -normal[1] * planeH / (crop.y * height),
  ];
  const pixelSize = Math.hypot(...normalWorld);
  const n = normalWorld.map((v) => v / pixelSize);
  const projection = (basis) => Math.hypot(
    basis.x[0] * n[0] + basis.x[1] * n[1],
    depthRatio * (basis.z[0] * n[0] + basis.z[1] * n[1]),
  );
  const fraction = projection(pose.basis);
  if (fraction < 0.3) return pose;
  const measured = measureForearm(data, width, height, {
    center, along, expectedWidth: pose.unitsPerMm * pose.wristMm * fraction / pixelSize,
  });
  if (!measured || measured.confidence < 0.6) return pose;
  const screenAlong = [
    sign * measured.along[0] * planeW / (crop.x * width),
    -measured.along[1] * planeH / (crop.y * height),
  ];
  const angle = Math.atan2(screenAlong[1], screenAlong[0]) -
    Math.atan2(pose.basis.y[1], pose.basis.y[0]);
  const c = Math.cos(angle), s = Math.sin(angle), basis = {};
  for (const axis of ["x", "y", "z"]) {
    const [x, y, z] = pose.basis[axis];
    basis[axis] = [c * x - s * y, s * x + c * y, z];
  }
  const observedWidth = measured.width * pixelSize / Math.max(0.3, projection(basis));
  return {
    ...pose, basis,
    position: [
      sign * (measured.center[0] / width - 0.5) * planeW / crop.x,
      (0.5 - measured.center[1] / height) * planeH / crop.y, pose.position[2],
    ],
    unitsPerMm: observedWidth / pose.wristMm,
    contour: measured,
  };
}
