// The landmark size guess varied 22–140 px for one ~60 px wrist, and the
// contour fit only accepts widths within about 0.45–1.9× that guess. Re-seed
// the guess from the observed silhouette run through the watch centre, then
// let the contour fit verify and refine it as before.
export function seedScaleFromMask(pose, mask, { crop, mirror, planeW, planeH, depthRatio }) {
  if (!pose || !mask?.data || !(mask.width > 2) || !(mask.height > 2)) return pose;
  const { width, height, data } = mask;
  const sign = mirror ? -1 : 1;
  const cx = (0.5 + sign * pose.position[0] / planeW * crop.x) * width;
  const cy = (0.5 - pose.position[1] / planeH * crop.y) * height;
  const along = [sign * pose.basis.y[0] / planeW * crop.x * width, -pose.basis.y[1] / planeH * crop.y * height];
  const alongLength = Math.hypot(...along);
  if (!(alongLength > 1e-8)) return pose;
  const normal = [-along[1] / alongLength, along[0] / alongLength];
  const normalWorld = [sign * normal[0] * planeW / (crop.x * width), -normal[1] * planeH / (crop.y * height)];
  const pixelSize = Math.hypot(...normalWorld);
  const n = normalWorld.map((v) => v / pixelSize);
  const fraction = Math.hypot(pose.basis.x[0] * n[0] + pose.basis.x[1] * n[1],
    depthRatio * (pose.basis.z[0] * n[0] + pose.basis.z[1] * n[1]));
  if (fraction < 0.3) return pose;
  const expected = pose.unitsPerMm * pose.wristMm * fraction / pixelSize;
  const on = (t) => {
    const x = Math.round(cx + normal[0] * t), y = Math.round(cy + normal[1] * t);
    return x >= 0 && y >= 0 && x < width && y < height && data[y * width + x] >= 128;
  };
  if (!on(0)) return pose;
  const limit = Math.max(width, height);
  let low = 0, high = 0;
  while (low > -limit && on(low - 1)) low--;
  while (high < limit && on(high + 1)) high++;
  const edge = (t) => {
    const x = Math.round(cx + normal[0] * t), y = Math.round(cy + normal[1] * t);
    return x <= 0 || y <= 0 || x >= width - 1 || y >= height - 1;
  };
  // A run clipped by the frame edge is not a measured width.
  if (edge(low) || edge(high)) return pose;
  const ratio = (high - low + 1) / expected;
  if (!(ratio > 0.25 && ratio < 4)) return pose;
  const wrist = pose.wristPosition ?? pose.position;
  return {
    ...pose, unitsPerMm: pose.unitsPerMm * ratio,
    position: pose.position.map((value, i) => wrist[i] + (value - wrist[i]) * ratio),
  };
}
