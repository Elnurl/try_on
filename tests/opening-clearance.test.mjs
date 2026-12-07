import test from "node:test";
import assert from "node:assert/strict";
import { measureOpeningClearance } from "../app/static/watch-vto/opening-clearance.js";

// Exact original GLB: 64,674,420 bytes, 1,006,524 vertices, 1,910,200
// triangles, SHA256 428982d7baaeefd55a557152773f89681125fe1b7ba78937eb50e7e442956629.
// Triangle/Y=0 sections AFTER inferred XYZ Euler [0,2.069339512343775,90]
// and the engine's Box3 normalization. Positions below are rounded to 6dp.
// They intentionally do not assert that a wrist has this model's shape.
const opening = {
  center: [0.00231454119730809, 0, -0.06863002220016715],
  radiusX: 0.4335931237716261,
  radiusZ: 0.2731201178762347,
};
const point = (x, z) => [x, 0, z];
const near = (a, b, tolerance = 1e-5) => assert.ok(Math.abs(a - b) < tolerance, `${a} != ${b}`);

test("Orient cardinal calibration already matches the source opening", () => {
  const { center: [x, y, z], radiusX: rx, radiusZ: rz } = opening;
  const points = [[x + rx, y, z], [x, y, z + rz], [x - rx, y, z], [x, y, z - rz]];
  const result = measureOpeningClearance(opening, points);
  near(result.depthFactor, 1.0319105477952075);
  for (const sample of result.samples) near(sample.ellipseRatio, 1 / 1.015);
  assert.ok(result.maxRadialClearanceMm < 0, "the intentional fitting padding is not overhang");
});

test("Orient narrow upper shoulders remain outside the assumed ellipse despite correct cardinals", () => {
  // 30deg, 45deg, 150deg radial rays in the source XZ section. These narrow
  // shoulders exist at Y=-0.12 and Y=0, but not Y=+0.12 or |Y|>=0.16.
  const points = [point(0.396017, 0.158674), point(0.309410, 0.238465), point(-0.401163, 0.164318)];
  const original = structuredClone({ opening, points });
  const result = measureOpeningClearance(opening, points);
  const ratios = result.samples.map((p) => p.ellipseRatio * 1.015);
  near(ratios[0], 1.2317, 0.0001);
  near(ratios[1], 1.3289, 0.0001);
  near(ratios[2], 1.2623, 0.0001);
  assert.ok(result.maxRadialClearanceMm > 8 && result.maxRadialClearanceMm < 8.5);
  assert.deepEqual({ opening, points }, original, "diagnosis must not deform the source or change calibration");
});

test("a rigid flat caseback also has positive ellipse clearance; do not map it onto an ellipse", () => {
  // Unlike the narrow 45deg shoulder, the central caseback is present at
  // Y=-0.24..+0.20, with center Z approximately 0.2043..0.2050.
  // At X≈-0.1545 its Z≈0.2030 persists across Y=-0.20..+0.16.
  const result = measureOpeningClearance(opening, [
    point(0.002315, 0.204490), point(-0.154481, 0.202948),
  ]);
  assert.ok(result.samples[0].radialClearanceMm < 0, "caseback center seats at the ellipse top");
  assert.ok(result.samples[1].radialClearanceMm > 0, "flat rigid underside cannot follow a curved ellipse");
  assert.ok(!("deformation" in result), "clearance alone supplies no justified fit deformation");
});

test("global Z matching cannot eliminate the original shoulder mismatch", () => {
  const p = point(0.309410, 0.238465);
  const thin = measureOpeningClearance(opening, [p], { depthRatio: 0.45 });
  const thick = measureOpeningClearance(opening, [p], { depthRatio: 0.9 });
  near(thin.samples[0].ellipseRatio, thick.samples[0].ellipseRatio);
  assert.ok(thin.samples[0].ellipseRatio > 1.3);
});

test("diagnostics preserve scale, coordinate-origin invariance and missing actual intersections", () => {
  const points = [point(0.309410, 0.238465), null, point(0.002315, -0.341750)];
  const a = measureOpeningClearance(opening, points);
  const larger = measureOpeningClearance(opening, points, { wristWidthMm: 140 });
  near(larger.maxRadialClearanceMm, 2 * a.maxRadialClearanceMm);
  const shift = [8, -5, 3];
  const moved = measureOpeningClearance({
    ...opening, center: opening.center.map((v, i) => v + shift[i]),
  }, points.map((p) => p?.map((v, i) => v + shift[i]) ?? null));
  near(moved.maxRadialClearanceMm, a.maxRadialClearanceMm);
  assert.equal(a.samples[1], null);
  assert.equal(a.validSamples, 2);
});

