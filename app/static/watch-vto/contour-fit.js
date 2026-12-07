import { measureForearm } from "./forearm-contour.js?v=29";

// Refine in source-mask coordinates, before cover cropping / front-camera
// reflection. Wrist thickness is still an approximate monocular depth ratio.
export function fitObservedForearm(pose, skin, { crop, mirror, planeW, planeH, depthRatio, previousPose }) {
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
  const projection = (basis, normal = n) => Math.hypot(
    basis.x[0] * normal[0] + basis.x[1] * normal[1],
    depthRatio * (basis.z[0] * normal[0] + basis.z[1] * normal[1]),
  );
  const fraction = projection(pose.basis);
  if (fraction < 0.3) return pose;
  const expectedWidth = pose.unitsPerMm * pose.wristMm * fraction / pixelSize;
  const sample = (origin, direction) => measureForearm(data, width, height, {
    center: origin, along: direction, expectedWidth,
  });
  let method = "primary";
  let measured = sample(center, along);
  if (!measured && previousPose?.contour && pose.wristPosition) {
    // A folded hand is not the forearm axis. Retry a recently *observed*
    // axis, but require a new, complete contour in this exact skin frame.
    const prior = [
      sign * previousPose.basis.y[0] / planeW * crop.x * width,
      -previousPose.basis.y[1] / planeH * crop.y * height,
    ];
    const length = Math.hypot(...prior);
    if (length > 1e-8) {
      const direction = prior.map((v) => v / length), wrist = toMask(pose.wristPosition);
      const shift = pose.unitsPerMm * pose.wristMm * .42 / pixelSize *
        Math.hypot(previousPose.basis.y[0], previousPose.basis.y[1]);
      measured = sample(wrist.map((v, i) => v - direction[i] * shift), direction);
      if (measured) method = "previous";
    }
  }
  if (!measured) {
    // The wrist/hand junction may obscure one cross-section. Measure intact
    // forearm just toward the elbow; never fill skin or relax blob checks.
    const direction = along.map((v) => v / alongLength);
    for (const distance of [.6, .9, 1.2]) {
      const adjacent = sample(center.map((v, i) => v - direction[i] * expectedWidth * distance), along);
      if (adjacent?.confidence >= .75) { measured = adjacent; method = "adjacent"; break; }
    }
  }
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
  const fittedNormalWorld = [
    -sign * measured.along[1] * planeW / (crop.x * width),
    -measured.along[0] * planeH / (crop.y * height),
  ];
  const fittedPixelSize = Math.hypot(...fittedNormalWorld);
  const fittedNormal = fittedNormalWorld.map((v) => v / fittedPixelSize);
  const contourFraction = Math.max(0.3, projection(basis, fittedNormal));
  // Keep the intended distance from the detected wrist joint when the mask
  // corrects an overestimated size. Keeping the old anchor left the resized
  // watch too far toward the elbow.
  let longitudinal = (center[0] - measured.center[0]) * measured.along[0] +
    (center[1] - measured.center[1]) * measured.along[1];
  if (pose.wristPosition) {
    const wrist = toMask(pose.wristPosition);
    const distance = (wrist[0] - measured.center[0]) * measured.along[0] +
      (wrist[1] - measured.center[1]) * measured.along[1];
    const anchorFactor = .42 * Math.hypot(basis.y[0], basis.y[1]) / contourFraction;
    // Width changes along a tapered forearm. Solve position and local width
    // together: l = distance - anchorFactor * (width + widthSlope * l).
    // Using the wider remote sample to position the narrower wrist left the
    // watch displaced toward the elbow after otherwise successful recovery.
    const divisor = 1 + anchorFactor * (measured.widthSlope || 0);
    if (divisor < .5 || divisor > 1.5) return pose;
    longitudinal = (distance - anchorFactor * measured.width) / divisor;
  }
  longitudinal = Math.max(-expectedWidth * 1.2, Math.min(expectedWidth * 1.2, longitudinal));
  const fittedCenter = measured.center.map((v, i) => v + measured.along[i] * longitudinal);
  const fittedWidth = measured.width + (measured.widthSlope || 0) * longitudinal;
  if (fittedWidth < measured.width * .65 || fittedWidth > measured.width * 1.5) return pose;
  measured = { ...measured, center: fittedCenter, width: fittedWidth };
  const observedWidth = measured.width * fittedPixelSize / contourFraction;
  return {
    ...pose, basis,
    position: [
      sign * (measured.center[0] / width - 0.5) * planeW / crop.x,
      (0.5 - measured.center[1] / height) * planeH / crop.y, pose.position[2],
    ],
    unitsPerMm: observedWidth / pose.wristMm,
    contour: { ...measured, method },
  };
}
