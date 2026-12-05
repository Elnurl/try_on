// Observed mask edges plus an approximate elliptical depth profile, NOT a
// measured depth map. No mesh, image inpainting, DOM or renderer dependencies.
const finite3 = (v) => v?.length === 3 && Array.from(v).every(Number.isFinite);
const positive = (v) => Number.isFinite(v) && v > 0;

/**
 * Fill only G in an existing source-space RGBA buffer. mask is
 * {data: Uint8Array (binary 0/nonzero), width, height}, uncropped/unmirrored.
 * G=128 is zero depth; decode as (G-128)/127 * unitsPerMm * wristMm.
 * Positive depth points toward the camera, relative to pose.position[2].
 * R/B/A and all inputs other than pixels are untouched. Unsupported pixels,
 * including background and rejected sections, always receive neutral G=128.
 */
export function fillSkinSurface(pixels, mask, pose, view) {
  const unavailable = { usable: false, sections: 0 };
  if (!(pixels instanceof Uint8Array || pixels instanceof Uint8ClampedArray)) return unavailable;
  for (let i = 1; i < pixels.length; i += 4) pixels[i] = 128;
  const { width, height, data } = mask ?? {};
  const { crop, planeW, planeH, depthRatio: ratio } = view ?? {};
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width < 3 || height < 3 || !(data instanceof Uint8Array) ||
      data.length !== width * height || pixels.length !== width * height * 4 ||
      !finite3(pose?.position) ||
      !["x", "y", "z"].every((key) => finite3(pose?.basis?.[key])) ||
      !positive(pose.unitsPerMm) || !positive(pose.wristMm) ||
      !positive(crop?.x) || !positive(crop?.y) ||
      !positive(planeW) || !positive(planeH) || !positive(ratio)) return unavailable;

  const scale = pose.unitsPerMm * pose.wristMm;
  const sign = view.mirror ? -1 : 1;
  // Source pixel -> world displacement (source y points down).
  const sx = sign * planeW / (crop.x * width);
  const sy = -planeH / (crop.y * height);
  const cx = (0.5 + sign * pose.position[0] / planeW * crop.x) * width;
  const cy = (0.5 - pose.position[1] / planeH * crop.y) * height;
  const axis = pose.basis.y;
  const projectedLength = Math.hypot(axis[0] / sx, axis[1] / sy);
  const worldProjectedLength = Math.hypot(axis[0], axis[1]);
  if (!positive(scale) || !positive(projectedLength) ||
      worldProjectedLength < 1e-6 || cx < 0 || cy < 0 ||
      cx > width - 1 || cy > height - 1) return unavailable;
  const ax = axis[0] / sx / projectedLength, ay = axis[1] / sy / projectedLength;
  const nx = -ay, ny = ax;
  const normalPixelSize = Math.hypot(nx * sx, ny * sy);
  const worldNX = nx * sx / normalPixelSize, worldNY = ny * sy / normalPixelSize;
  const a = pose.basis.x[0] * worldNX + pose.basis.x[1] * worldNY;
  const b = pose.basis.z[0] * worldNX + pose.basis.z[1] * worldNY;
  const c = pose.basis.x[2], d = pose.basis.z[2];
  const projectionSquared = a * a + ratio * ratio * b * b;
  const expectedWidth = scale * Math.sqrt(projectionSquared) / normalPixelSize;
  if (!Number.isFinite(expectedWidth) || expectedWidth < 3 ||
      expectedWidth > Math.hypot(width, height) || projectionSquared < 1e-10 ||
      Math.abs(a * d - b * c) < 1e-8) return unavailable;

  const alongExtent = Math.floor(0.8 * expectedWidth);
  const span = Math.ceil(1.5 * expectedWidth);
  const samples = new Uint8Array(2 * span + 1);
  const rows = new Array(2 * alongExtent + 1).fill(null);
  let sections = 0;
  for (let t = -alongExtent; t <= alongExtent; t++) {
    // One bounded transverse scan per longitudinal source pixel.
    for (let j = 0; j < samples.length; j++) {
      const s = j - span;
      const x = Math.round(cx + ax * t + nx * s);
      const y = Math.round(cy + ay * t + ny * s);
      samples[j] = x < 0 || y < 0 || x >= width || y >= height
        ? 2 : data[y * width + x] ? 1 : 0;
    }
    let selected = null, ambiguous = false;
    for (let j = 0; j < samples.length; j++) {
      if (samples[j] !== 1) continue;
      const start = j;
      while (j + 1 < samples.length) {
        if (samples[j + 1] === 1) j++;
        // Bridge at most one missing sample, only to estimate the boundaries.
        else if (samples[j + 1] === 0 && samples[j + 2] === 1) j += 2;
        else break;
      }
      const end = j;
      const runWidth = end - start + 1;
      const distance = start > span ? start - span : end < span ? span - end : 0;
      if (start <= span && end >= span) {
        // Both actual background edges must be visible, not image/ROI borders.
        if (samples[start - 1] !== 0 || samples[end + 1] !== 0 ||
            runWidth < 0.4 * expectedWidth || runWidth > 2 * expectedWidth ||
            Math.abs((start + end) / 2 - span) > 0.3 * expectedWidth) continue;
        selected = { mid: (start + end) / 2 - span, half: runWidth / 2 };
      } else if (runWidth >= 0.4 * expectedWidth && distance <= 0.35 * expectedWidth) {
        ambiguous = true;
      }
    }
    if (!selected || ambiguous) continue;
    const rx2 = (selected.half * normalPixelSize) ** 2 / projectionSquared;
    const rz2 = rx2 * ratio * ratio;
    const A = rx2 * a * a + rz2 * b * b;
    const B = rx2 * a * c + rz2 * b * d;
    const C = rx2 * c * c + rz2 * d * d;
    const variance = Math.max(0, C - B * B / A);
    if (!positive(A) || !positive(variance) || !Number.isFinite(B)) continue;
    rows[t + alongExtent] = { ...selected, A, slope: B / A, variance };
    sections++;
  }
  // Require sustained local evidence at the wrist, not isolated skin islands.
  let support = 0;
  for (let j = alongExtent; j >= 0 && rows[j]; j--) support++;
  for (let j = alongExtent + 1; j < rows.length && rows[j]; j++) support++;
  if (!rows[alongExtent] || sections < Math.max(3, Math.ceil(rows.length / 2)) ||
      support < Math.max(3, Math.ceil(0.4 * expectedWidth))) return unavailable;

  const longitudinalPixelSize = Math.hypot(ax * sx, ay * sy);
  const tilt = pose.measuredForearm === false ? 0
    : longitudinalPixelSize / worldProjectedLength * axis[2];
  // Bound the sole fill pass to the rotated wrist ROI's source-space AABB.
  const ex = Math.abs(ax) * alongExtent + Math.abs(nx) * span;
  const ey = Math.abs(ay) * alongExtent + Math.abs(ny) * span;
  const minX = Math.max(0, Math.floor(cx - ex)), maxX = Math.min(width - 1, Math.ceil(cx + ex));
  const minY = Math.max(0, Math.floor(cy - ey)), maxY = Math.min(height - 1, Math.ceil(cy + ey));
  let filled = 0;
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const index = y * width + x;
      if (!data[index]) continue;
      const dx = x - cx, dy = y - cy;
      const t = dx * ax + dy * ay;
      if (Math.abs(t) > alongExtent) continue;
      const row = rows[Math.round(t) + alongExtent];
      if (!row) continue;
      const lateral = dx * nx + dy * ny - row.mid;
      if (Math.abs(lateral) > row.half) continue;
      const u = lateral * normalPixelSize;
      const surfaceZ = row.slope * u +
        Math.sqrt(Math.max(0, row.variance * (1 - u * u / row.A)));
      // The wrist center's *current* z is the reference and cancels here;
      // never encode absolute camera depth (e.g. 600) into this offset.
      const offset = surfaceZ + t * tilt;
      pixels[index * 4 + 1] = Math.round(128 + Math.max(-1, Math.min(1, offset / scale)) * 127);
      filled++;
    }
  }
  return { usable: filled > 0, sections, filled };
}
