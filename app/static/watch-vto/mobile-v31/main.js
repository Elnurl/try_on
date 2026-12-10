import { createWatchTryOn } from "./watch-engine.js?v=31.8.1";
import { DEFAULT_PROFILE, inspectGlb, prepareGlb, validateProfile, resolveModelProfile } from "../model-profile.js?v=23";

const $ = (id) => document.getElementById(id);
const canvas = $("view");
const labels = {
  idle: "GLB saat modeli seç",
  "loading-model": "Model yüklənir…",
  "model-ready": "Model hazırdır",
  prepared: "Hazırlanmış saat hazırdır",
  "loading-hand": "Əl izləməsi yüklənir…",
  camera: "Kamera açılır…",
  tracking: "Biləyini kameraya tut",
  hand: "Bilək izlənir",
  aligning: "Biləyin konturu uyğunlaşdırılır…",
  "hand-arm": "Bilək və qol izlənir",
  holding: "Bilək yenidən axtarılır…",
  "no-hand": "Əl və bilək tam görünsün",
  error: "İzləmə xətası",
};
let engine = null, source = null, filename = "", fileHash = "", loading = false, starting = false;
let fileGeneration = 0;
const PROFILE_PREFIX = "watch-vto-profile-v1:";

function showError(message = "") {
  $("error").textContent = message;
  $("error").hidden = !message;
}
function setEnabled() {
  const ready = !!source && !!engine && !loading;
  $("rear").disabled = !ready || starting;
  $("front").disabled = !ready || starting;
  $("media").disabled = !ready || starting;
  $("stopCam").disabled = !engine || (engine.getStatus().mode !== "live" && !starting);
  ["save", "export", "reset", "saveDirection"].forEach((id) => { $(id).disabled = !ready; });
  document.querySelectorAll("[data-turn]").forEach((button) => { button.disabled = !ready; });
  $("file").disabled = loading || starting;
  $("setup").querySelectorAll("input, button").forEach((el) => { el.disabled = !ready; });
}
function onStatus(detail) {
  $("status").textContent = detail.message || labels[detail.status] || detail.status;
  const live = detail.mode === "live";
  $("modeLabel").textContent = live ? "Canlı sınaq" : "3D baxış · sürüşdürərək çevir";
  $("metrics").hidden = !live;
  if (!live) $("performance").textContent = "v31.8.1 · Kamera, şəkil və video.";
  $("hint").hidden = live && ["hand", "hand-arm"].includes(detail.status);
  $("hint").textContent = live
    ? "Əlini açıq saxla; bilək görünsün. Qolunu yavaşca çevir."
    : "Sürüşdür: fırlat · iki barmaq və ya təkər: yaxınlaşdır";
  if (detail.status === "error") showError(detail.message);
  setEnabled();
}
function readForm() {
  return validateProfile({
    version: 1,
    rotation: [0, 1, 2].map((i) => $("rotation" + i).valueAsNumber),
    pivot: [0, 1, 2].map((i) => $("pivot" + i).valueAsNumber),
    modelWidthMm: $("modelWidth").valueAsNumber,
    wristWidthMm: $("wristWidth").value === "" ? 0 : $("wristWidth").valueAsNumber,
    wristDepthRatio: Number($("depth").value) / 100,
    offsetMm: Number($("offset").value),
    autoFit: $("autoFit").checked,
    alignmentVersion: engine?.getProfile().alignmentVersion || 0,
  });
}
function fillForm(profile) {
  profile.rotation.forEach((v, i) => { $("rotation" + i).value = String(v); });
  profile.pivot.forEach((v, i) => { $("pivot" + i).value = String(v); });
  $("modelWidth").value = String(profile.modelWidthMm);
  $("wristWidth").value = profile.wristWidthMm ? String(profile.wristWidthMm) : "";
  $("depth").value = String(profile.wristDepthRatio * 100);
  $("offset").value = String(profile.offsetMm);
  $("autoFit").checked = profile.autoFit;
}
function updateFitState() {
  $("fitState").textContent = !engine?.hasOpening()
    ? "Bilək dəliyi tanınmadı: modelin istiqamətini və mərkəzini satıcı ayarlarında yoxla."
    : $("autoFit").checked
      ? "Kəmərin dəliyi real qol konturuna uyğunlaşdırılır; arxa hissə dəri maskası ilə gizlədilir."
      : "Modelin fiziki eni və əl ilə qurulan mərkəz istifadə olunur.";
}
// A buyer's wrist measurement never becomes a property of the product.
function productProfile() {
  return { ...readForm(), wristWidthMm: 0 };
}
function applyForm() {
  if (!source || !engine || loading) return;
  try {
    engine.configure(readForm());
    updateFitState();
    $("modelState").textContent = "Ayarlar dəyişib. Saxla və ya hazır GLB-ni endir.";
    showError();
  } catch (error) {
    showError(error.message);
  }
}
async function hashBuffer(buffer) {
  if (!globalThis.crypto?.subtle) return "";
  const hash = await crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(hash)].map((v) => v.toString(16).padStart(2, "0")).join("");
}
function restoreLocal(hash) {
  if (!hash) return null;
  try {
    const saved = localStorage.getItem(PROFILE_PREFIX + hash);
    return saved ? validateProfile(JSON.parse(saved)) : null;
  } catch { return null; }
}
function cameraError(error) {
  return ({
    NotAllowedError: "Kamera icazəsi verilmədi. Saytın kamera icazəsini açıb yenidən sına.",
    NotFoundError: "Kamera tapılmadı.",
    NotReadableError: "Kamera başqa proqramda açıq ola bilər. Onu bağlayıb yenidən sına.",
    OverconstrainedError: "Seçilən kamera bu cihazda dəstəklənmir.",
  })[error.name] || error.message || String(error);
}