test("no contour or invalid calibration produces no diagnostic, never a fabricated fit", () => {
  for (const points of [[], [null], [[0, 0, NaN]], [opening.center]]) {
    assert.equal(measureOpeningClearance(opening, points), null);
  }
  assert.equal(measureOpeningClearance({ ...opening, radiusX: 0 }, []), null);
  assert.equal(measureOpeningClearance(opening, [[1, 0, 1]], { depthRatio: Infinity }), null);
});

test("a round bangle without a rigid case never gets a case/band trimming classifier", async () => {
  await import("../tools/inspect_watch_glb.mjs"); // Vendored Three resolver.
  const THREE = await import("../app/static/vendor/three/build/three.module.js");
  const { detectBraceletOpening } = await import("../app/static/watch-vto/bracelet-fit.js");
  const geometry = new THREE.TorusGeometry(.8, .08, 12, 48);
  const material = new THREE.MeshBasicMaterial();
  const bangle = new THREE.Mesh(geometry, material);
  bangle.rotation.x = Math.PI / 2;
  try {
    const measured = detectBraceletOpening(bangle, { contactProfile: true });
    assert.ok(measured);
    assert.equal(measured.caseRegion, undefined);
    assert.equal(measured.contactRadii, undefined);
  } finally { geometry.dispose(); material.dispose(); }
});

// Optional local integration: no private asset is committed or downloaded.
// Set ORIENT_WATCH_GLB to the ORIGINAL file to verify the recorded calibration.
test("exact local Orient GLB retains its independently inferred axes and opening", {
  skip: !process.env.ORIENT_WATCH_GLB && "set ORIENT_WATCH_GLB to the original local GLB",
}, async () => {
  const { loadGeometryOnly } = await import("../tools/inspect_watch_glb.mjs");
  const THREE = await import("../app/static/vendor/three/build/three.module.js");
  const { inferWatchAlignment, detectBraceletOpening } = await import("../app/static/watch-vto/bracelet-fit.js");
  const { scene, hash, bytes } = await loadGeometryOnly(process.env.ORIENT_WATCH_GLB);
  assert.equal(bytes, 64674420);
  assert.equal(hash, "428982d7baaeefd55a557152773f89681125fe1b7ba78937eb50e7e442956629");
  const alignment = inferWatchAlignment(scene);
  assert.ok(alignment);
  [0, 2.069339512343775, 90].forEach((v, i) => near(alignment.rotation[i], v, 1e-6));
  const group = new THREE.Group();
  group.add(scene);
  group.rotation.set(...alignment.rotation.map(THREE.MathUtils.degToRad));
  group.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(group);
  const size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3());
  group.scale.setScalar(1 / size.x);
  group.position.copy(center).multiplyScalar(-1 / size.x);
  const desktop = detectBraceletOpening(group);
  assert.deepEqual(Object.keys(desktop).sort(), ["center", "radiusX", "radiusZ"]);
  const measured = detectBraceletOpening(group, { contactProfile: true });
  assert.deepEqual({ center: measured.center, radiusX: measured.radiusX, radiusZ: measured.radiusZ }, desktop);
  assert.ok(measured);
  opening.center.forEach((v, i) => near(measured.center[i], v, 1e-6));
  near(measured.radiusX, opening.radiusX, 1e-6);
  near(measured.radiusZ, opening.radiusZ, 1e-6);
  assert.equal(measured.contactRadii.length, 32);
  assert.ok(Math.max(...measured.contactRadii) > 1.25, "actual loose shoulders are not an ellipse");
  near(measured.contactRadii[24], 1, .01);
  // Independently measured rigid case cage of this exact asset, not bounds
  // generated by the classifier under test. The complete case must be held out.
  assert.ok(measured.caseRegion.minX <= -.352);
  assert.ok(measured.caseRegion.maxX >= .283);
  assert.ok(measured.caseRegion.backZ <= .20449);
});
