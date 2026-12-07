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
// 180-degree wrist pronation/supination without feedback-loop lockup.
export function createForearmState() {
  let flatRef = null;
  return {
    reset() { flatRef = null; },
    getReference() { return flatRef; },
    observeFlat(rawAxis, wrist, raySpan, wristSize, weight, now) {
      if (!rawAxis || !(raySpan > 0) || !(wristSize > 0) || !(weight > 0.05)) return;
      const ratio = clamp(wristSize / raySpan, 0.46, 0.70);
      if (!flatRef || now - flatRef.at > 2400) {
        flatRef = { axis: [...rawAxis], wrist: [...wrist], raySpan, wristSize, ratio, at: now };
        return;
      }
      const alpha = 0.45 * clamp(weight, 0, 1);
      const blended = unit(add(mul(flatRef.axis, 1 - alpha), mul(rawAxis, alpha))) || rawAxis;
      const nextRatio = clamp(ratio, flatRef.ratio * 0.85, flatRef.ratio * 1.16);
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

// How openly the palm triangle (wrist, index, pinky knuckles) faces the camera:
// 1 = flat dorsal/palmar view, 0 = edge-on. Shared by the pose estimate and the
// handedness lock so both judge "flat" identically.
export function palmFlatWeight(landmarks, { crop, mirror = false, planeW, planeH }) {
  if (![0, 5, 9, 17].every((i) => valid(landmarks?.[i]))) return 0;
  const project = (p) => {
    const [x, y] = imagePoint(p, crop, mirror);
    return [(x - 0.5) * planeW, (0.5 - y) * planeH, 0];
  };
  const wrist = project(landmarks[0]);
  const index = sub(project(landmarks[5]), wrist), pinky = sub(project(landmarks[17]), wrist);
  const middle = sub(project(landmarks[9]), wrist);
  const areaQuality = Math.abs(cross(index, pinky)[2]) / Math.max(length(index) * length(pinky), 1e-8);
  const flatness2D = length(sub(pinky, index)) / Math.max(length(middle), length(index), 1e-6);
  return smoothstep(0.48, 0.68, flatness2D) * smoothstep(0.18, 0.38, areaQuality);
}

export function estimateMobileWrist(hand, forearm, {
  crop, mirror = false, planeW, planeH, handedness = hand.handedness, anatomy = null,
  continuity = null, forearmState = null, now = 0, detectedHandedness = handedness,
}) {
  const lm = hand?.landmarks;
  if (![0, 5, 9, 17].every((i) => valid(lm?.[i]))) return null;
  // The 3D landmarks and the handedness label of one frame come from the same
  // network interpretation. On edge-on views the label can flicker; pairing the
  // locked label with the other interpretation's depth turns the watch upside
  // down, so the 3D frame is always built with the frame's own label. The locked
  // handedness still decides the 2D winding in unambiguous flat views below.
  const basis = wristBasis(hand.worldLandmarks, detectedHandedness, mirror, forearm?.world);
  if (!basis) return null;
  const project = (p) => {
    const [x, y] = imagePoint(p, crop, mirror);
    return [(x - 0.5) * planeW, (0.5 - y) * planeH, 0];
  };
  const wrist = project(lm[0]);
  const index = project(lm[5]);
  const middle = project(lm[9]);
  const pinky = project(lm[17]);
  const rawRing = valid(lm[13]) ? project(lm[13]) : null;

  const ray05 = length(sub(index, wrist));
  const ray09 = length(sub(middle, wrist));
  const ring = rawRing && length(sub(rawRing, wrist)) > ray09 * 0.45
    ? rawRing
    : add(mul(middle, 0.52), mul(pinky, 0.48));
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
  // Only override worldLandmarks depth sign when the 2D palm triangle is genuinely
  // flat and unambiguous; never carry a sticky sign flip into edge-on rotations.
  // A frame whose own label disagrees with the locked hand is a mid-turn flicker
  // far more often than a real change; its winding would be read with the wrong
  // hand, so such frames rely on their self-consistent 3D frame and continuity.
  const unambiguousFlat = detectedHandedness === handedness &&
    areaQuality > 0.36 && flatness2D > 0.50 && Math.abs(basis.z[2]) > 0.24;
  if (unambiguousFlat && imageDorsalZ * basis.z[2] < 0) {
    basis.x = mul(basis.x, -1);
    basis.z = mul(basis.z, -1);
  }

  // True central-fourth-ray carpal-forearm alignment:
  // In relaxed human posture, lm[0] sits slightly radially while the hand has
  // natural 10-15 deg ulnar posture, so mixing index (lm[5]) tilted the 12 o'clock
  // top of the watch back toward the elbow. The forearm shaft aligns along the
  // central-ulnar ray between middle (lm[9]) and ring (lm[13]), stabilized by
  // the perpendicular to the 5-17 metacarpal arch in flat views.
  const dorsalFacing = clamp(basis.z[2] / 0.45, -1, 1);
  const dorsalTarget = add(mul(middle, 0.64), mul(ring, 0.36));
  const palmarTarget = add(mul(middle, 0.38), mul(ring, 0.62));
  const sideTarget = add(mul(middle, 0.50), mul(ring, 0.50));
  const carpalTarget = dorsalFacing >= 0
    ? add(mul(sideTarget, 1 - dorsalFacing), mul(dorsalTarget, dorsalFacing))
    : add(mul(sideTarget, 1 + dorsalFacing), mul(palmarTarget, -dorsalFacing));

  let rawAlong = unit(sub(carpalTarget, wrist));
  if (rawAlong && flatWeight > 0.25 && span517 > 1e-4) {
    const knuckleSpan = sub(index, pinky);
    let knucklePerp = unit([-knuckleSpan[1], knuckleSpan[0], 0]);
    if (knucklePerp) {
      if (dot(knucklePerp, rawAlong) < 0) knucklePerp = mul(knucklePerp, -1);
      const archBlend = 0.20 * flatWeight;
      rawAlong = unit(add(mul(rawAlong, 1 - archBlend), mul(knucklePerp, archBlend))) || rawAlong;
    }
  }

  let along = rawAlong;
  if (forearm) {
    const arm = unit(sub(wrist, project(forearm.elbow)));
    if (arm) along = arm;
  } else if (forearmState && rawAlong) {
    const ref = forearmState.getReference();
    if (ref && now - ref.at <= 1800) {
      const cosDelta = dot(rawAlong, ref.axis);
      if (cosDelta > 0.78) {
        const perp = [-ref.axis[1], ref.axis[0], 0];
        const lateralShift = Math.abs(dot(sub(wrist, ref.wrist), perp)) / Math.max(ref.raySpan, 1e-4);
        const swingUnlock = Math.max(
          smoothstep(0.18, 0.52, lateralShift),
          smoothstep(0.95, 0.82, cosDelta),
        );
        const holdWeight = (1 - flatWeight) * (1 - swingUnlock) * 0.34;
        along = unit(add(mul(rawAlong, 1 - holdWeight), mul(ref.axis, holdWeight))) || rawAlong;
      }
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

    // Physical 2D projection bound: when 2D palm breadth is un-foreshortened,
    // keep the watch sitting flush on the wrist instead of tilting 20-35 deg.
    const refAspect = anatomy?.aspectRatio || 0.70;
    const cos2D = clamp((flatness2D - 0.18) / Math.max(refAspect - 0.18, 0.35), 0, 1);
    const rollFloor = 0.13 + 0.12 * (1 - flatWeight);
    const maxAbsSin = clamp(Math.sqrt(Math.max(0, 1 - cos2D * cos2D)) + rollFloor, rollFloor, 1);
    if (Math.abs(sinRoll) > maxAbsSin && Math.abs(cosRoll) > 0.22) {
      sinRoll = Math.sign(sinRoll) * maxAbsSin;
      cosRoll = Math.sign(cosRoll) * Math.sqrt(Math.max(0, 1 - sinRoll * sinRoll));
    }
    // Converse bound: a palm whose 2D breadth has collapsed is being seen
    // edge-on, whatever the depth network claims. Without this a blurred turning
    // hand reported "flat" 3D roll with a random facing sign, and the watch hung
    // below the wrist until the next flat view.
    const maxAbsCos = clamp(cos2D + 0.22, 0.22, 1);
    if (Math.abs(cosRoll) > maxAbsCos) {
      // Both roll signs of such a contradicted frame are noise (its 3D roll is
      // near zero). Which narrow edge faces the camera comes from the image
      // landmarks' own depth order of the index and little-finger knuckles, which
      // stayed correct where the world landmarks did not; the slight tilt toward
      // the camera keeps the side of the last pose instead of rocking per frame.
      const knuckleDepth = Number.isFinite(lm[5].z) && Number.isFinite(lm[17].z)
        ? (lm[17].z - lm[5].z) * (detectedHandedness === "Left" ? 1 : -1) * (mirror ? -1 : 1) : 0;
      const recent = continuity?.z && Number.isFinite(continuity.at) &&
        now >= continuity.at && now - continuity.at <= 400 && Math.abs(continuity.z[2]) > 0.05;
      cosRoll = (recent ? Math.sign(continuity.z[2]) : Math.sign(cosRoll) || 1) * maxAbsCos;
      sinRoll = (Math.abs(knuckleDepth) > 0.03 ? Math.sign(knuckleDepth) : Math.sign(sinRoll) || 1) *
        Math.sqrt(Math.max(0, 1 - cosRoll * cosRoll));
    }

    const x = add(mul(across, cosRoll), [0, 0, sinRoll]);
    const z = unit(cross(x, along));
    if (!z) return null;
    basis.x = x;
    basis.y = [...along];
    basis.z = z;
    let flipStreak = 0;
    if (unambiguousFlat && Math.abs(basis.z[2]) > 0.24 && imageDorsalZ * basis.z[2] < 0) {
      basis.x = mul(basis.x, -1);
      basis.z = mul(basis.z, -1);
    } else if (!unambiguousFlat && continuity?.x && continuity?.z &&
        Number.isFinite(continuity.at) && now >= continuity.at && now - continuity.at <= 400) {
      const cosStep = 0.5 * (dot(continuity.x, basis.x) + dot(continuity.z, basis.z));
      // Bridge brief 180-degree depth glitches, but never let one bad frame pin
      // the opposite branch: sustained disagreement means the measurement is right.
      if (cosStep < -0.25) {
        flipStreak = (continuity.flipStreak || 0) + 1;
        if (flipStreak < 5) {
          basis.x = mul(basis.x, -1);
          basis.z = mul(basis.z, -1);
        } else {
          flipStreak = 0;
        }
      }
    }
    if (continuity) continuity.flipStreak = flipStreak;
  }
  if (continuity) {
    continuity.x = [...basis.x];
    continuity.z = [...basis.z];
    continuity.normal = [...basis.z];
    continuity.at = now;
  }

  // Metric-drift-free 2D anatomical carpal neck sizing:
  const wa0 = xyz(hand.worldLandmarks[0]), wb9 = xyz(hand.worldLandmarks[9]);
  const worldDist09 = Math.max(length(sub(wa0, wb9)), 1e-6);
  const proj09 = clamp(Math.hypot(wa0[0] - wb9[0], wa0[1] - wb9[1]) / worldDist09, 0.85, 1);

  const aspect = anatomy?.aspectRatio || 0.70;
  const flatWristSize = span517 * 0.79;
  const axialWristSize = (raySpan / proj09) * (aspect * 0.79);
  let wristSize = axialWristSize * (1 - flatWeight * 0.8) + flatWristSize * (flatWeight * 0.8);

  if (forearmState) {
    const observeQuality = flatWeight * smoothstep(0.50, 0.80, Math.abs(basis.z[2]));
    if (observeQuality > 0.12 && rawAlong) {
      forearmState.observeFlat(rawAlong, wrist, raySpan, wristSize, observeQuality, now);
    }
    const ref = forearmState.getReference();
    if (ref && now - ref.at <= 4500) {
      const expectedSize = ref.ratio * raySpan;
      const sideBlend = (1 - observeQuality) * 0.82;
      wristSize = wristSize * (1 - sideBlend) + expectedSize * sideBlend;
    }
  }

  // Seen from the palm, the knuckle row sits behind the hand and projects
  // narrower than the wrist it belongs to, which left bare skin beside the strap.
  wristSize *= 1 + 0.15 * smoothstep(0.30, 0.80, -basis.z[2]);

  const wristMm = anatomy?.wristMm || CANONICAL_WRIST_MM;
  const unitsPerMm = wristSize / wristMm;

  // Snug radial seating (-3.5% along dial normal) seats rigid casebacks flush
  // on the dorsal wrist. In side profiles the wrist landmark lies toward the
  // palmar edge, so the loop is lifted dorsally there instead of hanging below.
  const profile = smoothstep(0.55, 0.95, Math.hypot(basis.z[0], basis.z[1]));
  const radialSeat = mul([basis.z[0], basis.z[1], 0], wristSize * (0.115 * profile - 0.035));
  const centeredWrist = add(wrist, radialSeat);
  const shift = wristSize * 0.41 * Math.hypot(basis.y[0], basis.y[1]);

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