canvas.addEventListener("watch-status", (event) => onStatus(event.detail));
canvas.addEventListener("watch-warning", (event) => {
  if (event.detail.forearmDisabled) $("forearm").checked = false;
  showError(event.detail.message);
});
canvas.addEventListener("watch-metrics", (event) => {
  const { fps, handedness, timing, delegates, occlusion, renderFps, pixelRatio, model, contour,
    frameProcessMs, renderSubmitMs, renderGpuMs } = event.detail;
  $("metrics").textContent = `${fps} FPS${handedness ? handedness === "Right" ? " · sağ əl" : " · sol əl" : ""}`;
  const ms = (value) => Number.isFinite(value) ? `${Math.round(value)} ms` : "—";
  const surface = { wrist: "kəmər ellipsi", surface: "qol səthi", silhouette: "yalnız maska", none: "maska yoxdur" }[occlusion] || "—";
  const modelStatus = { original: "orijinal keyfiyyət", ready: "hazır", preparing: "hazırlanır", unchanged: "orijinal",
    unavailable: "optimallaşdırma açıla bilmədi", disposed: "bağlıdır" }[model?.status] || "—";
  $("performance").textContent = [
    "v31.8.1", `əl ${delegates?.hand || "—"}: ${ms(timing?.handMs)}`,
    `maska ${delegates?.skin || "—"}: ${ms(timing?.skinMs)}`,
    `kadr hazırlığı: ${ms(timing?.captureMs)}`, `ümumi ötürmə: ${ms(timing?.roundTripMs)}`,
    `oturuş/örtülmə: ${ms(frameProcessMs)}`, `çəkim əmrləri: ${ms(renderSubmitMs)}`,
    `GPU çəkimi: ${ms(renderGpuMs)}`,
    `çəkim: ${renderFps} FPS`, `oturuş: ${contour ? "qol konturu" : "əl nişanələri"}`,
    `örtülmə: ${surface}`, `piksel nisbəti: ${pixelRatio}`,
    ...(model ? [`canlı model: ${modelStatus}`,
      ...(Number.isFinite(model.originalTriangles) ?
        [`üçbucaqlar: ${model.active ? model.liveTriangles : model.originalTriangles}/${model.originalTriangles}`] : [])] : []),
  ].join(" · ");
  if (fps > 0 && fps < 15 && timing) $("performance").closest("details").open = true;
});
try {
  engine = await createWatchTryOn(canvas);
  onStatus(engine.getStatus());
} catch (error) {
  $("status").textContent = "3D mühərrik açıla bilmədi";
  showError(`WebGL və 3D resurslarını yoxla: ${error.message || error}`);
}
setEnabled();

