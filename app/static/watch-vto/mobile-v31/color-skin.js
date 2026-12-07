// Second-chance forearm mask from this user's own skin colour, sampled on the
// palm in the same frame. Only used when the learned mask yields no contour;
// a cluttered same-coloured background makes the contour fit reject it.
const SAMPLE_SEGMENTS = [[0, 5], [0, 9], [0, 13], [0, 17], [5, 17]];
const SAMPLE_FRACTIONS = [0.3, 0.5, 0.7];

function ycc(r, g, b) {
  return [
    0.299 * r + 0.587 * g + 0.114 * b,
    128 + 0.5 * r - 0.418688 * g - 0.081312 * b,
    128 - 0.168736 * r - 0.331264 * g + 0.5 * b,
  ];
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

export function classifySkin(pixels, width, height, landmarks) {
  if (!landmarks || ![0, 5, 9, 13, 17].every((i) => Number.isFinite(landmarks[i]?.x) &&
      Number.isFinite(landmarks[i]?.y))) return null;
  const point = (i) => [landmarks[i].x * width, landmarks[i].y * height];
  const ys = [], crs = [], cbs = [];
  for (const [a, b] of SAMPLE_SEGMENTS) {
    const pa = point(a), pb = point(b);
    for (const t of SAMPLE_FRACTIONS) {
      const cx = Math.round(pa[0] + (pb[0] - pa[0]) * t);
      const cy = Math.round(pa[1] + (pb[1] - pa[1]) * t);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const x = cx + dx, y = cy + dy;
          if (x < 0 || y < 0 || x >= width || y >= height) continue;
          const i = (y * width + x) * 4;
          const [Y, Cr, Cb] = ycc(pixels[i], pixels[i + 1], pixels[i + 2]);
          ys.push(Y); crs.push(Cr); cbs.push(Cb);
        }
      }
    }
  }
  if (ys.length < 40) return null;
  const mY = median(ys), mCr = median(crs), mCb = median(cbs);
  const spread = (values, m) => 1.4826 * median(values.map((v) => Math.abs(v - m)));
  const tCr = Math.max(7, 3.5 * spread(crs, mCr));
  const tCb = Math.max(7, 3.5 * spread(cbs, mCb));
  // Neutral grey/white/black has no skin chroma; refuse an unusable sample.
  if (Math.hypot(mCr - 128, mCb - 128) < 6 || mY < 25) return null;
  const wrist = point(0), middle = point(9);
  const reach = 3 * Math.hypot(middle[0] - wrist[0], middle[1] - wrist[1]);
  if (!(reach > 4)) return null;
  const data = new Uint8Array(width * height);
  const x0 = Math.max(0, Math.floor(wrist[0] - reach)), x1 = Math.min(width - 1, Math.ceil(wrist[0] + reach));
  const y0 = Math.max(0, Math.floor(wrist[1] - reach)), y1 = Math.min(height - 1, Math.ceil(wrist[1] + reach));
  const minY = 0.35 * mY, maxY = Math.min(255, 1.9 * mY + 20), reach2 = reach * reach;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if ((x - wrist[0]) ** 2 + (y - wrist[1]) ** 2 > reach2) continue;
      const i = (y * width + x) * 4;
      const [Y, Cr, Cb] = ycc(pixels[i], pixels[i + 1], pixels[i + 2]);
      if (Y < minY || Y > maxY) continue;
      if (((Cr - mCr) / tCr) ** 2 + ((Cb - mCb) / tCb) ** 2 <= 1) data[y * width + x] = 255;
    }
  }
  return { data, width, height };
}

export function createColorSkin() {
  const canvas = typeof OffscreenCanvas !== "undefined"
    ? new OffscreenCanvas(1, 1) : document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  return function colorSkin(source, landmarks, size) {
    const sw = source?.videoWidth || source?.width, sh = source?.videoHeight || source?.height;
    if (!context || !sw || !sh) return null;
    const factor = Math.min(1, 256 / Math.max(sw, sh));
    const width = size?.width || Math.max(1, Math.round(sw * factor));
    const height = size?.height || Math.max(1, Math.round(sh * factor));
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    context.drawImage(source, 0, 0, width, height);
    return classifySkin(context.getImageData(0, 0, width, height).data, width, height, landmarks);
  };
}
