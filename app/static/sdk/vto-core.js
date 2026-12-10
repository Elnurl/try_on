/**
 * Eynek VTO runtime: 2.5D glasses (photo front + 3D temples) placed on a tracked face.
 *
 * Scene units: the camera is orthographic in video pixels; the `head` group carries
 * the face pose and is scaled px-per-mm, so everything under it is modelled in mm.
 * Head-local axes: x → wearer's left (screen right), y → up, z → out of the face.
 */
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

const DRACO_PATH = "/static/vendor/three/examples/jsm/libs/draco/gltf/";
let _gltfLoader = null;
function getGltfLoader() {
  if (!_gltfLoader) {
    const draco = new DRACOLoader();
    draco.setDecoderPath(DRACO_PATH);
    _gltfLoader = new GLTFLoader();
    _gltfLoader.setDRACOLoader(draco);
  }
  return _gltfLoader;
}

const DEFAULT_EYE_SPAN_MM = 88;
const DEFAULT_PD_MM = 63;
const IRIS_MM = 11.7;
const CALIB_SAMPLES = 90;
const PANTO_TILT = THREE.MathUtils.degToRad(7);
/** Depth (mm behind the front) where an uploaded model's temples start bending outward. */
const GLB_HINGE_DEPTH = 10;
/** Temples stay level with the head; ear-hook drop lives in the cut outline, not a global pitch. */
const TEMPLE_DROP = THREE.MathUtils.degToRad(0.35);
const LOST_FACE_MS = 400;
const USER_OFFSET_MM = 12;
const LM = {
  eyeA: 33,
  eyeB: 263,
  bridge: 168,
  forehead: 10,
  subnasal: 2,
  cheekA: 234,
  cheekB: 454,
  pupilA: 468,
  pupilB: 473,
  irisA: [469, 471],
  irisB: [474, 476],
};
// MediaPipe 468-landmark outer face oval (clockwise from top of forehead).
const FACE_OVAL = [
  10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288,
  397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136,
  172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
];

export class OneEuro {
  constructor(minCutoff = 1, beta = 0, dCutoff = 1, deadband = 0) {
    Object.assign(this, { minCutoff, beta, dCutoff, deadband });
    this.reset();
  }

  reset() {
    this.x = null;
    this.dx = 0;
  }

  static alpha(cutoff, dt) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }

  filter(x, dt) {
    if (this.x === null || dt <= 0) {
      if (this.x === null) this.x = x;
      return this.x;
    }
    const err = x - this.x;
    // Hold still through sub-pixel landmark noise so glasses don't shimmer at rest.
    if (this.deadband > 0 && Math.abs(err) < this.deadband && Math.abs(this.dx) < this.deadband * 14) {
      this.dx *= 0.82;
      return this.x;
    }
    const dx = err / dt;
    this.dx += OneEuro.alpha(this.dCutoff, dt) * (dx - this.dx);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += OneEuro.alpha(cutoff, dt) * err;
    return this.x;
  }
}

function loadTexture(url) {
  const loader = new THREE.TextureLoader();
  loader.setCrossOrigin("anonymous");
  return loader.loadAsync(url).then((tex) => {
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 16;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    return tex;
  });
}

function bentPlane(w, h, bend, lift = 0) {
  const geo = new THREE.PlaneGeometry(w, h, 64, 12);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i += 1) {
    const t = pos.getX(i) / (w / 2);
    pos.setZ(i, lift - bend * t * t);
  }
  geo.computeVertexNormals();
  return geo;
}

function shadowTexture(image) {
  const cw = 512;
  const ch = Math.max(64, Math.round((cw * image.height) / image.width));
  const pad = 24;
  const canvas = document.createElement("canvas");
  canvas.width = cw + pad * 2;
  canvas.height = ch + pad * 2;
  const ctx = canvas.getContext("2d");
  ctx.filter = "blur(9px)";
  ctx.drawImage(image, pad, pad, cw, ch);
  ctx.filter = "none";
  ctx.globalCompositeOperation = "source-in";
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return { tex, scaleX: canvas.width / cw, scaleY: canvas.height / ch };
}

/** Opaque rim-only texture (lenses stripped) for volumetric 3D front thickness layers. */
function rimTexture(image) {
  const cw = 512;
  const ch = Math.max(64, Math.round((cw * image.height) / image.width));
  const canvas = document.createElement("canvas");
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0, cw, ch);
  const img = ctx.getImageData(0, 0, cw, ch);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 210) {
      d[i + 3] = 0;
    } else {
      d[i] = Math.round(d[i] * 0.55);
      d[i + 1] = Math.round(d[i + 1] * 0.55);
      d[i + 2] = Math.round(d[i + 2] * 0.55);
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  return tex;
}

/** Realistic studio window reflection map; UV offset glides dynamically with head rotation. */
function glareTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  // Main diagonal studio softbox reflection with generous transparent margins for sliding.
  const g1 = ctx.createLinearGradient(32, 16, 224, 240);
  g1.addColorStop(0.0, "rgba(255,255,255,0)");
  g1.addColorStop(0.22, "rgba(255,255,255,0)");
  g1.addColorStop(0.32, "rgba(255,255,255,0.34)");
  g1.addColorStop(0.41, "rgba(255,255,255,0.1)");
  g1.addColorStop(0.49, "rgba(255,255,255,0)");
  g1.addColorStop(0.64, "rgba(255,255,255,0)");
  g1.addColorStop(0.71, "rgba(255,255,255,0.22)");
  g1.addColorStop(0.78, "rgba(255,255,255,0)");
  g1.addColorStop(1.0, "rgba(255,255,255,0)");
  ctx.fillStyle = g1;
  ctx.fillRect(0, 0, 256, 256);
  // Subtle upper curved sky sheen.
  const g2 = ctx.createRadialGradient(110, 64, 8, 110, 64, 110);
  g2.addColorStop(0, "rgba(240,248,255,0.26)");
  g2.addColorStop(0.6, "rgba(240,248,255,0.06)");
  g2.addColorStop(1, "rgba(240,248,255,0)");
  ctx.fillStyle = g2;
  ctx.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

function lensGlare(lens, w, h, bend, material) {
  const pts = (lens.polygon || []).map(([px, py]) => new THREE.Vector2((px - 0.5) * w, (0.5 - py) * h));
  if (pts.length < 3) return null;
  const geo = new THREE.ShapeGeometry(new THREE.Shape(pts));
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  const [bx, by, bw, bh] = lens.box;
  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const t = x / (w / 2);
    pos.setZ(i, 0.4 - bend * t * t);
    uv.setXY(i, (x / w + 0.5 - bx) / bw, 1 - (0.5 - y / h - by) / bh);
  }
  return new THREE.Mesh(geo, material);
}

/**
 * Real lens optics for 2.5D: the lens samples the camera/photo feed with a slight minification so
 * eyes behind the glass shrink the way they do through real minus lenses. Tint stays off for clear
 * glass (the front texture already carries it) and tiny for sunglasses so eyes don't go red.
 */
function lensRefraction(lens, w, h, bend, refractMats) {
  const pts = (lens.polygon || []).map(([px, py]) => new THREE.Vector2((px - 0.5) * w, (0.5 - py) * h));
  if (pts.length < 3) return null;
  const geo = new THREE.ShapeGeometry(new THREE.Shape(pts));
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i);
    const t = x / (w / 2);
    pos.setZ(i, -0.7 - bend * t * t);
  }
  const dark = lens.sunglass || (!lens.clear && (lens.opacity || 0) >= 0.62);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      tBg: { value: null },
      uCenter: { value: new THREE.Vector2(0.5, 0.5) },
      // Mild minification: strong values shifted/reddened eyes in earlier tests.
      uK: { value: dark ? 0.03 : 0.045 },
      uMirror: { value: 0 },
    },
    vertexShader: `
      varying vec2 vScreen;
      void main() {
        vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        vScreen = clip.xy / clip.w * 0.5 + 0.5;
        gl_Position = clip;
      }`,
    fragmentShader: `
      uniform sampler2D tBg;
      uniform vec2 uCenter;
      uniform float uK;
      uniform float uMirror;
      varying vec2 vScreen;
      void main() {
        vec2 uv = uCenter + (vScreen - uCenter) * (1.0 - uK);
        uv.x = uMirror > 0.5 ? 1.0 - uv.x : uv.x;
        gl_FragColor = vec4(texture2D(tBg, uv).rgb, 1.0);
      }`,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  refractMats.push(mat);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 3;
  const [bx, by, bw, bh] = lens.box;
  mesh.userData.center = new THREE.Vector3(((bx + bw / 2) - 0.5) * w, (0.5 - (by + bh / 2)) * h, 0);
  return mesh;
}

/** Smooth ergonomic 3D temple sized from the seller's side photo (mm). */
function templeGeometry(length, h0, h1, thick, side, metal) {
  const straight = length * 0.74;
  const hook = Math.min(24, Math.max(16, (length - straight) * 0.65));
  // Shaft stays level — downward sag here used to fake head-wrap from 3/4 photos incorrectly.
  const line = [];
  const n = 20;
  const leadIn = Math.max(2.2, thick * 0.7);
  for (let i = 0; i <= n; i += 1) {
    const f = i / n;
    const u = -leadIn + f * (straight + leadIn);
    line.push(new THREE.Vector2(u, 0));
  }
  const m = 10;
  for (let j = 1; j <= m; j += 1) {
    const f = j / m;
    const a = 0.05 + f * f * 0.78;
    const prev = line[line.length - 1];
    line.push(new THREE.Vector2(prev.x + Math.cos(a) * (hook / m), prev.y - Math.sin(a) * (hook / m)));
  }
  const top = [];
  const bottom = [];
  const total = line.length - 1;
  for (let k = 0; k <= total; k += 1) {
    const a = line[Math.max(0, k - 1)];
    const b = line[Math.min(total, k + 1)];
    const dir = b.clone().sub(a).normalize();
    const normal = new THREE.Vector2(-dir.y, dir.x);
    let h;
    if (k <= n) {
      const f = k / n;
      h = h0 + (h1 - h0) * Math.min(1, f * 1.15);
    } else {
      // Gentle ergonomic tip swell behind the ear, then rounded end.
      const f = (k - n) / m;
      const swell = metal ? 1 + 0.18 * Math.sin(f * Math.PI) : 1 + 0.28 * Math.sin(f * Math.PI);
      const endTaper = f > 0.78 ? 1 - ((f - 0.78) / 0.22) * 0.35 : 1;
      h = h1 * swell * endTaper;
    }
    top.push(line[k].clone().addScaledVector(normal, h / 2));
    bottom.push(line[k].clone().addScaledVector(normal, -h / 2));
  }
  const shape = new THREE.Shape([...top, ...bottom.reverse()]);
  const bevel = Math.min(0.45, thick * 0.28, h1 * 0.22);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: thick,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelOffset: -bevel * 0.4,
    bevelSegments: 3,
    curveSegments: 4,
  });
  geo.translate(0, 0, -thick / 2);
  geo.rotateY(Math.PI / 2);
  // Subtle inward curve behind the ear so the tip hugs the head naturally.
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i += 1) {
    const z = pos.getZ(i);
    if (z < -straight) {
      const f = THREE.MathUtils.clamp((-z - straight) / hook, 0, 1);
      pos.setX(i, pos.getX(i) - side * 4.5 * f * f);
    }
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Temple extruded from its real outline in the seller's side photo (mm, hinge at u = 0), with
 * the rectified photo projected onto it from the side: shape, hook, colour and logo as photographed.
 *
 * Any early "sag" in the outline is treated as head-wrap (bent in X toward the skull), not as a
 * vertical droop — matching how a 3/4 side photo foreshortens the wrap around the head.
 */
function cutTempleGeometry(cut, thick, side) {
  const raw = cut.outline || [];
  const [uMax, vMin, vMax] = cut.box;
  const heights = raw
    .slice(0, Math.max(2, raw.length >> 1))
    .map(([, vt, vb]) => vt - vb)
    .sort((a, b) => a - b);
  const h = heights[heights.length >> 1] || 4;
  const dropAt = -Math.max(2.8, h * 0.5);
  let hookIdx = Math.floor(raw.length * 0.78);
  for (let i = Math.floor(raw.length * 0.55); i < raw.length; i += 1) {
    if ((raw[i][1] + raw[i][2]) / 2 < dropAt) {
      hookIdx = i;
      break;
    }
  }
  let wrap = typeof cut.wrapMm === "number" ? cut.wrapMm : 0;
  for (let i = 0; i < hookIdx; i += 1) {
    wrap = Math.max(wrap, -((raw[i][1] + raw[i][2]) / 2));
  }
  wrap = THREE.MathUtils.clamp(wrap, 0, 14);
  const hook0 = raw.length ? (raw[Math.min(hookIdx, raw.length - 1)][1] + raw[Math.min(hookIdx, raw.length - 1)][2]) / 2 : 0;
  const pts = raw.map(([u, vt, vb], i) => {
    const half = (vt - vb) / 2;
    let mid = (vt + vb) / 2;
    if (i < hookIdx) mid = 0;
    else mid = Math.max(mid - hook0, -18);
    return [u, mid + half, mid - half];
  });
  const straight = cut.straightMm != null ? cut.straightMm : pts[Math.min(hookIdx, pts.length - 1)]?.[0] ?? uMax * 0.74;
  // Overlap into the endpiece so the photo-cut arm never leaves a hinge hairline.
  const leadIn = Math.max(2.2, thick * 0.7);
  const lead = [-leadIn, pts[0][1], pts[0][2]];
  const all = [lead, ...pts];
  const shape = new THREE.Shape([
    ...all.map(([u, vt]) => new THREE.Vector2(u, vt)),
    ...all.map(([u, , vb]) => new THREE.Vector2(u, vb)).reverse(),
  ]);
  const bevel = Math.min(0.4, thick * 0.25, h * 0.2);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: thick,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelOffset: -bevel,
    bevelSegments: 3,
    curveSegments: 5,
  });
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  for (let i = 0; i < pos.count; i += 1) {
    uv.setXY(i, pos.getX(i) / uMax, (pos.getY(i) - vMin) / (vMax - vMin));
  }
  geo.translate(0, 0, -thick / 2);
  geo.rotateY(Math.PI / 2);
  const hook = Math.max(8, uMax - straight);
  for (let i = 0; i < pos.count; i += 1) {
    const z = pos.getZ(i);
    // Head-wrap from the side photo → inward X along the shaft (not downward Y).
    const along = THREE.MathUtils.clamp(-z / Math.max(uMax, 1), 0, 1);
    const wrapF = Math.min(1, along / 0.78);
    pos.setX(i, pos.getX(i) - side * wrap * 0.65 * wrapF * wrapF);
    if (z < -straight) {
      const f = THREE.MathUtils.clamp((-z - straight) / hook, 0, 1);
      pos.setX(i, pos.getX(i) - side * 4.5 * f * f);
    }
  }
  geo.computeVertexNormals();
  return { geo, straight, length: uMax, height: h };
}