$("file").addEventListener("change", async () => {
  const file = $("file").files?.[0];
  if (!file || !engine) return;
  const generation = ++fileGeneration;
  loading = true;
  setEnabled();
  showError();
  try {
    if (file.size > 100 * 1024 * 1024) throw new Error("GLB maksimum 100 MB ola bilər.");
    const buffer = await file.arrayBuffer();
    const embedded = inspectGlb(buffer);
    const hash = await hashBuffer(buffer);
    if (generation !== fileGeneration) return;
    const result = await engine.setModel(buffer);
    if (!result || generation !== fileGeneration) return;
    source = buffer;
    filename = file.name;
    fileHash = hash;
    const saved = restoreLocal(hash);
    const profile = resolveModelProfile(result.profile, saved);
    engine.configure(profile);
    fillForm(profile);
    updateFitState();
    $("empty").hidden = true;
    $("fileName").textContent = `${file.name} · ${(file.size / 1024 / 1024).toFixed(1)} MB`;
    const prepared = !!embedded || !!saved || profile.alignmentVersion === 1;
    $("setup").open = !prepared;
    $("axes").checked = !prepared;
    engine.setOptions({ showAxes: !prepared });
    $("modelState").textContent = profile.alignmentVersion === 1 && (!saved || saved.alignmentVersion === 0)
      ? "Kəmərin oxu və siferblatın istiqaməti modeldən avtomatik müəyyən edildi. Kameranı açıb yoxla."
      : prepared
      ? "Model ayarları tətbiq edildi. Kameranı açıb saatı sına."
      : "Bu model hələ hazırlanmayıb. İstiqaməti, dəliyin mərkəzini və fiziki eni bir dəfə qur.";
  } catch (error) {
    showError(error.message || String(error));
  } finally {
    if (generation === fileGeneration) {
      loading = false;
      $("file").value = "";
      setEnabled();
    }
  }
});
for (const id of ["modelWidth", "wristWidth", "depth", "offset", "autoFit", "rotation0", "rotation1", "rotation2", "pivot0", "pivot1", "pivot2"]) {
  $(id).addEventListener("input", applyForm);
}
document.querySelectorAll("[data-axis]").forEach((button) => {
  button.addEventListener("click", () => {
    const input = $("rotation" + button.dataset.axis);
    input.value = String(((Number(input.value) + 90 + 180) % 360 + 360) % 360 - 180);
    applyForm();
  });
});
document.querySelectorAll("[data-turn]").forEach((button) => {
  button.addEventListener("click", () => {
    if (!source || !engine || loading) return;
    try {
      engine.configure(readForm());
      fillForm(engine.rotateModel(Number(button.dataset.turn)));
      updateFitState();
      $("modelState").textContent = "Saatın istiqaməti dəyişdi. Düzgün oturanda «İstiqaməti saxla» düyməsinə bas.";
      showError();
    } catch (error) {
      showError(error.message || String(error));
    }
  });
});
$("saveDirection").addEventListener("click", () => $("save").click());
$("axes").addEventListener("change", () => engine?.setOptions({ showAxes: $("axes").checked }));
$("hand").addEventListener("change", () => engine?.setOptions({ hand: $("hand").value }));
$("forearm").addEventListener("change", () => engine?.setOptions({ useForearm: $("forearm").checked }));
$("reset").addEventListener("click", () => {
  fillForm(engine?.getDefaultProfile() || validateProfile(DEFAULT_PROFILE));
  applyForm();
});
$("save").addEventListener("click", () => {
  try {
    engine.configure(readForm());
    if (!fileHash) throw new Error("Yadda saxlamaq üçün HTTPS lazımdır; hazır GLB-ni endirə bilərsən.");
    localStorage.setItem(PROFILE_PREFIX + fileHash, JSON.stringify(productProfile()));
    $("modelState").textContent = "Bu modelin ayarları bu brauzerdə saxlandı. Paylaşmaq üçün hazır GLB-ni endir.";
    $("setup").open = false;
    $("axes").checked = false;
    engine.setOptions({ showAxes: false });
    showError();
  } catch (error) {
    showError(`Saxlanmadı: ${error.message || error}`);
  }
});
$("export").addEventListener("click", () => {
  if (!source) return;
  try {
    const result = prepareGlb(source, productProfile());
    const url = URL.createObjectURL(new Blob([result], { type: "model/gltf-binary" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = filename.replace(/\.glb$/i, "").replace(/-tryon$/i, "") + "-tryon.glb";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    $("modelState").textContent = "Hazır GLB endirildi. Həmin fayl açılanda model ayarları avtomatik yüklənəcək.";
    showError();
  } catch (error) {
    showError(error.message || String(error));
  }
});
async function beginTryOn(run) {
  if (!engine || !source || starting) return;
  try {
    engine.configure(readForm());
    starting = true;
    setEnabled();
    showError();
    $("axes").checked = false;
    engine.setOptions({ showAxes: false });
    await run();
  } catch (error) {
    showError(cameraError(error));
  } finally {
    starting = false;
    setEnabled();
  }
}
$("rear").addEventListener("click", () => beginTryOn(() => engine.startCamera({ facingMode: "environment" })));
$("front").addEventListener("click", () => beginTryOn(() => engine.startCamera({ facingMode: "user" })));
$("media").addEventListener("change", async () => {
  const file = $("media").files?.[0];
  $("media").value = "";
  if (!file) return;
  const kind = file.type.startsWith("video/") || /\.(mp4|webm|mov|m4v|avi)$/i.test(file.name)
    ? "video" : "photo";
  await beginTryOn(() => kind === "video" ? engine.startVideoFile(file) : engine.startPhoto(file));
});
$("stopCam").addEventListener("click", () => engine?.stopCamera());
window.addEventListener("pagehide", (event) => {
  if (event.persisted) engine?.stopCamera();
  else engine?.dispose();
});
