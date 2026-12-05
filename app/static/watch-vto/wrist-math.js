// Camera-independent geometry. Input coordinates are unmirrored MediaPipe data.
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
export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const PALM_SEGMENTS = [[0, 9], [5, 17], [0, 5], [0, 17]];
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

// Bone lengths do not change as a fist opens/closes. Learn them briefly, then
// keep them fixed instead of letting per-frame world-model drift resize a watch.
export function createAnatomyCalibration() {
  const samples = [];
  return {
    update(hand) {
      if (samples.length < 12 && [0, 5, 9, 17].every((i) => valid(hand.worldLandmarks?.[i]))) {
        const lengths = PALM_SEGMENTS.map(([a, b]) =>
          length(sub(xyz(hand.worldLandmarks[a]), xyz(hand.worldLandmarks[b]))) * 1000);
        if (lengths.every((v) => v > 20 && v < 160)) samples.push(lengths);
      }
      if (!samples.length) return null;
      const lengths = PALM_SEGMENTS.map((_, i) => median(samples.map((s) => s[i])));
      return { lengths, palmMm: lengths[1] };
    },
  };
}

export function coverTransform(videoW, videoH, viewW, viewH) {
  const scale = Math.max(viewW / videoW, viewH / videoH);
  return { x: viewW / (videoW * scale), y: viewH / (videoH * scale) };
}

export function imagePoint(p, crop, mirror = false) {
  const x = (p.x - 0.5) / crop.x;
  return [(mirror ? -x : x) + 0.5, (p.y - 0.5) / crop.y + 0.5];
}

// Reflection is applied to observations, then the third axis is reconstructed.
// Negating only a quaternion axis would introduce an invalid (left-handed) frame.
export function wristBasis(world, handedness, mirror = false, forearmWorld = null) {
  if (![0, 5, 9, 17].every((i) => valid(world?.[i]))) return null;
  const wrist = xyz(world[0]);
  const index = sub(xyz(world[5]), wrist);
  const pinky = sub(xyz(world[17]), wrist);
  let y = unit(sub(xyz(world[9]), wrist));
  let z = unit(cross(index, pinky));
  if (!y || !z) return null;
  // Right-hand index×pinky points toward the palm, not the watch face.
  z = mul(z, handedness === "Left" ? 1 : -1);
  if (forearmWorld?.every(valid)) {
    const arm = unit(sub(xyz(forearmWorld[1]), xyz(forearmWorld[0])));
    if (arm) {
      // Hand flexion does not bend the forearm. Use the associated elbow axis
      // and palm breadth for twist, with a continuous rejection of reversed
      // pose-model axes instead of the former hard dot>0.35 switch.
      const t = clamp((dot(arm, y) + 0.9) / 0.4, 0, 1);
      const weight = t * t * (3 - 2 * t);
      const across = mul(sub(pinky, index), handedness === "Left" ? -1 : 1);
      const armNormal = unit(cross(across, arm));
      if (armNormal) {
        y = unit(add(mul(y, 1 - weight), mul(arm, weight)));
        z = unit(add(mul(z, 1 - weight), mul(armNormal, weight)));
        if (!y || !z) return null;
      }
    }
  }
  z = unit(sub(z, mul(y, dot(z, y))));
  if (!z) return null;
  if (mirror) {
    y = [-y[0], y[1], y[2]];
    z = [-z[0], z[1], z[2]];
  }
  const x = unit(cross(y, z));
  if (!x) return null;
  z = unit(cross(x, y));
  return { x, y, z };
}

