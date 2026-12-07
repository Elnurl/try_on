import { createArmTracker } from "../arm-tracker.js?v=24";
import { bodySkinIndex, closeSegmentation, copySkinMask } from "../skin-mask.js?v=26";
import { measureWristMask, wristRegion } from "./measurement.js?v=1";
import { estimateWrist } from "../wrist-math.js?v=28";
import { resultHands } from "../vision-pipeline.js?v=29";
import { segmentWrist } from "./foreground.js?v=3";

const $ = (id) => document.getElementById(id);
const video = $("source"), view = $("view"), status = $("status"), metrics = $("metrics");
const context = view.getContext("2d", { alpha: false });
const makeCanvas = () => document.createElement("canvas");
const roi = makeCanvas(), overlay = makeCanvas();
// The model sees a fixed square cut from the same full frame we display.
roi.width = roi.height = 256;
const crop = roi.getContext("2d", { alpha: false });
const paint = overlay.getContext("2d");
let models, stream, clipUrl, generation = 0, loop = 0, lastTimestamp = -1;
let watchOverlay, watchLoad = 0, watchSetup = null;

async function loadModels() {
  const mp = await import("/static/vendor/mediapipe/vision_bundle.mjs");
  const files = await mp.FilesetResolver.forVisionTasks("/static/vendor/mediapipe/wasm");
  const create = (task, modelAssetPath, options) => {
    const build = (delegate) => task.createFromOptions(files, {
      canvas: makeCanvas(), baseOptions: { modelAssetPath, delegate }, ...options,
    });
    return build("GPU").catch(() => build("CPU"));
  };
  const vendor = "/static/vendor/mediapipe/";
  const hand = await create(mp.HandLandmarker, `${vendor}hand_landmarker.task`, { runningMode: "VIDEO", numHands: 1 });
  const masks = new Map();
  function getMasker(mode) {
    if (!masks.has(mode)) masks.set(mode, (async () => {
      const options = { outputCategoryMask: true, outputConfidenceMasks: false };
      if (mode === "skin") {
        const segmenter = await create(mp.ImageSegmenter, `${vendor}selfie_multiclass_256x256.tflite`,
          { ...options, runningMode: "VIDEO" });
        const index = bodySkinIndex(segmenter.getLabels());
        return (frame, region, timestamp) => {
          const result = segmenter.segmentForVideo(frame, timestamp);
          try { return copySkinMask(result, index); } finally { closeSegmentation(result); }
        };
      }
      const build = (path) => create(mp.InteractiveSegmenter, path, options);
      const segmenter = await build(`${vendor}magic_touch.tflite`).catch(() => build(
        "https://storage.googleapis.com/mediapipe-models/interactive_segmenter/magic_touch/float32/1/magic_touch.tflite",
      ));
      return (frame, region) => segmentWrist(segmenter, frame, region);
    })().catch((error) => { masks.delete(mode); throw error; }));
    return masks.get(mode);
  }
  return { hand, getMasker };
}

function stop() {
  generation++;
  cancelAnimationFrame(loop);
  stream?.getTracks().forEach((track) => track.stop());
  stream = null;
  video.pause();
  video.srcObject = null;
  video.removeAttribute("src");
  video.load();
  if (clipUrl) URL.revokeObjectURL(clipUrl);
  clipUrl = null;
  if (view.width && view.height) context.fillRect(0, 0, view.width, view.height);
  watchOverlay?.clear();
  $("stop").disabled = true;
  metrics.textContent = "";
  status.textContent = "Kamera və ya video seç.";
}

