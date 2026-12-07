import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { createHandTracker } from "./hand-tracker.js?v=32.6";
import { createArmTracker } from "../arm-tracker.js?v=24";
import { coverTransform } from "../wrist-math.js?v=28";
import { estimateMobileWrist, createMobileAnatomy, createForearmState, palmFlatWeight } from "./wrist-pose.js?v=32.8";
import { createHandLock } from "./hand-lock.js?v=32.8";
import { DEFAULT_PROFILE, inspectGlb, validateProfile } from "../model-profile.js?v=23";
import { detectBraceletOpening, inferWatchAlignment } from "./bracelet-fit.js?v=23";
import { createSkinOcclusion } from "./skin-occlusion.js?v=32.6";
import { fitObservedForearm } from "../contour-fit.js?v=30";
import { createPoseFilter } from "./pose-filter.js?v=32.9";
import { createGpuTimer } from "../gpu-timer.js?v=29";
import { repairForearmMask } from "../forearm-mask.js?v=30";
import { createSideFit } from "./side-fit.js?v=32.6";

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
  const sideFit = createSideFit();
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
  let opening = null, occlusionOpening = null, openingKey = "";
  const anatomyByHand = new Map();
  let video = null, videoTexture = null, mirror = false, presented = null, presentationContext = null;
  let rearCamera = false;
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
  let holdMotion = 0, lastPlaced = null;
  const handLock = createHandLock();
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
  function crop() {
    const processed = presented && videoTexture === presentationTexture;
    return coverTransform((processed && presented.width) || video?.videoWidth || width,
      (processed && presented.height) || video?.videoHeight || height, width, height);
  }
  function updateVideoCrop() {
    if (!videoTexture) return;
    videoSize = `${video.videoWidth}x${video.videoHeight}`;
    const c = crop();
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
    skinOcclusion.setWrist(null, null, null);
    skinOcclusion.setBand(null, NaN);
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
    sideFit.reset();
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
    occlusionOpening = opening ? {
      ...opening,
      center: opening.center.map((v, i) => v - next.pivot[i]),
    } : null;
    for (const track of anatomyByHand.values()) track.forearmState?.reset();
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
    occlusionOpening = null;
    openingKey = "";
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
      video.srcObject?.getTracks().forEach((track) => track.stop());
      video.srcObject = null;
      video = null;
    }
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
  function stopCamera() {
    sideFit.reset();
    cameraGeneration++;
    renderDirty = true;
    releaseVideo();
    hasPose = false;
    poseFilter.reset();
    hands?.discardFrames?.();
    lastRawPose = null;
    selected = null;
    handLock.reset();
    lastPlaced = null;
    holdMotion = 0;
    cachedArm = null;
    skinOcclusion.setMask(null);
    skinOcclusion.setWrist(null, null, null);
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
      const activeFacing = stream.getVideoTracks()[0].getSettings().facingMode || facingMode;
      mirror = activeFacing === "user";
      rearCamera = activeFacing !== "user";
      if (hands.submitFrame) {
        presented = document.createElement("canvas");
        presented.width = Math.max(1, video.videoWidth);
        presented.height = Math.max(1, video.videoHeight);
        presentationContext = presented.getContext("2d", { alpha: false });
      }
      liveTexture = new THREE.VideoTexture(video);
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
    const flatView = (hand) =>
      palmFlatWeight(hand.landmarks, { crop: crop(), mirror, ...planeSize() }) >= 0.6;
    if (selected) {
      const same = candidates.filter((h) =>
        h.handedness === selected.handedness && h.score >= 0.18 && distance(h) < 0.28);
      if (same.length) {
        same.sort((a, b) => distance(a) - distance(b));
        handLock.observe(same[0].handedness, same[0].score, flatView(same[0]));
        return same[0];
      }
      // Edge-on wrist profiles flip MediaPipe's handedness label, sometimes for
      // many frames at high confidence. Keep following the same wrist under the
      // locked hand; only openly visible (flat) palms may vote to change it, so
      // a mid-turn flicker can no longer mirror the watch (see hand-lock.js).
      if (options.hand === "auto" && now - lastSeen <= 380) {
        const nearby = candidates.filter((h) => h.score >= 0.24 && distance(h) < 0.14);
        if (nearby.length) {
          nearby.sort((a, b) => distance(a) - distance(b));
          const candidate = nearby[0];
          if (handLock.observe(candidate.handedness, candidate.score, flatView(candidate))) {
            const previous = anatomyByHand.get(selected.handedness);
            previous?.forearmState?.reset();
            if (previous) previous.continuity = {};
            sideFit.reset();
            selected = { handedness: candidate.handedness, x: candidate.landmarks[0].x, y: candidate.landmarks[0].y };
            poseFilter.reset();
            return candidate;
          }
          return { ...candidate, handedness: selected.handedness, detectedHandedness: candidate.handedness };
        }
      }
      if (now - lastSeen > 550) {
        const previous = anatomyByHand.get(selected.handedness);
        previous?.forearmState?.reset();
        sideFit.reset();
        selected = null;
        handLock.reset();
        hasPose = false;
        poseFilter.reset();
        lastRawPose = null;
        watch.visible = false;
        return chooseHand(candidates, now);
      }
      return null;
    }
    const confident = candidates.filter((h) => h.score >= 0.65);
    if (!confident.length) return null;
    confident.sort((a, b) => b.score - a.score);
    handLock.reset();
    handLock.observe(confident[0].handedness, confident[0].score, flatView(confident[0]));
    return confident[0];
    function distance(hand) {
      return Math.hypot(hand.landmarks[0].x - selected.x, hand.landmarks[0].y - selected.y);
    }
  }
  function depthFactorFor(opening) {
    const automatic = profile.wristDepthRatio === DEFAULT_PROFILE.wristDepthRatio;
    const depth = (automatic ? 0.60 : profile.wristDepthRatio) * opening.radiusX / opening.radiusZ;
    return automatic ? Math.min(0.85, depth) : depth;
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
    const depthFactor = fit ? depthFactorFor(opening) : 1;
    const filtered = poseFilter.update({
      position: targetPos.toArray(),
      rotation: targetQuat.toArray(),
      size: wristSize,
    }, now, { synchronizedFrame: rearCamera });
    if (!filtered || !filtered.accepted) return false;
    position.fromArray(filtered.position);
    rotation.fromArray(filtered.rotation);
    scale.model = targetScale * filtered.size / wristSize;
    scale.wrist = filtered.size;
    hasPose = true;
    watch.position.copy(position);
    watch.quaternion.copy(rotation);
    watch.scale.set(mirror ? -scale.model : scale.model, scale.model, scale.model * depthFactor);
    if (fit) {
      openingOffset.fromArray(opening.center).sub(new THREE.Vector3(...profile.pivot));
      openingOffset.multiply(watch.scale).applyQuaternion(rotation);
      watch.position.sub(openingOffset);
    }
    skinOcclusion.setBand(null, NaN);
    skinOcclusion.setWrist(watch, fit ? occlusionOpening : null, camera.position);
    watch.visible = true;
    axes.visible = options.showAxes;
    skinOcclusion.setView(crop(), mirror, Math.max(1, Math.floor(width * pixelRatio)),
      Math.max(1, Math.floor(height * pixelRatio)),
      600 - position.z, scale.wrist * 0.015);
    renderDirty = true;
    return true;
  }
  function processFrame(now, packet = null) {
    const processStarted = performance.now();
    let pose = null;
    let sawHand = false;
    let frameStatus = "no-hand";
    const useMask = !rearCamera || options.requireContour;
    let skin = useMask ? (packet?.skin || null) : null;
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
      const hand = chooseHand(detections, now);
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
          anatomyByHand.set(hand.handedness, {
            anatomy: createMobileAnatomy(),
            forearmState: createForearmState(),
            continuity: {},
          });
        }
        const track = anatomyByHand.get(hand.handedness);
        const view = {
          crop: crop(), mirror, ...planeSize(), depthRatio: profile.wristDepthRatio,
          previousPose: track.forearm && timestamp - track.forearm.timestamp <= 300 ? track.forearm.pose : null,
        };
        const anatomy = track.anatomy.update(hand, view);
        const continuity = { ...track.continuity };
        pose = estimateMobileWrist(hand, forearm, {
          ...view, anatomy, continuity, forearmState: track.forearmState, now: timestamp,
          detectedHandedness: hand.detectedHandedness || hand.handedness,
        });
        if (options.requireContour && pose && skin) {
          skin = repairForearmMask(skin, pose, view);
          pose = fitObservedForearm(pose, skin, view);
        } else if (pose && rearCamera && !mirror && !options.requireContour && profile.autoFit && opening) {
          // Compare against the actual projected opening, including its depth cap.
          const depthRatio = opening.radiusZ * depthFactorFor(opening) / opening.radiusX;
          pose = sideFit.fit(pose, packet?.frame || video, { ...view, depthRatio }, hand.handedness, timestamp);
        }
        if (pose && (!options.requireContour || pose.contour) && place(pose, timestamp)) {
          track.continuity = { ...continuity, x: [...pose.basis.x], z: [...pose.basis.z], normal: [...pose.basis.z], at: timestamp };
          if (pose.contour) track.forearm = { pose, timestamp };
          // Wrist speed in wrist-widths per second, for the loss-hold decision.
          const size = pose.unitsPerMm * pose.wristMm;
          if (lastPlaced && timestamp > lastPlaced.at && timestamp - lastPlaced.at < 400) {
            holdMotion = Math.hypot(pose.position[0] - lastPlaced.x, pose.position[1] - lastPlaced.y) /
              Math.max(size, 1e-6) * 1000 / (timestamp - lastPlaced.at);
          } else holdMotion = 0;
          lastPlaced = { x: pose.position[0], y: pose.position[1], at: timestamp };
          lastRawPose = pose;
          selected = { handedness: hand.handedness, x: hand.landmarks[0].x, y: hand.landmarks[0].y };
          lastSeen = now;
          frameStatus = pose.contour ? "hand-arm" : "hand";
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
      // The rear-camera picture advances even on a failed or rejected
      // detection. Never composite an old wrist pose over that new picture.
      const hold = !rearCamera && hasPose && !options.requireContour && age <= 160 && holdMotion < 2.5;
      watch.visible = hold;
      if (!hold) skinOcclusion.setWrist(null, null, null);
      frameStatus = hold ? "holding" : sawHand && options.requireContour ? "aligning" : "no-hand";
    }
    skinOcclusion.setMask(skin);
    if (pose && options.requireContour) {
      skinOcclusion.setSurface(pose, {
        crop: crop(), mirror, ...planeSize(), depthRatio: profile.wristDepthRatio,
        centerDepth: 600 - pose.position[2],
      });
      if (!skinOcclusion.getSurface().usable) {
        watch.visible = false;
        frameStatus = sawHand ? "aligning" : "no-hand";
      }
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
        occlusion: skinOcclusion.uniforms.watchWristEnabled.value ? "wrist-3d" :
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
    if (mode === "live" && videoSize !== `${video.videoWidth}x${video.videoHeight}`) updateVideoCrop();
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
            presentationContext.drawImage(packet.frame, 0, 0);
          }
          videoTexture.needsUpdate = true;
          updateVideoCrop();
        }
        if (stale) {
          packet.frame?.close?.();
          setStatus("tracking", "İzləmə hazırlanır… Kamera canlıdır.");
        } else {
          try { processFrame(now, packet); }
          finally {
            if (packet.frame !== presentationBitmap) packet.frame?.close?.();
          }
        }
      }
    }
    if (mode === "live" && hands?.submitFrame && videoTexture !== liveTexture &&
        now - lastPacketAt > 250) {
      videoTexture = liveTexture;
      bgMaterial.map = liveTexture;
      bgMaterial.needsUpdate = true;
      watch.visible = false;
      skinOcclusion.setMask(null);
      skinOcclusion.setWrist(null, null, null);
      updateVideoCrop();
      setStatus("tracking", "İzləmə gözlənilir… Kamera canlıdır.");
    }
    if (mode === "live" && video?.readyState >= 2 && video.currentTime !== lastVideoTime) {
      if (hands.submitFrame) {
        if (hands.submitFrame(video, Math.max(now, lastTimestamp + 0.01), {
          useForearm: options.useForearm,
          hand: options.hand,
          rear: rearCamera,
          needSkin: !rearCamera || options.requireContour,
        })) lastVideoTime = video.currentTime;
      } else {
        lastVideoTime = video.currentTime;
        processFrame(now);
      }
    }
    if (mode === "live" && hasPose && now - lastPacketAt > 700) {
      watch.visible = false;
      skinOcclusion.setWrist(null, null, null);
      setStatus("no-hand");
    }
    if (mode !== "live") controls.update();
    else reportMetrics(now);
    const rawVideoChanged = mode === "live" && videoTexture === liveTexture &&
      video?.currentTime !== renderedVideoTime;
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
      handLock.reset();
      lastPlaced = null;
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
    setModel, configure, rotateModel, startCamera, stopCamera, setOptions, resize,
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
