import { createRearWristFit } from "../rear-wrist-fit.js?v=36";

// Use the two observed forearm edges only when the hand's 3D twist actually
// exposes the thinner side of the wrist. Leave flat views and manual fits alone.
export function createSideFit() {
  const edges = createRearWristFit();
  return {
    reset: edges.reset,
    fit(pose, frame, view, handedness, now) {
      const side = Math.hypot(pose.basis.z[0], pose.basis.z[1]);
      const t = Math.max(0, Math.min(1, (side - 0.55) / 0.35));
      const weight = t * t * (3 - 2 * t);
      if (!weight) { edges.reset(); return pose; }
      const width = pose.unitsPerMm * pose.wristMm;
      // Sample bare forearm away from the crown and any physical bracelet, then
      // apply only the transverse correction to the original wrist station.
      const sample = { ...pose, position: pose.position.map((v, i) => v - pose.basis.y[i] * width * 0.22) };
      const fitted = edges.fit(sample, frame, view, handedness, now);
      if (fitted === sample) return pose;
      const dx = fitted.position[0] - sample.position[0];
      const dy = fitted.position[1] - sample.position[1];
      const limit = Math.min(1, width * 0.13 / Math.max(1e-8, Math.hypot(dx, dy)));
      const ratio = Math.max(0.82, Math.min(1.12, fitted.unitsPerMm / pose.unitsPerMm));
      return {
        ...pose,
        position: [pose.position[0] + dx * limit * weight, pose.position[1] + dy * limit * weight, pose.position[2]],
        unitsPerMm: pose.unitsPerMm * (1 + (ratio - 1) * weight),
      };
    },
  };
}
