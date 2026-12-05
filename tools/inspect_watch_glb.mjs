// Geometry-only diagnostics: no browser, camera, textures or network uploads.
// node tools/inspect_watch_glb.mjs path/to/watch.glb
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";

const threeUrl = new URL("../app/static/vendor/three/build/three.module.js", import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "three") return { shortCircuit: true, url: threeUrl };
    return next(specifier, context);
  },
});
const THREE = await import(threeUrl);
const { GLTFLoader } = await import("../app/static/vendor/three/examples/jsm/loaders/GLTFLoader.js");
const { detectBraceletOpening, inferWatchAlignment } = await import("../app/static/watch-vto/bracelet-fit.js");

export async function loadGeometryOnly(path) {
  const file = await readFile(path);
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const jsonLength = view.getUint32(12, true);
  const json = JSON.parse(file.subarray(20, 20 + jsonLength).toString());
  const embedded = json.asset?.extras?.watchTryOn;
  for (const mesh of json.meshes || []) for (const primitive of mesh.primitives) delete primitive.material;
  delete json.materials; delete json.images; delete json.textures;
  const text = Buffer.from(JSON.stringify(json));
  const size = Math.ceil(text.length / 4) * 4;
  const tail = file.subarray(20 + jsonLength);
  const output = Buffer.alloc(20 + size + tail.length, 32);
  file.copy(output, 0, 0, 12);
  output.writeUInt32LE(output.length, 8);
  output.writeUInt32LE(size, 12);
  output.writeUInt32LE(0x4e4f534a, 16);
  text.copy(output, 20);
  tail.copy(output, 20 + size);
  const gltf = await new GLTFLoader().parseAsync(output.buffer, "");
  return { scene: gltf.scene, hash: createHash("sha256").update(file).digest("hex"), embedded, bytes: file.length };
}

if (process.argv[2] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { scene, hash, embedded, bytes } = await loadGeometryOnly(process.argv[2]);
  const group = new THREE.Group();
  group.add(scene);
  const meshes = [];
  scene.traverse((node) => {
    if (node.isMesh) meshes.push({ name: node.name, vertices: node.geometry.attributes.position.count });
  });
  console.log(JSON.stringify({ hash, bytes, embedded, meshes }, null, 2));
  let rotations;
  if (process.argv[3] === "auto") {
    const started = performance.now();
    const alignment = inferWatchAlignment(scene);
    console.log(JSON.stringify({ alignment, inferenceMs: performance.now() - started }));
    if (!alignment) throw new Error("No reliable bracelet/dial alignment found.");
    rotations = alignment ? [alignment.rotation] : [];
  } else rotations = process.argv[3] ? [process.argv[3].split(",").map(Number)] : [[0, 0, 0], [90, 0, 0], [-90, 0, 0], [0, 0, 90], [0, 0, -90], [0, 180, 0]];
  for (const rotation of rotations) {
    group.position.set(0, 0, 0); group.scale.setScalar(1);
    group.rotation.set(...rotation.map(THREE.MathUtils.degToRad));
    group.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(group);
    const size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3());
    group.scale.setScalar(1 / size.x);
    group.position.copy(center).multiplyScalar(-1 / size.x);
    const opening = detectBraceletOpening(group);
    const casePoints = new THREE.Vector3();
    let caseCount = 0;
    if (opening) group.traverse((node) => {
      if (!node.isMesh) return;
      const positions = node.geometry.attributes.position, point = new THREE.Vector3();
      for (let i = 0; i < positions.count; i += 5) {
        point.fromBufferAttribute(positions, i).applyMatrix4(node.matrixWorld);
        if (Math.abs(point.y) > size.y / size.x * 0.35) {
          casePoints.add(point); caseCount++;
        }
      }
    });
    const caseDirection = caseCount ? casePoints.multiplyScalar(1 / caseCount).sub(new THREE.Vector3(...opening.center)).toArray() : null;
    console.log(JSON.stringify({ rotation, size: size.toArray(), center: center.toArray(), opening, caseDirection, caseCount }));
    if (process.argv[3] === "auto" && (!opening || !caseDirection || caseDirection[2] <= 0 ||
        Math.abs(caseDirection[0]) > caseDirection[2] * 0.5)) {
      throw new Error("Inferred model does not have a supported opening and outward case.");
    }
  }
}
