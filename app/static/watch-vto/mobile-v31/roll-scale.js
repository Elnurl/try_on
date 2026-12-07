// The wrist→middle-knuckle segment lies along the forearm axis, so its image
// length barely changes when the wrist rolls. Palm breadth (the source of the
// raw scale) collapses edge-on and shrank the watch to a ring. Calibrate that
// segment in millimetres while the palm faces the camera, then size from it.
export function rollStableScale(pose, landmarks, { crop, planeW, planeH }, track) {
  if (!pose || !track || ![0, 5, 9, 17].every((i) => Number.isFinite(landmarks?.[i]?.x) &&
      Number.isFinite(landmarks?.[i]?.y))) return pose;
  const sx = planeW / crop.x, sy = planeH / crop.y;
  const segment = (a, b) => [(landmarks[b].x - landmarks[a].x) * sx, (landmarks[b].y - landmarks[a].y) * sy];
  const axis = segment(0, 9), index = segment(0, 5), little = segment(0, 17);
  const length = Math.hypot(...axis);
  const spread = Math.hypot(...index) * Math.hypot(...little);
  if (!(length > 0) || !(spread > 0)) return pose;
  const facing = Math.abs(index[0] * little[1] - index[1] * little[0]) / spread;
  if (facing > 0.5) {
    const sample = length / pose.unitsPerMm;
    track.palmAxisMm = track.palmAxisMm ? track.palmAxisMm * 0.85 + sample * 0.15 : sample;
  }
  if (!track.palmAxisMm) return pose;
  const unitsPerMm = length / track.palmAxisMm;
  const ratio = unitsPerMm / pose.unitsPerMm;
  if (!(ratio > 0.25 && ratio < 4)) return pose;
  const wrist = pose.wristPosition;
  return {
    ...pose, unitsPerMm,
    position: pose.position.map((value, i) => wrist[i] + (value - wrist[i]) * ratio),
  };
}
