import * as THREE from "three";
import { createSkinOcclusion } from "/static/watch-vto/skin-occlusion-mobile.js?v=35";

// Real framebuffer tests, including WebGL1 (common on mobile GPU fallbacks).
export function runOcclusionChecks() {
  const report = [];
  for (const contextType of ["webgl2", "webgl"]) {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext(contextType, { antialias: false, preserveDrawingBuffer: true });
    if (!gl) { report.push({ contextType, unavailable: true }); continue; }
    const renderer = new THREE.WebGLRenderer({ canvas, context: gl });
    renderer.setSize(96, 64, false);
    renderer.setClearColor(0x000000);
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 1000);
    camera.position.z = 600;
    const far = new THREE.Mesh(new THREE.PlaneGeometry(2, 2),
      new THREE.MeshBasicMaterial({ color: 0x00ff00, toneMapped: false }));
    far.position.z = -1;
    const near = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 0.3),
      new THREE.MeshBasicMaterial({ color: 0xff0000, toneMapped: false }));
    near.position.z = 1;
    scene.add(far, near);
    const occlusion = createSkinOcclusion();
    occlusion.install(scene);
    const results = [];
    const sample = (x, y) => {
      const out = new Uint8Array(4);
      gl.readPixels(Math.floor(x * gl.drawingBufferWidth), Math.floor((1 - y) * gl.drawingBufferHeight),
        1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
      return [...out].slice(0, 3);
    };
    const check = (name, expected) => {
      renderer.render(scene, camera);
      const pixels = expected.map(([x, y]) => sample(x, y));
      const passed = expected.every(([, , color], i) => color.every((v, k) => Math.abs(v - pixels[i][k]) < 8));
      results.push({ name, pixels, passed, glError: gl.getError() });
    };
    const mask = new Uint8Array(64);
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) mask[y * 8 + x] = 255;
    occlusion.setMask({ width: 8, height: 8, data: mask });
    occlusion.setView({ x: 1, y: 1 }, false, 96, 64, 600, 0);
    const black = [0, 0, 0], green = [0, 255, 0], red = [255, 0, 0];
    check("rear skin overlap hidden; foreground untouched", [
      [.2, .2, black], [.8, .2, green], [.2, .8, green], [.5, .5, red],
    ]);
    occlusion.setView({ x: 1, y: 1 }, true, 96, 64, 600, 0);
    check("front camera mirrors skin exactly once", [
      [.2, .2, green], [.8, .2, black], [.8, .8, green], [.5, .5, red],
    ]);
    mask.fill(0);
    for (let y = 2; y < 6; y++) for (let x = 3; x < 5; x++) mask[y * 8 + x] = 255;
    occlusion.setMask({ width: 8, height: 8, data: mask });
    renderer.setSize(64, 96, false);
    occlusion.setView({ x: .5, y: .5 }, false, 64, 96, 600, 0);
    check("portrait cover crop maps to original source mask", [
      [.1, .2, green], [.35, .3, black], [.85, .8, green], [.5, .5, red],
    ]);
    occlusion.setMask(null);
    check("no mask means no invented clipping", [[.35, .3, green], [.5, .5, red]]);
    renderer.setSize(96, 64, false);
    occlusion.setView({ x: 1, y: 1 }, false, 96, 64, 600, 0);
    const buried = new THREE.Mesh(new THREE.PlaneGeometry(.2, .2),
      new THREE.MeshBasicMaterial({ color: 0xffff00, toneMapped: false }));
    buried.position.set(.3, 0, .1); // In front of center plane, inside actual front skin.
    scene.add(buried);
    occlusion.install(buried);
    const band = { width: 32, height: 32, data: new Uint8Array(32 * 32) };
    for (let y = 8; y < 24; y++) band.data.fill(255, y * 32, (y + 1) * 32);
    occlusion.setMask(band);
    check("regression: center plane alone incorrectly exposes a buried strap", [[.65, .5, [255, 255, 0]]]);
    const surface = occlusion.setSurface({
      position: [0, 0, 0], basis: { x: [0, -1, 0], y: [1, 0, 0], z: [0, 0, 1] },
      wristMm: 1, unitsPerMm: 1,
    }, { crop: { x: 1, y: 1 }, mirror: false, planeW: 2, planeH: 2, depthRatio: .65 });
    check("observed front surface hides buried strap, preserves outward case", [
      [.65, .5, black], [.5, .5, red], [.8, .1, green],
    ]);
    results.push({ name: "surface has actual observed skin sections", passed: surface.usable, glError: 0 });
    const strap = new THREE.Mesh(new THREE.PlaneGeometry(.3, 2),
      new THREE.MeshBasicMaterial({ color: 0x0000ff, toneMapped: false }));
    strap.position.set(-.6, 0, .2); // Front strap segment crossing the arm edge.
    const lug = new THREE.Mesh(new THREE.PlaneGeometry(.2, .2),
      new THREE.MeshBasicMaterial({ color: 0xff00ff, toneMapped: false }));
    lug.position.set(.6, .8, .8); // Case part outside the arm silhouette.
    scene.add(strap, lug);
    occlusion.install(strap); occlusion.install(lug);
    occlusion.setMask(band);
    occlusion.setBand(new THREE.Group(), .5);
    check("strap is cut at the arm silhouette; case outside it stays", [
      [.2, .5, [0, 0, 255]], [.2, .1, black], [.2, .9, black], [.8, .1, [255, 0, 255]], [.5, .5, red],
    ]);
    occlusion.setBand(null, NaN);
    check("disabled band clipping leaves the strap untouched", [[.2, .1, [0, 0, 255]]]);
    occlusion.setMask(null);
    const opening = { center: [0, 0, 0], radiusX: .4, radiusZ: .25 };
    occlusion.setWrist(new THREE.Group(), opening, camera.position);
    check("missing semantic mask: keep the front arc, including an inset link; hide rear metal", [
      [.65, .5, [255, 255, 0]], [.5, .5, red], [.8, .8, black],
    ]);
    occlusion.setMask({ width: 8, height: 8, data: new Uint8Array(64) });
    check("all-background mask cannot disable fitted wrist depth", [
      [.65, .5, [255, 255, 0]], [.5, .5, red], [.8, .8, black],
    ]);
    occlusion.setWrist(null);
    check("preview restores the complete model", [[.6, .5, green], [.5, .5, red]]);

    scene.children.forEach((node) => { node.visible = false; });
    const wearable = new THREE.Group();
    const face = new THREE.Mesh(new THREE.PlaneGeometry(.2, .2),
      new THREE.MeshBasicMaterial({ color: 0xff0000, side: THREE.DoubleSide, toneMapped: false }));
    const clasp = new THREE.Mesh(new THREE.PlaneGeometry(.2, .2),
      new THREE.MeshBasicMaterial({ color: 0x0000ff, side: THREE.DoubleSide, toneMapped: false }));
    face.position.z = .45; clasp.position.z = -.45;
    wearable.add(face, clasp); scene.add(wearable); occlusion.install(wearable);
    occlusion.setMask(null);
    for (const reflected of [false, true]) {
      wearable.scale.set(reflected ? -1 : 1, 1, .7);
      for (const turn of [0, Math.PI / 4, Math.PI, -Math.PI / 4]) {
        wearable.rotation.set(0, turn, .4);
        occlusion.setWrist(wearable, opening, camera.position);
        const front = turn === Math.PI ? clasp : face;
        const back = turn === Math.PI ? face : clasp;
        const xy = (mesh) => {
          const point = mesh.getWorldPosition(new THREE.Vector3()).project(camera);
          return [(point.x + 1) / 2, (1 - point.y) / 2];
        };
        check(`fitted depth preserves ${turn === Math.PI ? "palm clasp" : "dial"}; turn=${turn}, mirror=${reflected}`, [
          [...xy(front), turn === Math.PI ? [0, 0, 255] : red],
          ...(Math.abs(turn) === Math.PI / 4 ? [[...xy(back), black]] : []),
        ]);
      }
    }
    wearable.rotation.set(0, 0, 0); wearable.scale.setScalar(1);
    const loose = new THREE.Mesh(new THREE.PlaneGeometry(.12, .12),
      new THREE.MeshBasicMaterial({ color: 0xffff00, toneMapped: false, side: THREE.DoubleSide }));
    loose.position.set(.5, .3, .3); wearable.add(loose); occlusion.install(loose);
    occlusion.setWrist(wearable, opening, camera.position);
    check("regression: rear-only depth cannot hide a genuinely foreground loose shoulder",
      [[.75, .35, [255, 255, 0]], [.5, .5, red]]);
    const contactRadii = Array(32).fill(1);
    for (let i = 2; i <= 9; i++) contactRadii[i] = 1.3;
    const contactOpening = { ...opening, contactRadii, caseRegion: { minX: -.3, maxX: .3, backZ: .3 } };
    occlusion.setWrist(wearable, contactOpening, camera.position);
    check("loose foreground shoulder survives even with stale contact metadata",
      [[.75, .35, [255, 255, 0]], [.5, .5, red]]);
    wearable.rotation.y = Math.PI;
    occlusion.setWrist(wearable, contactOpening, camera.position);
    check("outer clasp thickness is not misclassified as an inner contact gap", [[.5, .5, [0, 0, 255]]]);
    wearable.rotation.y = 0; occlusion.setWrist(null);
    check("full loose product returns in preview", [[.75, .35, [255, 255, 0]], [.5, .5, red]]);
    loose.geometry.dispose(); loose.material.dispose();
    face.geometry.dispose(); face.material.dispose(); clasp.geometry.dispose(); clasp.material.dispose();
    strap.geometry.dispose(); strap.material.dispose(); lug.geometry.dispose(); lug.material.dispose();
    report.push({ contextType, results, passed: results.every((r) => r.passed && r.glError === 0) });
    far.geometry.dispose(); far.material.dispose(); near.geometry.dispose(); near.material.dispose();
    buried.geometry.dispose(); buried.material.dispose();
    occlusion.dispose(); renderer.dispose();
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
  return report;
}
