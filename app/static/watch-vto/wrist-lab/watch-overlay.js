import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { inspectGlb, DEFAULT_PROFILE } from "../model-profile.js?v=23";
import { detectBraceletOpening, inferWatchAlignment } from "../mobile-v31/bracelet-fit.js?v=31";
import { wristPlacement } from "./placement.js?v=2";

function disposeModel(root) {
  const resources = new Set(), images = new Set();
  root?.traverse(({ geometry, material }) => {
    if (geometry) resources.add(geometry);
    for (const m of [material].flat()) {
      if (!m) continue;
      resources.add(m);
      for (const value of Object.values(m)) if (value?.isTexture) {
        resources.add(value);
        if (typeof value.image?.close === "function") images.add(value.image);
      }
    }
  });
  resources.forEach((value) => value.dispose());
  images.forEach((image) => image.close());
}

export function createWatchOverlay(canvas, viewer) {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setClearColor(0, 0);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(0, 1, 0, -1, 1, 8192);
  camera.position.z = 4096;
  const generator = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const environment = generator.fromScene(room, 0.04);
  room.dispose();
  generator.dispose();
  scene.environment = environment.texture;
  scene.add(new THREE.HemisphereLight(0xffffff, 0x454954, 1.4));
  const light = new THREE.DirectionalLight(0xffffff, 2.5);
  light.position.set(-100, 200, 400);
  scene.add(light);
  const rig = new THREE.Group();
  scene.add(rig);

  let texture;
  const uniforms = {
    skin: { value: null },
    region: { value: new THREE.Vector3() },
  };
  // Depth only, and only where real foreground pixels support the proxy.
  const material = new THREE.ShaderMaterial({
    uniforms, colorWrite: false,
    vertexShader: `
      varying vec2 sourcePixel;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        sourcePixel = vec2(world.x, -world.y);
        gl_Position = projectionMatrix * viewMatrix * world;
      }`,
    fragmentShader: `
      uniform sampler2D skin;
      uniform vec3 region;
      varying vec2 sourcePixel;
      void main() {
        vec2 uv = (sourcePixel - region.xy) / region.z;
        if (any(lessThan(uv, vec2(0.0))) || any(greaterThanEqual(uv, vec2(1.0))) ||
            texture2D(skin, uv).r < 0.5) discard;
        gl_FragColor = vec4(0.0);
      }`,
  });
  const occluder = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 1, 48, 1, true), material);
  occluder.renderOrder = -1;
  occluder.visible = false;
  rig.add(occluder);
  let mount, modelGeneration = 0, prevW, prevH, prevDpr;
  const matrix = new THREE.Matrix4();
  const axes = Array.from({ length: 3 }, () => new THREE.Vector3());
  const clear = () => renderer.clear();

  return {
    clear,
    async load(file) {
      const current = ++modelGeneration;
      const previous = mount;
      mount = null;
      if (previous) { rig.remove(previous); disposeModel(previous); }
      clear();
      if (file.size > 100 * 1024 * 1024) throw new Error("GLB maksimum 100 MB ola bilər.");
      const buffer = await file.arrayBuffer();
      const profile = inspectGlb(buffer);
      if (current !== modelGeneration) return null;
      const { scene: model } = await new GLTFLoader().parseAsync(buffer, "");
      if (current !== modelGeneration) { disposeModel(model); return null; }
      const next = new THREE.Group();
      next.add(model);
      try {
        const alignment = profile?.alignmentVersion === 1 ? null : inferWatchAlignment(model);
        const rotation = alignment?.rotation ?? profile?.rotation ?? DEFAULT_PROFILE.rotation;
        model.rotation.set(...rotation.map(THREE.MathUtils.degToRad), "XYZ");
        const box = new THREE.Box3().setFromObject(next);
        const size = box.getSize(new THREE.Vector3());
        if (box.isEmpty() || ![size.x, size.y, size.z].every((v) => Number.isFinite(v) && v > 1e-8)) {
          throw new Error("Həcmli, etibarlı saat modeli tələb olunur.");
        }
        model.scale.multiplyScalar(1 / size.x);
        model.position.sub(box.getCenter(new THREE.Vector3())).divideScalar(size.x);
        const opening = detectBraceletOpening(next);
        const pivot = new THREE.Vector3().fromArray(profile?.pivot ?? DEFAULT_PROFILE.pivot);
        if (opening) pivot.addScaledVector(new THREE.Vector3().fromArray(opening.center), -1);
        model.position.add(pivot);
        mount = next;
        rig.add(mount);
        return {
          modelWidth: profile?.modelWidthMm ?? DEFAULT_PROFILE.modelWidthMm,
          depthRatio: profile?.wristDepthRatio ?? DEFAULT_PROFILE.wristDepthRatio,
          offset: profile?.offsetMm ?? 0,
          opening: Boolean(opening),
        };
      } catch (error) {
        disposeModel(next);
        throw error;
      }
    },
    draw(frame) {
      const { fit, basis, wristMm, depthRatio, modelWidth, offset, mask, region, hideBack, width, height } = frame;
      const placed = wristPlacement(fit, basis, wristMm, depthRatio);
      if (!mount || !placed || !(modelWidth >= 1 && modelWidth <= 200)) { clear(); return false; }
      const w = viewer.clientWidth, h = viewer.clientHeight, dpr = devicePixelRatio || 1;
      if (!w || !h) { clear(); return false; }
      if (w !== prevW || h !== prevH || dpr !== prevDpr) {
        renderer.setPixelRatio(dpr);
        renderer.setSize(w, h, false);
        prevW = w; prevH = h; prevDpr = dpr;
      }
      camera.right = width;
      camera.bottom = -height;
      camera.updateProjectionMatrix();
      matrix.makeBasis(...[placed.x, placed.y, placed.z].map((v, i) => axes[i].fromArray(v)));
      rig.quaternion.setFromRotationMatrix(matrix);
      rig.position.set(fit.center[0], -fit.center[1], 0);
      mount.scale.setScalar(placed.pixelsPerMm * modelWidth);
      mount.position.y = offset * placed.pixelsPerMm;
      occluder.visible = Boolean(hideBack && mask && region);
      if (occluder.visible) {
        if (texture?.image.width !== mask.width || texture?.image.height !== mask.height) {
          texture?.dispose();
          texture = new THREE.DataTexture(new Uint8Array(mask.data.length * 4), mask.width, mask.height, THREE.RGBAFormat);
          uniforms.skin.value = texture;
        }
        for (let i = 0; i < mask.data.length; i++) texture.image.data[i * 4] = mask.data[i];
        texture.needsUpdate = true;
        uniforms.region.value.set(region.x, region.y, region.size);
        occluder.scale.set(placed.diameter, placed.diameter * 2.5, placed.diameter * depthRatio);
      }
      renderer.render(scene, camera);
      return true;
    },
  };
}
