/**
 * Shopper-only watch try-on (buyer). Loads mobile-v31 engine.
 * No GLB upload / seller setup UI — product comes from store+sku.
 */
import { createWatchTryOn } from "/static/watch-vto/mobile-v31/watch-engine.js?v=31.8.1";
import { inspectGlb, resolveModelProfile, validateProfile } from "/static/watch-vto/model-profile.js?v=23";

const TERMS_VERSION = "1";
const TERMS_KEY = "eynek-vto:terms";

const params = new URLSearchParams(location.search);
const store = (params.get("store") || "").trim();
const sku = (params.get("sku") || "").trim();
const DEMO_MODEL = "/static/watch-vto/demo/model.glb";

const $ = (id) => document.getElementById(id);
const screenEl = () => $("screen");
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
let pendingCamera = null;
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

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style") el.style.cssText = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : String(c));
  return el;
}

function icon(path, size = 16) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  el.setAttribute("viewBox", "0 0 24 24");
  el.setAttribute("width", size);
  el.setAttribute("height", size);
  el.setAttribute("aria-hidden", "true");
  el.innerHTML = `<path d="${path}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`;
  return el;
}

const ICON_TICK = "M12 3l7 3v5.5c0 4.4-3 8-7 9.5-4-1.5-7-5.1-7-9.5V6zM8.8 12.2l2.2 2.2 4.4-4.6";
const ART_WRIST = "/static/watch-wrist.png?v=2";

function svg(markup) {
  const wrap = document.createElement("div");
  wrap.innerHTML = markup;
  return wrap.firstElementChild;
}

function brandTag() {
  return h("div", { class: "brand-tag" }, h("img", { src: "/static/eynek-name.png", width: "135", height: "37", alt: "EYNƏK" }));
}

function showScreen(...children) {
  screenEl().replaceChildren(h("div", { class: "center" }, ...children));
  screenEl().hidden = false;
}

function artNode(art) {
  if (typeof art === "string" && art.startsWith("/")) return h("img", { src: art, alt: "" });
  return svg(art);
}

function showSplit({ art, caption, title, lead, body = [], actions = [], artClass = "" }) {
  const artPane = h("aside", { class: "split-art" + (artClass ? " " + artClass : "") }, brandTag(), artNode(art), caption);
  const main = h(
    "section",
    { class: "split-main" },
    h("div", { class: "split-body" }, h("h2", {}, title), lead ? h("p", {}, lead) : null, ...body),
    actions.length ? h("div", { class: "split-actions" }, ...actions) : null,
  );
  screenEl().replaceChildren(h("div", { class: "split" }, artPane, main));
  screenEl().hidden = false;
}

function pointList(items) {
  return h("ul", { class: "points" }, items.map((text) => h("li", {}, h("span", { class: "tick" }, icon(ICON_TICK)), text)));
}

function hideScreen() {
  screenEl().hidden = true;
  screenEl().replaceChildren();
}

function showMessage(text, retry) {
  showScreen(
    h("p", {}, text),
    retry ? h("button", { type: "button", class: "btn", onclick: retry }, "Yenidən yoxla") : null,
  );
}

let loadingBar = null;
let loadingStep = null;
function showLoading() {
  loadingBar = h("span");
  loadingStep = h("div", { class: "step" }, "Saat hazırlanır");
  showScreen(
    h("div", { class: "wordmark" }, h("img", { src: "/static/eynek-name.png", width: "135", height: "37", alt: "EYNƏK" })),
    h("div", { class: "progress" }, loadingBar),
    loadingStep,
  );
}

function progress(pct, step) {
  if (loadingBar) loadingBar.style.width = `${pct}%`;
  if (loadingStep && step) loadingStep.textContent = step;
}

function termsAccepted() {
  try {
    return localStorage.getItem(TERMS_KEY) === `${TERMS_VERSION}:`;
  } catch {
    return false;
  }
}

function termsUrl() {
  try {
    if (document.referrer) {
      const ref = new URL(document.referrer);
      if (ref.origin !== location.origin) return new URL("/mexfilik", ref.origin).href;
    }
  } catch {
    /* fall through */
  }
  return "https://eynek.store/mexfilik";
}

function termsNotice() {
  return h(
    "p",
    {},
    "Davam etməzdən əvvəl ",
    h("a", { href: termsUrl(), target: "_blank", rel: "noopener" }, "şərtlər və məxfilik siyasəti"),
    " ilə tanış olun.",
  );
}

function askTerms() {
  return new Promise((resolve) => {
    const agree = () => {
      try {
        localStorage.setItem(TERMS_KEY, `${TERMS_VERSION}:`);
      } catch {
        /* storage blocked: ask again next time */
      }
      resolve();
    };
    const decline = () => {
      showMessage("Virtual sınaq üçün şərtləri qəbul etmək lazımdır.", () => askTerms().then(resolve));
    };
    showSplit({
      art: ART_WRIST,
      artClass: "split-art--phone",
      caption: h("p", {}, "Virtual sınaq yüklənir"),
      title: "Yalnız biləyinizdəki ümumi nöqtələri təyin edirik.",
      body: [
        pointList([
          "Şəxsiyyətin müəyyənləşdirilməsi yoxdur",
          "Görüntünüz saxlanılmır və heç kimlə paylaşılmır",
          "Hər şey yalnız sizin cihazınızda emal olunur",
        ]),
        termsNotice(),
      ],
      actions: [
        h("button", { type: "button", class: "btn secondary", onclick: decline }, "İmtina"),
        h("button", { type: "button", class: "btn", onclick: agree }, "Qəbul edirəm"),
      ],
    });
  });
}

