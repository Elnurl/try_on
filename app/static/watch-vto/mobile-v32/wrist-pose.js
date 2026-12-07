import { clamp, imagePoint, wristBasis } from "../wrist-math.js?v=28";

const add = (a, b) => a.map((v, i) => v + b[i]);
const sub = (a, b) => a.map((v, i) => v - b[i]);
const mul = (a, s) => a.map((v) => v * s);
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const length = (a) => Math.hypot(...a);
const unit = (a) => length(a) > 1e-7 ? mul(a, 1 / length(a)) : null;
const xyz = (p) => [p.x, -p.y, -p.z];
const valid = (p) => p && [p.x, p.y, p.z].every(Number.isFinite);
const PALM_SEGMENTS = [[0, 9], [5, 17], [0, 5], [0, 17]];
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

// Learn bone lengths only from broad, unambiguous views so foreshortened side
// poses cannot lock in an artificially narrow palm-to-ray ratio.
export function createMobileAnatomy() {
  const samples = [];
  return {
    update(hand, { crop = { x: 1, y: 1 }, planeW = 1, planeH = 1 } = {}) {
      const lm = hand?.landmarks;
      if (samples.length < 14 && [0, 5, 9, 17].every((i) => valid(hand.worldLandmarks?.[i]) && valid(lm?.[i]))) {
        const sx = planeW / crop.x, sy = planeH / crop.y;
        const dist2 = (a, b) => Math.hypot((lm[a].x - lm[b].x) * sx, (lm[a].y - lm[b].y) * sy);
        const span = dist2(5, 17);
        const ray = Math.max(dist2(0, 9), dist2(0, 5), 1e-6);
        const flatness = span / ray;
        const ix = (lm[5].x - lm[0].x) * sx, iy = -(lm[5].y - lm[0].y) * sy;
        const px = (lm[17].x - lm[0].x) * sx, py = -(lm[17].y - lm[0].y) * sy;
        const areaQuality = Math.abs(ix * py - iy * px) / Math.max(Math.hypot(ix, iy) * Math.hypot(px, py), 1e-8);
        if (flatness >= 0.52 && areaQuality >= 0.28) {
          const lengths = PALM_SEGMENTS.map(([a, b]) =>
            length(sub(xyz(hand.worldLandmarks[a]), xyz(hand.worldLandmarks[b]))) * 1000);
          if (lengths.every((v) => v > 20 && v < 160)) samples.push(lengths);
        }
      }
      if (!samples.length) return null;
      const lengths = PALM_SEGMENTS.map((_, i) => median(samples.map((s) => s[i])));
      return { lengths, palmMm: lengths[1] };
    },
  };
}

// Stabilize forearm axis and wrist scale across 180-degree pronation/supination.
export function createForearmState() {
  let flatRef = null;
  return {
    reset() { flatRef = null; },
    getReference() { return flatRef; },
    observeFlat(axis, wrist, raySpan, wristSize, now) {
      if (!axis || !(raySpan > 0) || !(wristSize > 0)) return;
      const ratio = wristSize / raySpan;
      if (!flatRef || now - flatRef.at > 8000) {
        flatRef = { axis: [...axis], wrist: [...wrist], raySpan, wristSize, ratio, at: now };
        return;
      }
      const alpha = 0.25;
      const blended = unit(add(mul(flatRef.axis, 1 - alpha), mul(axis, alpha))) || axis;
      const nextRatio = clamp(ratio, flatRef.ratio * 0.78, flatRef.ratio * 1.28);
      flatRef = {
        axis: blended,
        wrist: add(mul(flatRef.wrist, 1 - alpha), mul(wrist, alpha)),
        raySpan: flatRef.raySpan * (1 - alpha) + raySpan * alpha,
        wristSize: flatRef.wristSize * (1 - alpha) + wristSize * alpha,
        ratio: flatRef.ratio * (1 - alpha) + nextRatio * alpha,
        at: now,
      };
    },
  };
}

