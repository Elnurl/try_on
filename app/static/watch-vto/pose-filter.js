// Dependency-free pose filtering. Position and size must use the same units;
// size is the observed wrist width, not a model's dimensionless scale factor.
const TELEPORT_WIDTHS = 1.2;
const MAX_TURN = 75 * Math.PI / 180;
const MAX_LOG_SCALE_STEP = Math.log(1.35);
const SHORT_FRAME_MS = 150;
const RESET_GAP_MS = 1200;
const CONFIRM_OBSERVATIONS = 3;
const MAX_SMOOTHING_DT = 0.1; // Preserve smoothing across a short tracking loss.
const VELOCITY_TAU = 0.08;
// Seconds: stationary time constant, minimum moving time constant, velocity gain.
const POSITION_SMOOTHING = [0.11, 0.012, 3];
const ROTATION_SMOOTHING = [0.14, 0.016, 0.7];
const SCALE_SMOOTHING = [0.24, 0.045, 4];

const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
const norm = (v) => Math.hypot(...v);
const difference = (a, b) => a.map((v, i) => v - b[i]);
const mix = (a, b, alpha) => a.map((v, i) => v * (1 - alpha) + b[i] * alpha);
const alphaFor = (dt, tau) => -Math.expm1(-dt / tau);
const angleBetween = (a, b) => 2 * Math.acos(Math.min(1, Math.abs(dot(a, b))));
const median = (a) => [...a].sort((x, y) => x - y)[1];

function readPose(pose) {
  const vector = (v, length) => (Array.isArray(v) || ArrayBuffer.isView(v)) &&
    v.length === length && Array.from(v).every(Number.isFinite);
  if (!pose || !vector(pose.position, 3) || !vector(pose.rotation, 4) ||
      !Number.isFinite(pose.size) || pose.size <= 0) return null;
  const length = norm(pose.rotation);
  if (!Number.isFinite(length) || length < 1e-12) return null;
  return {
    position: Array.from(pose.position),
    rotation: Array.from(pose.rotation, (v) => v / length),
    size: pose.size,
    logSize: Math.log(pose.size),
  };
}

function slerp(a, b, alpha) {
  // q and -q describe exactly the same orientation.
  const target = dot(a, b) < 0 ? b.map((v) => -v) : b;
  const cosine = Math.min(1, Math.max(0, dot(a, target)));
  if (cosine > 0.9995) {
    const result = mix(a, target, alpha);
    const length = norm(result);
    return result.map((v) => v / length);
  }
  const angle = Math.acos(cosine), sine = Math.sin(angle);
  const u = Math.sin((1 - alpha) * angle) / sine;
  const v = Math.sin(alpha * angle) / sine;
  return a.map((value, i) => u * value + v * target[i]);
}

// Shortest-arc angular displacement in world axes; avoids Euler wrap/gimbal lock.
function angularStep(a, b) {
  const [ax, ay, az, aw] = a, [bx, by, bz, bw] = b;
  let delta = [
    -bw * ax + bx * aw - by * az + bz * ay,
    -bw * ay + bx * az + by * aw - bz * ax,
    -bw * az - bx * ay + by * ax + bz * aw,
    bw * aw + bx * ax + by * ay + bz * az,
  ];
  if (delta[3] < 0) delta = delta.map((v) => -v);
  const sine = norm(delta.slice(0, 3));
  if (sine < 1e-12) return [0, 0, 0];
  const scale = 2 * Math.atan2(sine, Math.max(0, delta[3])) / sine;
  return delta.slice(0, 3).map((v) => v * scale);
}

function motion(a, b, dt) {
  return {
    position: difference(b.position, a.position).map((v) => v / dt),
    rotation: angularStep(a.rotation, b.rotation).map((v) => v / dt),
    scale: (b.logSize - a.logSize) / dt,
  };
}

function consistentVelocity(a, b) {
  const na = norm(a), nb = norm(b);
  return na > 1e-9 && nb / na >= 0.5 && nb / na <= 2 &&
    dot(a.map((v) => v / na), b.map((v) => v / nb)) >= 0.8;
}

function consistentCandidate(previous, next, velocity) {
  // Either observations cluster at a new pose, or they follow a coherent fast
  // trajectory. The latter is essential: a cluster-only test freezes fast motion.
  return (norm(difference(next.position, previous.pose.position)) /
      previous.pose.size <= TELEPORT_WIDTHS ||
      consistentVelocity(previous.velocity.position, velocity.position)) &&
    (angleBetween(next.rotation, previous.pose.rotation) <= MAX_TURN ||
      consistentVelocity(previous.velocity.rotation, velocity.rotation)) &&
    Math.abs(next.logSize - previous.pose.logSize) <= MAX_LOG_SCALE_STEP;
}

function adaptiveAlpha(dt, speed, [stationary, moving, gain]) {
  return alphaFor(dt, Math.max(moving, stationary / (1 + gain * speed)));
}

/**
 * update(pose, timestampMs) returns a fresh {position, rotation, size, accepted}.
 * Invalid/non-increasing timestamps return null without changing state.
 * Rejected outliers return the prior filtered pose with accepted:false.
 * Three consistent observations confirm large moves and displaced reacquisition;
 * after >1200ms, three consistent frames initialize a fresh pose. No loss/reset call is
 * needed for missing frames; call reset() only when changing tracking sessions.
 */
