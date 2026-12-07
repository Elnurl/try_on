// Give the detector room to place its hand ROI at the source image boundary.
// Only the inference input is padded; the camera and rendering keep their crop.
export function createRearHandInput(canvas) {
  const context = canvas.getContext("2d", { alpha: false });
  let transform = null;
  let misses = 0, active = false;
  return {
    reset() { misses = 0; active = false; transform = null; },
    frame(source, rear) {
      const { width, height } = source;
      transform = null;
      active = rear && !!context;
      if (!active || !width || !height) { misses = 0; return source; }
      // When the padded pass loses the hand, periodically let the detector
      // see it at native scale again. Still only one inference per frame.
      if (misses >= 2 && misses % 3 !== 1) return source;
      const pad = Math.round(Math.max(width, height) * 0.12);
      if (!pad) return source;
      const w = width + 2 * pad, h = height + 2 * pad;
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      context.fillStyle = "#808080";
      context.fillRect(0, 0, w, h);
      context.drawImage(source, pad, pad);
      transform = { w, h, width, height, pad };
      return canvas;
    },
    restore(hands) {
      if (active) misses = hands.length ? 0 : misses + 1;
      if (!transform) return hands;
      const { w, h, width, height, pad } = transform;
      return hands.map((hand) => ({
        ...hand,
        landmarks: hand.landmarks.map(({ x, y, z }) => ({
          x: (x * w - pad) / width,
          y: (y * h - pad) / height,
          z: z * w / width,
        })),
      }));
    },
  };
}
