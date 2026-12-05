/**
 * Watch VTO — DeepAR-style wrist pose (open stack).
 *
 * Position  = image landmarks (video alignment)
 * Rotation  = Pose WORLD forearm + knuckles (camera-aligned 6DoF)
 *             Hand worldLandmarks are NOT used for orientation (hand-canonical Z).
 * Temporal  = 3-frame rotation buffer + slerp (DeepAR-like lag/smooth)
 * Hold      = 280ms last pose; Pose fallback if Hand lost
 */
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { createHandTracker } from "./hand-tracker.js?v=7";
import { createArmTracker } from "./arm-tracker.js?v=7";

const LM = { wrist: 0, thumbMcp: 2, indexMcp: 5, middleMcp: 9, pinkyMcp: 17 };
const HOLD_MS = 280;
const ROT_BUF = 3; // DeepAR temporal filter ≈ 3 frames

function smooth(a, b, t) {
  return a + (b - a) * t;
}

export async function createWatchTryOn(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(45, 1, 1, 5000);
  cam.position.z = 600;

  const bgMat = new THREE.MeshBasicMaterial({ color: 0x2a2a2a, depthTest: false, depthWrite: false });
  const bg = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), bgMat);
  bg.frustumCulled = false;
  const bgCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const bgScene = new THREE.Scene();
  bgScene.add(bg);

  scene.add(new THREE.HemisphereLight(0xffffff, 0x404040, 1.35));
  const key = new THREE.DirectionalLight(0xffffff, 1.65);
  key.position.set(60, 120, 200);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xffffff, 0.45);
  fill.position.set(-80, 40, 120);
  scene.add(fill);

  const root = new THREE.Group();
  scene.add(root);

  const occluderMat = new THREE.MeshBasicMaterial({
    colorWrite: false,
    depthWrite: true,
    depthTest: true,
    side: THREE.DoubleSide,
  });
  const occluder = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 48, 1), occluderMat);
  occluder.renderOrder = 1;
  occluder.visible = false;
  root.add(occluder);

  let video = null;
  let handTracker = null;
  let armTracker = null;
  let watch = null;
  let viewW = 640;
  let viewH = 480;
  let running = false;
  let mode = "idle";
  let mirror = false;
  let status = "idle";
  let holeRadius = 0.36;
  let hasSmooth = false;
  let lastHandedness = "Right";
  let lastGoodAt = 0;
  let lastPose = null;
  let lastBack = new THREE.Vector3(0, 0, 1);

  const calib = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, scale: 1 };
  const smoothPos = new THREE.Vector3();
  const smoothQuat = new THREE.Quaternion();
  const smoothRadius = { v: 30 };
  const rotBuf = [];
  const _qTmp = new THREE.Quaternion();
  const _qAvg = new THREE.Quaternion();

  const _elbow = new THREE.Vector3();
  const _wrist = new THREE.Vector3();
  const _index = new THREE.Vector3();
  const _pinky = new THREE.Vector3();
  const _middle = new THREE.Vector3();
  const _x = new THREE.Vector3();
  const _y = new THREE.Vector3();
  const _z = new THREE.Vector3();
  const _m = new THREE.Matrix4();
  const _q = new THREE.Quaternion();
  const _eul = new THREE.Quaternion();
  const _box = new THREE.Box3();
  const _size = new THREE.Vector3();
  const _center = new THREE.Vector3();
  const _tmp = new THREE.Vector3();
  const _tmp2 = new THREE.Vector3();
  const _offset = new THREE.Vector3();
  const _com = new THREE.Vector3();

  function emit(extra = {}) {
    canvas.dispatchEvent(
      new CustomEvent("watch-status", {
        detail: { status, mode, calib: { ...calib }, ...extra },
      }),
    );
  }

  function setStatus(s, extra) {
    status = s;
    emit(extra);
  }

  function resize(w, h) {
    viewW = Math.max(1, w);
    viewH = Math.max(1, h);
    renderer.setSize(viewW, viewH, false);
    cam.aspect = viewW / viewH;
    cam.updateProjectionMatrix();
  }

  function planeSize() {
    const fov = (cam.fov * Math.PI) / 180;
    const planeH = 2 * Math.tan(fov / 2) * cam.position.z;
    return { planeH, planeW: planeH * cam.aspect };
  }

  /** Image landmark → screen plane (xy) + relative depth (z). */
  function lmToCam(lm, out) {
    const { planeH, planeW } = planeSize();
    const u = mirror ? 1 - lm.x : lm.x;
    out.set((u - 0.5) * planeW, (0.5 - lm.y) * planeH, -(lm.z || 0) * planeW * 0.55);
    return out;
  }

  /** MediaPipe Pose worldLandmark → right-handed Three vector. */
  function worldToV(p, out) {
    if (!p) return out.set(0, 0, 0);
    const x = mirror ? -p.x : p.x;
    return out.set(x, -p.y, -p.z);
  }

  function clearBackground() {
    if (bgMat.map) {
      bgMat.map.dispose();
      bgMat.map = null;
    }
    bgMat.color.set(0x2a2a2a);
    bgMat.needsUpdate = true;
  }

  function setBackgroundFromVideo(v) {
    if (bgMat.map) bgMat.map.dispose();
    const tex = new THREE.VideoTexture(v);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.wrapS = THREE.RepeatWrapping;
    tex.repeat.x = mirror ? -1 : 1;
    tex.offset.x = mirror ? 1 : 0;
    bgMat.map = tex;
    bgMat.color.set(0xffffff);
    bgMat.needsUpdate = true;
  }

  /**
   * Build orthonormal wrist frame: Y=forearm hole, Z=dorsal dial, X=side.
   * Prefer Pose WORLD (camera-aligned). Never use Hand worldLandmarks for axes.
   */
  function buildOrientAxes(hand, forearm, handedness) {
    const img = hand && hand.landmarks;
    const isRight = String(handedness).toLowerCase().startsWith("r");

    let yOk = false;
    let sideOk = false;

    // --- Y: Pose world forearm (best) ---
    if (forearm && forearm.elbowWorld && forearm.wristWorld) {
      worldToV(forearm.elbowWorld, _elbow);
      worldToV(forearm.wristWorld, _tmp);
      _y.copy(_tmp).sub(_elbow);
      if (_y.lengthSq() > 1e-10) {
        _y.normalize();
        yOk = true;
      }
    }

    // --- Side + dorsal from Pose world knuckles ---
    if (forearm && forearm.indexWorld && forearm.pinkyWorld) {
      worldToV(forearm.indexWorld, _index);
      worldToV(forearm.pinkyWorld, _pinky);
      // pinky → index ≈ across wrist (thumb side)
      _x.copy(_index).sub(_pinky);
      if (_x.lengthSq() > 1e-10) {
        _x.normalize();
        sideOk = true;
      }
    }

    // --- Fallbacks using IMAGE landmarks only (not Hand world) ---
    if (!yOk && forearm && forearm.elbow && forearm.wrist) {
      lmToCam(forearm.elbow, _elbow);
      lmToCam(forearm.wrist, _tmp);
      _y.copy(_tmp).sub(_elbow);
      if (_y.lengthSq() > 1e-10) {
        _y.normalize();
        yOk = true;
      }
    }

    if (!yOk && img && img[LM.wrist] && img[LM.middleMcp]) {
      lmToCam(img[LM.wrist], _wrist);
      lmToCam(img[LM.middleMcp], _middle);
      _y.copy(_middle).sub(_wrist);
      if (_y.lengthSq() > 1e-10) {
        _y.normalize();
        yOk = true;
      }
    }

    if (!sideOk && forearm && forearm.index && forearm.pinky) {
      lmToCam(forearm.index, _index);
      lmToCam(forearm.pinky, _pinky);
      _x.copy(_index).sub(_pinky);
      if (_x.lengthSq() > 1e-10) {
        _x.normalize();
        sideOk = true;
      }
    }

    if (!sideOk && img && img[LM.indexMcp] && img[LM.pinkyMcp]) {
      lmToCam(img[LM.indexMcp], _index);
      lmToCam(img[LM.pinkyMcp], _pinky);
      _x.copy(_index).sub(_pinky);
      if (_x.lengthSq() > 1e-10) {
        _x.normalize();
        sideOk = true;
      }
    }

    if (!yOk) return false;

    // Z = dorsal: Y × side, then fix handedness so dial faces out of back of hand
    if (sideOk) {
      // Remove Y component from side → pure X
      _x.addScaledVector(_y, -_x.dot(_y));
      if (_x.lengthSq() < 1e-10) return false;
      _x.normalize();
      _z.crossVectors(_y, _x);
      if (_z.lengthSq() < 1e-10) return false;
      _z.normalize();
      // For left hand, knuckle order flips dorsal
      if (!isRight) _z.negate();
      // Re-orthogonalize X after possible Z flip
      _x.crossVectors(_y, _z).normalize();
      _z.crossVectors(_x, _y).normalize();
      lastBack.copy(_z);
      return true;
    }

    // Side missing: keep last dorsal, project onto plane ⊥ Y
    if (lastBack.lengthSq() < 0.2) return false;
    _z.copy(lastBack);
    _z.addScaledVector(_y, -_z.dot(_y));
    if (_z.lengthSq() < 1e-10) return false;
    _z.normalize();
    _x.crossVectors(_y, _z).normalize();
    _z.crossVectors(_x, _y).normalize();
    return true;
  }

  /**
   * @param hand full hand result | null
   * @param forearm Pose forearm (+ knuckles) | null
   */
  function fitWristFrame(hand, forearm) {
    const img = hand && hand.landmarks;
    const handedness =
      (hand && hand.handedness) || (forearm && forearm.side) || lastHandedness;
    const hasHand = !!(img && img[LM.wrist]);
    const hasPose = !!(forearm && forearm.elbow && forearm.wrist);
    if (!hasHand && !hasPose) return null;

    if (!buildOrientAxes(hand, forearm, handedness)) return null;

    _m.makeBasis(_x, _y, _z);
    _q.setFromRotationMatrix(_m);

    // Screen-space position / scale (never mix world Y into image pos)
    let span;
    let radius;
    const screenForearm = _offset;
    if (hasHand) {
      lmToCam(img[LM.wrist], _wrist);
      lmToCam(img[LM.indexMcp], _index);
      lmToCam(img[LM.pinkyMcp], _pinky);
      lmToCam(img[LM.middleMcp], _middle);
      span = _index.distanceTo(_pinky);
      radius = Math.max(6, span * 0.2);
      if (hasPose) {
        lmToCam(forearm.elbow, _elbow);
        lmToCam(forearm.wrist, _tmp2);
        screenForearm.copy(_tmp2).sub(_elbow);
      } else {
        screenForearm.copy(_middle).sub(_wrist);
      }
    } else {
      lmToCam(forearm.wrist, _wrist);
      lmToCam(forearm.elbow, _elbow);
      screenForearm.copy(_wrist).sub(_elbow);
      if (forearm.index && forearm.pinky) {
        lmToCam(forearm.index, _index);
        lmToCam(forearm.pinky, _pinky);
        span = _index.distanceTo(_pinky);
        radius = Math.max(6, span * 0.55);
      } else if (lastPose) {
        span = lastPose.span;
        radius = lastPose.radius;
      } else {
        span = _elbow.distanceTo(_wrist) * 0.35;
        radius = Math.max(6, span * 0.55);
      }
    }
    if (screenForearm.lengthSq() < 1e-8) screenForearm.set(0, 1, 0);
    else screenForearm.normalize();

    // Crease toward elbow
    const pos = _wrist.clone().addScaledVector(screenForearm, -span * 0.3);

    return {
      pos,
      quat: _q.clone(),
      radius,
      span,
      x: _x.clone(),
      y: _y.clone(),
      z: _z.clone(),
      poseOnly: !hasHand,
      fromPoseWorld: !!(forearm && forearm.elbowWorld && forearm.wristWorld),
      backZ: _z.z,
    };
  }

  function applyCalib(pose) {
    _offset.set(0, 0, 0).addScaledVector(pose.x, calib.x).addScaledVector(pose.y, calib.y).addScaledVector(pose.z, calib.z);
    const pos = pose.pos.clone().add(_offset);
    const quat = pose.quat.clone();
    _eul.setFromEuler(
      new THREE.Euler(
        THREE.MathUtils.degToRad(calib.pitch),
        THREE.MathUtils.degToRad(calib.yaw),
        THREE.MathUtils.degToRad(calib.roll),
        "YXZ",
      ),
    );
    quat.multiply(_eul);
    const radius = pose.radius * calib.scale;
    const scale = radius / Math.max(holeRadius, 0.15);
    return { pos, quat, radius, scale, span: pose.span };
  }

  /** Average buffered quaternions with double-cover fix (DeepAR-style temporal). */
  function bufferedQuat(raw) {
    const q = raw.clone();
    if (rotBuf.length && rotBuf[rotBuf.length - 1].dot(q) < 0) {
      q.x *= -1;
      q.y *= -1;
      q.z *= -1;
      q.w *= -1;
    }
    rotBuf.push(q);
    while (rotBuf.length > ROT_BUF) rotBuf.shift();

    _qAvg.copy(rotBuf[0]);
    for (let i = 1; i < rotBuf.length; i++) {
      const qi = rotBuf[i];
      if (_qAvg.dot(qi) < 0) {
        _qTmp.set(-qi.x, -qi.y, -qi.z, -qi.w);
        _qAvg.slerp(_qTmp, 1 / (i + 1));
      } else {
        _qAvg.slerp(qi, 1 / (i + 1));
      }
    }
    return _qAvg;
  }

  function place(pose, holding) {
    const p = applyCalib(pose);

    if (!holding) {
      p.quat.copy(bufferedQuat(p.quat));
    }

    if (hasSmooth && smoothQuat.dot(p.quat) < 0) {
      p.quat.x *= -1;
      p.quat.y *= -1;
      p.quat.z *= -1;
      p.quat.w *= -1;
    }

    // Soft jump reject — only huge flips (Pose world is stabler)
    if (hasSmooth && !holding) {
      _qTmp.copy(smoothQuat).invert().multiply(p.quat);
      const ang = 2 * Math.acos(THREE.MathUtils.clamp(Math.abs(_qTmp.w), 0, 1));
      if (ang > 1.2) {
        // >~70° — keep previous
        p.quat.copy(smoothQuat);
      }
    }

    const posA = holding ? 0.14 : hasSmooth ? 0.48 : 1;
    const rotA = holding ? 0.12 : hasSmooth ? 0.38 : 1;
    if (hasSmooth || holding) {
      smoothPos.x = smooth(smoothPos.x, p.pos.x, posA);
      smoothPos.y = smooth(smoothPos.y, p.pos.y, posA);
      smoothPos.z = smooth(smoothPos.z, p.pos.z, posA);
      smoothQuat.slerp(p.quat, rotA);
      smoothRadius.v = smooth(smoothRadius.v, p.radius, posA);
    } else {
      smoothPos.copy(p.pos);
      smoothQuat.copy(p.quat);
      smoothRadius.v = p.radius;
    }
    hasSmooth = true;

    const r = smoothRadius.v * 0.92;
    const len = Math.max(r * 2.8, p.span * 0.7);
    occluder.position.copy(smoothPos);
    occluder.quaternion.copy(smoothQuat);
    occluder.scale.set(r, len, r);
    occluder.visible = true;

    if (watch) {
      watch.position.copy(smoothPos);
      watch.quaternion.copy(smoothQuat);
      watch.scale.setScalar(p.scale);
      watch.visible = true;
    }
  }

  function hideWatch() {
    if (watch) watch.visible = false;
    occluder.visible = false;
  }

  function recenterModel(model) {
    model.updateMatrixWorld(true);
    _box.setFromObject(model);
    _box.getCenter(_center);
    model.position.sub(_center);
    model.updateMatrixWorld(true);
  }

  function bboxSize(model) {
    model.updateMatrixWorld(true);
    _box.setFromObject(model);
    _box.getSize(_size);
    return _size;
  }

  function meshCom(model, out) {
    out.set(0, 0, 0);
    let n = 0;
    model.updateMatrixWorld(true);
    model.traverse((obj) => {
      if (!obj.isMesh || !obj.geometry) return;
      const pos = obj.geometry.attributes.position;
      if (!pos) return;
      for (let i = 0; i < pos.count; i += Math.max(1, (pos.count / 400) | 0)) {
        _tmp.fromBufferAttribute(pos, i).applyMatrix4(obj.matrixWorld);
        out.add(_tmp);
        n++;
      }
    });
    if (n) out.multiplyScalar(1 / n);
    return out;
  }

  function normalizeWatchModel(model) {
    model.rotation.set(0, 0, 0);
    model.scale.set(1, 1, 1);
    model.position.set(0, 0, 0);
    recenterModel(model);
    const s0 = bboxSize(model).clone();
    let bestAxis = 1;
    let bestScore = -Infinity;
    for (let axis = 0; axis < 3; axis++) {
      const along = s0.getComponent(axis);
      const a = s0.getComponent((axis + 1) % 3);
      const b = s0.getComponent((axis + 2) % 3);
      const diam = 0.5 * (a + b);
      if (diam < 1e-8) continue;
      const round = 1 - Math.abs(a - b) / diam;
      const slim = THREE.MathUtils.clamp(1.2 - along / diam, 0, 1.2);
      const score = round * 2.2 + slim;
      if (score > bestScore) {
        bestScore = score;
        bestAxis = axis;
      }
    }
    if (bestAxis === 0) model.rotation.z = -Math.PI / 2;
    else if (bestAxis === 2) model.rotation.x = Math.PI / 2;
    recenterModel(model);
    meshCom(model, _com);
    {
      const yaw = Math.atan2(_com.x, _com.z);
      if (Number.isFinite(yaw)) {
        model.rotation.y += -yaw;
        recenterModel(model);
      }
    }
    meshCom(model, _com);
    if (_com.z < 0) {
      model.rotation.y += Math.PI;
      recenterModel(model);
    }
    const s1 = bboxSize(model);
    const diam = Math.max(s1.x, s1.z, 1e-6);
    model.scale.multiplyScalar(1 / diam);
    recenterModel(model);
    const s2 = bboxSize(model);
    const outerR = Math.max(s2.x, s2.z) * 0.5;
    const wall = Math.max(0.04, Math.min(s2.x, s2.z) * 0.28);
    holeRadius = THREE.MathUtils.clamp(outerR - wall, 0.22, 0.44);
  }

  async function ensureTrackers() {
    if (!handTracker) {
      setStatus("loading-hand");
      handTracker = await createHandTracker();
    }
    if (!armTracker) {
      try {
        armTracker = await createArmTracker();
      } catch {
        armTracker = null;
      }
    }
  }

  function renderOnce() {
    renderer.autoClear = true;
    renderer.render(bgScene, bgCam);
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(scene, cam);
    renderer.autoClear = true;
  }

  async function setModel(urlOrFile) {
    setStatus("loading-model");
    if (watch) {
      root.remove(watch);
      watch = null;
    }
    const loader = new GLTFLoader();
    const gltf =
      typeof urlOrFile === "string"
        ? await loader.loadAsync(urlOrFile)
        : await loader.parseAsync(await urlOrFile.arrayBuffer(), "");
    const model = gltf.scene;
    normalizeWatchModel(model);
    model.traverse((n) => {
      if (!n.isMesh) return;
      n.renderOrder = 2;
      const mats = Array.isArray(n.material) ? n.material : [n.material];
      for (const m of mats) {
        if (!m) continue;
        m.depthTest = true;
        m.depthWrite = true;
      }
    });
    watch = new THREE.Group();
    watch.add(model);
    root.add(watch);
    watch.visible = false;
    hasSmooth = false;
    rotBuf.length = 0;
    setStatus("model-ready");
    renderOnce();
    return watch;
  }

  function nudge(key, delta) {
    if (key in calib) calib[key] += delta;
    emit();
  }

  function setCalibValue(key, value) {
    if (key in calib) calib[key] = value;
    emit();
  }

  function resetCalib() {
    Object.assign(calib, { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, scale: 1 });
    emit();
  }

  async function startCamera({ facingMode = "environment" } = {}) {
    if (!watch) throw new Error("Əvvəl GLB yüklə");
    await ensureTrackers();
    setStatus("camera");
    if (video && video.srcObject) video.srcObject.getTracks().forEach((t) => t.stop());
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: facingMode },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
    });
    video = document.createElement("video");
    video.playsInline = true;
    video.muted = true;
    video.autoplay = true;
    video.srcObject = stream;
    await video.play();
    mirror = facingMode === "user";
    setBackgroundFromVideo(video);
    mode = "live";
    hasSmooth = false;
    lastPose = null;
    lastGoodAt = 0;
    rotBuf.length = 0;
    running = true;
    setStatus("tracking");
    loop();
  }

  function stopCamera() {
    running = false;
    mode = "idle";
    if (video && video.srcObject) {
      video.srcObject.getTracks().forEach((t) => t.stop());
      video.srcObject = null;
    }
    hideWatch();
    clearBackground();
    rotBuf.length = 0;
    setStatus(watch ? "model-ready" : "idle");
    renderOnce();
  }

  async function loop() {
    if (!running) return;
    requestAnimationFrame(loop);
    const cssW = canvas.clientWidth || viewW;
    const cssH = canvas.clientHeight || viewH;
    if (Math.abs(viewW - cssW) > 1 || Math.abs(viewH - cssH) > 1) resize(cssW, cssH);

    let hand = null;
    let forearm = null;
    try {
      if (video && video.readyState >= 2) {
        const t = performance.now();
        if (handTracker) hand = await handTracker.detectVideo(video, t);
        if (hand) lastHandedness = hand.handedness || lastHandedness;
        if (armTracker) {
          forearm = armTracker.detectForearm(video, t + 0.01, hand ? hand.handedness : lastHandedness);
        }
      }
    } catch {
      hand = null;
    }

    const now = performance.now();
    let pose = null;
    if (watch) {
      if (hand && hand.landmarks) {
        pose = fitWristFrame(hand, forearm);
      } else if (forearm) {
        pose = fitWristFrame(null, forearm);
      }

      if (pose) {
        lastPose = pose;
        lastGoodAt = now;
        place(pose, false);
        if (pose.poseOnly) setStatus("pose-fallback", { backZ: pose.backZ });
        else if (pose.fromPoseWorld) setStatus("hand", { backZ: pose.backZ });
        else setStatus("hand-approx", { backZ: pose.backZ });
      } else if (lastPose && now - lastGoodAt < HOLD_MS) {
        place(lastPose, true);
        setStatus("hold");
      } else {
        hideWatch();
        if (["hand", "hand-approx", "tracking", "hold", "pose-fallback"].includes(status)) {
          setStatus("no-hand");
        }
      }
    }

    renderOnce();
  }

  resize(canvas.clientWidth || 640, canvas.clientHeight || 480);
  clearBackground();
  setStatus("idle");
  renderOnce();

  return {
    resize,
    setModel,
    startCamera,
    stopCamera,
    nudge,
    setCalibValue,
    resetCalib,
    getCalib: () => ({ ...calib }),
    getStatus: () => status,
    getMode: () => mode,
  };
}
