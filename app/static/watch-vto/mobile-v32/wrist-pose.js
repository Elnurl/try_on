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
const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const CANONICAL_WRIST_MM = 56;

// Calibrate stable 2D palm-to-metacarpal aspect ratio from genuinely flat views
// without relying on MediaPipe's fluctuating worldLandmarks metric scale.
export function createMobileAnatomy() {
  const ratios = [];
  return {
    update(hand, { crop = { x: 1, y: 1 }, planeW = 1, planeH = 1 } = {}) {
      const lm = hand?.landmarks;
      if (ratios.length < 16 && [0, 5, 9, 17].every((i) => valid(hand.worldLandmarks?.[i]) && valid(lm?.[i]))) {
        const sx = planeW / crop.x, sy = planeH / crop.y;
        const dist2 = (a, b) => Math.hypot((lm[a].x - lm[b].x) * sx, (lm[a].y - lm[b].y) * sy);
        const span = dist2(5, 17);
        const ray09 = dist2(0, 9);
        const flatness = span / Math.max(ray09, dist2(0, 5), 1e-6);
        const ix = (lm[5].x - lm[0].x) * sx, iy = -(lm[5].y - lm[0].y) * sy;
        const px = (lm[17].x - lm[0].x) * sx, py = -(lm[17].y - lm[0].y) * sy;
        const areaQuality = Math.abs(ix * py - iy * px) / Math.max(Math.hypot(ix, iy) * Math.hypot(px, py), 1e-8);
        if (flatness >= 0.60 && flatness <= 0.86 && areaQuality >= 0.34 && ray09 > 1e-5) {
          ratios.push(span / ray09);
        }
      }
      if (!ratios.length) return null;
      const aspectRatio = clamp(median(ratios), 0.64, 0.80);
      return { aspectRatio, wristMm: CANONICAL_WRIST_MM };
    },
  };
}

