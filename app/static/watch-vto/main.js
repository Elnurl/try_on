import { createWatchTryOn } from "./watch-engine.js?v=21";

const $ = (id) => document.getElementById(id);
const statusEl = $("status");
const hintEl = $("hint");
const calibPanel = $("calibPanel");

const labels = {
  idle: "GLB yüklə, sonra kamera aç",
  "loading-hand": "əl izləmə yüklənir…",
  "loading-model": "model yüklənir…",
  "model-ready": "model hazır — kameranı aç",
  camera: "kamera açılır…",
  tracking: "canlı izləmə",
  hand: "bilək + dirsək",
  "hand-approx": "bilək (dirsək təxmini)",
  "pose-fallback": "əl kənarda — dirsək/bilək ilə davam",
  "edge-hold": "yan görünüş — fırlanma sabit",
  hold: "izləmə zəif — poza saxlanır",
  "no-hand": "əlini kadrda tut",
};

const engine = await createWatchTryOn($("view"));

function onStatus(detail) {
  const s = detail.status || "";
  statusEl.textContent = labels[s] || s;
  const live = detail.mode === "live";
  calibPanel.style.opacity = live ? "1" : "0.45";

  const trackingOk = ["hand", "hand-approx", "pose-fallback", "edge-hold", "hold"].includes(s);
  if (!live) {
    hintEl.hidden = false;
    if (s === "model-ready") hintEl.textContent = "Kameranı aç — biləyi kadrın ortasında tut.";
  } else if (s === "no-hand") {
    hintEl.hidden = false;
    hintEl.textContent = "Əlini kadrda tut — kənara çıxanda izləmə itir.";
  } else {
    hintEl.hidden = trackingOk;
  }
}

$("view").addEventListener("watch-status", (e) => onStatus(e.detail));
onStatus({ status: engine.getStatus(), mode: engine.getMode() });

function enableCam(on) {
  $("rear").disabled = !on;
  $("front").disabled = !on;
}

$("file").addEventListener("change", async () => {
  const f = $("file").files && $("file").files[0];
  if (!f) return;
  try {
    await engine.setModel(f);
    enableCam(true);
    hintEl.hidden = false;
    hintEl.textContent = "Kameranı aç — biləyi kadrın ortasında tut.";
  } catch (err) {
    statusEl.textContent = "model: " + (err.message || err);
  }
});

calibPanel.querySelectorAll("[data-nudge]").forEach((btn) => {
  btn.addEventListener("click", () => {
    engine.nudge(btn.dataset.nudge, Number(btn.dataset.delta));
  });
});

$("scale").addEventListener("input", () => {
  engine.setCalibValue("scale", Number($("scale").value) / 100);
});

$("reset").addEventListener("click", () => {
  engine.resetCalib();
  $("scale").value = "100";
});

async function start(facingMode) {
  try {
    await engine.startCamera({ facingMode });
    $("stopCam").disabled = false;
  } catch (err) {
    statusEl.textContent = "kamera: " + (err.message || err);
  }
}

$("rear").addEventListener("click", () => start("environment"));
$("front").addEventListener("click", () => start("user"));
$("stopCam").addEventListener("click", () => {
  engine.stopCamera();
  $("stopCam").disabled = true;
});

window.addEventListener("resize", () => {
  engine.resize($("view").clientWidth, $("view").clientHeight);
});
