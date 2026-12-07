// Prompt a class-agnostic object segmenter with a point on the observed wrist
// skin. The returned silhouette is the real hand + forearm in this frame; a
// selfie "body skin" class often misses an arm when no face or torso is visible.
export function armPrompt(landmarks) {
  const wrist = landmarks?.[0], middle = landmarks?.[9];
  if (![wrist?.x, wrist?.y, middle?.x, middle?.y].every(Number.isFinite)) return null;
  // A fifth of the palm length past the wrist crease, toward the elbow.
  const x = wrist.x + (wrist.x - middle.x) * 0.2, y = wrist.y + (wrist.y - middle.y) * 0.2;
  const inside = (p) => p.x >= 0 && p.x < 1 && p.y >= 0 && p.y < 1;
  if (inside({ x, y })) return { x, y };
  return inside(wrist) ? { x: wrist.x, y: wrist.y } : null;
}

// Keep only the segment connected to the prompt; never adopt a separate blob.
export function promptedComponent(categories, width, height, point) {
  if (!point || !(width > 0) || !(height > 0) || categories.length !== width * height) return null;
  const sx = Math.min(width - 1, Math.floor(point.x * width));
  const sy = Math.min(height - 1, Math.floor(point.y * height));
  // The prompted object's label differs between model builds (1 or 0 with
  // 255 background in MediaPipe 0.10.21), so follow the label under the prompt.
  const start = sy * width + sx, label = categories[start];
  const data = new Uint8Array(categories.length), queue = new Int32Array(categories.length);
  data[start] = 255;
  queue[0] = start;
  let count = 1;
  for (let q = 0; q < count; q++) {
    const i = queue[q], x = i % width;
    for (const j of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
      if (j >= 0 && j < categories.length && !data[j] && categories[j] === label) {
        data[j] = 255;
        queue[count++] = j;
      }
    }
  }
  // A prompt that landed on the background floods most of the frame.
  if (count > categories.length * 0.75) return null;
  // Shadows, highlights or a strap can punch holes into the arm. Background
  // fully enclosed by the arm is never real background, so fill it.
  const outside = new Uint8Array(categories.length);
  let n = 0;
  const seed = (i) => { if (!data[i] && !outside[i]) { outside[i] = 1; queue[n++] = i; } };
  for (let x = 0; x < width; x++) { seed(x); seed((height - 1) * width + x); }
  for (let y = 0; y < height; y++) { seed(y * width); seed(y * width + width - 1); }
  for (let q = 0; q < n; q++) {
    const i = queue[q], x = i % width;
    if (x > 0) seed(i - 1);
    if (x < width - 1) seed(i + 1);
    if (i >= width) seed(i - width);
    if (i < categories.length - width) seed(i + width);
  }
  for (let i = 0; i < data.length; i++) if (!data[i] && !outside[i]) { data[i] = 255; count++; }
  return { data, width, height, area: count };
}

// Re-centre a prompt on the arm it segmented, so it follows a moving forearm
// while the hand (and its landmarks) is out of view.
export function followPrompt(mask, point, radius = 0.08) {
  const { data, width, height } = mask;
  const cx = point.x * width, cy = point.y * height, r = radius * Math.max(width, height);
  let sx = 0, sy = 0, n = 0;
  for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(height - 1, Math.ceil(cy + r)); y++) {
    for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(width - 1, Math.ceil(cx + r)); x++) {
      const px = x + 0.5, py = y + 0.5;
      if (data[y * width + x] && (px - cx) ** 2 + (py - cy) ** 2 <= r * r) { sx += px; sy += py; n++; }
    }
  }
  return n ? { x: sx / n / width, y: sy / n / height } : null;
}

export function segmentArm(segmenter, frame, landmarks) {
  return segmentAt(segmenter, frame, armPrompt(landmarks));
}

export function segmentAt(segmenter, frame, keypoint) {
  if (!keypoint) return null;
  let mask = null;
  // Output masks are only valid inside the callback; copy before returning.
  segmenter.segment(frame, { keypoint }, (result) => {
    const category = result.categoryMask;
    if (category) {
      mask = promptedComponent(category.getAsUint8Array(), category.width, category.height, keypoint);
    }
  });
  return mask;
}
