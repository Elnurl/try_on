// Use the watch-seat search point as the model prompt, in crop coordinates.
export function wristPrompt({ x, y, size, center }) {
  const u = (center[0] - x) / size, v = (center[1] - y) / size;
  return u >= 0 && u < 1 && v >= 0 && v < 1 ? { x: u, y: v } : null;
}

// Keep only the foreground component the predicted watch seat belongs to.
// In particular, do not replace a missing wrist with a nearby foreground blob.
export function promptComponent(categories, width, height, point) {
  if (!point || categories.length !== width * height || width < 1 || height < 1) return null;
  const x = Math.floor(point.x * width), y = Math.floor(point.y * height);
  if (!(x >= 0 && x < width && y >= 0 && y < height)) return null;
  const start = y * width + x;
  if (categories[start] !== 1) return null;
  const data = new Uint8Array(categories.length);
  const queue = new Int32Array(categories.length);
  data[start] = 255;
  queue[0] = start;
  let count = 1;
  const visit = (index) => {
    if (categories[index] !== 1 || data[index]) return;
    data[index] = 255;
    queue[count++] = index;
  };
  for (let i = 0; i < count; i++) {
    const index = queue[i], col = index % width;
    if (col > 0) visit(index - 1);
    if (col < width - 1) visit(index + 1);
    if (index >= width) visit(index - width);
    if (index < categories.length - width) visit(index + width);
  }
  return { data, width, height };
}

export function segmentWrist(segmenter, frame, region) {
  const keypoint = wristPrompt(region);
  if (!keypoint) return null;
  let mask = null;
  // MediaPipe Tasks 0.10.21: callback output is valid only inside the callback.
  segmenter.segment(frame, { keypoint }, ({ categoryMask }) => {
    if (categoryMask) mask = promptComponent(
      categoryMask.getAsUint8Array(), categoryMask.width, categoryMask.height, keypoint,
    );
  });
  return mask;
}
