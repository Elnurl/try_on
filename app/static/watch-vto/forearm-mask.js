// Source-frame mask repair only. No temporal state, RGB inference or silhouette
// expansion: an eight-connected path to the ROI exterior always stays background.
const finite3 = (p) => p?.length === 3 && Array.from(p).every(Number.isFinite);
const positive = (v) => Number.isFinite(v) && v > 0;

/**
 * Return the original mask (including null) unless small, enclosed forearm holes
 * have strong observed skin support. A repair returns a shallow mask copy with
 * fresh Uint8Array data and repairedPixels (the count changed in this call).
 * Inputs are never modified. Uint8 skin is >=128, not merely nonzero.
 */
export function repairForearmMask(mask, pose, view) {
  const { data, width, height } = mask ?? {};
  const { crop, planeW, planeH, depthRatio } = view ?? {};
  if (!(data instanceof Uint8Array) ||
      !Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width < 3 || height < 3 || data.length !== width * height ||
      !finite3(pose?.position) ||
      !["x", "y", "z"].every((key) => finite3(pose?.basis?.[key])) ||
      (pose.wristPosition !== undefined && !finite3(pose.wristPosition)) ||
      !positive(pose.unitsPerMm) || !positive(pose.wristMm) ||
      !positive(crop?.x) || !positive(crop?.y) ||
      !positive(planeW) || !positive(planeH) || !positive(depthRatio) ||
      (view.mirror !== undefined && typeof view.mirror !== "boolean")) return mask;

  const axes = [pose.basis.x, pose.basis.y, pose.basis.z];
  for (let i = 0; i < 3; i++) {
    if (Math.abs(Math.hypot(...axes[i]) - 1) > 0.1) return mask;
    for (let j = 0; j < i; j++) {
      if (Math.abs(axes[i].reduce((sum, v, k) => sum + v * axes[j][k], 0)) > 0.1) return mask;
    }
  }
  const scale = pose.unitsPerMm * pose.wristMm;
  const sx = (view.mirror ? -1 : 1) * planeW / (crop.x * width);
  const sy = -planeH / (crop.y * height);
  const alongX = pose.basis.y[0] / sx, alongY = pose.basis.y[1] / sy;
  const length = Math.hypot(alongX, alongY);
  if (!positive(scale) || !positive(length)) return mask;
  // Along points toward the fingers; t below instead points toward the elbow.
  const ax = alongX / length, ay = alongY / length, nx = -ay, ny = ax;
  const pixelSize = Math.hypot(nx * sx, ny * sy);
  const wx = nx * sx / pixelSize, wy = ny * sy / pixelSize;
  // Same roll/depth-aware projected width as fitObservedForearm.
  const fraction = Math.hypot(
    pose.basis.x[0] * wx + pose.basis.x[1] * wy,
    depthRatio * (pose.basis.z[0] * wx + pose.basis.z[1] * wy),
  );
  const W = scale * fraction / pixelSize;
  if (!Number.isFinite(W) || W < 6 || W > Math.min(width, height) ||
      fraction < 0.3) return mask;
  const anchor = pose.wristPosition ?? pose.position;
  let cx = width / 2 + anchor[0] / sx, cy = height / 2 + anchor[1] / sy;
  if (!pose.wristPosition) {
    // Legacy position is the watch center, .42 anatomical wrist widths behind
    // the joint. Undo that shift, not .42 of the roll-shrunken screen width.
    cx += alongX * scale * 0.42;
    cy += alongY * scale * 0.42;
  }
  const px = width / 2 + pose.position[0] / sx;
  const py = height / 2 + pose.position[1] / sy;
  if (![cx, cy, px, py].every(Number.isFinite) ||
      cx < 0 || cy < 0 || cx > width - 1 || cy > height - 1 ||
      px < 0 || py < 0 || px > width - 1 || py > height - 1) return mask;

  const near = 0.02 * W, far = 1.4 * W, side = 0.8 * W;
  const x0 = Math.max(0, Math.floor(cx - Math.max(ax * near, ax * far) - Math.abs(nx) * side));
  const x1 = Math.min(width - 1, Math.ceil(cx - Math.min(ax * near, ax * far) + Math.abs(nx) * side));
  const y0 = Math.max(0, Math.floor(cy - Math.max(ay * near, ay * far) - Math.abs(ny) * side));
  const y1 = Math.min(height - 1, Math.ceil(cy - Math.min(ay * near, ay * far) + Math.abs(ny) * side));
  const rw = x1 - x0 + 1, rh = y1 - y0 + 1, size = rw * rh;
  if (rw < 3 || rh < 3) return mask;
  // 0=outside ROI, 1=background, 2=unvisited foreground, 3=supported
  // foreground, 4=rejected foreground, 5=visited background.
  const cells = new Uint8Array(size), queue = new Int32Array(size);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx, dy = y - cy;
      const t = -dx * ax - dy * ay, s = dx * nx + dy * ny;
      if (t >= near && t <= far && Math.abs(s) <= side) {
        cells[(y - y0) * rw + x - x0] = data[y * width + x] >= 128 ? 2 : 1;
      }
    }
  }
  // A tiny floating ring is not an arm. Its observed foreground component must
  // span the longitudinal ROI and contain substantial actual skin, not repairs.
  for (let start = 0; start < size; start++) {
    if (cells[start] !== 2) continue;
    let count = 1, minT = Infinity, maxT = -Infinity;
    queue[0] = start; cells[start] = 4;
    for (let q = 0; q < count; q++) {
      const i = queue[q], x = i % rw, y = Math.floor(i / rw);
      const t = -(x + x0 - cx) * ax - (y + y0 - cy) * ay;
      minT = Math.min(minT, t); maxT = Math.max(maxT, t);
      for (let k = 0; k < 4; k++) {
        const xx = x + (k === 0 ? -1 : k === 1 ? 1 : 0);
        const yy = y + (k === 2 ? -1 : k === 3 ? 1 : 0);
        const j = yy * rw + xx;
        if (xx >= 0 && xx < rw && yy >= 0 && yy < rh && cells[j] === 2) {
          cells[j] = 4; queue[count++] = j;
        }
      }
    }
    if (count >= 0.65 * W * W && minT <= near + 2 && maxT >= far - 2) {
      for (let q = 0; q < count; q++) cells[queue[q]] = 3;
    }
  }
  // Require real, unclipped transverse boundaries at several forearm stations.
  // Taking the envelope tolerates interior holes, but never invents outer edges.
  for (const t of [0.15 * W, 0.7 * W, 1.25 * W]) {
    let first = Infinity, last = -Infinity;
    const extent = Math.ceil(side);
    for (let s = -extent; s <= extent; s++) {
      const x = Math.round(cx - ax * t + nx * s), y = Math.round(cy - ay * t + ny * s);
      if (x < 0 || x >= width || y < 0 || y >= height) return mask;
      if (data[y * width + x] >= 128) {
        first = Math.min(first, s); last = s;
      }
    }
    if (first <= -extent || last >= extent || last - first < 0.45 * W ||
        last - first > 1.45 * W || Math.abs((first + last) / 2) > 0.25 * W) return mask;
  }

  let repairedPixels = 0, output;
  for (let start = 0; start < size; start++) {
    if (cells[start] !== 1) continue;
    let count = 1, enclosed = true;
    let minX = rw, maxX = 0, minY = rh, maxY = 0;
    let minT = Infinity, maxT = -Infinity, minS = Infinity, maxS = -Infinity;
    queue[0] = start; cells[start] = 5;
    for (let q = 0; q < count; q++) {
      const i = queue[q], x = i % rw, y = Math.floor(i / rw);
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      const dx = x + x0 - cx, dy = y + y0 - cy;
      const t = -dx * ax - dy * ay, s = dx * nx + dy * ny;
      minT = Math.min(minT, t); maxT = Math.max(maxT, t);
      minS = Math.min(minS, s); maxS = Math.max(maxS, s);
      for (let yy = y - 1; yy <= y + 1; yy++) {
        for (let xx = x - 1; xx <= x + 1; xx++) {
          if (xx === x && yy === y) continue;
          if (xx < 0 || xx >= rw || yy < 0 || yy >= rh ||
              xx + x0 === 0 || xx + x0 === width - 1 ||
              yy + y0 === 0 || yy + y0 === height - 1) {
            enclosed = false; continue;
          }
          const j = yy * rw + xx, state = cells[j];
          if (state === 0 || state === 4) enclosed = false;
          if (state === 1) { cells[j] = 5; queue[count++] = j; }
        }
      }
    }
    if (!enclosed || count > 0.12 * W * W ||
        maxT - minT + 1 > 0.5 * W || maxS - minS + 1 > 0.5 * W) continue;
    // A thick observed skin collar rejects thin rings and holes crowding the
    // silhouette. Count ONLY original foreground; nearby repairs cannot help.
    const collar = Math.max(2, Math.ceil(0.08 * W));
    if (minX < collar || minY < collar || maxX + collar >= rw || maxY + collar >= rh) continue;
    let support = 0, area = 0;
    for (let y = minY - collar; y <= maxY + collar; y++) {
      for (let x = minX - collar; x <= maxX + collar; x++) {
        area++;
        if (cells[y * rw + x] === 3) support++;
      }
    }
    if (support < 0.85 * (area - count)) continue;
    output ??= data.slice();
    for (let q = 0; q < count; q++) {
      const i = queue[q];
      output[(Math.floor(i / rw) + y0) * width + i % rw + x0] = 255;
    }
    repairedPixels += count;
  }
  return repairedPixels ? { ...mask, data: output, repairedPixels } : mask;
}
