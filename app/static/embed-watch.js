/**
 * Shopper-only watch try-on (buyer). Loads mobile-v31 engine.
 * No GLB upload / seller setup UI — product comes from store+sku.
 */
import { createWatchTryOn } from "/static/watch-vto/mobile-v31/watch-engine.js?v=31.8.1";
import { inspectGlb, resolveModelProfile, validateProfile } from "/static/watch-vto/model-profile.js?v=23";

const params = new URLSearchParams(location.search);
const store = (params.get("store") || "").trim();
const sku = (params.get("sku") || "").trim();
const DEMO_MODEL = "/static/watch-vto/demo/model.glb";

const $ = (id) => document.getElementById(id);
const labels = {
  idle: "Hazırdır",
  "loading-model": "Model yüklənir…",
  "model-ready": "Model hazırdır",
  prepared: "Saat hazırdır",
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

let engine = null;
let source = null;
let starting = false;
let loading = false;
let meta = { name: sku || "Saat", buyEnabled: false, whatsapp: "", productUrl: "", storeName: "" };

function showError(message = "") {
  $("error").textContent = message;
  $("error").hidden = !message;
}

function setEnabled() {
  const ready = !!source && !!engine && !loading;
  $("rear").disabled = !ready || starting;
  $("front").disabled = !ready || starting;
  $("media").disabled = !ready || starting;
  const live = engine && engine.getStatus().mode === "live";
  $("stopCam").disabled = !engine || (!live && !starting);
}

function onStatus(detail) {
  $("status").textContent = detail.message || labels[detail.status] || detail.status;
  const live = detail.mode === "live";
  $("hint").hidden = live && ["hand", "hand-arm"].includes(detail.status);
  $("hint").textContent = live
    ? "Əlini açıq saxla; bilək görünsün. Qolunu yavaşca çevir."
    : "Arxa və ya ön kameranı aç, ya da qalereyadan şəkil/video seç.";
  if (detail.status === "error") showError(detail.message);
  setEnabled();
}

function cameraError(error) {
  return ({
    NotAllowedError: "Kamera icazəsi verilmədi. Saytın kamera icazəsini açıb yenidən sına.",
    NotFoundError: "Kamera tapılmadı.",
    NotReadableError: "Kamera başqa proqramda açıq ola bilər. Onu bağlayıb yenidən sına.",
    OverconstrainedError: "Seçilən kamera bu cihazda dəstəklənmir.",
  })[error.name] || error.message || String(error);
}

function waHref(phone, text) {
  const digits = String(phone || "").replace(/\D/g, "");
  const q = encodeURIComponent(text || "Salam, bu saatı almaq istəyirəm.");
  return digits ? `https://wa.me/${digits}?text=${q}` : `https://wa.me/?text=${q}`;
}

function renderBuyCta() {
  const buyBtn = $("buyBtn");
  const cartBtn = $("cartBtn");
  buyBtn.hidden = true;
  cartBtn.hidden = true;
  if (!meta.buyEnabled) return;

  const name = meta.name || sku || "saat";
  const msg = `Salam, «${name}» saatını sınaqdan sonra almaq istəyirəm.`;
  if (meta.whatsapp || !meta.productUrl) {
    buyBtn.hidden = false;
    buyBtn.href = waHref(meta.whatsapp, msg);
    buyBtn.textContent = meta.whatsapp ? "WhatsApp ilə al" : "WhatsApp ilə yaz";
  }
  if (meta.productUrl) {
    cartBtn.hidden = false;
    cartBtn.href = meta.productUrl;
    cartBtn.textContent = "Məhsul səhifəsi";
    if (!meta.whatsapp) buyBtn.hidden = true;
  }
}

async function fetchMeta() {
  if (!store || !sku) {
    meta = {
      name: "Demo saat",
      buyEnabled: true,
      whatsapp: "994501234567",
      productUrl: "",
      storeName: "Demo Watch",
      modelUrl: DEMO_MODEL,
    };
    return meta;
  }
  const res = await fetch(
    `/v1/public/tryon/watch?store=${encodeURIComponent(store)}&sku=${encodeURIComponent(sku)}`,
    { headers: { Accept: "application/json" } },
  );
  if (!res.ok) throw new Error("Məhsul tapılmadı.");
  const data = await res.json();
  meta = {
    name: data.name || sku,
    buyEnabled: !!data.buyEnabled,
    whatsapp: data.whatsapp || "",
    productUrl: data.productUrl || "",
    storeName: data.storeName || store,
    modelUrl: data.model || DEMO_MODEL,
  };
  return meta;
}

async function loadModel(url) {
  loading = true;
  setEnabled();
  showError();
  $("emptyText").textContent = "Model yüklənir…";
  try {
    const res = await fetch(url);
    if (!res.ok) {
      if (url !== DEMO_MODEL) return loadModel(DEMO_MODEL);
      throw new Error("Demo model açıla bilmədi.");
    }
    const buffer = await res.arrayBuffer();
    const embedded = inspectGlb(buffer);
    const result = await engine.setModel(buffer);
    if (!result) return;
    source = buffer;
    const profile = resolveModelProfile(result.profile, null);
    engine.configure(validateProfile(profile));
    engine.setOptions({ showAxes: false });
    $("empty").hidden = true;
    $("hint").hidden = false;
    $("status").textContent = "Saat hazırdır — kameranı aç";
  } finally {
    loading = false;
    setEnabled();
  }
}

async function beginTryOn(run) {
  if (!engine || !source || starting) return;
  try {
    starting = true;
    setEnabled();
    showError();
    engine.setOptions({ showAxes: false });
    await run();
  } catch (error) {
    showError(cameraError(error));
  } finally {
    starting = false;
    setEnabled();
  }
}

async function boot() {
  $("productName").textContent = sku || "Saat";
  try {
    await fetchMeta();
  } catch (err) {
    showError(err.message || String(err));
    $("emptyText").textContent = "Məhsul yüklənmədi.";
    $("status").textContent = "Xəta";
    return;
  }

  $("productName").textContent = meta.name;
  $("vendor").textContent = meta.storeName || "";
  document.title = `${meta.name} — virtual sınaq`;
  renderBuyCta();

  try {
    engine = await createWatchTryOn($("view"));
    onStatus(engine.getStatus());
  } catch (error) {
    $("status").textContent = "3D mühərrik açıla bilmədi";
    showError(`WebGL və 3D resurslarını yoxla: ${error.message || error}`);
    $("emptyText").textContent = "Brauzer WebGL dəstəkləmir və ya bloklanıb.";
    return;
  }

  $("view").addEventListener("watch-status", (event) => onStatus(event.detail));
  $("view").addEventListener("watch-warning", (event) => showError(event.detail.message));

  $("rear").addEventListener("click", () => beginTryOn(() => engine.startCamera({ facingMode: "environment" })));
  $("front").addEventListener("click", () => beginTryOn(() => engine.startCamera({ facingMode: "user" })));
  $("media").addEventListener("change", async () => {
    const file = $("media").files?.[0];
    $("media").value = "";
    if (!file) return;
    const kind = file.type.startsWith("video/") || /\.(mp4|webm|mov|m4v|avi)$/i.test(file.name)
      ? "video"
      : "photo";
    await beginTryOn(() => (kind === "video" ? engine.startVideoFile(file) : engine.startPhoto(file)));
  });
  $("stopCam").addEventListener("click", () => engine?.stopCamera());
  window.addEventListener("pagehide", (event) => {
    if (event.persisted) engine?.stopCamera();
    else engine?.dispose();
  });

  try {
    await loadModel(meta.modelUrl || DEMO_MODEL);
  } catch (error) {
    showError(error.message || String(error));
    $("emptyText").textContent = "Model yüklənmədi. Yenidən cəhd edin.";
    $("status").textContent = "Model xətası";
  }
}

boot();