export function estimateWrist(hand, forearm, {
  crop, mirror = false, planeW, planeH, handedness = hand.handedness, anatomy = null,
  continuity = null,
}) {
  const lm = hand.landmarks;
  if (![0, 5, 9, 17].every((i) => valid(lm?.[i]))) return null;
  const basis = wristBasis(hand.worldLandmarks, handedness, mirror, forearm?.world);
  if (!basis) return null;
  const project = (p) => {
    const [x, y] = imagePoint(p, crop, mirror);
    return [(x - 0.5) * planeW, (0.5 - y) * planeH, 0];
  };
  const wrist = project(lm[0]);
  const middle = project(lm[9]);
  let along = unit(sub(middle, wrist));
  if (forearm) {
    const arm = unit(sub(wrist, project(forearm.elbow)));
    if (arm) along = arm;
  }
  if (!along) return null;
  const imageIndex = sub(project(lm[5]), wrist), imagePinky = sub(project(lm[17]), wrist);
  const signedArea = cross(imageIndex, imagePinky)[2];
  const areaQuality = Math.abs(signedArea) / Math.max(length(imageIndex) * length(imagePinky), 1e-8);
  const imageDorsalZ = signedArea * (handedness === "Left" ? 1 : -1) * (mirror ? -1 : 1);
  // If the visible palm triangle is unambiguous, its winding determines which
  // side faces the camera. Do not let a noisy world frame put the clasp on top
  // of a clearly visible back-of-hand. Edge-on views still use full 3D rotation.
  let normalSign = continuity?.normalSign ?? 1;
  if (!continuity || (areaQuality > 0.3 && Math.abs(basis.z[2]) > 0.08)) {
    normalSign = imageDorsalZ * basis.z[2] < 0 && areaQuality > 0.25 ? -1 : 1;
  }
  if (normalSign < 0) {
    basis.x = mul(basis.x, -1);
    basis.z = mul(basis.z, -1);
  }
  // Use visible arm direction for screen roll. Learned world coordinates can
  // disagree with the actual image; retain their depth/tilt, not that roll error.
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
    // Palm pitch is wrist articulation, not a measurement of forearm depth.
    // Using it as the bracelet-hole axis made an extended mobile wrist look
    // like a camera-facing ring. Infer a screen-plane arm axis and preserve
    // only the palm's twist around it; use measured elbow depth when available.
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
    // Removing pitch can make a previously edge-on raw normal observable.
    // Recheck winding now; retaining its old sign caused a one-frame 180°
    // flip when a bad depth estimate crossed 90° and returned.
    if (areaQuality > 0.3 && Math.abs(basis.z[2]) > 0.08 && imageDorsalZ * basis.z[2] < 0) {
      basis.x = mul(basis.x, -1);
      basis.z = mul(basis.z, -1);
      normalSign *= -1;
    }
  }
  if (continuity) {
    // At an edge-on view the winding cannot distinguish normal branches.
    // Choose the branch nearest the last normal, without preventing a genuine
    // continuous palm-up turn through the same view.
    if (areaQuality < 0.2 && continuity.normal && dot(basis.z, continuity.normal) < 0) {
      basis.x = mul(basis.x, -1);
      basis.z = mul(basis.z, -1);
      normalSign *= -1;
    }
    continuity.normalSign = normalSign;
    continuity.normal = [...basis.z];
  }
  // Prefer transverse MCP breadth while it is visible: wrist→MCP distances
  // change their projected length during flexion, and erroneous palm depth
  // made their median enlarge the watch by >50% on a stationary wrist.
  // Blend continuously back to several bones when breadth becomes edge-on.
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
  candidates.sort((a, b) => a.scale - b.scale);
  const totalWeight = candidates.reduce((s, c) => s + c.weight, 0);
  let cumulative = 0;
  const medianScale = candidates.find((candidate) => {
    cumulative += candidate.weight;
    return cumulative >= totalWeight / 2;
  }).scale;
  const breadth = candidates.find((candidate) => candidate.segment === 1);
  const breadthWeight = breadth ? clamp((Math.sqrt(breadth.weight) - 0.45) / 0.3, 0, 1) : 0;
  const unitsPerMm = medianScale * (1 - breadthWeight) + (breadth?.scale || medianScale) * breadthWeight;
  // Typical palm breadth is ~1.35× wrist breadth. This is a visual estimate,
  // not a physical wrist measurement; a known wrist width can override it.
  const palmMm = anatomy?.palmMm || length(sub(xyz(hand.worldLandmarks[5]), xyz(hand.worldLandmarks[17]))) * 1000;
  const wristMm = clamp(palmMm * 0.74, 38, 85);
  const shift = wristMm * unitsPerMm * 0.42 * Math.hypot(basis.y[0], basis.y[1]);
  return {
    position: sub(wrist, mul(along, shift)),
    basis, unitsPerMm, wristMm, measuredForearm, wristPosition: wrist,
  };
}

export function smoothingAlpha(dt, timeConstant) {
  return 1 - Math.exp(-Math.max(0, dt) / timeConstant);
}