// Preserve forearm shaft direction and 2D wrist-to-ray ratio smoothly across
// 180-degree wrist pronation/supination without hard threshold jumps.
export function createForearmState() {
  let flatRef = null;
  return {
    reset() { flatRef = null; },
    getReference() { return flatRef; },
    observeFlat(axis, wrist, raySpan, wristSize, weight, now) {
      if (!axis || !(raySpan > 0) || !(wristSize > 0) || !(weight > 0.05)) return;
      const ratio = clamp(wristSize / raySpan, 0.48, 0.72);
      if (!flatRef || now - flatRef.at > 8000) {
        flatRef = { axis: [...axis], wrist: [...wrist], raySpan, wristSize, ratio, at: now };
        return;
      }
      const alpha = 0.22 * clamp(weight, 0, 1);
      const blended = unit(add(mul(flatRef.axis, 1 - alpha), mul(axis, alpha))) || axis;
      const nextRatio = clamp(ratio, flatRef.ratio * 0.84, flatRef.ratio * 1.18);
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
  const ring = valid(lm[13]) ? project(lm[13]) : add(mul(middle, 0.5), mul(project(lm[17]), 0.5));
  const pinky = project(lm[17]);

  const ray05 = length(sub(index, wrist));
  const ray09 = length(sub(middle, wrist));
  const ray013 = length(sub(ring, wrist));
  const span517 = length(sub(pinky, index));
  const raySpan = Math.max(ray09, 0.55 * ray09 + 0.45 * ray013);
  if (!(raySpan > 1e-5)) return null;

  const imageIndex = sub(index, wrist), imagePinky = sub(pinky, wrist);
  const signedArea = cross(imageIndex, imagePinky)[2];
  const areaQuality = Math.abs(signedArea) / Math.max(length(imageIndex) * length(imagePinky), 1e-8);
  const flatness2D = span517 / Math.max(ray09, ray05, 1e-6);
  const flatWeight = smoothstep(0.48, 0.68, flatness2D) * smoothstep(0.18, 0.38, areaQuality);

  const imageDorsalZ = signedArea * (handedness === "Left" ? 1 : -1) * (mirror ? -1 : 1);
  let normalSign = continuity?.normalSign ?? 1;
  if (!continuity || (areaQuality > 0.28 && Math.abs(basis.z[2]) > 0.08)) {
    normalSign = imageDorsalZ * basis.z[2] < 0 && areaQuality > 0.24 ? -1 : 1;
  }
  if (normalSign < 0) {
    basis.x = mul(basis.x, -1);
    basis.z = mul(basis.z, -1);
  }

  // Anatomical carpal-forearm shaft alignment:
  // - Dorsal view: lm[0] sits slightly ulnarly; forearm shaft aligns between lm[9] and lm[5].
  // - Palmar view: thumb/index splay radially from the carpal tunnel; forearm shaft aligns between lm[9] and lm[13].
  // - Side view: central-ulnar blend avoids dorsal knuckle arch of lm[5]/lm[9].
  const dorsalFacing = clamp(basis.z[2] / 0.45, -1, 1);
  const dorsalTarget = add(mul(middle, 0.56), mul(index, 0.44));
  const palmarTarget = add(mul(middle, 0.22), mul(ring, 0.78));
  const sideTarget = add(mul(middle, 0.45), mul(ring, 0.55));
  const carpalTarget = dorsalFacing >= 0
    ? add(mul(sideTarget, 1 - dorsalFacing), mul(dorsalTarget, dorsalFacing))
    : add(mul(sideTarget, 1 + dorsalFacing), mul(palmarTarget, -dorsalFacing));

  let along = unit(sub(carpalTarget, wrist));
  if (forearm) {
    const arm = unit(sub(wrist, project(forearm.elbow)));
    if (arm) along = arm;
  } else if (forearmState) {
    const ref = forearmState.getReference();
    if (ref && now - ref.at <= 8000 && along && dot(along, ref.axis) > 0.45) {
      const perp = [-ref.axis[1], ref.axis[0], 0];
      const lateralShift = Math.abs(dot(sub(wrist, ref.wrist), perp)) / Math.max(ref.raySpan, 1e-4);
      const swingUnlock = smoothstep(0.20, 0.65, lateralShift);
      const holdWeight = (1 - flatWeight * 0.85) * (1 - swingUnlock) * 0.86;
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
    let cosRoll = cosine / magnitude;
    let sinRoll = sine / magnitude;

    // Physical 2D projection bound: when 2D palm breadth is fully un-foreshortened,
    // prevent monocular worldLandmarks Z noise from hallucinating a 35-45 deg roll.
    const refAspect = anatomy?.aspectRatio || 0.70;
    const cos2D = clamp((flatness2D - 0.18) / Math.max(refAspect - 0.18, 0.35), 0, 1);
    const maxAbsSin = clamp(Math.sqrt(Math.max(0, 1 - cos2D * cos2D)) + 0.24, 0.24, 1);
    if (Math.abs(sinRoll) > maxAbsSin && Math.abs(cosRoll) > 0.22) {
      sinRoll = Math.sign(sinRoll) * maxAbsSin;
      cosRoll = Math.sign(cosRoll) * Math.sqrt(Math.max(0, 1 - sinRoll * sinRoll));
    }

    const x = add(mul(across, cosRoll), [0, 0, sinRoll]);
    const z = unit(cross(x, along));
    if (!z) return null;
    basis.x = x;
    basis.y = [...along];
    basis.z = z;
    if (areaQuality > 0.24 && Math.abs(basis.z[2]) > 0.08 && imageDorsalZ * basis.z[2] < 0) {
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

  // Metric-drift-free 2D anatomical wrist sizing:
  // MediaPipe worldLandmarks shrinks its metric hand size by ~30-40% between
  // palm-up and dorsal views of the exact same hand, inflating dorsal watches.
  // Computing wrist breadth directly in 2D image coordinates keeps dorsal, side,
  // and palmar views consistent and jitter-free.
  const wa0 = xyz(hand.worldLandmarks[0]), wb9 = xyz(hand.worldLandmarks[9]);
  const worldDist09 = Math.max(length(sub(wa0, wb9)), 1e-6);
  const proj09 = clamp(Math.hypot(wa0[0] - wb9[0], wa0[1] - wb9[1]) / worldDist09, 0.85, 1);

  const aspect = anatomy?.aspectRatio || 0.70;
  const flatWristSize = span517 * 0.82;
  const axialWristSize = (raySpan / proj09) * (aspect * 0.82);
  let wristSize = axialWristSize * (1 - flatWeight * 0.8) + flatWristSize * (flatWeight * 0.8);

  if (forearmState) {
    const observeQuality = flatWeight * smoothstep(0.55, 0.82, Math.abs(basis.z[2]));
    if (observeQuality > 0.15) {
      forearmState.observeFlat(along, wrist, raySpan, wristSize, observeQuality, now);
    }
    const ref = forearmState.getReference();
    if (ref && now - ref.at <= 8000) {
      const expectedSize = ref.ratio * raySpan;
      const sideBlend = (1 - observeQuality) * 0.82;
      wristSize = wristSize * (1 - sideBlend) + expectedSize * sideBlend;
    }
  }

  const wristMm = anatomy?.wristMm || CANONICAL_WRIST_MM;
  const unitsPerMm = wristSize / wristMm;

  // Snug radial seating (-3.8% along dial normal) seats flat rigid casebacks
  // onto the curved wrist instead of floating above the skin in side/oblique views.
  const radialSeat = mul([basis.z[0], basis.z[1], 0], -wristSize * 0.038);
  const centeredWrist = add(wrist, radialSeat);
  const shift = wristSize * 0.42 * Math.hypot(basis.y[0], basis.y[1]);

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
