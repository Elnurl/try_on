// A palm seen edge-on is narrow in the image; that is not evidence that the
// wrist itself shrank. Compare against a recent broad view of the same hand.
export function palmProjection(landmarks, basis, view) {
  const [wrist, index, middle, pinky] = [0, 5, 9, 17].map(i => landmarks?.[i]);
  if (![wrist, index, middle, pinky].every(p => Number.isFinite(p?.x) && Number.isFinite(p?.y))) return null;
  const length = Math.hypot(basis.y[0], basis.y[1]);
  if (length < 0.5) return null;
  const x = basis.y[0] / length, y = basis.y[1] / length;
  const sx = view.planeW / view.crop.x, sy = view.planeH / view.crop.y;
  // The midpoint of the knuckle row is much less sensitive to forearm twist
  // than the transverse separation of the index and little finger knuckles.
  const dx = (.25 * index.x + .5 * middle.x + .25 * pinky.x - wrist.x) * sx;
  const dy = -(.25 * index.y + .5 * middle.y + .25 * pinky.y - wrist.y) * sy;
  const span = dx * x + dy * y;
  if (!(span > 0) || !Number.isFinite(span)) return null;
  const breadth = Math.abs(-(pinky.x - index.x) * sx * y - (pinky.y - index.y) * sy * x);
  return { span, breadth: breadth / span, face: Math.abs(basis.z[2]) };
}

export function createSideSize() {
  let reference = null, pending = null, last = -Infinity;
  return {
    size(raw, palm, now) {
      if (!palm || !reference || now - last > 650) return raw;
      const breadth = palm.breadth / reference.breadth;
      const t = Math.min(1, Math.max(0, (.78 - breadth) / .38));
      // Permit distance changes, but don't treat a severely shortened palm
      // (e.g. curling the hand) as a large camera-distance change.
      const distance = Math.min(1.7, Math.max(.72, palm.span / reference.span));
      const floor = reference.size * distance * .94;
      return raw + Math.max(0, floor - raw) * t * t * (3 - 2 * t);
    },
    observe(raw, palm, now) {
      if (now - last > 650) reference = pending = null;
      if (!palm) { pending = null; return; }
      last = now;
      if (palm.face < .78 || palm.breadth < .48 ||
          (reference && palm.breadth < .8 * reference.breadth)) {
        pending = null;
        return;
      }
      const span = palm.span, breadth = palm.breadth;
      if (reference) {
        // Reject abrupt changes in size relative to the along-palm ruler,
        // including a mask switching to another region under shadow.
        const ratio = raw / span / (reference.size / reference.span);
        if (ratio < .72 || ratio > 1.4) return;
        reference = { size: .8 * reference.size + .2 * raw,
          span: .8 * reference.span + .2 * span, breadth: .8 * reference.breadth + .2 * breadth };
      } else {
        const ratio = pending && raw / span / (pending.size / pending.span);
        const count = ratio >= .8 && ratio <= 1.25 ? pending.count + 1 : 1;
        pending = { size: raw, span, breadth, count };
        if (count >= 3) reference = pending;
      }
    },
  };
}
