// Match the projected diameter of an elliptical wrist to its observed
// cross-section. The depth ratio is calibrated, not measured by the camera.
export function wristPlacement(fit, basis, wristMm, depthRatio) {
  if (!fit || !basis || !(fit.width > 0) || !(wristMm >= 25 && wristMm <= 120) ||
      !(depthRatio >= 0.3 && depthRatio <= 1)) return null;
  const [dx, dy] = fit.along;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  // The contour uses y-down camera pixels; the 3D scene is y-up.
  const angle = Math.atan2(-dy, dx) - Math.atan2(basis.y[1], basis.y[0]);
  const c = Math.cos(angle), s = Math.sin(angle);
  const rotate = ([x, y, z]) => [c * x - s * y, s * x + c * y, z];
  const [x, y, z] = [basis.x, basis.y, basis.z].map(rotate);
  const normal = [dy, dx];
  const dot = (v) => v[0] * normal[0] + v[1] * normal[1];
  const projection = Math.hypot(dot(x), depthRatio * dot(z));
  if (!Number.isFinite(projection) || projection < 0.25) return null;
  const diameter = fit.width / projection;
  return { x, y, z, diameter, pixelsPerMm: diameter / wristMm };
}
