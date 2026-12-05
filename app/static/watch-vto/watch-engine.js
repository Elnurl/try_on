import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { createHandTracker } from "./hand-tracker.js?v=20";
import { createArmTracker } from "./arm-tracker.js?v=20";
import { coverTransform, estimateWrist, smoothingAlpha, clamp, createAnatomyCalibration } from "./wrist-math.js?v=23";
import { DEFAULT_PROFILE, inspectGlb, validateProfile } from "./model-profile.js?v=23";
import { detectBraceletOpening, inferWatchAlignment } from "./bracelet-fit.js?v=23";

function disposeObject(object) {
  const geometries = new Set(), materials = new Set(), textures = new Set();
  object?.traverse((node) => {
    if (node.geometry) geometries.add(node.geometry);
    for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
      if (!material) continue;
      materials.add(material);
      for (const value of Object.values(material)) if (value?.isTexture) textures.add(value);
    }
  });
  const images = new Set();
  textures.forEach((v) => {
    if (typeof v.image?.close === "function") images.add(v.image);
    v.dispose();
  });
  images.forEach((image) => image.close());
  materials.forEach((v) => v.dispose());
  geometries.forEach((v) => v.dispose());
}

export async function createWatchTryOn(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, 1, 1, 3000);
  camera.position.z = 600;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const environment = pmrem.fromScene(room, 0.04);
  room.dispose();
  pmrem.dispose();
  scene.environment = environment.texture;
  scene.add(new THREE.HemisphereLight(0xffffff, 0x454954, 1.4));
  const light = new THREE.DirectionalLight(0xffffff, 2.5);
  light.position.set(-100, 200, 400);
  scene.add(light);

  const bgScene = new THREE.Scene();
  const bgCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const bgMaterial = new THREE.MeshBasicMaterial({ color: 0x111820, depthTest: false, depthWrite: false, toneMapped: false });
  const background = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), bgMaterial);
  bgScene.add(background);
  const watch = new THREE.Group();
  scene.add(watch);
  const axes = new THREE.AxesHelper(0.7);
  axes.renderOrder = 5;
  watch.add(axes);
  watch.visible = false;
  const occluder = new THREE.Mesh(
    new THREE.CylinderGeometry(1, 1, 1, 48),
    new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: true, side: THREE.DoubleSide }),
  );
  occluder.renderOrder = -1;
  occluder.visible = false;
  scene.add(occluder);
  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  controls.enableDamping = true;
  controls.minDistance = 150;
  controls.maxDistance = 1200;

  let width = 1, height = 1, mode = "idle", status = "idle", disposed = false;
  let modelMount = null, profile = validateProfile(DEFAULT_PROFILE);
  let defaultProfile = validateProfile(DEFAULT_PROFILE);
  let modelSize = new THREE.Vector3(1, 1, 1);
  let opening = null, openingKey = "";
  const anatomyByHand = new Map();
  let video = null, videoTexture = null, mirror = false;
  let videoSize = "";
  let hands = null, handsPromise = null, arm = null, armPromise = null;
  let cameraGeneration = 0, modelGeneration = 0, raf = 0;
  let lastVideoTime = -1, lastSeen = -Infinity, lastPoseAt = 0, lastArmAt = -Infinity;
  let lastTimestamp = 0, lastMetrics = 0, frames = 0;
  let cachedArm = null, selected = null, hasPose = false, trackingErrors = 0;
  let options = { hand: "auto", useForearm: false, showAxes: false };
  const position = new THREE.Vector3(), rotation = new THREE.Quaternion();
  const scale = { model: 1, wrist: 1 };
  const matrix = new THREE.Matrix4(), targetQuat = new THREE.Quaternion();
  const vx = new THREE.Vector3(), vy = new THREE.Vector3(), vz = new THREE.Vector3();
  const targetPos = new THREE.Vector3();
  const openingOffset = new THREE.Vector3();
  const box = new THREE.Box3(), center = new THREE.Vector3();

  function emit(type, detail) {
    canvas.dispatchEvent(new CustomEvent(type, { detail }));
  }
  function setStatus(next, message = "") {
    if (status === next && !message) return;
    status = next;
    emit("watch-status", { status, mode, message });
  }
  function planeSize() {
    const h = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * 600;
    return { planeW: h * width / height, planeH: h };
  }
  function crop() {
    return coverTransform(video?.videoWidth || width, video?.videoHeight || height, width, height);
  }
  function updateVideoCrop() {
    if (!videoTexture) return;
    videoSize = `${video.videoWidth}x${video.videoHeight}`;
    const c = crop();
    videoTexture.repeat.set(mirror ? -c.x : c.x, c.y);
    videoTexture.offset.set(0.5 - videoTexture.repeat.x / 2, (1 - c.y) / 2);
  }
  function resize(w, h) {
    width = Math.max(1, w);
    height = Math.max(1, h);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    updateVideoCrop();
    if (mode === "preview") framePreview();
  }
  function framePreview() {
    if (!modelMount) return;
    const { planeW, planeH } = planeSize();
    const size = Math.min(planeW * 0.6, planeH * 0.6 / Math.max(modelSize.y, modelSize.z, 1));
    watch.position.set(0, 0, 0);
    watch.quaternion.identity();
    watch.scale.setScalar(size);
    watch.visible = true;
    axes.visible = options.showAxes;
  }
  function configure(value) {
    const next = validateProfile(value);
    if (modelMount) {
      watch.remove(modelMount);
      modelMount.position.set(0, 0, 0);
      modelMount.scale.setScalar(1);
      modelMount.rotation.set(...next.rotation.map(THREE.MathUtils.degToRad), "XYZ");
      modelMount.updateMatrixWorld(true);
      box.setFromObject(modelMount);
      box.getSize(modelSize);
      box.getCenter(center);
      const span = modelSize.x;
      if (!Number.isFinite(span) || span < 1e-8) {
        watch.add(modelMount);
        throw new Error("Modelin eni sıfırdır; başqa istiqamət seç.");
      }
      modelMount.scale.setScalar(1 / span);
      modelMount.position.copy(center).multiplyScalar(-1 / span);
      const key = JSON.stringify(next.rotation);
      if (key !== openingKey) {
        opening = detectBraceletOpening(modelMount);
        openingKey = key;
      }
      modelMount.position.sub(new THREE.Vector3(...next.pivot));
      modelSize.multiplyScalar(1 / span);
      watch.add(modelMount);
      axes.position.set(0, 0, 0);
      if (next.autoFit && opening) axes.position.fromArray(opening.center).sub(new THREE.Vector3(...next.pivot));
    }
    profile = next;
    hasPose = false;
    if (mode === "preview") framePreview();
  }
  function rotateModel(degrees) {
    if (!modelMount) throw new Error("Əvvəl GLB yüklə.");
    if (![90, -90, 180].includes(degrees)) throw new Error("90° və ya 180° döngə seç.");
    const angle = THREE.MathUtils.degToRad(degrees);
    const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), angle);
    const current = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(...profile.rotation.map(THREE.MathUtils.degToRad), "XYZ"),
    );
    const euler = new THREE.Euler().setFromQuaternion(turn.multiply(current), "XYZ");
    // Quarter turns swap the normalized X/Y bounds. Update the mm reference
    // and pivot together so correcting direction does not resize the product.
    const ratio = Math.abs(degrees) === 90 ? modelSize.y : 1;
    const pivot = new THREE.Vector3(...profile.pivot)
      .applyAxisAngle(new THREE.Vector3(0, 0, 1), angle).multiplyScalar(1 / ratio);
    configure({
      ...profile,
      rotation: [euler.x, euler.y, euler.z].map(THREE.MathUtils.radToDeg),
      pivot: pivot.toArray(),
      modelWidthMm: profile.modelWidthMm * ratio,
    });
    return validateProfile(profile);
  }
  async function setModel(buffer) {
    const embedded = inspectGlb(buffer);
    const generation = ++modelGeneration;
    const oldStatus = status;
    setStatus("loading-model");
    let gltf;
    let alignment = null;
    try {
      gltf = await new GLTFLoader().parseAsync(buffer, "");
      if (disposed || generation !== modelGeneration) {
        disposeObject(gltf.scene);
        return null;
      }
      box.setFromObject(gltf.scene);
      const size = box.getSize(new THREE.Vector3());
      if (box.isEmpty() || ![size.x, size.y, size.z].every(Number.isFinite) || Math.min(size.x, size.y, size.z) < 1e-8) {
        throw new Error("Həcmli, etibarlı saat modeli tələb olunur.");
      }
      if (embedded?.alignmentVersion !== 1) alignment = inferWatchAlignment(gltf.scene);
    } catch (error) {
      if (gltf) disposeObject(gltf.scene);
      if (!disposed && generation === modelGeneration) setStatus(oldStatus);
      throw error;
    }
    stopCamera();
    if (modelMount) {
      watch.remove(modelMount);
      disposeObject(modelMount);
    }
    modelMount = new THREE.Group();
    opening = null;
    openingKey = "";
    modelMount.add(gltf.scene);
    watch.add(modelMount);
    modelMount.traverse((node) => {
      if (node.isMesh) {
        node.renderOrder = 1;
        const materials = Array.isArray(node.material) ? node.material : [node.material];
        materials.forEach((m) => { if (m && "envMapIntensity" in m) m.envMapIntensity = 1.25; });
      }
    });
    mode = "preview";
    controls.enabled = true;
    camera.position.set(0, 0, 600);
    controls.target.set(0, 0, 0);
    controls.update();
    configure({
      ...(embedded || DEFAULT_PROFILE),
      ...(alignment ? { rotation: alignment.rotation, pivot: [0, 0, 0], alignmentVersion: 1 } : {}),
    });
    defaultProfile = validateProfile(profile);
    setStatus(embedded ? "prepared" : "model-ready");
    return { profile: validateProfile(profile), prepared: !!embedded };
  }
  function releaseVideo() {
    if (video) {
      video.srcObject?.getTracks().forEach((track) => track.stop());
      video.srcObject = null;
      video = null;
    }
    videoTexture?.dispose();
    videoTexture = null;
    videoSize = "";
    bgMaterial.map = null;
    bgMaterial.color.set(0x111820);
    bgMaterial.needsUpdate = true;
  }
  function stopCamera() {
    cameraGeneration++;
    releaseVideo();
    hasPose = false;
    selected = null;
    cachedArm = null;
    occluder.visible = false;
    mode = modelMount ? "preview" : "idle";
    controls.enabled = true;
    camera.position.set(0, 0, 600);
    controls.target.set(0, 0, 0);
    controls.update();
    framePreview();
    setStatus(modelMount ? "model-ready" : "idle");
  }
  async function ensureHands() {
    if (!handsPromise) handsPromise = createHandTracker().then((tracker) => {
      if (disposed) { tracker.close(); throw new Error("Sınaq bağlanıb."); }
      hands = tracker;
      return tracker;
    }).catch((error) => { handsPromise = null; throw error; });
    return handsPromise;
  }
  function ensureArm() {
    if (arm || armPromise || !options.useForearm) return;
    armPromise = createArmTracker().then((tracker) => {
      if (disposed) tracker.close();
      else arm = tracker;
    }).catch(() => {
      // Hand-only tracking remains usable if the optional body model is absent.
      options.useForearm = false;
      emit("watch-warning", { forearmDisabled: true, message: "Dirsək izləməsi açıla bilmədi; əl izləməsi davam edir." });
    }).finally(() => { armPromise = null; });
  }
  async function startCamera({ facingMode = "environment" } = {}) {
    if (!modelMount) throw new Error("Əvvəl GLB yüklə.");
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("Kamera üçün HTTPS və ya localhost tələb olunur.");
    stopCamera();
    const generation = cameraGeneration;
    setStatus("loading-hand");
    try {
      await ensureHands();
      if (disposed || generation !== cameraGeneration) return false;
      setStatus("camera");
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: facingMode }, width: { ideal: 1280 }, height: { ideal: 720 } },
      });
      if (disposed || generation !== cameraGeneration) {
        stream.getTracks().forEach((track) => track.stop());
        return false;
      }
      const candidate = document.createElement("video");
      candidate.playsInline = true;
      candidate.muted = true;
      candidate.srcObject = stream;
      video = candidate;
      await candidate.play();
      if (disposed || generation !== cameraGeneration) {
        stream.getTracks().forEach((track) => track.stop());
        return false;
      }
      stream.getVideoTracks()[0].addEventListener("ended", () => {
        if (video === candidate) stopCamera();
      }, { once: true });
      mirror = (stream.getVideoTracks()[0].getSettings().facingMode || facingMode) === "user";
      videoTexture = new THREE.VideoTexture(video);
      videoTexture.colorSpace = THREE.SRGBColorSpace;
      bgMaterial.map = videoTexture;
      bgMaterial.color.set(0xffffff);
      bgMaterial.needsUpdate = true;
      mode = "live";
      controls.enabled = false;
      camera.position.set(0, 0, 600);
      camera.lookAt(0, 0, 0);
      watch.visible = false;
      lastVideoTime = -1;
      lastSeen = -Infinity;
      lastArmAt = -Infinity;
      lastMetrics = performance.now();
      frames = 0;
      trackingErrors = 0;
      anatomyByHand.clear();
      updateVideoCrop();
      ensureArm();
      setStatus("tracking");
      return true;
    } catch (error) {
      if (generation === cameraGeneration && !disposed) stopCamera();
      throw error;
    }
  }
  function chooseHand(detections, now) {
    let candidates = detections;
    if (options.hand !== "auto") candidates = candidates.filter((h) => h.handedness === options.hand);
    if (!candidates.length) return null;
    if (selected && now - lastSeen < 700) {
      // Do not jump to the other wrist while the tracked one is briefly hidden.
      candidates = candidates.filter((h) => h.handedness === selected.handedness);
      candidates.sort((a, b) => distance(a) - distance(b));
      if (!candidates.length || distance(candidates[0]) > 0.3) return null;
    } else candidates.sort((a, b) => b.score - a.score);
    return candidates[0];
    function distance(hand) {
      return Math.hypot(hand.landmarks[0].x - selected.x, hand.landmarks[0].y - selected.y);
    }
  }
  function place(pose, now) {
    vx.fromArray(pose.basis.x); vy.fromArray(pose.basis.y); vz.fromArray(pose.basis.z);
    matrix.makeBasis(vx, vy, vz);
    targetQuat.setFromRotationMatrix(matrix).normalize();
    const wristMm = profile.wristWidthMm || pose.wristMm;
    const unitScale = pose.unitsPerMm * pose.wristMm / wristMm;
    targetPos.fromArray(pose.position).addScaledVector(vy, profile.offsetMm * unitScale);
    const wristSize = unitScale * wristMm;
    const fit = profile.autoFit && opening;
    const targetScale = fit ? wristSize / (2 * opening.radiusX * 1.015) : unitScale * profile.modelWidthMm;
    // Keep XY equal so the dial stays round. Adjust only bracelet depth to the
    // wrist ellipse; a uniformly scaled circular strap otherwise hangs below it.
    const depthFactor = fit ? profile.wristDepthRatio * opening.radiusX / opening.radiusZ : 1;
    const dt = Math.min((now - lastPoseAt) / 1000, 0.2);
    // Time-based, adaptive filters work at both 15 and 60 FPS. Fast motion
    // reduces lag; slow motion gets stronger jitter suppression.
    if (hasPose) {
      const speed = position.distanceTo(targetPos) / Math.max(dt, 0.001);
      const a = smoothingAlpha(dt, speed > wristSize * 2 ? 0.025 : 0.065);
      position.lerp(targetPos, a);
      rotation.slerp(targetQuat, smoothingAlpha(dt, 0.045));
      // Clamp only scale outliers, never genuine wrist rotation.
      scale.model = THREE.MathUtils.lerp(scale.model, clamp(targetScale, scale.model * 0.8, scale.model * 1.25), smoothingAlpha(dt, 0.12));
      scale.wrist = THREE.MathUtils.lerp(scale.wrist, clamp(wristSize, scale.wrist * 0.8, scale.wrist * 1.25), smoothingAlpha(dt, 0.12));
    } else {
      position.copy(targetPos); rotation.copy(targetQuat);
      scale.model = targetScale; scale.wrist = wristSize;
    }
    lastPoseAt = now;
    hasPose = true;
    watch.position.copy(position);
    watch.quaternion.copy(rotation);
    // wristBasis reconstructs a proper rotation after reflection. Reflect the
    // remaining local X too, so crown placement and dial text mirror with video.
    watch.scale.set(mirror ? -scale.model : scale.model, scale.model, scale.model * depthFactor);
    if (fit) {
      openingOffset.fromArray(opening.center).sub(new THREE.Vector3(...profile.pivot));
      openingOffset.multiply(watch.scale).applyQuaternion(rotation);
      watch.position.sub(openingOffset);
    }
    watch.visible = true;
    axes.visible = options.showAxes;
    occluder.position.copy(position);
    occluder.quaternion.copy(rotation);
    occluder.scale.set(scale.wrist * 0.49, scale.wrist * 1.65, scale.wrist * 0.49 * profile.wristDepthRatio);
    occluder.visible = true;
  }
  function processFrame(now) {
    let pose = null;
    try {
      const detections = hands.detectVideo(video, Math.max(now, lastTimestamp + 0.01));
      lastTimestamp = Math.max(now, lastTimestamp + 0.01);
      const hand = chooseHand(detections, now);
      if (hand) {
        if (options.useForearm && arm && now - lastArmAt >= 125) {
          lastArmAt = now;
          try {
            cachedArm = arm.detectForearm(video, lastTimestamp, hand.landmarks[0]);
          } catch {
            cachedArm = null;
            options.useForearm = false;
            emit("watch-warning", { forearmDisabled: true, message: "Dirsək izləməsi dayandı; əl izləməsi davam edir." });
          }
        }
        let forearm = options.useForearm && now - lastArmAt < 220 ? cachedArm : null;
        if (forearm && Math.hypot(forearm.wrist.x - hand.landmarks[0].x, forearm.wrist.y - hand.landmarks[0].y) > 0.12) forearm = null;
        if (!anatomyByHand.has(hand.handedness)) anatomyByHand.set(hand.handedness, createAnatomyCalibration());
        const anatomy = anatomyByHand.get(hand.handedness).update(hand);
        pose = estimateWrist(hand, forearm, { crop: crop(), mirror, ...planeSize(), anatomy });
        if (pose) {
          // A long gap starts a fresh filter instead of interpolating across arms.
          if (now - lastSeen > 220) hasPose = false;
          place(pose, now);
          selected = { handedness: hand.handedness, x: hand.landmarks[0].x, y: hand.landmarks[0].y };
          lastSeen = now;
          setStatus(forearm ? "hand-arm" : "hand");
        }
      }
      trackingErrors = 0;
    } catch (error) {
      trackingErrors++;
      if (trackingErrors >= 3) {
        stopCamera();
        setStatus("error", `İzləmə dayandı: ${error.message || error}`);
        return;
      }
    }
    if (!pose) {
      const age = now - lastSeen;
      const hold = age <= 180 && hasPose;
      watch.visible = hold;
      occluder.visible = hold;
      if (!hold) hasPose = false;
      setStatus(hold ? "holding" : "no-hand");
    }
    frames++;
    if (now - lastMetrics > 750) {
      emit("watch-metrics", { fps: Math.round(frames * 1000 / (now - lastMetrics)), handedness: selected?.handedness });
      lastMetrics = now;
      frames = 0;
    }
  }
  function loop(now) {
    if (disposed) return;
    raf = requestAnimationFrame(loop);
    const w = canvas.clientWidth || 640, h = canvas.clientHeight || 480;
    if (w !== width || h !== height) resize(w, h);
    if (mode === "live" && videoSize !== `${video.videoWidth}x${video.videoHeight}`) updateVideoCrop();
    if (mode === "live" && video?.readyState >= 2 && video.currentTime !== lastVideoTime) {
      lastVideoTime = video.currentTime;
      processFrame(now);
    }
    // Frozen camera frames must not leave the watch pinned indefinitely.
    if (mode === "live" && hasPose && now - lastSeen > 180) {
      hasPose = false;
      watch.visible = false;
      occluder.visible = false;
      setStatus("no-hand");
    }
    if (mode !== "live") controls.update();
    renderer.autoClear = true;
    renderer.render(bgScene, bgCamera);
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(scene, camera);
    renderer.autoClear = true;
  }
  function setOptions(value) {
    options = { ...options, ...value };
    axes.visible = options.showAxes;
    selected = null;
    hasPose = false;
    cachedArm = null;
    ensureArm();
  }
  function onVisibility() {
    if (document.hidden && (mode === "live" || status === "camera" || status === "loading-hand")) stopCamera();
  }
  document.addEventListener("visibilitychange", onVisibility);
  resize(canvas.clientWidth || 640, canvas.clientHeight || 480);
  raf = requestAnimationFrame(loop);
  return {
    setModel, configure, rotateModel, startCamera, stopCamera, setOptions, resize,
    getProfile: () => validateProfile(profile),
    getDefaultProfile: () => validateProfile(defaultProfile),
    hasOpening: () => !!opening,
    getStatus: () => ({ status, mode }),
    dispose() {
      if (disposed) return;
      disposed = true;
      modelGeneration++;
      stopCamera();
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVisibility);
      hands?.close(); arm?.close(); controls.dispose();
      disposeObject(modelMount);
      disposeObject(axes);
      disposeObject(occluder);
      disposeObject(background);
      environment.dispose();
      renderer.dispose();
    },
  };
}
