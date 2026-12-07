// Local-only original-asset framebuffer regression. No user camera pixels or
// models are uploaded; /qa-model is served by watch_qa_server.py on localhost.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { createSkinOcclusion } from "/static/watch-vto/skin-occlusion-mobile.js?v=35";
import { createSkinOcclusion as createDesktopOcclusion } from "/static/watch-vto/skin-occlusion.js?v=34";
import { inferWatchAlignment, detectBraceletOpening } from "/static/watch-vto/bracelet-fit.js?v=34";

export async function runWearChecks({ desktop = false } = {}) {
  const { scene: original } = await new GLTFLoader().parseAsync(
    await (await fetch("/qa-model")).arrayBuffer(), "");
  const alignment = inferWatchAlignment(original);
  if (!alignment) throw new Error("Cannot determine original watch axes");
  const report = [];
  for (const contextType of ["webgl2", "webgl"]) {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext(contextType, { alpha: true, antialias: false, preserveDrawingBuffer: true });
    if (!gl) { report.push({ contextType, unavailable: true }); continue; }
    const renderer = new THREE.WebGLRenderer({ canvas, context: gl, alpha: true });
    renderer.setSize(256, 256, false); renderer.setClearColor(0, 0);
    const source = original.clone(true), materials = new Map(), meshes = [];
    source.traverse((node) => {
      if (!node.isMesh) return;
      const copy = (material) => {
        if (!materials.has(material)) materials.set(material, material.clone());
        return materials.get(material);
      };
      node.material = Array.isArray(node.material) ? node.material.map(copy) : copy(node.material);
      meshes.push({ node, geometry: node.geometry });
    });
    const mount = new THREE.Group();
    mount.add(source); mount.rotation.set(...alignment.rotation.map(THREE.MathUtils.degToRad));
    mount.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(mount), size = bounds.getSize(new THREE.Vector3());
    mount.position.copy(bounds.getCenter(new THREE.Vector3())).multiplyScalar(-1 / size.x);
    mount.scale.setScalar(1 / size.x);
    const opening = detectBraceletOpening(mount);
    if (!opening) throw new Error("Original bracelet opening was lost");
    const watch = new THREE.Group(), scene = new THREE.Scene();
    watch.add(mount);
    scene.add(watch, new THREE.HemisphereLight(0xffffff, 0x777777, 3));
    const light = new THREE.DirectionalLight(0xffffff, 4);
    light.position.set(-1, 2, 4); scene.add(light);
    const camera = new THREE.PerspectiveCamera(42, 1, .01, 20);
    camera.position.z = 5;
    const occlusion = desktop ? createDesktopOcclusion() : createSkinOcclusion();
    const mask = { width: 32, height: 32, data: new Uint8Array(1024).fill(255) };
    occlusion.install(source);
    occlusion.setView({ x: 1, y: 1 }, false, 256, 256, camera.position.z, .015);
    const pixels = () => {
      renderer.render(scene, camera);
      const result = new Uint8Array(256 * 256 * 4);
      gl.readPixels(0, 0, 256, 256, gl.RGBA, gl.UNSIGNED_BYTE, result);
      return result;
    };
    const alphaCount = (p) => {
      let n = 0;
      for (let i = 3; i < p.length; i += 4) if (p[i] > 127) n++;
      return n;
    };
    const results = [];
    for (const mirrored of [false, true]) {
      for (const turn of [0, Math.PI / 4, Math.PI, -Math.PI / 4]) {
        watch.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), .3)
          .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), turn));
        const scale = 1 / (2 * opening.radiusX * 1.015);
        watch.scale.set(mirrored ? -scale : scale, scale,
          scale * .65 * opening.radiusX / opening.radiusZ);
        watch.position.fromArray(opening.center).multiply(watch.scale)
          .applyEuler(watch.rotation).negate();
        occlusion.setMask(null);
        occlusion.setWrist?.(null);
        const full = pixels();
        occlusion.setMask(mask);
        occlusion.setWrist?.(watch, opening, camera.position);
        const worn = pixels();
        let hidden = 0, added = 0, changedRemaining = 0;
        for (let i = 3; i < full.length; i += 4) {
          if (full[i] > 127 && worn[i] <= 127) hidden++;
          if (full[i] <= 127 && worn[i] > 127) added++;
          if (full[i] > 127 && worn[i] > 127 &&
              [0, 1, 2].some((k) => Math.abs(full[i - 3 + k] - worn[i - 3 + k]) > 1)) changedRemaining++;
        }
        // Dorsal dial and palmar clasp are BOTH outside their respective front
        // wrist surface. Their central pixels must never be chopped by a fixed
        // local-Z or screen-space "lower half" rule.
        const target = new THREE.Vector3(opening.center[0] - .03, opening.center[1],
          turn === Math.PI ? -.40 : .38).applyMatrix4(watch.matrixWorld).project(camera);
        const px = Math.max(1, Math.min(254, Math.round((target.x + 1) * 128)));
        const py = Math.max(1, Math.min(254, Math.round((target.y + 1) * 128)));
        let frontBefore = 0, frontAfter = 0;
        for (let y = py - 1; y <= py + 1; y++) for (let x = px - 1; x <= px + 1; x++) {
          const index = (y * 256 + x) * 4 + 3;
          if (full[index] > 127) frontBefore++;
          if (worn[index] > 127) frontAfter++;
        }
        // A missing band midsection leaves significant disconnected islands,
        // exactly the failure that the old "some pixels hidden" test rewarded.
        const remaining = Uint8Array.from({ length: 256 * 256 }, (_, i) => worn[4*i+3] > 127);
        const components = [];
        for (let i=0; i<remaining.length; i++) {
          if (!remaining[i]) continue;
          const queue = [i]; remaining[i] = 0;
          for (let j=0; j<queue.length; j++) {
            const x=queue[j]%256, y=queue[j]>>8;
            for(let yy=Math.max(0,y-1); yy<=Math.min(255,y+1); yy++)
              for(let xx=Math.max(0,x-1); xx<=Math.min(255,x+1); xx++) {
                const k=yy*256+xx;
                if(remaining[k]) { remaining[k]=0; queue.push(k); }
              }
          }
          if(queue.length>=4) components.push(queue.length);
        }
        results.push({
          mirrored, turn, fullPixels: alphaCount(full), wornPixels: alphaCount(worn),
          hidden, added, changedRemaining, frontBefore, frontAfter, glError: gl.getError(),
          components, passed: components.length === 1 && added === 0 && frontBefore > 0 && frontAfter === frontBefore,
        });
      }
    }
    report.push({
      contextType, results, passed: results.every((r) => r.passed && r.glError === 0),
      triangles: meshes.reduce((n, { geometry: g }) => n + (g.index?.count || g.attributes.position.count) / 3, 0),
      geometryUnchanged: meshes.every(({ node, geometry }) => node.geometry === geometry),
    });
    occlusion.dispose();
    materials.forEach((m) => m.dispose()); renderer.dispose();
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
  const geometries = new Set(), textures = new Set(), materials = new Set();
  original.traverse((node) => {
    if (node.geometry) geometries.add(node.geometry);
    for (const m of Array.isArray(node.material) ? node.material : [node.material]) {
      if (!m) continue;
      materials.add(m);
      Object.values(m).forEach((value) => { if (value?.isTexture) textures.add(value); });
    }
  });
  geometries.forEach((g) => g.dispose()); materials.forEach((m) => m.dispose());
  textures.forEach((t) => { t.image?.close?.(); t.dispose(); });
  return report;
}
