import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

const threeUrl = new URL("../app/static/vendor/three/build/three.module.js", import.meta.url).href;
register(`data:text/javascript,export async function resolve(s,c,n){if(s==="three")return{url:${JSON.stringify(threeUrl)},shortCircuit:true};return n(s,c)}`, import.meta.url);

const { createSkinOcclusion } = await import("../app/static/watch-vto/mobile-v31/skin-occlusion.js");
const THREE = await import(threeUrl);

test("setWrist enables the geometric rear-strap arc from the bracelet opening", () => {
  const occ = createSkinOcclusion();
  const watch = new THREE.Group();
  watch.position.set(10, -5, -20);
  watch.updateMatrixWorld(true);
  const opening = { center: [0.1, 0, 0.2], radiusX: 0.4, radiusZ: 0.25 };
  occ.setWrist(watch, opening, new THREE.Vector3(0, 0, 600));
  const u = occ.uniforms;
  assert.equal(u.watchWristEnabled.value, 1);
  assert.equal(u.watchWristCenter.value.x, 0.1);
  assert.equal(u.watchWristCenter.value.y, 0.2);
  assert.equal(u.watchWristRadii.value.x, 0.4);
  assert.equal(u.watchWristRadii.value.y, 0.25);
  occ.setWrist(null);
  assert.equal(u.watchWristEnabled.value, 0);
  occ.dispose();
});

test("setBand only clips strap geometry below the case", () => {
  const occ = createSkinOcclusion();
  const watch = new THREE.Group();
  watch.updateMatrixWorld(true);
  occ.setBand(watch, 0.35);
  assert.equal(occ.uniforms.watchBandEnabled.value, 1);
  assert.equal(occ.uniforms.watchBandZ.value, 0.35);
  occ.setBand(null);
  assert.equal(occ.uniforms.watchBandEnabled.value, 0);
  occ.dispose();
});

test("geometric wrist still fills the observed skin surface for depth discard", () => {
  const occ = createSkinOcclusion();
  const watch = new THREE.Group();
  watch.updateMatrixWorld(true);
  occ.setWrist(watch, { center: [0, 0, 0], radiusX: 0.5, radiusZ: 0.3 }, new THREE.Vector3(0, 0, 600));
  assert.equal(occ.uniforms.watchWristEnabled.value, 1);
  // A tiny mask cannot form a surface, but the geometric flag must remain and
  // skin discard must stay enabled so a bad opening cannot float the ring.
  const mask = { data: new Uint8Array(9), width: 3, height: 3 };
  mask.data[4] = 255;
  occ.setMask(mask);
  const surface = occ.setSurface(
    { position: [0, 0, 0], basis: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }, unitsPerMm: 1, wristMm: 50 },
    { crop: { x: 1, y: 1 }, mirror: false, planeW: 100, planeH: 100, depthRatio: 0.65, centerDepth: 580 },
  );
  assert.equal(surface.geometric, true);
  assert.equal(occ.uniforms.watchSkinEnabled.value, 1);
  assert.equal(occ.uniforms.watchDepth.value, 580);
  occ.dispose();
});
