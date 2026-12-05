import { createWatchTryOn } from "./watch-engine.js?v=12";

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
  "no-hand": "əl görünmür — biləyi kameraya tut",
};

const engine = await createWatchTryOn($("view"));

function onStatus(detail) {
  const s = detail.status || "";
  statusEl.textContent = labels[s] || s;
  const live = detail.mode === "live";
  calibPanel.style.opacity = live ? "1" : "0.45";
  hintEl.hidden = live && (s === "hand" || s === "hand-approx");
  if (s === "model-ready") {
    hintEl.hidden = false;
    hintEl.textContent = "Kameranı aç — saat canlı biləyə oturacaq.";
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
    hintEl.textContent = "Kameranı aç — saat canlı biləyə oturacaq.";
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