async function start(file) {
  stop();
  const run = generation;
  $("stop").disabled = false;
  status.textContent = "Kamera və izləmə hazırlanır…";
  try {
    if (file) {
      clipUrl = URL.createObjectURL(file);
      video.src = clipUrl;
      video.loop = true;
    } else {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("Kamera üçün HTTPS və ya localhost lazımdır.");
      const input = await navigator.mediaDevices.getUserMedia({
        audio: false, video: { facingMode: { exact: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
      });
      if (run !== generation) {
        input.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = input;
      video.srcObject = stream;
    }
    await video.play();
    if (run !== generation) return;
    models ??= loadModels().catch((error) => { models = null; throw error; });
    const tracker = await models;
    if (run !== generation) return;
    begin(run, tracker);
  } catch (error) {
    if (run !== generation) return;
    stop();
    status.textContent = `Sınaq açıla bilmədi: ${error.message}`;
  }
}

let armModel;
function begin(run, { hand, getMasker }) {
  let arm, armStarting = false, armFailed = false, forearm, lastPose = -Infinity;
  let videoTime = -1, lastReport = -Infinity, samples = 0, startedAt;
  const continuityByHand = new Map();
  let maskMode, masker, maskFailure;
  const syncMasker = () => {
    const mode = $("maskMode").value;
    if (mode === maskMode) return;
    maskMode = mode;
    masker = maskFailure = null;
    getMasker(mode).then((loaded) => {
      if (maskMode === mode) masker = loaded;
    }).catch((error) => {
      if (maskMode === mode) maskFailure = error;
    });
  };
  function tick(now) {
    if (run !== generation) return;
    loop = requestAnimationFrame(tick);
    if (video.readyState < 2 || videoTime === video.currentTime) return;
    videoTime = video.currentTime;
    try {
      syncMasker();
      const { videoWidth: w, videoHeight: h } = video;
      if (view.width !== w || view.height !== h) { view.width = w; view.height = h; }
      context.drawImage(video, 0, 0, w, h);
      const timestamp = lastTimestamp = Math.max(now, lastTimestamp + 1);
      const trackedHand = resultHands(hand.detectForVideo(view, timestamp))[0];
      const landmarks = trackedHand?.landmarks;
      if ($("pose").checked && !armStarting) {
        armStarting = true;
        armModel ??= createArmTracker().catch((error) => { armModel = null; throw error; });
        armModel.then((tracker) => { arm = tracker; }).catch(() => { armFailed = true; });
      }
      if (!landmarks || !$("pose").checked) forearm = null;
      if (landmarks && $("pose").checked && arm && !armFailed && timestamp - lastPose >= 165) {
        lastPose = timestamp;
        try { forearm = arm.detectForearm(view, timestamp, landmarks[0]); }
        catch { forearm = null; armFailed = true; }
      }
      const currentForearm = $("pose").checked && timestamp - lastPose < 220 ? forearm : null;
      const region = wristRegion(landmarks, w, h, currentForearm);
      let fit = null, mask = null;
      if (region && masker && !maskFailure) {
        const { x, y, size } = region;
        crop.drawImage(view, x, y, size, size, 0, 0, roi.width, roi.height);
        try { mask = masker(roi, region, timestamp); }
        catch (error) { maskFailure = error; }
        fit = measureWristMask(mask, region);
        if (mask && $("mask").checked) drawMask(mask, region);
        if (fit && $("mask").checked) {
          const [x, y] = fit.center, [ax, ay] = fit.along, r = fit.width / 2;
          context.strokeStyle = "#ffde67";
          context.lineWidth = Math.max(2, Math.min(w, h) / 160);
          context.beginPath();
          context.moveTo(x + ay * r, y - ax * r);
          context.lineTo(x - ay * r, y + ax * r);
          context.stroke();
        }
      }
      if (currentForearm && $("mask").checked) {
        context.fillStyle = "#6ccaff";
        context.beginPath();
        context.arc(currentForearm.elbow.x * w, currentForearm.elbow.y * h, Math.max(4, Math.min(w, h) / 100), 0, 2 * Math.PI);
        context.fill();
      }
      let watchVisible = false;
      const wristMm = $("wristWidth").valueAsNumber, modelWidth = $("modelWidth").valueAsNumber;
      const offsetInput = $("offset").valueAsNumber;
      const offset = Number.isFinite(offsetInput) ? Math.min(60, Math.max(-60, offsetInput)) : 0;
      const calibrated = wristMm >= 25 && wristMm <= 120 && modelWidth >= 1 && modelWidth <= 200;
      if (watchSetup && calibrated && fit) {
        const key = trackedHand.handedness;
        if (!continuityByHand.has(key)) continuityByHand.set(key, {});
        const depthRatio = $("depth").valueAsNumber / 100;
        const pose = estimateWrist(trackedHand, currentForearm, {
          crop: { x: 1, y: 1 }, planeW: w, planeH: h, continuity: continuityByHand.get(key),
        });
        watchVisible = watchOverlay.draw({
          fit, basis: pose?.basis, wristMm, depthRatio, modelWidth, offset,
          mask, region, hideBack: $("occlusion").checked, width: w, height: h,
        });
      } else watchOverlay?.clear();
      startedAt ??= now;
      samples++;
      if (now - lastReport >= 350) {
        const fps = now > startedAt ? ` · işlənən kadr/s: ${(samples * 1000 / (now - startedAt)).toFixed(1)}` : "";
        status.textContent = maskFailure ? `Maska işləmədi: ${maskFailure.message || maskFailure}` :
          !masker ? "Maska modeli yüklənir…" : !region ? "Əl tapılmadı." :
          fit ? "Biləyin iki kənarı ölçüldü." : !mask ? "Bilək maskası boşdur." : "İki etibarlı kənar tapılmadı.";
        const pose = !$("pose").checked ? "bağlıdır" : armFailed ? "açılmadı" :
          !arm ? "yüklənir" : currentForearm ? "dirsək tapıldı" : "dirsək tapılmadı";
        const watch = !watchSetup ? "" : watchVisible ? " · Saat: görünür" :
          calibrated ? " · Saat: kontur və istiqamət gözlənilir" : " · Saat: bilək və model enini daxil et";
        metrics.textContent = `${maskMode === "skin" ? "Dəri" : "Obyekt"} maskası · ${fit ? `${fit.width.toFixed(1)} px` : "En: —"} · Pose: ${pose}${watch}${fps}`;
        lastReport = startedAt = now;
        samples = 0;
      }
    } catch (error) {
      stop();
      status.textContent = `İzləmə dayandı: ${error.message}`;
    }
  }
  loop = requestAnimationFrame(tick);
}

let image;
function drawMask(mask, { x, y, size }) {
  if (overlay.width !== mask.width || overlay.height !== mask.height || !image) {
    overlay.width = mask.width;
    overlay.height = mask.height;
    image = paint.createImageData(mask.width, mask.height);
  }
  for (let i = 0; i < mask.data.length; i++) {
    image.data[i * 4 + 1] = 238;
    image.data[i * 4 + 2] = 156;
    image.data[i * 4 + 3] = mask.data[i] >= 128 ? 105 : 0;
  }
  paint.putImageData(image, 0, 0);
  context.drawImage(overlay, x, y, size, size);
}

$("camera").addEventListener("click", () => start());
$("stop").addEventListener("click", stop);
$("clip").addEventListener("change", (event) => {
  const file = event.target.files[0];
  event.target.value = "";
  if (file) start(file);
});
$("glb").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  event.target.value = "";
  if (!file) return;
  const run = ++watchLoad;
  const message = $("modelStatus");
  watchSetup = null;
  watchOverlay?.clear();
  message.textContent = "Saat modeli hazırlanır…";
  try {
    const { createWatchOverlay } = await import("./watch-overlay.js?v=2");
    if (run !== watchLoad) return;
    watchOverlay ??= createWatchOverlay($("watchView"), view);
    const setup = await watchOverlay.load(file);
    if (run !== watchLoad || !setup) return;
    $("modelWidth").value = setup.modelWidth;
    $("depth").value = Math.round(setup.depthRatio * 100);
    $("offset").value = setup.offset;
    watchSetup = setup;
    message.textContent = setup.opening ? "Model hazır. Bilək enini yaz və kameranı aç." :
      "Model hazırdır, amma kəmər dəliyinin mərkəzi tapılmadı; modelin həndəsi mərkəzi əsas götürülür.";
  } catch (error) {
    if (run === watchLoad) message.textContent = `Saat modeli açıla bilmədi: ${error.message}`;
  }
});
window.addEventListener("pagehide", stop);