export function estimateMobileWrist(hand, forearm, {
  crop, mirror = false, planeW, planeH, handedness = hand.handedness, anatomy = null,
  continuity = null, forearmState = null, now = 0,
}) {
  const lm = hand?.landmarks;
  if (![0, 5, 9, 17].every((i) => valid(lm?.[i]))) return null;
  const basis = wristBasis(hand.worldLandmarks, handedness, mirror, forearm?.world);
  if (!basis) return null;
  const project = (p) => {
    const [x, y] = imagePoint(p, crop, mirror);
    return [(x - 0.5) * planeW, (0.5 - y) * planeH, 0];
  };
  const wrist = project(lm[0]);
  const index = project(lm[5]);
  const middle = project(lm[9]);
  const pinky = project(lm[17]);

  const ray05 = length(sub(index, wrist));
  const ray09 = length(sub(middle, wrist));
  const ray017 = length(sub(pinky, wrist));
  const span517 = length(sub(pinky, index));
  const raySpan = Math.max(ray09, 0.25 * ray05 + 0.5 * ray09 + 0.25 * ray017);
  if (!(raySpan > 1e-5)) return null;

  const imageIndex = sub(index, wrist), imagePinky = sub(pinky, wrist);
  const signedArea = cross(imageIndex, imagePinky)[2];
  const areaQuality = Math.abs(signedArea) / Math.max(length(imageIndex) * length(imagePinky), 1e-8);
  const flatness2D = span517 / Math.max(ray09, ray05, 1e-6);
  const flatWeight = clamp((flatness2D - 0.54) / 0.16, 0, 1) * clamp((areaQuality - 0.22) / 0.18, 0, 1);

  const imageDorsalZ = signedArea * (handedness === "Left" ? 1 : -1) * (mirror ? -1 : 1);
  let normalSign = continuity?.normalSign ?? 1;
  if (!continuity || (areaQuality > 0.3 && Math.abs(basis.z[2]) > 0.08)) {
    normalSign = imageDorsalZ * basis.z[2] < 0 && areaQuality > 0.25 ? -1 : 1;
  }
  if (normalSign < 0) {
    basis.x = mul(basis.x, -1);
    basis.z = mul(basis.z, -1);
  }

  // In flat views, 0->9 tracks the forearm shaft directly. In side views,
  // radial knuckles (5, 9) arch upward toward the back of the hand while the
  // ulnar side (9-17 midpoint / pinky) and recent flat axis follow the forearm.
  const ulnarTarget = add(mul(middle, 0.42), mul(pinky, 0.58));
  const blendedTarget = add(mul(ulnarTarget, 1 - flatWeight), mul(middle, flatWeight));
  let along = unit(sub(blendedTarget, wrist));
  if (forearm) {
    const arm = unit(sub(wrist, project(forearm.elbow)));
    if (arm) along = arm;
  } else if (forearmState) {
    const ref = forearmState.getReference();
    if (ref && now - ref.at <= 8000 && along && dot(along, ref.axis) > 0.4) {
      const perp = [-ref.axis[1], ref.axis[0], 0];
      const lateralShift = Math.abs(dot(sub(wrist, ref.wrist), perp)) / Math.max(ref.raySpan, 1e-4);
      const swingUnlock = clamp((lateralShift - 0.22) / 0.45, 0, 1);
      const holdWeight = (1 - flatWeight) * (1 - swingUnlock) * 0.88;
      along = unit(add(mul(along, 1 - holdWeight), mul(ref.axis, holdWeight))) || along;
    }
  }
  if (!along) return null;

  if (Math.hypot(basis.y[0], basis.y[1]) > 0.15) {
    const angle = Math.atan2(along[1], along[0]) - Math.atan2(basis.y[1], basis.y[0]);
    const c = Math.cos(angle), s = Math.sin(angle);
    for (const axis of ["x", "y", "z"]) {
      const [x, y, z] = basis[axis];
      basis[axis] = [c * x - s * y, s * x + c * y, z];
    }
  }
  const measuredForearm = forearm?.world?.length === 2 && forearm.world.every(valid);
  if (!measuredForearm) {
    const across = [along[1], -along[0], 0];
    const cosine = dot(basis.x, across) + basis.z[2];
    const sine = basis.x[2] - dot(basis.z, across);
    const magnitude = Math.hypot(cosine, sine);
    if (magnitude < 1e-7) return null;
    const x = add(mul(across, cosine / magnitude), [0, 0, sine / magnitude]);
    const z = unit(cross(x, along));
    if (!z) return null;
    basis.x = x;
    basis.y = [...along];
    basis.z = z;
    if (areaQuality > 0.25 && Math.abs(basis.z[2]) > 0.08 && imageDorsalZ * basis.z[2] < 0) {
      basis.x = mul(basis.x, -1);
      basis.z = mul(basis.z, -1);
      normalSign *= -1;
    }
  }
  if (continuity) {
    if (areaQuality < 0.2 && continuity.normal && dot(basis.z, continuity.normal) < 0) {
      basis.x = mul(basis.x, -1);
      basis.z = mul(basis.z, -1);
      normalSign *= -1;
    }
    continuity.normalSign = normalSign;
    continuity.normal = [...basis.z];
  }

  // Central metacarpal 0->9 stays extended during forearm pronation/supination,
  // whereas transverse knuckle breadth 5->17 and outer rays foreshorten faster
  // than worldLandmarks Z predicts.
  const candidates = PALM_SEGMENTS.map(([a, b], i) => {
    const wa = xyz(hand.worldLandmarks[a]);
    const wb = xyz(hand.worldLandmarks[b]);
    const distance = length(sub(wa, wb));
    const projectedFraction = Math.hypot(wa[0] - wb[0], wa[1] - wb[1]) / distance;
    const imageDistance = length(sub(project(lm[a]), project(lm[b])));
    const referenceMm = anatomy?.lengths[i] || distance * 1000;
    return { scale: imageDistance / (referenceMm * projectedFraction), weight: projectedFraction ** 2, segment: i };
  }).filter((v) => Number.isFinite(v.scale) && v.scale > 0 && v.weight > 0.45 ** 2);
  if (!candidates.length) return null;
  const sorted = [...candidates].sort((a, b) => a.scale - b.scale);
  const totalWeight = sorted.reduce((s, c) => s + c.weight, 0);
  let cumulative = 0;
  const medianScale = sorted.find((candidate) => {
    cumulative += candidate.weight;
    return cumulative >= totalWeight / 2;
  }).scale;
  const central = candidates.find((c) => c.segment === 0);
  const axialScale = central ? Math.max(medianScale, central.scale * 0.96) : medianScale;
  const breadth = candidates.find((candidate) => candidate.segment === 1);
  const breadthWeight = breadth
    ? clamp((Math.sqrt(breadth.weight) - 0.45) / 0.3, 0, 1) * flatWeight
    : 0;
  let unitsPerMm = axialScale * (1 - breadthWeight) + (breadth?.scale || axialScale) * breadthWeight;

  // Landmarks 5 and 17 are joint centers inside the knuckles, not outer palm
  // skin edges; ~0.86x their center-to-center span matches outer wrist breadth.
  const rawRay09Mm = anatomy?.lengths[0] || length(sub(xyz(hand.worldLandmarks[0]), xyz(hand.worldLandmarks[9]))) * 1000;
  const rawPalmMm = anatomy?.palmMm || length(sub(xyz(hand.worldLandmarks[5]), xyz(hand.worldLandmarks[17]))) * 1000;
  const palmMm = anatomy ? rawPalmMm : clamp(rawPalmMm, rawRay09Mm * 0.66, rawRay09Mm * 0.80);
  const wristMm = clamp(palmMm * 0.86, 42, 85);

  if (forearmState) {
    if (flatWeight >= 0.52 && Math.abs(basis.z[2]) >= 0.68) {
      forearmState.observeFlat(along, wrist, raySpan, unitsPerMm * wristMm, now);
    } else {
      const ref = forearmState.getReference();
      if (ref && now - ref.at <= 8000) {
        const distanceScale = clamp(raySpan / Math.max(ref.raySpan, 1e-4), 0.65, 1.65);
        const expectedSize = ref.wristSize * distanceScale;
        const sideBlend = (1 - flatWeight) * 0.85;
        const blendedSize = (unitsPerMm * wristMm) * (1 - sideBlend) + expectedSize * sideBlend;
        unitsPerMm = blendedSize / wristMm;
      }
    }
  }

  const wristSize = wristMm * unitsPerMm;
  const shift = wristSize * 0.42 * Math.hypot(basis.y[0], basis.y[1]);
  const sideFactor = 1 - clamp(Math.abs(basis.z[2]) / 0.75, 0, 1);
  const dorsalCentering = mul([basis.z[0], basis.z[1], 0], wristSize * 0.08 * sideFactor);
  const centeredWrist = add(wrist, dorsalCentering);

  return {
    position: sub(centeredWrist, mul(along, shift)),
    basis,
    unitsPerMm,
    wristMm,
    measuredForearm,
    wristPosition: centeredWrist,
    flatWeight,
  };
}
