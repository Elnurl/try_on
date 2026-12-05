// Pure diagnostics for the engine's existing opening scale/depth transform.
// This compares source geometry with an ASSUMED wrist ellipse, not observed
// skin or measured depth. Positive clearance must never authorize deformation:
// a rigid flat caseback legitimately lies outside its tangent wrist ellipse.
const finite3 = (p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);
const positive = (n) => Number.isFinite(n) && n > 0;

export function measureOpeningClearance(opening, points, {
  wristWidthMm = 70, depthRatio = 0.65, padding = 1.015,
} = {}) {
  if (!finite3(opening?.center) || !positive(opening.radiusX) ||
      !positive(opening.radiusZ) || !Array.isArray(points) ||
      !positive(wristWidthMm) || !positive(depthRatio) || !positive(padding)) return null;
  const scale = wristWidthMm / (2 * opening.radiusX * padding);
  const depthFactor = depthRatio * opening.radiusX / opening.radiusZ;
  const targetX = wristWidthMm / 2, targetZ = targetX * depthRatio;
  const samples = points.map((point) => {
    // Missing intersections (e.g. actual link gaps) are not zero-radius hits.
    if (!finite3(point)) return null;
    const fittedMm = point.map((v, i) => (v - opening.center[i]) * scale *
      (i === 2 ? depthFactor : 1));
    const ellipseRatio = Math.hypot(fittedMm[0] / targetX, fittedMm[2] / targetZ);
    if (ellipseRatio === 0) return null; // No radial direction at the center.
    const radiusMm = Math.hypot(fittedMm[0], fittedMm[2]);
    // Signed displacement along the fitted radial ray, NOT nearest distance
    // to the ellipse and NOT a screen-space overhang measurement.
    const radialClearanceMm = radiusMm * (1 - 1 / ellipseRatio);
    return { fittedMm, ellipseRatio, radialClearanceMm };
  });
  const valid = samples.filter(Boolean);
  if (!valid.length) return null;
  return {
    scale, depthFactor, samples, validSamples: valid.length,
    maxRadialClearanceMm: valid.reduce((max, p) => Math.max(max, p.radialClearanceMm), -Infinity),
  };
}