/** Map a straight-section pattern/logo strip cleanly onto the smooth 3D temple. */
function templeTexture(tex, straightMm, heightMm) {
  const t = tex.clone();
  t.wrapS = THREE.ClampToEdgeWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  const span = Math.max(20, straightMm * 0.82);
  const h = Math.max(2, heightMm);
  t.repeat.set(1 / span, 1 / h);
  t.offset.set(-0.08, 0.5);
  t.needsUpdate = true;
  return t;
}

/** Camera-sensor style noise: unifies the CG glasses with the photo/video grain. */
function grainTexture() {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext("2d");
  const img = ctx.createImageData(256, 256);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = 128 + (Math.random() - 0.5) * 255;
    img.data[i] = v;
    img.data[i + 1] = v;
    img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  return t;
}

function blobTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 31);
  g.addColorStop(0, "rgba(0,0,0,1)");
  g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(canvas);
}

/** Softly fade temple tips behind the ear in live mode (stays 100% solid in 3D preview). */
function attachTempleFade(mat, fadeStartZ, fadeEndZ, liveUniform) {
  mat.transparent = true;
  mat.depthWrite = true;
  mat.customProgramCacheKey = () => "eynek-temple-fade";
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uLiveFade = liveUniform;
    shader.uniforms.uFadeStart = { value: fadeStartZ };
    shader.uniforms.uFadeEnd = { value: fadeEndZ };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying float vTempleZ;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvTempleZ = position.z;");
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        "#include <common>\nuniform float uLiveFade;\nuniform float uFadeStart;\nuniform float uFadeEnd;\nvarying float vTempleZ;",
      )
      .replace(
        "#include <color_fragment>",
        "#include <color_fragment>\nif (uLiveFade > 0.5) { float tf = smoothstep(uFadeEnd, uFadeStart, vTempleZ); if (tf < 0.02) discard; diffuseColor.a *= tf; }",
      );
  };
}

