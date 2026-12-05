// Pixel-space measurements of an observed skin mask; no anatomical shape model.
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const finitePair = (p) => p?.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
const clamp01 = (x) => Math.max(0, Math.min(1, x));

/**
 * Measure local forearm skin in an unmirrored, uncropped mask coordinate system.
 * Pixel centers are integer coordinates. `along` points toward the fingers.
 * Uint8Array uses >=128; Float32Array uses >=0.5. Inputs are never modified.
 * Returns null for absent, truncated, implausible or locally ambiguous evidence.
 */
export function measureForearm(mask, width, height, options) {
  const { center, along, expectedWidth: expected } = options ?? {};
  if (!(mask instanceof Uint8Array || mask instanceof Float32Array) ||
      !Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width < 3 || height < 3 || mask.length !== width * height ||
      !finitePair(center) || !finitePair(along) ||
      !Number.isFinite(expected) || expected < 3 ||
      expected > Math.hypot(width, height) ||
      center[0] < 0 || center[0] > width - 1 ||
      center[1] < 0 || center[1] > height - 1) return null;
  const length = Math.hypot(...along);
  if (!Number.isFinite(length) || length < 1e-8) return null;
  const initialAlong = along.map((v) => v / length);
  const threshold = mask instanceof Float32Array ? 0.5 : 128;
  const inside = (x, y) => x >= 0 && y >= 0 && x <= width - 1 && y <= height - 1;
  const skin = (x, y) => inside(x, y) &&
    mask[Math.round(y) * width + Math.round(x)] >= threshold;
  const supportedSkin = (x, y) => {
    if (skin(x, y)) return true;
    // A single missed interior pixel must not split an otherwise observed arm
    // into two runs. Require observed skin on all four sides; never bridge an
    // edge, a gap between arms, or alter the mask used by the renderer.
    const ix = Math.round(x), iy = Math.round(y);
    return skin(ix - 1, iy) && skin(ix + 1, iy) &&
      skin(ix, iy - 1) && skin(ix, iy + 1);
  };
  const offsets = [-0.4, -0.2, 0, 0.2, 0.4];
  const step = 0.5;

  function sections(origin, direction, preliminary) {
    const perpendicular = [-direction[1], direction[0]];
    const slices = [];
    for (const fraction of offsets) {
      const t = fraction * expected;
      const p = [origin[0] + direction[0] * t, origin[1] + direction[1] * t];
      if (!inside(...p)) return null;
      // Scan runs, not a foreground bounding box: unrelated skin cannot inflate
      // a cross-section across an intervening background gap.
      const extent = Math.ceil(2.2 * expected / step) * step;
      const runs = [];
      let start = null;
      for (let s = -extent; s <= extent + step; s += step) {
        const x = p[0] + perpendicular[0] * s;
        const y = p[1] + perpendicular[1] * s;
        const foreground = s <= extent && supportedSkin(x, y);
        if (foreground && start === null) start = s;
        if (!foreground && start !== null) {
          const end = s - step;
          const mid = (start + end) / 2;
          const span = end - start + step;
          const distance = start > 0 ? start : end < 0 ? -end : 0;
          if (distance <= Math.max(1, 0.22 * expected) &&
              span >= 0.45 * expected) {
            // Both edges must be observed background inside the image, never
            // an image edge or the artificial end of this local scan.
            const before = [p[0] + perpendicular[0] * (start - step),
              p[1] + perpendicular[1] * (start - step)];
            if (start <= -extent || s > extent ||
                !inside(...before) || !inside(x, y)) return null;
            runs.push({ t, mid, width: span });
          }
          start = null;
        }
      }
      if (runs.length !== 1) return null;
      const run = runs[0];
      if (run.width > (preliminary ? 2.8 : 1.9) * expected ||
          Math.abs(run.mid) > 0.55 * expected + (preliminary ? Math.abs(t) : 0)) return null;
      slices.push(run);
    }
    return { slices, perpendicular };
  }

  function fit(slices) {
    const mean = slices.reduce((sum, s) => sum + s.mid, 0) / slices.length;
    const slope = slices.reduce((sum, s) => sum + s.t * (s.mid - mean), 0) /
      slices.reduce((sum, s) => sum + s.t * s.t, 0);
    const residual = Math.max(...slices.map((s) => Math.abs(s.mid - mean - slope * s.t)));
    return { mean, slope, residual };
  }

  const first = sections(center, initialAlong, true);
  if (!first) return null;
  const axis = fit(first.slices);
  if (axis.residual > Math.max(1.5, expected * 0.1)) return null;
  const refinedCenter = center.map((v, i) => v + first.perpendicular[i] * axis.mean);
  const rawDirection = initialAlong.map((v, i) => v + first.perpendicular[i] * axis.slope);
  const directionLength = Math.hypot(...rawDirection);
  const direction = rawDirection.map((v) => v / directionLength);
  const second = sections(refinedCenter, direction, false);
  if (!second) return null;
  const finalFit = fit(second.slices);
  const resultCenter = refinedCenter.map((v, i) => v + second.perpendicular[i] * finalFit.mean);
  const displacement = Math.hypot(resultCenter[0] - center[0], resultCenter[1] - center[1]);
  if (displacement > 0.5 * expected ||
      finalFit.residual > Math.max(1.5, expected * 0.08)) return null;

  const widths = second.slices.map((s) => s.width);
  const measuredWidth = median(widths);
  const widthSlope = second.slices.reduce((sum, s) => sum + s.t * s.width, 0) /
    second.slices.reduce((sum, s) => sum + s.t * s.t, 0);
  const meanWidth = widths.reduce((a, b) => a + b, 0) / widths.length;
  const widthResidual = Math.max(...second.slices.map((s) =>
    Math.abs(s.width - meanWidth - widthSlope * s.t)));
  if (Math.max(...widths) / Math.min(...widths) > 1.8 ||
      widthResidual > Math.max(2, 0.14 * expected)) return null;

  // Dense longitudinal support prevents disconnected blobs at the five sample
  // positions from masquerading as one arm. Small segmentation holes are OK.
  let gap = 0;
  for (let t = -0.4 * expected; t <= 0.4 * expected; t += step) {
    const lateral = finalFit.mean + finalFit.slope * t;
    const x = refinedCenter[0] + direction[0] * t + second.perpendicular[0] * lateral;
    const y = refinedCenter[1] + direction[1] * t + second.perpendicular[1] * lateral;
    gap = supportedSkin(x, y) ? 0 : gap + step;
    if (gap > Math.max(1, 0.04 * expected)) return null;
  }
  const finalDirection = direction.map((v, i) => v + second.perpendicular[i] * finalFit.slope);
  const norm = Math.hypot(...finalDirection);
  const confidence = clamp01(1 - 0.25 * displacement / expected -
    1.5 * finalFit.residual / expected - widthResidual / expected -
    0.15 * Math.abs(measuredWidth / expected - 1));
  return {
    center: resultCenter,
    along: finalDirection.map((v) => v / norm),
    width: measuredWidth,
    widthSlope,
    confidence,
  };
}
