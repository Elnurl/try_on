import { measureForearm } from "../forearm-contour.js";

const peak = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const clamp = (x, min, max) => Math.max(min, Math.min(max, x));

// Landmarks locate the search region; the silhouette, not the landmarks,
// provides the fitted cross-section. All geometry is in source-frame pixels.
export function wristRegion(landmarks, width, height, forearm) {
  const point = (p) => p && Number.isFinite(p.x) && Number.isFinite(p.y)
    ? { x: p.x * width, y: p.y * height } : null;
  const wrist = point(landmarks?.[0]);
  const index = point(landmarks?.[5]);
  const little = point(landmarks?.[17]);
  if (!wrist || !index || !little || !Number.isFinite(width) || !Number.isFinite(height) ||
      width < 1 || height < 1 || wrist.x < 0 || wrist.y < 0 ||
      wrist.x >= width || wrist.y >= height) return null;
  const palm = { x: (index.x + little.x) / 2, y: (index.y + little.y) / 2 };
  const palmLength = peak(wrist, palm);
  // The knuckle span can nearly disappear when the wrist rolls edge-on.
  // Use palm length as a search-window floor, never as the reported width.
  const expected = Math.max(peak(index, little) * 0.9, palmLength * 0.4);
  if (expected < 5 || palmLength < 5) return null;
  let along = [(palm.x - wrist.x) / palmLength, (palm.y - wrist.y) / palmLength];
  const poseWrist = point(forearm?.wrist), elbow = point(forearm?.elbow);
  if (elbow && poseWrist && peak(wrist, poseWrist) <= expected) {
    const length = peak(elbow, poseWrist);
    if (length >= expected) along = [(poseWrist.x - elbow.x) / length, (poseWrist.y - elbow.y) / length];
  }
  const center = [wrist.x - along[0] * expected * 0.55, wrist.y - along[1] * expected * 0.55];
  const size = Math.min(Math.round(Math.max(64, expected * 5)), width, height);
  return {
    x: clamp(Math.round(center[0] - size / 2), 0, width - size),
    y: clamp(Math.round(center[1] - size / 2), 0, height - size),
    size, center, along, expected,
  };
}

export function measureWristMask(mask, region) {
  if (!mask || !region || mask.width !== mask.height || mask.width < 3) return null;
  const factor = mask.width / region.size;
  const origin = [region.x, region.y];
  const measurement = measureForearm(mask.data, mask.width, mask.height, {
    center: region.center.map((v, i) => (v - origin[i]) * factor - 0.5),
    along: region.along,
    expectedWidth: region.expected * factor,
  });
  if (!measurement) return null;
  return {
    ...measurement,
    center: measurement.center.map((v, i) => (v + 0.5) / factor + origin[i]),
    width: measurement.width / factor,
  };
}