/** Single continuous 3D head+ear occluder in head-local mm (replaces disconnected spheres & 2D fan). */
function buildHeadOccluder() {
  const geo = new THREE.SphereGeometry(1, 48, 32);
  const pos = geo.attributes.position;
  const ss = (e0, e1, x) => {
    const t = THREE.MathUtils.clamp((x - e0) / (e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  };
  for (let i = 0; i < pos.count; i += 1) {
    const ux = pos.getX(i);
    const uy = pos.getY(i);
    const uz = pos.getZ(i);
    const y = -10 + uy * 108;
    // Flatter anatomical front face (forehead/eye-sockets/cheekbones) so the far temple
    // hides right behind the outer brow/eye corner instead of crossing in front of the pupil.
    const uzShaped = uz > 0 ? Math.pow(uz, 0.55) : uz;
    const z = -92 + uzShaped * 91; // front apex at z = -1mm, back of cranium at z = -183mm
    let xFactor = 1.0;
    // Natural cheek/jaw taper below eye level.
    xFactor -= 0.12 * ss(-22, -98, y);
    // Subtle temple-channel recess all the way to the ear (z = -100mm) so the near temple reaches
    // the top of the ear cleanly without ever getting cut short or notched on 3/4 turns.
    const inTempleZ = ss(-102, -88, z) * (1 - ss(-20, -4, z));
    const inTempleY = ss(-20, -6, y) * (1 - ss(10, 24, y));
    xFactor -= 0.075 * inTempleZ * inTempleY * ss(0.4, 0.85, Math.abs(ux));
    // Seamless behind-ear flare starts AFTER the ear apex (z < -98mm) so the temple reaches the
    // ear fully, then stays buried behind the ear with zero floating rear tips.
    const behindEar = 1 - ss(-116, -96, z);
    const earBandY = ss(-58, -32, y) * (1 - ss(8, 28, y));
    xFactor += 0.24 * behindEar * earBandY * ss(0.3, 0.75, Math.abs(ux));
    pos.setXYZ(i, ux * xFactor, y, z);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Yaw that turns an uploaded model's front toward +z. Temple length is close to frame width, so
 * the bounding box alone can't tell depth from width; the lenses can: they are thin along the
 * depth axis and sit at the front end of it. Without lenses, the heavier front end decides.
 */
function glbFacingYaw(model) {
  model.updateMatrixWorld(true);
  const all = new THREE.Box3().setFromObject(model);
  const glass = new THREE.Box3();
  const v = new THREE.Vector3();
  const sum = new THREE.Vector3();
  let count = 0;
  model.traverse((node) => {
    if (!node.isMesh || !node.geometry.attributes.position) return;
    const mats = Array.isArray(node.material) ? node.material : [node.material];
    const isGlass =
      /lens|glass/i.test(node.name) ||
      mats.some((m) => m && (m.transparent || (m.opacity ?? 1) < 0.98 || (m.transmission ?? 0) > 0.05));
    if (isGlass) glass.expandByObject(node);
    const pos = node.geometry.attributes.position;
    const stride = Math.max(1, Math.floor(pos.count / 4000));
    for (let i = 0; i < pos.count; i += stride) {
      sum.add(v.fromBufferAttribute(pos, i).applyMatrix4(node.matrixWorld));
      count += 1;
    }
  });
  const center = all.getCenter(new THREE.Vector3());
  const allSize = all.getSize(new THREE.Vector3());
  let depthIsX;
  let front;
  if (!glass.isEmpty()) {
    const g = glass.getSize(new THREE.Vector3());
    depthIsX = g.x < g.z;
    const gc = glass.getCenter(new THREE.Vector3());
    front = depthIsX ? gc.x - center.x : gc.z - center.z;
  } else {
    const mean = sum.divideScalar(Math.max(1, count));
    const offX = (mean.x - center.x) / Math.max(1e-6, allSize.x);
    const offZ = (mean.z - center.z) / Math.max(1e-6, allSize.z);
    depthIsX = Math.abs(offX) > Math.abs(offZ);
    front = depthIsX ? offX : offZ;
  }
  if (depthIsX) return front >= 0 ? -Math.PI / 2 : Math.PI / 2;
  return front >= 0 ? 0 : Math.PI;
}

/**
 * Image-to-3D models (TRELLIS, Hunyuan, ...) emit one mesh with the lenses baked into the frame
 * texture as an opaque surface. Each lens is grown over the mesh from a ray hit at its centre
 * (texture-colour similarity, bounded to its half of the frame) and moved to a glass mesh.
 */
function splitBakedGlass(model, W) {
  const meshes = [];
  let hasGlass = false;
  model.traverse((n) => {
    if (!n.isMesh) return;
    const mats = Array.isArray(n.material) ? n.material : [n.material];
    if (
      /lens|glass/i.test(n.name) ||
      mats.some((m) => m && (m.transparent || (m.opacity ?? 1) < 0.98 || (m.transmission ?? 0) > 0.05))
    ) {
      hasGlass = true;
    }
    meshes.push(n);
  });
  if (hasGlass) return;
  model.updateMatrixWorld(true);
  const ray = new THREE.Raycaster();
  for (const mesh of meshes) {
    const mat = Array.isArray(mesh.material) ? null : mesh.material;
    const img = mat && mat.map && mat.map.image;
    const geo = mesh.geometry;
    if (!img || !geo.attributes.uv || !img.width) continue;
    const tw = Math.min(1024, img.width);
    const th = Math.max(1, Math.round((img.height * tw) / img.width));
    const cv = document.createElement("canvas");
    cv.width = tw;
    cv.height = th;
    const cctx = cv.getContext("2d", { willReadFrequently: true });
    cctx.drawImage(img, 0, 0, tw, th);
    const texel = cctx.getImageData(0, 0, tw, th).data;
    const flipY = mat.map.flipY;

    const posAttr = geo.attributes.position;
    const uvAttr = geo.attributes.uv;
    const nV = posAttr.count;
    const index = geo.index ? Array.from(geo.index.array) : Array.from({ length: nV }, (_, i) => i);
    const nT = Math.floor(index.length / 3);
    const wp = new Float32Array(nV * 3);
    const v = new THREE.Vector3();
    for (let i = 0; i < nV; i += 1) {
      v.fromBufferAttribute(posAttr, i).applyMatrix4(mesh.matrixWorld);
      wp[i * 3] = v.x;
      wp[i * 3 + 1] = v.y;
      wp[i * 3 + 2] = v.z;
    }
    // Welded vertex ids: UV seams duplicate positions, adjacency must cross them.
    const weld = new Int32Array(nV);
    const keyMap = new Map();
    for (let i = 0; i < nV; i += 1) {
      const k = `${Math.round(wp[i * 3] * 20)},${Math.round(wp[i * 3 + 1] * 20)},${Math.round(wp[i * 3 + 2] * 20)}`;
      let id = keyMap.get(k);
      if (id === undefined) {
        id = keyMap.size;
        keyMap.set(k, id);
      }
      weld[i] = id;
    }
    const edgeTris = new Map();
    const cen = new Float32Array(nT * 3);
    const col = new Float32Array(nT * 3);
    for (let t = 0; t < nT; t += 1) {
      const a = index[t * 3];
      const b = index[t * 3 + 1];
      const c = index[t * 3 + 2];
      let u = 0;
      let w = 0;
      for (const i of [a, b, c]) {
        cen[t * 3] += wp[i * 3] / 3;
        cen[t * 3 + 1] += wp[i * 3 + 1] / 3;
        cen[t * 3 + 2] += wp[i * 3 + 2] / 3;
        u += uvAttr.getX(i) / 3;
        w += uvAttr.getY(i) / 3;
      }
      const px = THREE.MathUtils.clamp(Math.floor((u - Math.floor(u)) * tw), 0, tw - 1);
      const vv = flipY ? 1 - (w - Math.floor(w)) : w - Math.floor(w);
      const py = THREE.MathUtils.clamp(Math.floor(vv * th), 0, th - 1);
      const o = (py * tw + px) * 4;
      col[t * 3] = texel[o];
      col[t * 3 + 1] = texel[o + 1];
      col[t * 3 + 2] = texel[o + 2];
      for (const [p, q] of [
        [a, b],
        [b, c],
        [c, a],
      ]) {
        const e0 = Math.min(weld[p], weld[q]);
        const e1 = Math.max(weld[p], weld[q]);
        const k = e0 * 4194304 + e1;
        const list = edgeTris.get(k);
        if (list) list.push(t);
        else edgeTris.set(k, [t]);
      }
    }
    const neighbours = (t) => {
      const out = [];
      for (const [p, q] of [
        [index[t * 3], index[t * 3 + 1]],
        [index[t * 3 + 1], index[t * 3 + 2]],
        [index[t * 3 + 2], index[t * 3]],
      ]) {
        const e0 = Math.min(weld[p], weld[q]);
        const e1 = Math.max(weld[p], weld[q]);
        for (const n of edgeTris.get(e0 * 4194304 + e1) || []) if (n !== t) out.push(n);
      }
      return out;
    };

    const isLens = new Uint8Array(nT);
    const prevSide = mat.side;
    mat.side = THREE.DoubleSide;
    for (const side of [-1, 1]) {
      const cx = side * W * 0.25;
      ray.set(new THREE.Vector3(cx, -2, 80), new THREE.Vector3(0, 0, -1));
      const seeds = ray
        .intersectObject(mesh, false)
        .filter((hit) => hit.point.z > -14 && hit.faceIndex != null)
        .map((hit) => hit.faceIndex);
      if (!seeds.length) continue;
      const s0 = seeds[0];
      const sc = [col[s0 * 3], col[s0 * 3 + 1], col[s0 * 3 + 2]];
      const region = [];
      const seen = new Uint8Array(nT);
      const queue = [...seeds];
      for (const s of seeds) seen[s] = 1;
      const cap = nT * 0.45;
      while (queue.length && region.length < cap) {
        const t = queue.pop();
        const dr = col[t * 3] - sc[0];
        const dg = col[t * 3 + 1] - sc[1];
        const db = col[t * 3 + 2] - sc[2];
        const x = cen[t * 3];
        if (dr * dr + dg * dg + db * db > 40 * 40) continue;
        if (Math.sign(x) !== side || Math.abs(x) > W * 0.5 - 2 || cen[t * 3 + 2] < -14) continue;
        region.push(t);
        for (const n of neighbours(t)) {
          if (!seen[n]) {
            seen[n] = 1;
            queue.push(n);
          }
        }
      }
      let x0 = Infinity;
      let x1 = -Infinity;
      for (const t of region) {
        x0 = Math.min(x0, cen[t * 3]);
        x1 = Math.max(x1, cen[t * 3]);
      }
      const span = x1 - x0;
      // A real lens spans roughly a quarter to a half of the frame width; anything else leaked.
      if (region.length < 8 || span < W * 0.18 || span > W * 0.5) continue;
      for (const t of region) isLens[t] = 1;
    }
    mat.side = prevSide;

    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    for (let t = 0; t < nT; t += 1) {
      if (!isLens[t]) continue;
      r += col[t * 3];
      g += col[t * 3 + 1];
      b += col[t * 3 + 2];
      n += 1;
    }
    if (!n) continue;
    r /= n;
    g /= n;
    b /= n;

    // Triangles straddle the painted lens edge, so the cut happens per texel: the grown region
    // plus two rings of neighbours bound where to look, texture colour decides what is glass.
    const near = isLens.slice();
    for (let ring = 0; ring < 2; ring += 1) {
      const add = [];
      for (let t = 0; t < nT; t += 1) {
        if (!near[t]) continue;
        for (const nb of neighbours(t)) if (!near[nb] && cen[nb * 3 + 2] > -14) add.push(nb);
      }
      for (const t of add) near[t] = 1;
    }
    cctx.clearRect(0, 0, tw, th);
    cctx.fillStyle = "#fff";
    cctx.strokeStyle = "#fff";
    cctx.lineWidth = 1.5;
    const lensIdx = [];
    const uvPx = (i) => {
      const vv = uvAttr.getY(i);
      return [uvAttr.getX(i) * tw, (flipY ? 1 - vv : vv) * th];
    };
    for (let t = 0; t < nT; t += 1) {
      if (!near[t]) continue;
      const a = index[t * 3];
      const bb = index[t * 3 + 1];
      const c = index[t * 3 + 2];
      lensIdx.push(a, bb, c);
      const [ax, ay] = uvPx(a);
      const [bx, by] = uvPx(bb);
      const [qx, qy] = uvPx(c);
      cctx.beginPath();
      cctx.moveTo(ax, ay);
      cctx.lineTo(bx, by);
      cctx.lineTo(qx, qy);
      cctx.closePath();
      cctx.fill();
      cctx.stroke();
    }
    const area = cctx.getImageData(0, 0, tw, th).data;
    const lv = new Uint8Array(tw * th);
    for (let p = 0; p < tw * th; p += 1) {
      const o = p * 4;
      if (area[o + 3] === 0) continue;
      const dr = texel[o] - r;
      const dg = texel[o + 1] - g;
      const db = texel[o + 2] - b;
      const d = Math.sqrt(dr * dr + dg * dg + db * db);
      lv[p] = Math.round((1 - THREE.MathUtils.smoothstep(d, 30, 58)) * 255);
    }
    // Baked reflections and specks differ in colour from the glass; frame-coloured texels that the
    // glass encloses in UV space (not connected to anything outside the lens area) are glass too.
    const isFrame = (p) => area[p * 4 + 3] > 0 && lv[p] < 128;
    const reached = new Uint8Array(tw * th);
    const stack = [];
    for (let p = 0; p < tw * th; p += 1) {
      if (!isFrame(p)) continue;
      const x = p % tw;
      const y = (p - x) / tw;
      const open =
        x === 0 || y === 0 || x === tw - 1 || y === th - 1 ||
        !area[(p - 1) * 4 + 3] || !area[(p + 1) * 4 + 3] || !area[(p - tw) * 4 + 3] || !area[(p + tw) * 4 + 3];
      if (open) {
        reached[p] = 1;
        stack.push(p);
      }
    }
    while (stack.length) {
      const p = stack.pop();
      const x = p % tw;
      for (const q of [x > 0 ? p - 1 : -1, x < tw - 1 ? p + 1 : -1, p - tw, p + tw]) {
        if (q < 0 || q >= tw * th || reached[q] || !isFrame(q)) continue;
        reached[q] = 1;
        stack.push(q);
      }
    }
    const lensPx = new Uint8Array(tw * th * 4);
    const framePx = new Uint8Array(tw * th * 4);
    for (let p = 0; p < tw * th; p += 1) {
      const o = p * 4;
      const k = isFrame(p) && !reached[p] ? 255 : lv[p];
      lensPx[o] = lensPx[o + 1] = lensPx[o + 2] = k;
      framePx[o] = framePx[o + 1] = framePx[o + 2] = 255 - k;
      lensPx[o + 3] = framePx[o + 3] = 255;
    }
    const maskTex = (px) => {
      const tex = new THREE.DataTexture(px, tw, th, THREE.RGBAFormat);
      tex.flipY = false;
      tex.magFilter = THREE.LinearFilter;
      tex.minFilter = THREE.LinearFilter;
      tex.needsUpdate = true;
      return tex;
    };
    mat.alphaMap = maskTex(framePx);
    mat.alphaTest = 0.5;
    mat.needsUpdate = true;

    const lensGeo = new THREE.BufferGeometry();
    for (const [name, attr] of Object.entries(geo.attributes)) lensGeo.setAttribute(name, attr);
    lensGeo.setIndex(lensIdx);
    const lensBox = { [-1]: new THREE.Box3(), [1]: new THREE.Box3() };
    for (let t = 0; t < nT; t += 1) {
      if (!isLens[t]) continue;
      for (const i of [index[t * 3], index[t * 3 + 1], index[t * 3 + 2]]) {
        v.set(wp[i * 3], wp[i * 3 + 1], wp[i * 3 + 2]);
        lensBox[Math.sign(cen[t * 3]) || 1].expandByPoint(v);
      }
    }
    const lensMask = maskTex(lensPx);
    for (const glassMat of glassMaterials(lensMask, [r, g, b], lensBox[-1], lensBox[1])) {
      glassMat.userData.bakedGlass = true;
      const glass = new THREE.Mesh(lensGeo, glassMat);
      glass.name = "lens_baked";
      glass.position.copy(mesh.position);
      glass.quaternion.copy(mesh.quaternion);
      glass.scale.copy(mesh.scale);
      mesh.parent.add(glass);
    }
  }
}

/**
 * Two-pass lens glass. Pass 1 multiplies what is behind by the lens transmission colour, so eyes and
 * skin keep their contrast like through real tinted glass. Pass 2 adds reflections from a base-curve
 * lens (sky gradient, fresnel rim, a sliding highlight band) that move as the head turns. The stencil
 * applies each pass once per pixel, even where the lens shell's front and back surfaces overlap.
 */
function glassMaterials(mask, rgb, boxL, boxR) {
  const [r, g, b] = rgb.map((c) => c / 255);
  const luma = 0.299 * r + 0.587 * g + 0.114 * b;
  const dark = luma < 120 / 255;
  const peak = Math.max(r, g, b, 1e-3);
  const transmit = dark ? THREE.MathUtils.clamp(0.18 + luma * 0.9, 0.3, 0.6) : 0.94;
  const hue = new THREE.Color(r / peak, g / peak, b / peak).lerp(new THREE.Color(1, 1, 1), dark ? 0.4 : 0.85);
  const tint = hue.multiplyScalar(transmit);
  const lensUniform = (box) => {
    const c = box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3());
    const s = box.isEmpty() ? new THREE.Vector3(25, 20, 1) : box.getSize(new THREE.Vector3());
    return new THREE.Vector4(c.x, c.y, Math.max(8, s.x / 2), Math.max(8, s.y / 2));
  };
  const uniforms = {
    uMask: { value: mask },
    uTint: { value: tint },
    uLensL: { value: lensUniform(boxL) },
    uLensR: { value: lensUniform(boxR) },
    uStrength: { value: dark ? 1.0 : 0.75 },
  };
  const vertexShader = `
    uniform vec4 uLensL;
    uniform vec4 uLensR;
    varying vec2 vUv;
    varying vec3 vN;
    varying vec3 vV;
    void main() {
      vUv = uv;
      vec4 lens = position.x < 0.0 ? uLensL : uLensR;
      vec2 q = (position.xy - lens.xy) / lens.zw;
      vN = normalize(normalMatrix * normalize(vec3(q.x * 0.38, q.y * 0.3, 1.0)));
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      vV = projectionMatrix[2][3] == 0.0 ? vec3(0.0, 0.0, 1.0) : normalize(-mv.xyz);
      gl_Position = projectionMatrix * mv;
    }`;
  const once = (bit) => ({
    stencilWrite: true,
    stencilRef: bit,
    stencilFuncMask: bit,
    stencilWriteMask: bit,
    stencilFunc: THREE.NotEqualStencilFunc,
    stencilZPass: THREE.ReplaceStencilOp,
  });
  const tintMat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader: `
      uniform sampler2D uMask;
      uniform vec3 uTint;
      varying vec2 vUv;
      void main() {
        float m = texture2D(uMask, vUv).g;
        if (m < 0.02) discard;
        gl_FragColor = vec4(mix(vec3(1.0), uTint, m), 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.ZeroFactor,
    blendDst: THREE.SrcColorFactor,
    ...once(1),
  });
  const reflectMat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader: `
      uniform sampler2D uMask;
      uniform float uStrength;
      varying vec2 vUv;
      varying vec3 vN;
      varying vec3 vV;
      void main() {
        float m = texture2D(uMask, vUv).g;
        if (m < 0.02) discard;
        vec3 n = normalize(vN);
        vec3 v = normalize(vV);
        float ndv = clamp(dot(n, v), 0.0, 1.0);
        float fres = 0.04 + 0.96 * pow(1.0 - ndv, 5.0);
        vec3 rf = reflect(-v, n);
        float sky = smoothstep(-0.2, 0.7, rf.y);
        float band = exp(-pow((rf.x * 0.6 + rf.y - 0.22) / 0.09, 2.0));
        vec3 env = mix(vec3(0.03), vec3(0.62, 0.68, 0.76), sky) + vec3(0.32) * band;
        gl_FragColor = vec4(env * (0.12 + 2.5 * fres) * uStrength * m, 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    ...once(2),
  });
  return [tintMat, reflectMat];
}

/** Inner x (mm) of the temples of an uploaded model: the head occluder must stay inside it. */
function glbTempleInnerX(model) {
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const depth = box.max.z - box.min.z;
  const xs = [];
  const v = new THREE.Vector3();
  model.traverse((n) => {
    if (!n.isMesh || !n.visible || /lens|glass/i.test(n.name)) return;
    const pos = n.geometry.attributes.position;
    const stride = Math.max(1, Math.floor(pos.count / 6000));
    for (let i = 0; i < pos.count; i += stride) {
      v.fromBufferAttribute(pos, i).applyMatrix4(n.matrixWorld);
      if (v.z < -25 && v.z > box.max.z - depth * 0.7) xs.push(Math.abs(v.x));
    }
  });
  if (xs.length < 20) return 0;
  xs.sort((a, b) => a - b);
  return xs[Math.floor(xs.length * 0.03)];
}

/**
 * Depth (head-local z, mm) where the arms of an uploaded model start curling down behind the ear:
 * the top edge of the arm leaves the straight line it follows from the hinge. Null when the arms
 * have no ear hook.
 */
function glbEarHookZ(model, W) {
  const BIN = 4;
  const bins = new Map();
  let depth = 0;
  const v = new THREE.Vector3();
  model.traverse((n) => {
    if (!n.isMesh || /lens|glass/i.test(n.name)) return;
    const pos = n.geometry.attributes.position;
    const stride = Math.max(1, Math.floor(pos.count / 40000));
    for (let i = 0; i < pos.count; i += stride) {
      v.fromBufferAttribute(pos, i);
      if (Math.abs(v.x) < W * 0.3 || v.z > -20) continue;
      depth = Math.max(depth, -v.z);
      const b = Math.floor(-v.z / BIN);
      const ys = bins.get(b);
      if (ys) ys.push(v.y);
      else bins.set(b, [v.y]);
    }
  });
  if (depth < 70) return null;
  const top = [];
  for (const [b, ys] of bins) {
    if (ys.length < 4) continue;
    ys.sort((a, c) => a - c);
    top.push([(b + 0.5) * BIN, ys[Math.floor(ys.length * 0.9)]]);
  }
  top.sort((a, c) => a[0] - c[0]);
  const front = top.filter(([d]) => d <= depth * 0.55);
  if (front.length < 4) return null;
  const md = front.reduce((s, [d]) => s + d, 0) / front.length;
  const my = front.reduce((s, [, y]) => s + y, 0) / front.length;
  const slope =
    front.reduce((s, [d, y]) => s + (d - md) * (y - my), 0) / front.reduce((s, [d]) => s + (d - md) ** 2, 0);
  const drop = ([d, y]) => my + slope * (d - md) - y;
  let hook = null;
  let deepest = 0;
  for (let i = top.length - 1; i >= 0 && top[i][0] > depth * 0.55; i -= 1) {
    const dr = drop(top[i]);
    if (dr < 2.5) break;
    deepest = Math.max(deepest, dr);
    hook = top[i][0];
  }
  return hook !== null && deepest >= 6 ? -hook : null;
}

/** Load and normalise a real 3D .glb eyewear model into head-local millimetres. */
async function buildGlbGlasses(manifest) {
  const [gltf, frontTex] = await Promise.all([
    getGltfLoader().loadAsync(manifest.model),
    manifest.autoGlb && manifest.texture ? loadTexture(manifest.texture).catch(() => null) : Promise.resolve(null),
  ]);
  const model = gltf.scene;
  const W = manifest.widthMm || 138;
  const tLeft = model.getObjectByName("temple_left");
  const tRight = model.getObjectByName("temple_right");
  const isAuto = Boolean(manifest.autoGlb && tLeft && tRight);

  const root = new THREE.Group();
  const face = new THREE.Group();
  const pivots = [];
  let modelHeightMm = manifest.heightMm || W / (manifest.aspect || 2.8);
  let bendMm = W * 0.055;
  let straightMm = ((manifest.temple && manifest.temple.lengthMm) || 145) * 0.74;
  let templeInnerX = 0;
  const templeSplayUniform = { value: 0 };
  const templeFadeUniform = { value: 1.0 };

  model.updateMatrixWorld(true);
  if (isAuto) {
    // Auto-generated 3D GLB is already centred on the nose bridge (0,0,0) with front apex at z=0.
    const frontNode = model.getObjectByName("front_frame") || model;
    const fBox = new THREE.Box3().setFromObject(frontNode);
    const fSize = fBox.getSize(new THREE.Vector3());
    const scale = fSize.x > 1e-4 ? W / fSize.x : 1000;
    model.scale.setScalar(scale);
    modelHeightMm = fSize.y > 1e-4 ? fSize.y * scale : modelHeightMm;
    face.rotation.x = PANTO_TILT;

    for (const [pivot, side] of [
      [tRight, -1],
      [tLeft, 1],
    ]) {
      pivot.rotation.x = -PANTO_TILT - TEMPLE_DROP;
      pivot.userData.side = side;
      pivot.userData.hingeX = Math.abs(pivot.position.x) * scale;
      pivots.push(pivot);
    }
  } else {
    // External uploaded GLB: turn the front to face +z, scale to widthMm, align nose bridge.
    model.rotation.y = glbFacingYaw(model);
    model.updateMatrixWorld(true);
    let box = new THREE.Box3().setFromObject(model);
    let size = box.getSize(new THREE.Vector3());
    const scale = size.x > 1e-4 ? W / size.x : 1;
    model.scale.multiplyScalar(scale);
    model.updateMatrixWorld(true);
    box = new THREE.Box3().setFromObject(model);
    size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const bridgeY = box.max.y - size.y * 0.42;
    model.position.set(-center.x, -bridgeY, -box.max.z);
    modelHeightMm = size.y || W / 2.8;
    straightMm = Math.max(70, (size.z || 140) * 0.72);
    // Bake every transform into the vertices so mesh-local space is head-local mm; the temple
    // splay below bends geometry in that space.
    model.updateMatrixWorld(true);
    const nodes = [];
    model.traverse((n) => nodes.push([n, n.matrixWorld.clone()]));
    for (const [n, m] of nodes) {
      if (n.isMesh && n.geometry) {
        n.geometry = n.geometry.clone().applyMatrix4(m);
        if (!n.geometry.attributes.normal) n.geometry.computeVertexNormals();
      }
      n.position.set(0, 0, 0);
      n.quaternion.identity();
      n.scale.set(1, 1, 1);
    }
    model.updateMatrixWorld(true);
    // Image-to-3D models guess temple length; stretch the arms to the catalogue length.
    const templeMm = manifest.sizes && manifest.sizes.temple;
    if (templeMm && size.z > 40) {
      const k = THREE.MathUtils.clamp(templeMm / size.z, 0.9, 1.25);
      model.traverse((n) => {
        if (!n.isMesh) return;
        const pos = n.geometry.attributes.position;
        for (let i = 0; i < pos.count; i += 1) {
          const z = pos.getZ(i);
          if (z < -GLB_HINGE_DEPTH) pos.setZ(i, -GLB_HINGE_DEPTH + (z + GLB_HINGE_DEPTH) * k);
        }
        pos.needsUpdate = true;
        n.geometry.computeBoundingBox();
        n.geometry.computeBoundingSphere();
      });
      straightMm = Math.max(70, size.z * k * 0.72);
    }
    // On a face the arm ends where it meets the ear: the behind-ear hook is never drawn.
    const hookZ = glbEarHookZ(model, W);
    splitBakedGlass(model, W);
    templeInnerX = glbTempleInnerX(model);
    model.traverse((n) => {
      if (!n.isMesh || /lens|glass/i.test(n.name)) return;
      const pos = n.geometry.attributes.position;
      const bend = new Float32Array(pos.count);
      for (let i = 0; i < pos.count; i += 1) {
        const x = pos.getX(i);
        const z = pos.getZ(i);
        const outer = THREE.MathUtils.smoothstep(Math.abs(x), W * 0.3, W * 0.42);
        bend[i] = Math.sign(x) * Math.max(0, -z - GLB_HINGE_DEPTH) * outer;
      }
      n.geometry.setAttribute("templeBend", new THREE.BufferAttribute(bend, 1));
      const mats = Array.isArray(n.material) ? n.material : [n.material];
      for (const m of mats) {
        if (!m) continue;
        m.onBeforeCompile = (shader) => {
          shader.uniforms.templeSplay = templeSplayUniform;
          shader.vertexShader = shader.vertexShader
            .replace(
              "#include <common>",
              "#include <common>\nattribute float templeBend;\nuniform float templeSplay;\nvarying float vTempleZ;",
            )
            .replace(
              "#include <begin_vertex>",
              "#include <begin_vertex>\ntransformed.x += templeBend * templeSplay;\nvTempleZ = position.z;",
            );
          if (hookZ === null) return;
          shader.uniforms.uLiveFade = templeFadeUniform;
          shader.uniforms.uFadeStart = { value: hookZ + 7 };
          shader.uniforms.uFadeEnd = { value: hookZ };
          shader.fragmentShader = shader.fragmentShader
            .replace(
              "#include <common>",
              "#include <common>\nuniform float uLiveFade;\nuniform float uFadeStart;\nuniform float uFadeEnd;\nvarying float vTempleZ;",
            )
            .replace(
              "#include <alphatest_fragment>",
              // These materials are opaque: alpha carries the fade only, never the texture's alpha.
              "#include <alphatest_fragment>\nfloat tf = uLiveFade > 0.5 ? smoothstep(uFadeEnd, uFadeStart, vTempleZ) : 1.0;\nif (tf < 0.02) discard;\ndiffuseColor.a = tf;",
            );
        };
        m.customProgramCacheKey = () => (hookZ === null ? "glbTempleSplay" : "glbTempleSplayFade");
        m.userData.templeFade = hookZ !== null;
        m.needsUpdate = true;
      }
    });
  }

  const liftMats = [];
  model.traverse((node) => {
    if (!node.isMesh) return;
    const isPad = /nose_pad/i.test(node.name);
    const isLensNode = /lens|glass/i.test(node.name);
    const isTempleNode = /temple_(left|right)/i.test(node.name);
    // Auto-GLB clear glass: hide the mesh (rim edge reads as a second ring; glare is enough).
    // Tinted / sunglass lenses stay visible so 3D matches the 2.5D shade.
    const lensesMeta = manifest.lenses || [];
    const anyDarkLens = lensesMeta.some((l) => l.sunglass || (!l.clear && (l.opacity || 0) >= 0.35));
    let lensMeta = null;
    if (isLensNode && lensesMeta.length) {
      if (/left/i.test(node.name)) {
        lensMeta = lensesMeta.find((l) => (l.center || [0.75])[0] > 0.5) || lensesMeta[lensesMeta.length - 1];
      } else if (/right/i.test(node.name)) {
        lensMeta = lensesMeta.find((l) => (l.center || [0.25])[0] < 0.5) || lensesMeta[0];
      } else {
        lensMeta = lensesMeta[0];
      }
    }
    const lensDark =
      (lensMeta && (lensMeta.sunglass || (!lensMeta.clear && (lensMeta.opacity || 0) >= 0.35))) || anyDarkLens;
    if (isAuto && isLensNode && !lensDark) {
      node.visible = false;
      return;
    }
    const mats = Array.isArray(node.material) ? node.material : [node.material];
    let hasGlass = false;
    const nextMats = mats.map((mat) => {
      if (!mat) return mat;
      if (mat.userData.bakedGlass) {
        hasGlass = true;
        return mat;
      }
      const isTransparent =
        isLensNode ||
        mat.transparent ||
        (mat.opacity !== undefined && mat.opacity < 0.98) ||
        (mat.transmission && mat.transmission > 0.05);
      if (isTransparent && !isPad) {
        hasGlass = true;
        // Prefer manifest opacity so auto-3D sunglasses match the tuned 2.5D shade.
        const op =
          lensMeta && lensMeta.opacity != null
            ? THREE.MathUtils.clamp(lensMeta.opacity, 0.08, 0.72)
            : mat.opacity !== undefined
              ? mat.opacity
              : 0.25;
        const tintHex = lensMeta && lensMeta.tint ? lensMeta.tint : null;
        const phys = new THREE.MeshPhysicalMaterial({
          color: tintHex ? new THREE.Color(tintHex) : mat.color ? mat.color.clone() : new THREE.Color(0xffffff),
          map: mat.map || null,
          transparent: true,
          opacity: op,
          roughness: Math.min(mat.roughness ?? 0.05, 0.08),
          metalness: mat.metalness ?? 0.1,
          clearcoat: lensDark ? 0.55 : 1.0,
          clearcoatRoughness: 0.06,
          reflectivity: lensDark ? 0.55 : 0.96,
          envMapIntensity: lensDark ? 0.55 : 2.1,
          depthWrite: false,
          side: THREE.DoubleSide,
        });
        mat.dispose();
        return phys;
      }
      if ("envMapIntensity" in mat) mat.envMapIntensity = isPad ? 0.4 : 1.05;
      if (isPad) {
        mat.transparent = true;
        mat.depthWrite = false;
      } else {
        if ("emissive" in mat) liftMats.push(mat);
        if (isAuto && isTempleNode) {
          // The arm ends where it meets the ear: the behind-ear hook is never drawn.
          attachTempleFade(mat, -straightMm * 0.93 * 0.001, -straightMm * 1.0 * 0.001, templeFadeUniform);
        } else if (mat.userData.templeFade) {
          // Alpha-blended so the arm end fades out instead of stopping at a hard edge.
          mat.transparent = true;
          mat.depthWrite = true;
        }
      }
      return mat;
    });
    node.material = Array.isArray(node.material) ? nextMats : nextMats[0];
    node.renderOrder = hasGlass ? 4 : isPad ? 2 : 3;
  });

  face.add(model);
  root.add(face);

  // Soft cast shadow on the skin when front silhouette texture is available.
  const skinShadows = new THREE.Group();
  let shadowMat = null;
  if (frontTex && frontTex.image) {
    const shadow = shadowTexture(frontTex.image);
    shadowMat = new THREE.MeshBasicMaterial({
      map: shadow.tex,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
      depthTest: false,
    });
    const [ax, ay] = manifest.bridgeAnchor || [0.5, 0.45];
    const shadowMesh = new THREE.Mesh(bentPlane(W * shadow.scaleX, modelHeightMm * shadow.scaleY, bendMm, -4.2), shadowMat);
    shadowMesh.position.set(-(ax - 0.5) * W, -(0.5 - ay) * modelHeightMm - 2.2, 0);
    shadowMesh.renderOrder = 1;
    skinShadows.add(shadowMesh);
  }

  // Subtle nose-pad contact shadows ground the 3D frame onto the skin.
  const blob = blobTexture();
  const noseMat = new THREE.MeshBasicMaterial({ map: blob, transparent: true, opacity: 0.32, depthWrite: false, depthTest: false });
  for (const side of [-1, 1]) {
    const pad = new THREE.Mesh(new THREE.PlaneGeometry(9, 15), noseMat);
    pad.position.set(side * 7.5, -9, -5);
    pad.rotation.z = side * 0.35;
    pad.renderOrder = 1;
    skinShadows.add(pad);
  }
  face.add(skinShadows);

  // Add subtle moving lens glare on auto-3D GLB lenses so tinted glass has realistic depth & shine.
  const glareTex = isAuto && (manifest.lenses || []).length ? glareTexture() : null;
  const glareMats = [];
  if (glareTex) {
    const [ax, ay] = manifest.bridgeAnchor || [0.5, 0.45];
    const bxOff = -(ax - 0.5) * W;
    const byOff = -(0.5 - ay) * modelHeightMm;
    for (const lens of manifest.lenses || []) {
      const dark = lens.sunglass || (!lens.clear && (lens.opacity || 0) >= 0.55);
      // Soft glare only — dark shade comes from the real lens mesh (same opacity as 2.5D).
      const baseOpacity = dark ? 0.1 : 0.22;
      const glareMat = new THREE.MeshBasicMaterial({
        map: glareTex,
        transparent: true,
        opacity: baseOpacity,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      glareMat.userData.baseOpacity = baseOpacity;
      const mesh = lensGlare(lens, W, modelHeightMm, bendMm, glareMat);
      if (mesh) {
        mesh.position.x += bxOff;
        mesh.position.y += byOff;
        mesh.position.z += 0.35;
        mesh.renderOrder = 5;
        face.add(mesh);
        glareMats.push(glareMat);
      }
    }
  }
  root.userData = {
    isGlb: true,
    templeInnerX,
    templeSplayUniform,
    widthMm: W,
    heightMm: modelHeightMm,
    bend: bendMm,
    straightMm,
    bridge: new THREE.Vector3(0, 0, 0),
    face,
    pivots,
    liftMats,
    templeFadeUniform,
    shadowMat,
    noseMat,
    skinShadows,
    templeShadows: [],
    glare: glareTex ? { tex: glareTex, mats: glareMats } : null,
  };
  return root;
}

export async function buildGlasses(manifest) {
  const useGlb = manifest.type === "glb" || (manifest.autoGlb && manifest.renderMode === "auto3d");
  if (useGlb && manifest.model) {
    try {
      return await buildGlbGlasses(manifest);
    } catch (err) {
      if (manifest.type === "glb" || !manifest.texture) throw err;
      // Fall back smoothly to 2.5D if an auto-generated GLB ever fails to load.
    }
  }
  const templeSides = manifest.templeSides || {};
  const templeUrls = manifest.templeTextures || {};
  const cutUrls = manifest.templeCuts || {};
  const sideTexture = (urls, side, ok) =>
    ok && urls[side] ? loadTexture(urls[side]).catch(() => null) : Promise.resolve(null);
  const [tex, stripL, stripR, cutL, cutR] = await Promise.all([
    loadTexture(manifest.texture),
    ...["left", "right"].map((side) => sideTexture(templeUrls, side, templeSides[side])),
    ...["left", "right"].map((side) => sideTexture(cutUrls, side, templeSides[side] && templeSides[side].cut)),
  ]);
  const photoTemples = { left: stripL, right: stripR };
  const cutTemples = { left: cutL, right: cutR };
  const W = manifest.widthMm || 138;
  const H = manifest.heightMm || W / (manifest.aspect || 2.8);
  const bend = W * 0.055;
  const root = new THREE.Group();
  const face = new THREE.Group();
  face.rotation.x = PANTO_TILT;
  root.add(face);

  const templeBase = manifest.temple || {};
  const hinge = manifest.hinge || { y: 0.32, heightMm: 5 };
  const frontFinish = templeBase.finish || "acetate";
  const frontMetal = frontFinish === "metal";
  const frontRimHint = hinge.heightMm || templeBase.rimMm || 3;
  const frontThick = frontMetal
    ? THREE.MathUtils.clamp(frontRimHint * 0.55, 1.3, 2.2)
    : THREE.MathUtils.clamp(frontRimHint * 0.65, 1.8, 4.4);

  // Unlit front photo: MeshStandard lighting turns translucent sunglass pixels into a milky
  // grey disc and hides the eyes. The JPG/PNG already carries the frame's real shading.
  const frontMat = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    // Low alphaTest + soft pipeline edges: hard cutoffs made rims look pixel-staircased.
    alphaTest: 0.012,
    side: THREE.DoubleSide,
  });
  const front = new THREE.Mesh(bentPlane(W, H, bend), frontMat);
  front.renderOrder = 4;
  face.add(front);

  // Volumetric 3D rim extrusion behind the front face (lenses excluded so glass stays single-layer).
  const rimTex = rimTexture(tex.image);
  const rimMat = new THREE.MeshStandardMaterial({
    map: rimTex,
    transparent: true,
    alphaTest: 0.45,
    roughness: frontMetal ? 0.38 : 0.55,
    metalness: frontMetal ? 0.45 : 0.04,
    envMapIntensity: 0.22,
    side: THREE.DoubleSide,
  });
  const rimLayers = Math.max(2, Math.min(7, Math.round(frontThick / 0.65)));
  for (let i = 1; i <= rimLayers; i += 1) {
    const zDepth = (i / rimLayers) * frontThick;
    const layer = new THREE.Mesh(bentPlane(W, H, bend, -zDepth), rimMat);
    // Slightly inset so back rim layers never peek above the top rim edge in frontal view.
    layer.scale.set(0.992, 0.985, 1);
    layer.renderOrder = 3;
    face.add(layer);
  }

  const [ax, ay] = manifest.bridgeAnchor || [0.5, 0.45];
  const bridge = new THREE.Vector3((ax - 0.5) * W, (0.5 - ay) * H, 0);

  // Shadows sit on the skin, so they skip the depth test against the head occluder.
  const skinShadows = new THREE.Group();
  const shadow = shadowTexture(tex.image);
  const shadowMat = new THREE.MeshBasicMaterial({
    map: shadow.tex,
    transparent: true,
    opacity: 0.3,
    depthWrite: false,
    depthTest: false,
  });
  const shadowMesh = new THREE.Mesh(bentPlane(W * shadow.scaleX, H * shadow.scaleY, bend, -4), shadowMat);
  shadowMesh.position.y = -2.2;
  shadowMesh.renderOrder = 1;
  skinShadows.add(shadowMesh);

  const blob = blobTexture();
  const noseMat = new THREE.MeshBasicMaterial({ map: blob, transparent: true, opacity: 0.36, depthWrite: false, depthTest: false });
  for (const side of [-1, 1]) {
    const pad = new THREE.Mesh(new THREE.PlaneGeometry(9, 15), noseMat);
    pad.position.set(bridge.x + side * 7.5, bridge.y - 9, -5);
    pad.rotation.z = side * 0.35;
    pad.renderOrder = 1;
    skinShadows.add(pad);
  }
  face.add(skinShadows);

  const glareTex = glareTexture();
  const glareMats = [];
  for (const lens of manifest.lenses || []) {
    const dark = lens.sunglass || (!lens.clear && (lens.opacity || 0) >= 0.62);
    const baseOpacity = dark ? 0.1 : 0.22;
    const glareMat = new THREE.MeshBasicMaterial({
      map: glareTex,
      transparent: true,
      opacity: baseOpacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    glareMat.userData.baseOpacity = baseOpacity;
    const mesh = lensGlare(lens, W, H, bend, glareMat);
    if (mesh) {
      mesh.renderOrder = 5;
      face.add(mesh);
      glareMats.push(glareMat);
    }
  }

  // Real lens optics (mild refraction) sampled from the camera/photo feed.
  // Skip on sunglasses: the opaque refraction pass often samples the wrong backdrop
  // (curtain/wall) and paints solid grey discs over the eyes.
  const refracts = [];
  const refractMats = [];
  for (const lens of manifest.lenses || []) {
    if (lens.sunglass) continue;
    const mesh = lensRefraction(lens, W, H, bend, refractMats);
    if (mesh) {
      mesh.visible = false;
      face.add(mesh);
      refracts.push(mesh);
    }
  }

  const pivots = [];

  // Average measured temple dimensions across sides so left and right arms are always symmetric.
  const measuredSides = ["left", "right"].map((k) => templeSides[k]).filter((s) => s && s.rimMm != null);
  const avg = (key, fallback) => {
    const vals = measuredSides.map((s) => s[key]).filter((v) => v != null);
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : fallback;
  };
  const symRim = avg("rimMm", templeBase.rimMm ?? 4);
  const symFinish = (measuredSides[0] && measuredSides[0].finish) || templeBase.finish || "acetate";
  const symMetal = symFinish === "metal";
  const symH0 = THREE.MathUtils.clamp(symRim, 1.4, 18);
  const symH1 = THREE.MathUtils.clamp(avg("tipMm", symH0 * (symMetal ? 0.68 : 0.72)), 1.2, symH0 * 1.05);
  const symThick = THREE.MathUtils.clamp(avg("thickMm", templeBase.thickMm ?? symH0 * (symMetal ? 0.5 : 0.42)), 0.9, 4.2);
  const symLength = templeBase.lengthMm || avg("lengthMm", 145);

  function sideConfig(sideKey) {
    const other = sideKey === "left" ? "right" : "left";
    const own = templeSides[sideKey] || {};
    const cfg = own.rimMm != null ? own : { ...(templeSides[other] || {}), ...own };
    const source = photoTemples[sideKey] ? sideKey : photoTemples[other] ? other : null;
    const cutKey = cutTemples[sideKey] ? sideKey : cutTemples[other] ? other : null;
    const cut = cutKey ? { ...templeSides[cutKey].cut, tex: cutTemples[cutKey] } : null;
    const color = cfg.color || templeBase.color || manifest.frameColor || "#222222";
    return { metal: symMetal, h0: symH0, h1: symH1, thick: symThick, length: symLength, color, source, cut };
  }

  const templeFadeUniform = { value: 1.0 };
  const liftMats = [frontMat, rimMat];
  const templeShadows = [];
  const templeShadowMat = new THREE.MeshBasicMaterial({
    map: blob,
    transparent: true,
    opacity: 0.16,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  // Shared with glb_gen hinge seat so 2.5D and auto-3D endpieces line up.
  const hingeInset = Math.max(3.2, symThick * 1.2);
  let measuredStraight = 0;

  // Head-local +x is the wearer's left, so side +1 carries the "left" temple.
  for (const side of [-1, 1]) {
    const sideKey = side > 0 ? "left" : "right";
    const cfg = sideConfig(sideKey);
    const real = cfg.cut ? cutTempleGeometry(cfg.cut, cfg.thick, side) : null;
    const straightLen = real ? real.straight : cfg.length * 0.74;
    measuredStraight = Math.max(measuredStraight, straightLen);
    let map = null;
    if (real) {
      map = cfg.cut.tex.clone();
      map.colorSpace = THREE.SRGBColorSpace;
      map.wrapS = THREE.ClampToEdgeWrapping;
      map.wrapT = THREE.ClampToEdgeWrapping;
      map.generateMipmaps = true;
      map.minFilter = THREE.LinearMipmapLinearFilter;
      map.magFilter = THREE.LinearFilter;
      map.anisotropy = 16;
      map.needsUpdate = true;
    } else if (cfg.source) {
      map = templeTexture(photoTemples[cfg.source], straightLen, (cfg.h0 + cfg.h1) / 2);
    }
    const armMat = new THREE.MeshStandardMaterial({
      color: real ? new THREE.Color(1, 1, 1) : map ? new THREE.Color(0.84, 0.84, 0.84) : new THREE.Color(cfg.color),
      map,
      // The photo already carries the temple's own highlights, so it stays mostly diffuse.
      roughness: real ? 0.5 : cfg.metal ? 0.26 : 0.36,
      metalness: real ? 0.05 : cfg.metal ? 0.68 : 0.08,
    });
    if (real) {
      // Fade only inside the ear hook so the visible run keeps its real end shape up to the ear.
      attachTempleFade(armMat, -straightLen * 0.98, -(straightLen + (real.length - straightLen) * 0.75), templeFadeUniform);
    } else {
      // End the arm at the ear the way Fittingbox does: the behind-ear hook is never drawn.
      attachTempleFade(armMat, -straightLen * 0.93, -straightLen * 1.0, templeFadeUniform);
    }
    liftMats.push(armMat);
    const geo = real ? real.geo : templeGeometry(cfg.length, cfg.h0, cfg.h1, cfg.thick, side, cfg.metal);
    const pivot = new THREE.Group();
    const hingeX = W / 2 - hingeInset;
    const t = hingeX / (W / 2);
    pivot.position.set(side * hingeX, (0.5 - hinge.y) * H, -bend * t * t - frontThick * 0.55);
    // Only the front carries the pantoscopic tilt; temples run back smoothly to the ears.
    pivot.rotation.x = -PANTO_TILT - TEMPLE_DROP;
    const arm = new THREE.Mesh(geo, armMat);
    arm.renderOrder = 3;
    pivot.add(arm);
    // Soft contact shadow cast by the temple onto the side of the face in live view.
    const tShad = new THREE.Mesh(new THREE.PlaneGeometry(straightLen * 0.82, Math.max(4.5, cfg.h0 * 1.6)), templeShadowMat);
    tShad.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
    tShad.position.set(-side * 1.8, -cfg.h0 * 0.55 - 1.6, -straightLen * 0.44);
    tShad.renderOrder = 1;
    pivot.add(tShad);
    templeShadows.push(tShad);
    pivot.userData.side = side;
    pivot.userData.hingeX = hingeX;
    face.add(pivot);
    pivots.push(pivot);
  }

  const armLength = templeBase.lengthMm || sideConfig("left").length || 145;
  root.userData = {
    widthMm: W,
    heightMm: H,
    bend,
    // Prefer the photo-cut straight run so ear splay matches the geometry on screen.
    straightMm: measuredStraight || armLength * 0.74,
    bridge,
    face,
    pivots,
    frontMat,
    liftMats,
    templeFadeUniform,
    shadowMat,
    noseMat,
    templeShadowMat,
    skinShadows,
    templeShadows,
    glare: { tex: glareTex, mats: glareMats },
    refracts,
    refractMats,
  };
  return root;
}

function readMatrix(arr) {
  const m = new THREE.Matrix4().fromArray(arr);
  const rowMajor = Math.abs(arr[3]) + Math.abs(arr[7]) + Math.abs(arr[11]) > Math.abs(arr[12]) + Math.abs(arr[13]) + Math.abs(arr[14]);
  return rowMajor ? m.transpose() : m;
}

export function createTryOn(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

  const scene = new THREE.Scene();
  // Studio PBR IBL environment gives realistic specular reflections on metal, acetate and GLB lenses.
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  if ("environmentIntensity" in scene) scene.environmentIntensity = 0.65;
  pmrem.dispose();
  const hemi = new THREE.HemisphereLight(0xffffff, 0x8a8178, 1.35);
  scene.add(hemi);
  const key = new THREE.DirectionalLight(0xffffff, 1.3);
  key.position.set(0.35, 0.7, 1);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xeef4ff, 0.65);
  rim.position.set(-0.85, 0.35, 0.25);
  scene.add(rim);

  // Real perspective camera for live/photo try-on so temples naturally foreshorten toward the
  // user's ears at every head pitch/yaw and distance, matching real webcam/phone optics.
  const liveCam = new THREE.PerspectiveCamera(46, 1, 10, 12000);
  const persp = new THREE.PerspectiveCamera(28, 1, 10, 4000);
  persp.position.set(0, 34, 330);
  persp.lookAt(0, 0, 0);

  const bgMat = new THREE.MeshBasicMaterial({ depthWrite: false, depthTest: false });
  const bg = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), bgMat);
  bg.position.z = -3000;
  bg.renderOrder = -10;
  scene.add(bg);

  // Unified continuous depth-only 3D head+ear occluder attached to `head`.
  // Replaces disconnected spheres and 2D fans so temples never get notched mid-way or pop out behind the ear.
  const head = new THREE.Group();
  head.visible = false;
  scene.add(head);
  const hiddenMat = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
  const occluder = new THREE.Mesh(buildHeadOccluder(), hiddenMat);
  occluder.renderOrder = -2;
  head.add(occluder);

  // Real face silhouette from MediaPipe's oval, in scene space. On a turned head it hides the
  // far temple behind the actual cheek/brow; the near side is recessed so it never clips the
  // near temple.
  const faceGeo = new THREE.BufferGeometry();
  const faceIdx = [];
  for (let i = 0; i < FACE_OVAL.length; i += 1) faceIdx.push(0, 1 + i, 1 + ((i + 1) % FACE_OVAL.length));
  faceGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array((1 + FACE_OVAL.length) * 3), 3));
  faceGeo.setIndex(faceIdx);
  const faceOccluder = new THREE.Mesh(faceGeo, hiddenMat);
  faceOccluder.renderOrder = -2;
  faceOccluder.visible = false;
  faceOccluder.frustumCulled = false;
  scene.add(faceOccluder);

  // Hair occlusion from MediaPipe Selfie Multiclass: temples slide UNDER the hair like real
  // glasses instead of lying on top of it (the biggest realism gap in 3/4 and side views).
  const hairRaw = document.createElement("canvas");
  const hairRawCtx = hairRaw.getContext("2d", { willReadFrequently: true });
  const hairCanvas = document.createElement("canvas");
  hairCanvas.width = 128;
  hairCanvas.height = 128;
  const hairCtx = hairCanvas.getContext("2d");
  const hairTex = new THREE.CanvasTexture(hairCanvas);
  hairTex.wrapS = THREE.RepeatWrapping;
  const hairMat = new THREE.MeshBasicMaterial({
    map: hairTex,
    colorWrite: false,
    alphaTest: 0.45,
    depthWrite: true,
    side: THREE.DoubleSide,
  });
  // Opt-in for long hair falling over the temples: short hair lies flat under a real temple
  // and the mask's sideburn/hairline false positives slice the arm, so it is off by default.
  const HAIR_DEPTH = 8;
  let hairEnabled = false;
  const hairMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), hairMat);
  hairMesh.position.z = -HAIR_DEPTH;
  hairMesh.renderOrder = -1;
  hairMesh.visible = false;
  hairMesh.frustumCulled = false;
  scene.add(hairMesh);

  // Film-grain overlay: the rendered glasses inherit the same sensor noise as the photo/video,
  // which removes the clean-CG "sticker" look in both live and photo modes.
  const grainTex = grainTexture();
  const grainMat = new THREE.MeshBasicMaterial({
    map: grainTex,
    transparent: true,
    opacity: 0.045,
    depthTest: false,
    depthWrite: false,
  });
  const grainMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), grainMat);
  grainMesh.renderOrder = 99;
  grainMesh.visible = false;
  grainMesh.frustumCulled = false;
  scene.add(grainMesh);

  const HAIR_MODEL_URL = "/static/vendor/mediapipe/selfie_multiclass_256x256.tflite";
  let hairSeg = null;
  let hairSegPromise = null;
  let hairLastT = 0;
  let hairHas = false;

  function hairSegmenter() {
    if (hairSeg) return Promise.resolve(hairSeg);
    if (!hairSegPromise) {
      hairSegPromise = (async () => {
        const mp = await import("/static/vendor/mediapipe/vision_bundle.mjs");
        const vision = await mp.FilesetResolver.forVisionTasks("/static/vendor/mediapipe/wasm");
        const opts = (delegate) => ({
          baseOptions: { modelAssetPath: HAIR_MODEL_URL, delegate },
          runningMode: "VIDEO",
          outputCategoryMask: true,
          outputConfidenceMasks: false,
        });
        try {
          return await mp.ImageSegmenter.createFromOptions(vision, opts("GPU"));
        } catch {
          return mp.ImageSegmenter.createFromOptions(vision, opts("CPU"));
        }
      })().catch(() => null);
    }
    return hairSegPromise.then((seg) => {
      hairSeg = seg;
      return seg;
    });
  }

  async function updateHair(now) {
    if (!hairEnabled || !lightSource || mode === "preview") return;
    if (hairLastT && now - hairLastT < 220) return;
    hairLastT = now;
    const seg = await hairSegmenter();
    if (!seg || !lightSource) return;
    let mask = null;
    try {
      const out = seg.segmentForVideo(lightSource, now);
      mask = out && out.categoryMask;
    } catch {
      return;
    }
    if (!mask) return;
    const w = mask.width;
    const h = mask.height;
    const cats = mask.getAsUint8Array();
    if (hairRaw.width !== w || hairRaw.height !== h) {
      hairRaw.width = w;
      hairRaw.height = h;
    }
    const img = hairRawCtx.createImageData(w, h);
    const px = img.data;
    for (let i = 0; i < cats.length; i += 1) {
      if (cats[i] === 1) px[i * 4 + 3] = 255;
    }
    if (typeof mask.close === "function") mask.close();
    hairRawCtx.putImageData(img, 0, 0);
    // Downscale 256→128 with smoothing: soft, feathered occlusion edges for free.
    hairCtx.clearRect(0, 0, hairCanvas.width, hairCanvas.height);
    hairCtx.drawImage(hairRaw, 0, 0, hairCanvas.width, hairCanvas.height);
    // Shrink slightly so cheek/sideburn false-positives don't slice the temple mid-arm;
    // temples should only tuck under true outer hair near the ear.
    hairCtx.globalCompositeOperation = "destination-in";
    hairCtx.filter = "blur(1.5px)";
    hairCtx.drawImage(hairCanvas, 0, 0);
    hairCtx.filter = "none";
    hairCtx.globalCompositeOperation = "source-over";
    hairTex.needsUpdate = true;
    hairHas = true;
    hairMesh.visible = hairEnabled && mode !== "preview";
  }

  function setHairOcclusion(on) {
    hairEnabled = Boolean(on);
    hairLastT = 0;
    hairMesh.visible = hairEnabled && hairHas && mode !== "preview";
    if (hairEnabled && lightSource) updateHair(performance.now()).then(() => render());
    else render();
  }
  // Lightweight 24×18 offscreen sampler for real-time room light, colour-temp & camera black-level estimation.
  const lightCanvas = document.createElement("canvas");
  lightCanvas.width = 24;
  lightCanvas.height = 18;
  const lightCtx = lightCanvas.getContext("2d", { willReadFrequently: true });
  const lightState = { lastT: 0, luma: 0.6, black: 0.08, r: 1, g: 1, b: 1, dirX: 0.35 };
  let lightSource = null;

  let glasses = null;
  let mirror = true;
  let viewW = 640;
  let viewH = 480;
  let mode = "live";
  let fit = { offsetY: 0, offsetZ: 0, scale: 1 };
  let userOffsetY = 0;
  let lastSeen = 0;
  let lastT = 0;
  let have = false;
  const smoothQ = new THREE.Quaternion();
  // Lower rest cutoffs + deadbands: kill idle shimmer without lagging real head turns.
  const filters = {
    x: new OneEuro(0.85, 0.025, 1, 0.4),
    y: new OneEuro(0.85, 0.025, 1, 0.4),
    z: new OneEuro(0.75, 0.02, 1, 0.3),
    s: new OneEuro(0.55, 0.4, 1, 0.005),
    zf: new OneEuro(0.35, 0.02, 1, 0.08),
    ear: new OneEuro(0.28, 0.015, 1, 0.15),
  };
  const calib = { eye: [], pd: [], face: [], manualPd: null };

  const tmp = {
    a: new THREE.Vector3(),
    b: new THREE.Vector3(),
    c: new THREE.Vector3(),
    x: new THREE.Vector3(),
    y: new THREE.Vector3(),
    z: new THREE.Vector3(),
    o: new THREE.Vector3(),
    mx: new THREE.Vector3(),
    my: new THREE.Vector3(),
    pos: new THREE.Vector3(),
    scl: new THREE.Vector3(),
    view: new THREE.Vector3(),
    pt: new THREE.Vector3(),
    m: new THREE.Matrix4(),
    q: new THREE.Quaternion(),
    qInv: new THREE.Quaternion(),
  };

  function liveFocalPx() {
    // Mild, stable perspective: strong enough to foreshorten temples slightly toward the ears,
    // but far weaker than raw webcam optics so the temples never converge inward over the face
    // (MediaPipe pose is already estimated under weak perspective).
    return 2.6 * Math.max(viewW, viewH);
  }

  function resize(width, height) {
    viewW = Math.max(2, Math.round(width));
    viewH = Math.max(2, Math.round(height));
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(viewW, viewH, false);
    const f = liveFocalPx();
    liveCam.fov = THREE.MathUtils.radToDeg(2 * Math.atan(viewH / (2 * f)));
    liveCam.aspect = viewW / viewH;
    liveCam.position.set(0, 0, f);
    liveCam.lookAt(0, 0, 0);
    liveCam.updateProjectionMatrix();
    const bgScale = (f + 3000) / f;
    bg.scale.set(viewW * bgScale, viewH * bgScale, 1);
    const hairScale = (f + HAIR_DEPTH) / f;
    hairMesh.scale.set(viewW * hairScale, viewH * hairScale, 1);
    // Grain quad floats in front of the glasses; depth test is off so only render order matters.
    grainMesh.position.z = 40;
    grainMesh.scale.set((viewW * (f - 40)) / f, (viewH * (f - 40)) / f, 1);
    const tile = Math.max(viewW, viewH) / 256;
    grainTex.repeat.set(tile, tile);
    persp.aspect = viewW / viewH;
    persp.updateProjectionMatrix();
  }

  function setSource(source, opts = {}) {
    lightSource = source;
    lightState.lastT = 0;
    mirror = opts.mirror ?? !!source.play;
    if (bgMat.map) bgMat.map.dispose();
    const tex = source.play ? new THREE.VideoTexture(source) : new THREE.CanvasTexture(source);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.wrapS = THREE.RepeatWrapping;
    tex.repeat.x = mirror ? -1 : 1;
    tex.offset.x = mirror ? 1 : 0;
    hairTex.repeat.x = mirror ? -1 : 1;
    hairTex.offset.x = mirror ? 1 : 0;
    hairHas = false;
    hairLastT = 0;
    hairMesh.visible = false;
    bgMat.map = tex;
    bgMat.needsUpdate = true;
    if (glasses && glasses.userData.refractMats) {
      for (const m of glasses.userData.refractMats) {
        m.uniforms.tBg.value = tex;
        m.uniforms.uMirror.value = mirror ? 1 : 0;
      }
    }
    if (glasses) glasses.userData.face.scale.x = mirror ? -1 : 1;
    resetTracking();
    resetCalibration();
  }

  async function setProduct(manifest) {
    const next = await buildGlasses(manifest);
    if (glasses) head.remove(glasses);
    glasses = next;
    glasses.userData.face.scale.x = mirror && mode === "live" ? -1 : 1;
    if (glasses.userData.skinShadows) glasses.userData.skinShadows.visible = mode !== "preview";
    if (glasses.userData.templeShadows) {
      glasses.userData.templeShadows.forEach((s) => (s.visible = mode !== "preview"));
    }
    if (glasses.userData.templeFadeUniform) {
      glasses.userData.templeFadeUniform.value = mode === "preview" ? 0.0 : 1.0;
    }
    if (glasses.userData.refracts) {
      const on = mode !== "preview";
      glasses.userData.refracts.forEach((m) => (m.visible = on));
      if (on && bgMat.map) {
        for (const m of glasses.userData.refractMats) {
          m.uniforms.tBg.value = bgMat.map;
          m.uniforms.uMirror.value = mirror ? 1 : 0;
        }
      }
    }
    head.add(glasses);
    fit = { offsetY: 0, offsetZ: 0, scale: 1, ...(manifest.fit || {}) };
    applyLighting();
    if (mode === "preview") posePreview(0);
    else if (have) {
      layout(lastLayout.zFront, lastLayout.faceHalf);
      updateGlare(head.quaternion);
    }
    return glasses;
  }

  function setFit(next) {
    fit = { ...fit, ...next };
  }

  /** Shopper's own height tweak in mm; kept across product switches, unlike the seller's fit. */
  function setUserOffsetY(mm) {
    userOffsetY = THREE.MathUtils.clamp(Number(mm) || 0, -USER_OFFSET_MM, USER_OFFSET_MM);
    if (glasses && have) layout(lastLayout.zFront, lastLayout.faceHalf);
    return userOffsetY;
  }

  function getUserOffsetY() {
    return userOffsetY;
  }

  /** Rendered pixels per millimetre at the head, for turning a drag into mm. */
  function pxPerMm() {
    return have ? head.scale.x : 0;
  }

  function resetTracking() {
    Object.values(filters).forEach((f) => f.reset());
    have = false;
    lastT = 0;
    head.visible = mode === "preview";
    faceOccluder.visible = false;
  }

  /** Fit the face-silhouette occluder to the live landmarks (bridge moved to z = 0 like `head`). */
  function updateFaceOccluder(lm, zAxis, pxPerMm) {
    const pos = faceGeo.attributes.position;
    const p = tmp.pt;
    const bridgeZ = point(lm, LM.bridge, p).z;
    const f = liveFocalPx();
    // Landmarks are image positions; move each along its camera ray to the wanted depth so the
    // silhouette keeps projecting onto the real face contour under the perspective camera.
    const lift = (q, depthScale, push) => {
      q.z = (q.z - bridgeZ) * depthScale - push;
      const k = (f - q.z) / f;
      q.x *= k;
      q.y *= k;
      return q;
    };
    const corePush = 3.5 * pxPerMm;
    // Screen-right side recedes when the face turns right, so that is the far side.
    const farSign = Math.sign(zAxis.x) || 1;
    const turn = THREE.MathUtils.clamp((Math.abs(zAxis.x) - 0.06) / 0.2, 0, 1);
    const cx = point(lm, LM.bridge, p).x;
    let halfW = 1;
    for (const idx of FACE_OVAL) halfW = Math.max(halfW, Math.abs(point(lm, idx, p).x - cx));
    lift(point(lm, LM.bridge, p), 1, corePush);
    pos.setXYZ(0, p.x, p.y, p.z);
    for (let i = 0; i < FACE_OVAL.length; i += 1) {
      const idx = FACE_OVAL[i];
      point(lm, idx, p);
      const dx = p.x - cx;
      const side = Math.sign(dx) || 1;
      const far = side === farSign;
      // Forehead corners and hairline count as sides too: a temple seen from above (head tilted
      // down) crosses them, and only the far side may ever hide it.
      const lateral = THREE.MathUtils.smoothstep(Math.abs(dx) / halfW, 0.35, 0.65);
      const tight = far ? turn : 0;
      // MediaPipe's far contour lands inside the visible temple skin on a turned head, so the
      // far edge grows outward; the frame front is still in front of it.
      const sideInset = THREE.MathUtils.lerp(10.0, -12.0, tight);
      p.x -= side * sideInset * lateral * pxPerMm;
      const sidePush = THREE.MathUtils.lerp(30.0, 3.5, tight);
      // A flat fan from the bridge to the far contour sits behind the far temple, while the
      // real cheek bulges in front of it; shallower far-side depth restores that occlusion.
      lift(p, far ? THREE.MathUtils.lerp(1, 0.5, turn) : 1, THREE.MathUtils.lerp(3.5, sidePush, lateral) * pxPerMm);
      pos.setXYZ(1 + i, p.x, p.y, p.z);
    }
    pos.needsUpdate = true;
    faceOccluder.visible = mode !== "preview";
  }

  /** Shift lens specular reflection dynamically with head yaw/pitch and room key-light side. */
  function updateGlare(quat) {
    const glare = glasses && glasses.userData.glare;
    if (!glare) return;
    tmp.view.set(0, 0, 1).applyQuaternion(tmp.qInv.copy(quat).invert());
    const offX = THREE.MathUtils.clamp(-tmp.view.x * 0.55 - lightState.dirX * 0.16, -0.42, 0.42);
    const offY = THREE.MathUtils.clamp(-tmp.view.y * 0.38, -0.32, 0.32);
    glare.tex.offset.set(offX, offY);
    const fresnel = 1 + Math.min(0.45, Math.abs(tmp.view.x) * 0.65);
    const envBoost = mode === "preview" ? 1 : THREE.MathUtils.clamp(0.75 + lightState.luma * 0.45, 0.72, 1.2);
    for (const mat of glare.mats) {
      mat.opacity = Math.min(0.34, mat.userData.baseOpacity * fresnel * envBoost);
    }
  }

  /** Estimate ambient brightness, colour temperature and key-light side from the video/photo. */
  function estimateLight(lm, now) {
    if (!lightSource || !lightCtx || (lightState.lastT && now - lightState.lastT < 250)) return;
    const sw = lightSource.videoWidth || lightSource.naturalWidth || lightSource.width || 0;
    const sh = lightSource.videoHeight || lightSource.naturalHeight || lightSource.height || 0;
    if (sw < 16 || sh < 16) return;
    try {
      lightCtx.drawImage(lightSource, 0, 0, 24, 18);
    } catch {
      return;
    }
    const data = lightCtx.getImageData(0, 0, 24, 18).data;
    const toScreenX = (p) => (mirror ? 1 - p.x : p.x);
    const xA = toScreenX(lm[LM.cheekA]);
    const xB = toScreenX(lm[LM.cheekB]);
    const fx0 = Math.max(0, Math.floor(Math.min(xA, xB) * 24));
    const fx1 = Math.min(23, Math.ceil(Math.max(xA, xB) * 24));
    const fxMid = (fx0 + fx1) / 2;
    const fy0 = Math.max(0, Math.floor(lm[LM.forehead].y * 18));
    const fy1 = Math.min(17, Math.ceil(lm[LM.subnasal].y * 18));

    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let count = 0;
    let leftLuma = 0;
    let leftN = 0;
    let rightLuma = 0;
    let rightN = 0;
    for (let py = fy0; py <= fy1; py += 1) {
      for (let px = fx0; px <= fx1; px += 1) {
        const sx = mirror ? 23 - px : px;
        const idx = (py * 24 + sx) * 4;
        const r = data[idx] / 255;
        const g = data[idx + 1] / 255;
        const b = data[idx + 2] / 255;
        const yL = 0.299 * r + 0.587 * g + 0.114 * b;
        rSum += r;
        gSum += g;
        bSum += b;
        count += 1;
        if (px < fxMid) {
          leftLuma += yL;
          leftN += 1;
        } else {
          rightLuma += yL;
          rightN += 1;
        }
      }
    }
    if (count < 4) return;
    // Measure camera sensor's real shadow floor (6th-percentile luma across frame) so black
    // frames match the camera's true dark level instead of looking like pasted #000000 CGI.
    const lumas = [];
    for (let i = 0; i < data.length; i += 4) {
      lumas.push((0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) / 255);
    }
    lumas.sort((p, q) => p - q);
    const blackFloor = THREE.MathUtils.clamp(lumas[Math.floor(lumas.length * 0.06)] || 0.06, 0.02, 0.18);

    const avgR = rSum / count;
    const avgG = gSum / count;
    const avgB = bSum / count;
    const avgLuma = THREE.MathUtils.clamp(0.299 * avgR + 0.587 * avgG + 0.114 * avgB, 0.2, 0.95);
    const meanC = Math.max(0.08, (avgR + avgG + avgB) / 3);
    const tintR = THREE.MathUtils.clamp(avgR / meanC, 0.88, 1.12);
    const tintG = THREE.MathUtils.clamp(avgG / meanC, 0.9, 1.1);
    const tintB = THREE.MathUtils.clamp(avgB / meanC, 0.86, 1.14);
    const lDiff = rightN && leftN ? (rightLuma / rightN - leftLuma / leftN) * 3.2 : 0;
    const targetDirX = THREE.MathUtils.clamp(lDiff, -0.85, 0.85);
    const a = lightState.lastT ? 0.22 : 1;
    lightState.luma += (avgLuma - lightState.luma) * a;
    lightState.black += (blackFloor - lightState.black) * a;
    lightState.r += (tintR - lightState.r) * a;
    lightState.g += (tintG - lightState.g) * a;
    lightState.b += (tintB - lightState.b) * a;
    lightState.dirX += (targetDirX - lightState.dirX) * a;
    lightState.lastT = now;

    applyLighting();
  }

  function applyLighting() {
    if (mode === "preview") {
      hemi.intensity = 1.55;
      hemi.color.setRGB(1, 1, 1);
      key.intensity = 1.45;
      key.color.setRGB(1, 1, 1);
      key.position.set(0.35, 0.7, 1);
      if (glasses && glasses.userData.frontMat) glasses.userData.frontMat.color.setRGB(1, 1, 1);
      if (glasses && glasses.userData.liftMats) {
        glasses.userData.liftMats.forEach((m) => m.emissive && m.emissive.setRGB(0, 0, 0));
      }
      return;
    }
    const { luma, black, r, g, b, dirX } = lightState;
    hemi.intensity = 1.15 + luma * 0.75;
    hemi.color.setRGB(0.55 + 0.45 * r, 0.55 + 0.45 * g, 0.55 + 0.45 * b);
    key.intensity = 0.95 + luma * 0.85;
    key.color.setRGB(r, g, b);
    key.position.set(dirX, 0.65, 1);
    // Convert sRGB shadow floor into linear emissive lift (Three.js emissive is linear!) so
    // black frames match the camera's real shadow depth without ever turning milky gray.
    const liftSrgb = THREE.MathUtils.clamp(black * 0.45, 0.04, 0.13);
    const lift = Math.pow(liftSrgb, 2.2);
    if (glasses && glasses.userData.liftMats) {
      glasses.userData.liftMats.forEach((m) => {
        if (m.emissive) m.emissive.setRGB(lift * r, lift * g, lift * b);
      });
    }
    if (glasses && glasses.userData.frontMat) {
      const bright = THREE.MathUtils.clamp(0.86 + luma * 0.22, 0.86, 1.06);
      glasses.userData.frontMat.color.setRGB(
        bright * (0.80 + 0.20 * r),
        bright * (0.80 + 0.20 * g),
        bright * (0.80 + 0.20 * b),
      );
    }
    if (glasses && glasses.userData.shadowMat) {
      glasses.userData.shadowMat.opacity = THREE.MathUtils.clamp(0.2 + luma * 0.18, 0.2, 0.38);
    }
    if (glasses && glasses.userData.templeShadowMat) {
      glasses.userData.templeShadowMat.opacity = THREE.MathUtils.clamp(0.16 + luma * 0.14, 0.16, 0.32);
    }
  }

  function resetCalibration() {
    calib.eye.length = 0;
    calib.pd.length = 0;
    calib.face.length = 0;
  }

  function point(lm, i, out) {
    const p = lm[i];
    return out.set((mirror ? 1 - p.x : p.x) * viewW - viewW / 2, (0.5 - p.y) * viewH, -(p.z || 0) * viewW);
  }

  function flat(lm, i, j) {
    return Math.hypot((lm[i].x - lm[j].x) * viewW, (lm[i].y - lm[j].y) * viewH);
  }

  function median(list) {
    if (!list.length) return null;
    const s = [...list].sort((p, q) => p - q);
    return s[s.length >> 1];
  }

  function remember(list, value) {
    list.push(value);
    if (list.length > CALIB_SAMPLES) list.shift();
  }

  /** Iris diameter is nearly the same for every adult, so it turns pixels into mm. */
  function calibrate(lm) {
    if (lm.length < 478) return;
    const iris = (flat(lm, ...LM.irisA) + flat(lm, ...LM.irisB)) / 2;
    if (iris < 4) return;
    const mm = IRIS_MM / iris;
    const eye = flat(lm, LM.eyeA, LM.eyeB) * mm;
    const pd = flat(lm, LM.pupilA, LM.pupilB) * mm;
    if (eye < 72 || eye > 108 || pd < 48 || pd > 80) return;
    remember(calib.eye, eye);
    remember(calib.pd, pd);
    remember(calib.face, flat(lm, LM.cheekA, LM.cheekB) * mm);
  }

  function eyeSpanMm() {
    const eye = calib.eye.length >= 3 ? median(calib.eye) : DEFAULT_EYE_SPAN_MM;
    if (calib.manualPd == null) return eye;
    const pd = calib.pd.length >= 3 ? median(calib.pd) : DEFAULT_PD_MM;
    return eye * (calib.manualPd / pd);
  }

  function measurements() {
    const pdAuto = median(calib.pd);
    const ratio = calib.manualPd != null && pdAuto ? calib.manualPd / pdAuto : 1;
    const faceAuto = median(calib.face);
    const faceWidthMm = faceAuto ? faceAuto * ratio : null;
    const frameWidthMm = glasses ? glasses.userData.widthMm * (fit.scale || 1) : null;
    let fitLabel = null;
    if (faceWidthMm && frameWidthMm) {
      const diff = frameWidthMm - faceWidthMm;
      fitLabel = diff > 10 ? "wide" : diff < -4 ? "narrow" : "good";
    }
    return {
      calibrated: calib.pd.length >= 8,
      auto: calib.manualPd == null,
      pdMm: calib.manualPd ?? pdAuto,
      pdAutoMm: pdAuto,
      faceWidthMm,
      frameWidthMm,
      fit: fitLabel,
    };
  }

  function setManualPd(mm) {
    calib.manualPd = mm == null ? null : THREE.MathUtils.clamp(Number(mm), 48, 80);
  }

  function update(face, now = performance.now()) {
    if (mode !== "live" || !glasses) return false;
    if (!face) {
      if (now - lastSeen > LOST_FACE_MS) {
        head.visible = false;
        faceOccluder.visible = false;
        hairMesh.visible = false;
        have = false;
      }
      return false;
    }
    // Stale worker replay: keep last pose visible, do not re-filter the same landmarks.
    if (face.stale) {
      if (have) lastSeen = now;
      return have;
    }
    const lm = face.landmarks;
    const { a, b, c, x, y, z, o } = tmp;
    point(lm, LM.eyeA, a);
    point(lm, LM.eyeB, b);
    if (a.x > b.x) {
      c.copy(a);
      a.copy(b);
      b.copy(c);
    }
    const span = a.distanceTo(b);
    if (span < 12) return false;
    x.subVectors(b, a).normalize();
    const eyeMid = c.addVectors(a, b).multiplyScalar(0.5);
    point(lm, LM.bridge, o);
    point(lm, LM.forehead, y).sub(point(lm, LM.subnasal, tmp.a));
    y.addScaledVector(x, -y.dot(x)).normalize();
    z.crossVectors(x, y).normalize();
    tmp.q.setFromRotationMatrix(tmp.m.makeBasis(x, y, z));

    if (face.matrix) {
      // MediaPipe's pose is steadier, but it lives in the un-mirrored camera frame:
      // mirroring the image is a reflection across x, i.e. (qx, -qy, -qz, qw).
      const fq = new THREE.Quaternion();
      readMatrix(face.matrix).decompose(tmp.pos, fq, tmp.scl);
      if (mirror) fq.set(fq.x, -fq.y, -fq.z, fq.w);
      const okX = tmp.mx.set(1, 0, 0).applyQuaternion(fq).dot(x) > 0.75;
      const okY = tmp.my.set(0, 1, 0).applyQuaternion(fq).dot(y) > 0.6;
      // Soft blend toward the matrix so confidence-threshold edges never snap the frame.
      if (okX && okY) tmp.q.slerp(fq, have ? 0.82 : 1);
    }

    if (Math.abs(z.x) < 0.22 && Math.abs(z.y) < 0.28) calibrate(lm);
    const rawPxPerMm = span / eyeSpanMm();
    const bridgeZ = tmp.b.copy(o).sub(eyeMid).dot(z) / rawPxPerMm;
    const faceHalf = point(lm, LM.cheekA, tmp.a).distanceTo(point(lm, LM.cheekB, tmp.b)) / 2 / rawPxPerMm;

    const dt = lastT ? Math.min(0.1, Math.max(0.001, (now - lastT) / 1000)) : 1 / 30;
    lastT = now;
    lastSeen = now;
    if (!have) smoothQ.copy(tmp.q);
    else {
      const ang = smoothQ.angleTo(tmp.q);
      // Micro-jitter: heavy damping. Real turns: follow quickly without hard snaps.
      const t = ang < 0.018 ? 0.1 : THREE.MathUtils.clamp(0.2 + ang * 2.4, 0.2, 0.7);
      smoothQ.slerp(tmp.q, t);
    }
    have = true;

    head.visible = true;
    // Eye mid is steadier than the bridge landmark for XY; keep most of the bridge's
    // vertical offset so the nose pad still sits on the real bridge.
    const anchorX = eyeMid.x * 0.72 + o.x * 0.28;
    const anchorY = eyeMid.y * 0.4 + o.y * 0.6;
    // Keep head origin on z = 0 so 1 world unit == 1 video pixel at the nose bridge, while
    // everything behind the bridge (temples, ears, occluder) gets exact perspective foreshortening.
    head.position.set(filters.x.filter(anchorX, dt), filters.y.filter(anchorY, dt), 0);
    head.quaternion.copy(smoothQ);
    // Reject single-frame scale spikes from blink / partial landmarks before smoothing.
    const prevScale = filters.s.x;
    const pxPerMm =
      prevScale == null ? rawPxPerMm : THREE.MathUtils.clamp(rawPxPerMm, prevScale * 0.965, prevScale * 1.035);
    head.scale.setScalar(filters.s.filter(pxPerMm, dt));

    const zFront = THREE.MathUtils.clamp(filters.zf.filter(bridgeZ, dt) * 0.5 + 2, 7, 13);
    layout(zFront, THREE.MathUtils.clamp(filters.ear.filter(faceHalf, dt), 60, 74));
    updateFaceOccluder(lm, z, head.scale.x);
    estimateLight(lm, now);
    updateHair(now);
    updateGlare(head.quaternion);
    return true;
  }

  const lastLayout = { zFront: 10, faceHalf: 68 };

  /** Natural eyewear temple alignment + continuous 3D head/ear occluder sizing. */
  function layout(zFront, faceHalf) {
    lastLayout.zFront = zFront;
    lastLayout.faceHalf = faceHalf;
    const u = glasses.userData;
    const s = fit.scale || 1;
    const bx = mirror && mode === "live" ? -u.bridge.x : u.bridge.x;
    glasses.scale.setScalar(s);
    glasses.position.set(-bx * s, -u.bridge.y * s + (fit.offsetY || 0) + userOffsetY, zFront + (fit.offsetZ || 0));
    const reach = Math.max(48, u.straightMm * s);
    let occX = faceHalf - 1;
    if (u.pivots.length) {
      // Temples splay outward from the hinge to the real ear (just outside the cheekbone width),
      // so they hug the side of the head and end at the ear instead of crossing the face.
      const hx = u.pivots[0].userData.hingeX * s;
      const targetX = Math.max(hx + 1, faceHalf + 4);
      const splay = mode === "preview" ? 0.015 : THREE.MathUtils.clamp(Math.atan2(targetX - hx, reach), 0.01, 0.1);
      for (const pivot of u.pivots) {
        pivot.rotation.y = -pivot.userData.side * splay;
      }
      // Wrap the occluder out to the ear line the temples aim at, so tips bury behind the ear
      // instead of floating past a narrower cheek shell.
      occX = THREE.MathUtils.clamp(Math.max(hx + 2.5, targetX - 2), 54, faceHalf + 5);
    } else if (u.isGlb) {
      // One-piece uploaded models: bend the arms out so they reach the side of the head at the
      // ear, and keep the head occluder inside their inner edge so it never swallows them.
      if (u.templeInnerX) {
        const inner = u.templeInnerX * s;
        const run = Math.max(30, reach - GLB_HINGE_DEPTH * s);
        u.templeSplayUniform.value =
          mode === "preview" ? 0 : THREE.MathUtils.clamp((faceHalf + 3 - inner) / run, 0, 0.12);
        occX = THREE.MathUtils.clamp(inner - 2, 40, Math.max(40, faceHalf - 1));
      } else {
        occX = Math.max(52, Math.min(faceHalf - 1, (u.widthMm / 2) * s));
      }
    }
    occluder.scale.set(occX, 1, 1);
  }

  function posePreview(angle) {
    head.visible = true;
    head.position.set(0, 0, 0);
    head.scale.setScalar(1);
    head.quaternion.setFromEuler(new THREE.Euler(0.12, angle, 0));
    if (glasses) {
      layout(50, 66);
      updateGlare(head.quaternion);
    }
  }

  function startPreview(clear = 0xf4f2ee) {
    mode = "preview";
    bg.visible = false;
    occluder.visible = false;
    faceOccluder.visible = false;
    hairMesh.visible = false;
    renderer.setClearColor(clear, 1);
    if (glasses) {
      glasses.userData.face.scale.x = 1;
      if (glasses.userData.skinShadows) glasses.userData.skinShadows.visible = false;
      if (glasses.userData.templeShadows) glasses.userData.templeShadows.forEach((s) => (s.visible = false));
      if (glasses.userData.templeFadeUniform) glasses.userData.templeFadeUniform.value = 0.0;
      if (glasses.userData.refracts) glasses.userData.refracts.forEach((m) => (m.visible = false));
    }
    grainMesh.visible = false;
    applyLighting();
    posePreview(0);
  }

  function startLive() {
    mode = "live";
    bg.visible = true;
    occluder.visible = true;
    hairMesh.visible = hairEnabled && hairHas;
    if (glasses) {
      glasses.userData.face.scale.x = mirror ? -1 : 1;
      if (glasses.userData.skinShadows) glasses.userData.skinShadows.visible = true;
      if (glasses.userData.templeShadows) glasses.userData.templeShadows.forEach((s) => (s.visible = true));
      if (glasses.userData.templeFadeUniform) glasses.userData.templeFadeUniform.value = 1.0;
      if (glasses.userData.refracts) glasses.userData.refracts.forEach((m) => (m.visible = true));
    }
    grainMesh.visible = true;
    applyLighting();
    resetTracking();
  }

  function render(t = performance.now()) {
    if (mode === "preview") posePreview(Math.sin(t / 1600) * 0.95);
    if (mode !== "preview" && glasses && glasses.userData.refracts) {
      // Keep each lens's screen-space centre current so the minification bends toward its middle.
      for (const m of glasses.userData.refracts) {
        m.updateWorldMatrix(true, false);
        tmp.pt.copy(m.userData.center).applyMatrix4(m.matrixWorld).project(liveCam);
        m.material.uniforms.uCenter.value.set(tmp.pt.x * 0.5 + 0.5, tmp.pt.y * 0.5 + 0.5);
      }
    }
    if (grainMesh.visible && lightSource && lightSource.play) {
      // Animate the grain in live mode; photos keep one static noise pattern like a real sensor.
      grainTex.offset.set(Math.random(), Math.random());
    }
    renderer.render(scene, mode === "preview" ? persp : liveCam);
  }

  function snapshot(type = "image/jpeg", quality = 0.92) {
    render();
    return canvas.toDataURL(type, quality);
  }

  resize(640, 480);
  return {
    resize,
    setSource,
    setProduct,
    setFit,
    update,
    render,
    snapshot,
    startPreview,
    startLive,
    measurements,
    setManualPd,
    setUserOffsetY,
    getUserOffsetY,
    setHairOcclusion,
    pxPerMm,
    renderer,
  };
}