async function cameraPermission() {
  try {
    const status = await navigator.permissions.query({ name: "camera" });
    return status.state;
  } catch {
    return "prompt";
  }
}

function mediaButton() {
  const input = h("input", { type: "file", accept: "image/*,video/*", hidden: true });
  input.addEventListener("change", () => {
    const file = input.files && input.files[0];
    input.value = "";
    if (file) useMediaFile(file);
  });
  return h("label", { class: "btn secondary" }, "Şəkil və ya video yüklə", input);
}

function askCamera() {
  showSplit({
    art: ART_WRIST,
    artClass: "split-art--phone",
    caption: h("p", {}, "Saatı canlı görmək üçün kamera istifadə olunur."),
    title: "Kameraya icazə verin",
    lead: "Brauzer icazə istəyəndə «İcazə ver» seçin.",
    body: [pointList(["Görüntü cihazınızdan kənara çıxmır", "Kameranı istənilən an bağlaya bilərsiniz"])],
    actions: [mediaButton(), h("button", { type: "button", class: "btn", onclick: () => startWatchCamera("environment") }, "Kameranı aç")],
  });
}

function platformSteps() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) {
    return ["Ayarlar → Safari → Kamera", "«İcazə ver» seçin və səhifəni yeniləyin"];
  }
  if (/Android/.test(ua)) return ["Ünvan sətrindəki kilid işarəsinə toxunun", "İcazələr → Kamera → İcazə ver"];
  return ["Ünvan sətrindəki kamera və ya kilid işarəsinə klikləyin", "Kameraya icazə verin və «Yenidən yoxla» basın"];
}

function showDenied() {
  showSplit({
    art: ART_WRIST,
    artClass: "split-art--phone",
    caption: h("p", {}, "Kamera bağlı olsa da, şəkil və ya video ilə yoxlaya bilərsiniz."),
    title: "Kamera bağlıdır",
    lead: "Kameraya icazə verilmədi. Aşağıdakı addımlarla icazə verin:",
    body: [h("ol", { class: "steps" }, platformSteps().map((step) => h("li", {}, step)))],
    actions: [mediaButton(), h("button", { type: "button", class: "btn", onclick: () => startWatchCamera("environment") }, "Yenidən yoxla")],
  });
}

async function enterTryOn() {
  if (!termsAccepted()) await askTerms();
  const permission = await cameraPermission();
  if (permission === "granted") startWatchCamera("environment");
  else if (permission === "denied") showDenied();
  else askCamera();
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

async function startWatchCamera(facingMode = "environment") {
  if (starting) return;
  if (!engine || !source) {
    pendingCamera = facingMode;
    return;
  }
  pendingCamera = null;
  hideScreen();
  try {
    starting = true;
    setEnabled();
    showError();
    engine.setOptions({ showAxes: false });
    await engine.startCamera({ facingMode });
  } catch (error) {
    const name = error && error.name;
    if (name === "NotAllowedError" || name === "SecurityError") showDenied();
    else if (name === "NotFoundError" || name === "OverconstrainedError") {
      showMessage("Kamera tapılmadı. Şəkil və ya video yükləyərək yoxlaya bilərsiniz.");
    } else if (name === "NotReadableError") {
      showMessage("Kamera başqa proqram tərəfindən istifadə olunur.", () => startWatchCamera(facingMode));
    } else {
      showError(cameraError(error));
    }
  } finally {
    starting = false;
    setEnabled();
  }
}

async function useMediaFile(file) {
  const kind = file.type.startsWith("video/") || /\.(mp4|webm|mov|m4v|avi)$/i.test(file.name) ? "video" : "photo";
  hideScreen();
  await beginTryOn(() => (kind === "video" ? engine.startVideoFile(file) : engine.startPhoto(file)));
}

async function boot() {
  const termsReady = termsAccepted() ? Promise.resolve() : askTerms();
  if (termsAccepted()) askCamera();
  $("productName").textContent = sku || "Saat";

  let loaded = false;
  try {
    await fetchMeta();
    $("productName").textContent = meta.name;
    $("vendor").textContent = meta.storeName || "";
    document.title = `${meta.name} — virtual sınaq`;
    renderBuyCta();
    engine = await createWatchTryOn($("view"));
    onStatus(engine.getStatus());
    $("view").addEventListener("watch-status", (event) => onStatus(event.detail));
    $("view").addEventListener("watch-warning", (event) => showError(event.detail.message));
    $("rear").addEventListener("click", () => startWatchCamera("environment"));
    $("front").addEventListener("click", () => startWatchCamera("user"));
    $("media").addEventListener("change", async () => {
      const file = $("media").files?.[0];
      $("media").value = "";
      if (!file) return;
      await useMediaFile(file);
    });
    $("stopCam").addEventListener("click", () => engine?.stopCamera());
    window.addEventListener("pagehide", (event) => {
      if (event.persisted) engine?.stopCamera();
      else engine?.dispose();
    });
    await loadModel(meta.modelUrl || DEMO_MODEL);
    loaded = true;
  } catch (err) {
    showError(err.message || String(err));
    $("emptyText").textContent = "Məhsul yüklənmədi.";
    $("status").textContent = "Xəta";
  }

  await termsReady;
  if (!loaded) {
    pendingCamera = null;
    const permission = await cameraPermission();
    if (permission === "denied") showDenied();
    else askCamera();
    return;
  }
  if (pendingCamera) {
    await startWatchCamera(pendingCamera);
    return;
  }
  await enterTryOn();
}

boot();
