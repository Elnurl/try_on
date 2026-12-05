import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { createSkinOcclusion } from "/static/watch-vto/skin-occlusion.js?v=28";

// Local exact-asset check. No camera/model bytes are uploaded anywhere.
export async function runModelChecks(createController) {
  const gltf = await new GLTFLoader().parseAsync(await (await fetch("/qa-model")).arrayBuffer(), "");
  const root = gltf.scene;
  const occlusion = createSkinOcclusion();
  occlusion.install(root);
  root.rotation.set(0, 33.02311913803383 * Math.PI / 180, Math.PI / 2);
  const bounds = new THREE.Box3().setFromObject(root), size = bounds.getSize(new THREE.Vector3());
  const center = bounds.getCenter(new THREE.Vector3());
  const mount = new THREE.Group();
  mount.add(root);
  mount.scale.setScalar(1 / Math.max(...size.toArray()));
  root.position.sub(center);
  const meshes = [];
  root.traverse((node) => { if (node.isMesh) meshes.push({ node, geometry: node.geometry, material: node.material }); });
  const triangles = () => meshes.reduce((sum, { node }) =>
    sum + (node.geometry.index?.count || node.geometry.attributes.position.count) / 3, 0);
  const originalTriangles = triangles();
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "width:360px;max-width:95vw";
  document.body.append(canvas);
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, preserveDrawingBuffer: true });
  renderer.setSize(360, 480, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  renderer.setClearColor(0x111820, 0);
  const scene = new THREE.Scene();
  scene.add(mount, new THREE.HemisphereLight(0xffffff, 0x454954, 1.4));
  const light = new THREE.DirectionalLight(0xffffff, 2.5);
  light.position.set(-1, 2, 4); scene.add(light);
  const pmrem = new THREE.PMREMGenerator(renderer), room = new RoomEnvironment();
  const environment = pmrem.fromScene(room, .04);
  pmrem.dispose(); room.dispose(); scene.environment = environment.texture;
  const camera = new THREE.PerspectiveCamera(42, 360 / 480, .01, 20);
  camera.position.z = 2.1;
  const gl = renderer.getContext();
  const pixels = () => {
    const output = new Uint8Array(360 * 480 * 4);
    gl.readPixels(0, 0, 360, 480, gl.RGBA, gl.UNSIGNED_BYTE, output);
    return output;
  };
  const draw = () => { renderer.render(scene, camera); gl.finish(); };
  const bench = async () => {
    draw(); draw();
    const samples = [];
    for (let i = 0; i < 6; i++) {
      await new Promise(requestAnimationFrame);
      const start = performance.now(); draw(); samples.push(performance.now() - start);
    }
    return { samples, meanMs: samples.reduce((a, b) => a + b) / samples.length,
      drawnTriangles: renderer.info.render.triangles, drawCalls: renderer.info.render.calls };
  };
  let controller;
  try {
    const original = await bench(), before = pixels();
    const start = performance.now();
    controller = await createController(root);
    await controller.ready;
    await controller.prepare?.();
    await controller.activate();
    const prepareMs = performance.now() - start;
    const liveTriangles = triangles(), live = await bench(), after = pixels();
    let squared = 0, samples = 0, intersection = 0, union = 0;
    for (let i = 0; i < before.length; i += 4) {
      const a = before[i + 3] > 127, b = after[i + 3] > 127;
      if (a && b) intersection++;
      if (a || b) {
        union++; samples += 3;
        for (let k = 0; k < 3; k++) squared += (before[i + k] - after[i + k]) ** 2;
      }
    }
    occlusion.setMask({ width: 1, height: 1, data: new Uint8Array([255]) });
    occlusion.setView({ x: 1, y: 1 }, false, 360, 480, .1, 0);
    draw();
    const hidden = pixels();
    const fullMaskHidesWatch = hidden.every((value, i) => i % 4 !== 3 || value < 128);
    occlusion.setMask(null); draw();
    const glError = gl.getError();
    controller.restore();
    const restored = meshes.every(({ node, geometry, material }) => node.geometry === geometry && node.material === material);
    const result = {
      originalTriangles, liveTriangles, restoredTriangles: triangles(), restored,
      materialsPreserved: meshes.every(({ node, material }) => node.material === material),
      prepareMs, original, live, foregroundRmse: Math.sqrt(squared / Math.max(1, samples)),
      silhouetteIoU: intersection / Math.max(1, union), foregroundPixels: union,
      fullMaskHidesWatch, glError,
      stats: controller.stats,
    };
    const output = document.createElement("pre"); output.textContent = JSON.stringify(result, null, 2);
    document.body.append(output);
    return result;
  } finally {
    controller?.restore(); controller?.dispose();
    occlusion.dispose();
    const geometries = new Set(), materials = new Set(), textures = new Set();
    root.traverse((node) => {
      if (node.geometry) geometries.add(node.geometry);
      for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
        if (!material) continue;
        materials.add(material);
        for (const value of Object.values(material)) if (value?.isTexture) textures.add(value);
      }
    });
    geometries.forEach((value) => value.dispose()); materials.forEach((value) => value.dispose());
    textures.forEach((value) => { value.image?.close?.(); value.dispose(); });
    environment.dispose(); renderer.dispose();
  }
}
