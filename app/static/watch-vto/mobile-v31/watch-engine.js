import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { createHandTracker } from "./hand-tracker.js?v=31.5";
import { createArmTracker } from "../arm-tracker.js?v=24";
import { coverTransform, estimateWrist, createAnatomyCalibration } from "../wrist-math.js?v=28";
import { DEFAULT_PROFILE, inspectGlb, validateProfile } from "../model-profile.js?v=23";
import { detectBraceletOpening, inferWatchAlignment } from "./bracelet-fit.js?v=31";
import { createSkinOcclusion } from "./skin-occlusion.js?v=31.5";
import { fitObservedForearm } from "../contour-fit.js?v=30";
import { createPoseFilter } from "../pose-filter.js?v=24";
import { createGpuTimer } from "../gpu-timer.js?v=29";
import { repairForearmMask } from "../forearm-mask.js?v=30";
import { rollStableScale } from "./roll-scale.js?v=31.2";
import { seedScaleFromMask } from "./mask-scale.js?v=31.3";
import { seatPastWrist } from "./seat-pose.js?v=31.5";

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
  const gpuTimer = createGpuTimer(renderer.getContext?.());
  const previewPixelRatio = Math.min(devicePixelRatio || 1, 2);
  let pixelRatio = previewPixelRatio;
  renderer.setPixelRatio(pixelRatio);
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
  const skinOcclusion = createSkinOcclusion();
  const poseFilter = createPoseFilter();
  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  controls.enableDamping = true;
  controls.minDistance = 150;
  controls.maxDistance = 1200;

  let width = 1, height = 1, mode = "idle", status = "idle", disposed = false;
  let modelMount = null, profile = validateProfile(DEFAULT_PROFILE);
  let modelTriangles = 0;
  let defaultProfile = validateProfile(DEFAULT_PROFILE);
  let modelSize = new THREE.Vector3(1, 1, 1);
  let opening = null, openingKey = "", occlusionOpening = null;
  const anatomyByHand = new Map();
  let video = null, videoTexture = null, mirror = false, presented = null, presentationContext = null;
  let mediaKind = "camera", mediaUrl = "", stillSource = null;
  let presentationBitmap = null, presentationIsBitmap = false;
  let liveTexture = null, presentationTexture = null;
  let videoSize = "";
  let hands = null, handsPromise = null, arm = null, armPromise = null;
  let cameraGeneration = 0, modelGeneration = 0, raf = 0;
  let lastVideoTime = -1, lastSeen = -Infinity, lastArmAt = -Infinity;
  let lastRawPose = null, lastPacketAt = -Infinity, lastWarning = "";
  let lastTimestamp = 0, lastMetrics = 0, frames = 0;
  let renderDirty = true, renderedVisible = false, renderedVideoTime = -1;
  let renderFrames = 0, renderSubmitMs = 0;
  let frameProcessMs = 0;
  let lastTiming = null;
  let cachedArm = null, selected = null, hasPose = false, trackingErrors = 0;
  let options = { hand: "auto", useForearm: false, showAxes: false, requireContour: false };
  const invalidate = () => { renderDirty = true; };
  controls.addEventListener?.("change", invalidate);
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
  function mediaWidth() {
    return video?.videoWidth || stillSource?.width || width;
  }
  function mediaHeight() {
    return video?.videoHeight || stillSource?.height || height;
  }
  function crop() {
    const processed = presented && videoTexture === presentationTexture;
    return coverTransform((processed && presented.width) || mediaWidth(),
      (processed && presented.height) || mediaHeight(), width, height);
  }
  function updateVideoCrop() {
    if (!videoTexture) return;
    videoSize = `${mediaWidth()}x${mediaHeight()}`;
    const c = crop();
    // ImageBitmap ignores Texture.flipY. Correct its native upload orientation
    // in UVs without copying the exact source frame through another 2D canvas.
    const bitmap = videoTexture === presentationTexture && presentationIsBitmap;
    videoTexture.repeat.set(mirror ? -c.x : c.x, bitmap ? -c.y : c.y);
    videoTexture.offset.set(0.5 - videoTexture.repeat.x / 2, (1 - videoTexture.repeat.y) / 2);
  }
  function resize(w, h) {
    renderDirty = true;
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
    renderDirty = true;
    const { planeW, planeH } = planeSize();
    const size = Math.min(planeW * 0.6, planeH * 0.6 / Math.max(modelSize.y, modelSize.z, 1));
    watch.position.set(0, 0, 0);
    watch.quaternion.identity();
    watch.scale.setScalar(size);
    watch.visible = true;
    axes.visible = options.showAxes;
  }
  function configure(value) {
    renderDirty = true;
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
    occlusionOpening = next.autoFit && opening ? {
      ...opening, center: opening.center.map((v, i) => v - next.pivot[i]),
    } : null;
    hasPose = false;
    poseFilter.reset();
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
    occlusionOpening = null;
    modelMount.add(gltf.scene);
    skinOcclusion.install(gltf.scene);
    watch.add(modelMount);
    modelTriangles = 0;
    modelMount.traverse((node) => {
      if (node.isMesh) {
        modelTriangles += (node.geometry?.index?.count || node.geometry?.attributes.position?.count || 0) /
          3 * (node.isInstancedMesh ? node.count : 1);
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
    presentationBitmap?.close();
    presentationBitmap = null;
    presentationIsBitmap = false;
    if (video) {
      video.pause?.();
      video.srcObject?.getTracks().forEach((track) => track.stop());
      video.srcObject = null;
      if (mediaUrl) {
        try { video.removeAttribute("src"); video.load(); } catch { /* ignore */ }
      }
      video = null;
    }
    if (mediaUrl) {
      URL.revokeObjectURL(mediaUrl);
      mediaUrl = "";
    }
    stillSource = null;
    mediaKind = "camera";
    liveTexture?.dispose();
    presentationTexture?.dispose();
    liveTexture = presentationTexture = null;
    videoTexture = null;
    presented = null;
    presentationContext = null;
    videoSize = "";
    bgMaterial.map = null;
    bgMaterial.color.set(0x111820);
    bgMaterial.needsUpdate = true;
  }
  function beginLive(generation, { mirrored = false, kind = "camera" } = {}) {
    mediaKind = kind;
    mirror = mirrored;
    if (hands.submitFrame && video) {
      presented = document.createElement("canvas");
      presented.width = Math.max(1, video.videoWidth || stillSource?.width || 640);
      presented.height = Math.max(1, video.videoHeight || stillSource?.height || 480);
      presentationContext = presented.getContext("2d", { alpha: false });
    }
    if (stillSource && !video) {
      liveTexture = new THREE.CanvasTexture(stillSource);
    } else {
      liveTexture = new THREE.VideoTexture(video);
    }
    videoTexture = liveTexture;
    videoTexture.colorSpace = THREE.SRGBColorSpace;
    bgMaterial.map = videoTexture;
    bgMaterial.color.set(0xffffff);
    bgMaterial.needsUpdate = true;
    mode = "live";
    pixelRatio = previewPixelRatio;
    renderer.setPixelRatio(pixelRatio);
    renderDirty = true;
    controls.enabled = false;
    camera.position.set(0, 0, 600);
    camera.lookAt(0, 0, 0);
    watch.visible = false;
    lastVideoTime = -1;
    lastSeen = -Infinity;
    lastPacketAt = -Infinity;
    lastWarning = "";
    lastArmAt = -Infinity;
    lastMetrics = performance.now();
    frames = 0;
    renderFrames = 0;
    lastTiming = null;
    frameProcessMs = renderSubmitMs = 0;
    trackingErrors = 0;
    anatomyByHand.clear();
    updateVideoCrop();
    ensureArm();
    setStatus("tracking");
    return generation === cameraGeneration && !disposed;
  }
  function stopCamera() {
    cameraGeneration++;
    renderDirty = true;
    releaseVideo();
    hasPose = false;
    poseFilter.reset();
    hands?.discardFrames?.();
    lastRawPose = null;
    selected = null;
    cachedArm = null;
    skinOcclusion.setMask(null);
    skinOcclusion.setWrist(null);
    skinOcclusion.setBand(null);
    mode = modelMount ? "preview" : "idle";
    if (pixelRatio !== previewPixelRatio) {
      pixelRatio = previewPixelRatio;
      renderer.setPixelRatio(pixelRatio);
      renderDirty = true;
    }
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
    if (hands?.submitFrame && !hands.inline) return;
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
      if (hands.warning) emit("watch-warning", { message: hands.warning });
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
      const mirrored = (stream.getVideoTracks()[0].getSettings().facingMode || facingMode) === "user";
      return beginLive(generation, { mirrored, kind: "camera" });
    } catch (error) {
      if (generation === cameraGeneration && !disposed) stopCamera();
      throw error;
    }
  }
  async function startVideoFile(file) {
    if (!modelMount) throw new Error("Əvvəl GLB yüklə.");
    if (!file) throw new Error("Video faylı seç.");
    stopCamera();
    const generation = cameraGeneration;
    setStatus("loading-hand");
    try {
      await ensureHands();
      if (disposed || generation !== cameraGeneration) return false;
      if (hands.warning) emit("watch-warning", { message: hands.warning });
      setStatus("camera");
      mediaUrl = URL.createObjectURL(file);
      const candidate = document.createElement("video");
      candidate.playsInline = true;
      candidate.muted = true;
      candidate.loop = true;
      candidate.preload = "auto";
      candidate.src = mediaUrl;
      video = candidate;
      await new Promise((resolve, reject) => {
        candidate.onloadeddata = () => resolve();
        candidate.onerror = () => reject(new Error("Video açıla bilmədi."));
      });
      await candidate.play();
      if (disposed || generation !== cameraGeneration) return false;
      return beginLive(generation, { mirrored: false, kind: "video" });
    } catch (error) {
      if (generation === cameraGeneration && !disposed) stopCamera();
      throw error;
    }
  }
  async function startPhoto(file) {
    if (!modelMount) throw new Error("Əvvəl GLB yüklə.");
    if (!file) throw new Error("Şəkil faylı seç.");
    if (typeof createImageBitmap !== "function") throw new Error("Bu brauzer şəkil sınağını dəstəkləmir.");
    stopCamera();
    const generation = cameraGeneration;
    setStatus("loading-hand");
    try {
      await ensureHands();
      if (disposed || generation !== cameraGeneration) return false;
      if (hands.warning) emit("watch-warning", { message: hands.warning });
      setStatus("camera");
      const bitmap = await createImageBitmap(file);
      if (disposed || generation !== cameraGeneration) {
        bitmap.close();
        return false;
      }
      const canvasSource = document.createElement("canvas");
      canvasSource.width = Math.max(1, bitmap.width);
      canvasSource.height = Math.max(1, bitmap.height);
      canvasSource.getContext("2d", { alpha: false }).drawImage(bitmap, 0, 0);
      bitmap.close();
      stillSource = canvasSource;
      video = null;
      if (disposed || generation !== cameraGeneration) return false;
      return beginLive(generation, { mirrored: false, kind: "photo" });
    } catch (error) {
      if (generation === cameraGeneration && !disposed) stopCamera();
      throw error;
    }
  }
  function chooseHand(detections) {
    let candidates = detections;
    if (options.hand !== "auto") candidates = candidates.filter((h) => h.handedness === options.hand);
    if (!candidates.length) return null;
    if (selected) {
      // Remain locked to this wrist until camera/hand selection is reset.
      candidates = candidates.filter((h) => h.handedness === selected.handedness);
      candidates.sort((a, b) => distance(a) - distance(b));
      if (!candidates.length) return null;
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
    const filtered = poseFilter.update({
      position: targetPos.toArray(), rotation: targetQuat.toArray(), size: wristSize,
    }, now);
    if (!filtered || !filtered.accepted) return false;
    position.fromArray(filtered.position);
    rotation.fromArray(filtered.rotation);
    scale.model = targetScale * filtered.size / wristSize;
    scale.wrist = filtered.size;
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
    // Hide the rear strap from the opening ellipse; clip strap pieces that
    // leave the observed arm. Depth must follow the final watch transform.
    skinOcclusion.setWrist(watch, fit ? occlusionOpening : null, camera.position);
    skinOcclusion.setBand(watch, fit
      ? opening.center[2] + 0.8 * opening.radiusZ - profile.pivot[2] : NaN);
    watch.visible = true;
    axes.visible = options.showAxes;
    skinOcclusion.setView(crop(), mirror, Math.max(1, Math.floor(width * pixelRatio)),
      Math.max(1, Math.floor(height * pixelRatio)),
      600 - watch.position.z, scale.wrist * 0.015);
    renderDirty = true;
    return true;
  }
  function processFrame(now, packet = null) {
    const processStarted = performance.now();
    let pose = null;
    let sawHand = false;
    let frameStatus = "no-hand";
    let skin = packet?.skin || null;
    try {
      if (packet?.error) throw new Error(packet.error);
      const timestamp = packet?.timestamp ?? Math.max(now, lastTimestamp + 0.01);
      const detections = packet?.hands || hands.detectVideo(video, timestamp);
      lastTimestamp = timestamp;
      lastPacketAt = now;
      lastTiming = packet?.timing || null;
      if (packet?.warning && packet.warning !== lastWarning) {
        lastWarning = packet.warning;
        emit("watch-warning", { message: packet.warning });
      }
      const hand = chooseHand(detections);
      sawHand = !!hand;
      if (hand) {
        if ((!packet || hands.inline) && options.useForearm && arm && now - lastArmAt >= 125) {
          lastArmAt = now;
          try {
            cachedArm = arm.detectForearm(packet?.frame || video, lastTimestamp, hand.landmarks[0]);
          } catch {
            cachedArm = null;
            options.useForearm = false;
            emit("watch-warning", { forearmDisabled: true, message: "Dirsək izləməsi dayandı; əl izləməsi davam edir." });
          }
        }
        let forearm = packet?.forearm || (options.useForearm && now - lastArmAt < 220 ? cachedArm : null);
        if (forearm && Math.hypot(forearm.wrist.x - hand.landmarks[0].x, forearm.wrist.y - hand.landmarks[0].y) > 0.12) forearm = null;
        if (!anatomyByHand.has(hand.handedness)) {
          anatomyByHand.set(hand.handedness, { anatomy: createAnatomyCalibration(), continuity: {} });
        }
        const track = anatomyByHand.get(hand.handedness);
        const anatomy = track.anatomy.update(hand);
        const continuity = { ...track.continuity };
        const view = { crop: crop(), mirror, ...planeSize(), depthRatio: profile.wristDepthRatio,
          previousPose: track.forearm && timestamp - track.forearm.timestamp <= 300 ? track.forearm.pose : null };
        pose = estimateWrist(hand, forearm, { ...view, anatomy, continuity });
        pose = rollStableScale(pose, hand.landmarks, view, track);
        const seeded = skin ? seedScaleFromMask(pose, skin, view) : pose;
        const seededFit = seeded !== pose ? fitObservedForearm(seeded, skin, view) : null;
        if (seededFit?.contour) pose = seededFit;
        else {
          skin = repairForearmMask(skin, pose, view);
          pose = fitObservedForearm(pose, skin, view);
        }
        if (pose?.contour) {
          // A first fit can correct a biased landmark anchor. Retry hole
          // recovery against that observed forearm, not a guessed wider mask.
          const refined = repairForearmMask(skin, pose, view);
          if (refined !== skin) {
            skin = refined;
            pose = fitObservedForearm(pose, skin, view);
          }
          pose = seatPastWrist(pose);
        }
        if (pose && (!options.requireContour || pose.contour)) {
          if (place(pose, timestamp)) {
            track.continuity = { ...continuity, normal: [...pose.basis.z] };
            if (pose.contour) track.forearm = { pose, timestamp };
            lastRawPose = pose;
            selected = { handedness: hand.handedness, x: hand.landmarks[0].x, y: hand.landmarks[0].y };
            lastSeen = now;
            frameStatus = pose.contour ? "hand-arm" : "hand";
          } else if (hasPose && lastRawPose) {
            // A rejected jump must not blank a still-tracked wrist.
            frameStatus = lastRawPose.contour ? "hand-arm" : "hand";
            pose = lastRawPose;
            lastSeen = now;
          } else pose = null;
        } else pose = null;
      }
      trackingErrors = 0;
    } catch (error) {
      trackingErrors++;
      if (packet?.fatal || trackingErrors >= 3) {
        if (packet?.fatal) { hands = null; handsPromise = null; }
        stopCamera();
        setStatus("error", `İzləmə dayandı: ${error.message || error}`);
        return;
      }
    }
    if (!pose) {
      const age = now - lastSeen;
      // During a short hand dropout, follow observed skin rather than leaving
      // the watch floating over the next camera frame.
      // The worker only sends a hand-less mask while it still segments the
      // same forearm, so the bridge is bounded by observation, not a timer.
      if (age <= 3000 && hasPose && lastRawPose && skin) {
        const bridged = fitObservedForearm({ ...lastRawPose, contour: null }, skin,
          { crop: crop(), mirror, ...planeSize(), depthRatio: profile.wristDepthRatio });
        if (bridged.contour && place(bridged, packet?.timestamp ?? lastTimestamp)) {
          lastRawPose = bridged;
          pose = bridged;
        }
      }
      // An observed mask without a fitting forearm means the arm left the
      // wrist position; never leave the watch floating there.
      const hold = hasPose && (!!pose || (!options.requireContour && !skin && age <= 450));
      watch.visible = hold;
      frameStatus = pose ? "hand-arm" : hold ? "holding" : sawHand && options.requireContour ? "aligning" : "no-hand";
    }
    skinOcclusion.setMask(skin);
    if (pose) skinOcclusion.setSurface(pose,
      { crop: crop(), mirror, ...planeSize(), depthRatio: profile.wristDepthRatio,
        // Final placed watch, including bracelet opening offset.
        centerDepth: 600 - watch.position.z });
    // A neighboring contour can recover the anchor while the current wrist
    // itself is still unobserved. That is not enough for worn-watch coverage.
    if (pose && options.requireContour && !skinOcclusion.getSurface().usable) {
      watch.visible = false;
      frameStatus = sawHand ? "aligning" : "no-hand";
    }
    setStatus(frameStatus);
    if (options.debugFrames) emit("watch-debug-frame", {
      skin, hands: packet?.hands?.length ?? null, contour: pose?.contour || null,
      visible: watch.visible, anchor: position.toArray(), scale: scale.wrist,
      surface: skinOcclusion.getSurface(), timing: lastTiming,
    });
    frameProcessMs = performance.now() - processStarted;
    frames++;
  }
  function reportMetrics(now) {
    if (now - lastMetrics > 750) {
      emit("watch-metrics", {
        fps: Math.round(frames * 1000 / (now - lastMetrics)), handedness: selected?.handedness,
        renderFps: Math.round(renderFrames * 1000 / (now - lastMetrics)),
        timing: lastTiming, renderSubmitMs, renderGpuMs: gpuTimer.poll(),
        frameProcessMs, delegates: hands.delegates,
        occlusion: skinOcclusion.uniforms.watchWristEnabled.value ? "wrist" :
          skinOcclusion.getSurface().usable ? "surface" :
          skinOcclusion.uniforms.watchSkinEnabled.value ? "silhouette" : "none",
        contour: watch.visible && !!lastRawPose?.contour, pixelRatio,
        model: { status: "original", active: false, originalTriangles: modelTriangles },
      });
      lastMetrics = now;
      frames = 0;
      renderFrames = 0;
    }
  }
  function loop(now) {
    if (disposed) return;
    raf = requestAnimationFrame(loop);
    gpuTimer.poll();
    const w = canvas.clientWidth || 640, h = canvas.clientHeight || 480;
    if (w !== width || h !== height) resize(w, h);
    if (mode === "live" && videoSize !== `${mediaWidth()}x${mediaHeight()}`) updateVideoCrop();
    if (mode === "live" && hands?.takeFrame) {
      const packet = hands.takeFrame();
      if (packet) {
        renderDirty = true;
        lastTiming = packet.timing || null;
        const stale = !hands.inline && packet.timing?.totalMs > 500;
        if (packet.frame && !stale) {
          const bitmap = typeof ImageBitmap !== "undefined" && packet.frame instanceof ImageBitmap;
          if (!presentationTexture || bitmap !== presentationIsBitmap ||
              presented.width !== packet.frame.width || presented.height !== packet.frame.height) {
            // WebGL texture storage is immutable after upload. Reusing the
            // original camera-sized allocation painted the smaller worker frame
            // into one quarter of it. Replace the texture when dimensions change.
            presentationTexture?.dispose();
            presented.width = packet.frame.width;
            presented.height = packet.frame.height;
            presentationTexture = bitmap ? new THREE.Texture(packet.frame) : new THREE.CanvasTexture(presented);
            presentationTexture.colorSpace = THREE.SRGBColorSpace;
          }
          presentationIsBitmap = bitmap;
          if (videoTexture !== presentationTexture) {
            videoTexture = presentationTexture;
            bgMaterial.map = videoTexture;
            bgMaterial.needsUpdate = true;
          }
          if (bitmap) {
            presentationTexture.image = packet.frame;
            presentationBitmap = packet.frame;
          } else {
            // Inline source canvases are mutable and may be reused by the next
            // inference before render: they still need a separate snapshot.
            presentationContext.drawImage(packet.frame, 0, 0);
            packet.frame.close?.();
          }
          videoTexture.needsUpdate = true;
          updateVideoCrop();
        }
        if (stale) {
          packet.frame?.close?.();
          setStatus("tracking", "İzləmə hazırlanır… Kamera canlıdır.");
        } else processFrame(now, packet);
      }
    }
    if (mode === "live" && hands?.submitFrame && videoTexture !== liveTexture &&
        now - lastPacketAt > 250) {
      videoTexture = liveTexture;
      bgMaterial.map = liveTexture;
      bgMaterial.needsUpdate = true;
      watch.visible = false;
      skinOcclusion.setMask(null);
      updateVideoCrop();
      setStatus("tracking", "İzləmə gözlənilir… Kamera canlıdır.");
    }
    if (mode === "live" && mediaKind === "photo" && stillSource) {
      // A still has no timeline; resubmit so tracking can settle on the wrist.
      if (!hands?.submitFrame || hands.submitFrame(stillSource, Math.max(now, lastTimestamp + 0.01),
        { useForearm: options.useForearm, hand: options.hand })) {
        lastVideoTime = now;
        if (!hands?.submitFrame) processFrame(now);
      }
    } else if (mode === "live" && video?.readyState >= 2 && video.currentTime !== lastVideoTime) {
      if (hands.submitFrame) {
        if (hands.submitFrame(video, Math.max(now, lastTimestamp + 0.01),
          { useForearm: options.useForearm, hand: options.hand })) lastVideoTime = video.currentTime;
      } else {
        lastVideoTime = video.currentTime;
        processFrame(now);
      }
    }
    // Frozen camera frames must not leave the watch pinned indefinitely.
    // Photos keep resubmitting the same wrist, so a quiet packet gap is normal.
    if (mode === "live" && mediaKind !== "photo" && hasPose && now - lastPacketAt > 700) {
      watch.visible = false;
      setStatus("no-hand");
    }
    if (mode !== "live") controls.update();
    else reportMetrics(now);
    // A matched presentation bitmap and its watch do not change between
    // inference packets. Re-drawing a million-vertex PBR model at 60Hz here
    // competed with the hand/skin GPU tasks for no visible benefit.
    const rawVideoChanged = mode === "live" && videoTexture === liveTexture &&
      video?.currentTime !== renderedVideoTime;
    // OrbitControls emits changes for pointer input, wheel zoom and damping.
    // An untouched full-detail preview must not consume the GPU while inference
    // is loading, or keep drawing two million triangles after the camera stops.
    if (!renderDirty && watch.visible === renderedVisible && !rawVideoChanged) return;
    const renderStarted = performance.now();
    gpuTimer.begin();
    renderer.autoClear = true;
    renderer.render(bgScene, bgCamera);
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(scene, camera);
    gpuTimer.end();
    presentationBitmap?.close();
    presentationBitmap = null;
    renderer.autoClear = true;
    renderSubmitMs = performance.now() - renderStarted;
    renderFrames++;
    renderDirty = false;
    renderedVisible = watch.visible;
    renderedVideoTime = video?.currentTime ?? -1;
    if (options.debugFrames) emit("watch-render-frame", {
      frameWidth: presented?.width, frameHeight: presented?.height,
    });
  }
  function setOptions(value) {
    renderDirty = true;
    const changedHand = value.hand !== undefined && value.hand !== options.hand;
    options = { ...options, ...value };
    if (options.requireContour && mode === "live" &&
        (!lastRawPose?.contour || !skinOcclusion.getSurface().usable)) watch.visible = false;
    axes.visible = options.showAxes;
    if (changedHand) {
      anatomyByHand.clear();
      selected = null;
      hasPose = false;
      poseFilter.reset();
      lastRawPose = null;
      lastSeen = -Infinity;
      watch.visible = false;
    }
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
    setModel, configure, rotateModel, startCamera, startVideoFile, startPhoto, stopCamera, setOptions, resize,
    getProfile: () => validateProfile(profile),
    getDefaultProfile: () => validateProfile(defaultProfile),
    hasOpening: () => !!opening,
    getWristAnchor: () => position.toArray(),
    getStatus: () => ({ status, mode }),
    dispose() {
      if (disposed) return;
      disposed = true;
      modelGeneration++;
      stopCamera();
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVisibility);
      hands?.close(); arm?.close();
      controls.removeEventListener?.("change", invalidate);
      controls.dispose();
      disposeObject(modelMount);
      disposeObject(axes);
      skinOcclusion.dispose();
      disposeObject(background);
      environment.dispose();
      gpuTimer.dispose();
      renderer.dispose();
    },
  };
}