export function createPoseFilter() {
  let filtered, raw, acceptedAt, inputAt, pending, velocity, scaleHistory, trustedMotion;

  function reset() {
    filtered = raw = pending = velocity = scaleHistory = trustedMotion = null;
    acceptedAt = inputAt = null;
  }
  function snapshot(accepted) {
    return {
      position: [...filtered.position],
      rotation: [...filtered.rotation],
      size: Math.exp(filtered.logSize),
      accepted,
    };
  }
  function initialize(pose, timestamp) {
    raw = pose;
    filtered = { ...pose, position: [...pose.position], rotation: [...pose.rotation] };
    acceptedAt = inputAt = timestamp;
    pending = null;
    trustedMotion = null;
    velocity = { position: [0, 0, 0], rotation: [0, 0, 0], scale: 0 };
    scaleHistory = [pose.logSize, pose.logSize, pose.logSize];
    return snapshot(true);
  }

  reset();
  return {
    reset,
    update(observation, timestampMs) {
      const pose = readPose(observation);
      if (!pose || !Number.isFinite(timestampMs) || timestampMs < 0 ||
          (inputAt !== null && timestampMs <= inputAt)) return null;
      if (!raw) return initialize(pose, timestampMs);
      inputAt = timestampMs;
      const elapsedMs = timestampMs - acceptedAt;
      const longGap = elapsedMs > RESET_GAP_MS;
      const dt = elapsedMs / 1000;
      // Slow devices can legitimately deliver fewer than seven frames/second.
      // A time gap alone is not evidence that an otherwise unchanged pose is bad.
      const displaced = norm(difference(pose.position, raw.position)) / raw.size > 0.35 ||
        angleBetween(pose.rotation, raw.rotation) > 0.5 ||
        Math.abs(pose.logSize - raw.logSize) > Math.log(1.15);
      const reacquiring = longGap || (elapsedMs >= SHORT_FRAME_MS && displaced) || pending?.reacquiring;
      const measured = motion(raw, pose, dt);
      // Once a fast trajectory is confirmed, do not stop it for another three
      // frames at every step. Only a coherent continuation gets this exemption;
      // a new direction/speed still needs confirmation.
      const continuing = !reacquiring && trustedMotion &&
        consistentCandidate({ pose: raw, velocity: trustedMotion }, pose, measured);
      const suspicious = reacquiring ||
        norm(difference(pose.position, raw.position)) / raw.size > TELEPORT_WIDTHS ||
        Math.abs(pose.logSize - raw.logSize) > MAX_LOG_SCALE_STEP ||
        (elapsedMs < SHORT_FRAME_MS && angleBetween(pose.rotation, raw.rotation) > MAX_TURN);
      let confirmed = false;
      let confirmedMotion;
      if (suspicious && !continuing) {
        const reference = pending?.pose || raw;
        const stepDt = (timestampMs - (pending?.timestamp ?? acceptedAt)) / 1000;
        const step = motion(reference, pose, stepDt);
        const count = pending && consistentCandidate(pending, pose, step) ? pending.count + 1 : 1;
        pending = { pose, timestamp: timestampMs, velocity: step, count, reacquiring };
        if (count < CONFIRM_OBSERVATIONS) return snapshot(false);
        confirmed = true;
        confirmedMotion = step;
      }
      if (confirmed && longGap) return initialize(pose, timestampMs);
      pending = null;
      if (confirmed || trustedMotion) trustedMotion = confirmedMotion || measured;

      const smoothingDt = Math.min(dt, MAX_SMOOTHING_DT);
      const velocityAlpha = alphaFor(smoothingDt, VELOCITY_TAU);
      velocity.position = mix(velocity.position, measured.position, velocityAlpha);
      velocity.rotation = mix(velocity.rotation, measured.rotation, velocityAlpha);
      velocity.scale += (measured.scale - velocity.scale) * velocityAlpha;
      // Normalize by the previous accepted width, never by a suspicious size.
      const positionSpeed = norm(velocity.position) / raw.size;
      filtered.position = mix(filtered.position, pose.position,
        adaptiveAlpha(smoothingDt, positionSpeed, POSITION_SMOOTHING));
      filtered.rotation = slerp(filtered.rotation, pose.rotation,
        adaptiveAlpha(smoothingDt, norm(velocity.rotation), ROTATION_SMOOTHING));

      // Median-of-three rejects isolated sub-gate scale noise. Smooth absolute
      // log sizes, not accumulated per-frame ratios (which cause scale drift).
      scaleHistory = confirmed ? [pose.logSize, pose.logSize, pose.logSize] :
        [...scaleHistory.slice(1), pose.logSize];
      const scaleAlpha = adaptiveAlpha(smoothingDt, Math.abs(velocity.scale), SCALE_SMOOTHING);
      filtered.logSize += (median(scaleHistory) - filtered.logSize) * scaleAlpha;
      raw = pose;
      acceptedAt = timestampMs;
      return snapshot(true);
    },
  };
}
