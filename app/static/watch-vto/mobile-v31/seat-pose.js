// Keep the watch on the forearm side of the wrist crease. Contour fitting can
// lock onto the wider hand/wrist junction and slide the case toward the fingers.
export function seatPastWrist(pose) {
  if (!pose?.wristPosition || !pose?.basis?.y || !pose?.position) return pose;
  const along = pose.basis.y;
  const length = Math.hypot(along[0], along[1], along[2]);
  if (!(length > 1e-8) || !(pose.unitsPerMm > 0) || !(pose.wristMm > 0)) return pose;
  const dir = along.map((v) => v / length);
  // basis.y points wrist → fingers; the worn seat is toward the elbow.
  const fromWrist = pose.position.map((v, i) => v - pose.wristPosition[i]);
  const alongFingers = fromWrist[0] * dir[0] + fromWrist[1] * dir[1] + fromWrist[2] * dir[2];
  const seat = -pose.unitsPerMm * pose.wristMm * 0.42 * Math.hypot(dir[0], dir[1]);
  // Never past the crease toward the fingers; do not jump farther than the seat.
  const clamped = Math.min(0, Math.max(alongFingers, seat * 1.35));
  if (Math.abs(clamped - alongFingers) < 1e-9) return pose;
  return {
    ...pose,
    position: pose.wristPosition.map((v, i) => v + dir[i] * clamped),
  };
}
