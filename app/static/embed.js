import { strings, pickLang } from "./embed-i18n.js?v=14";
import { createFaceTracker } from "./sdk/face-tracker.js?v=3";
import { createTryOn } from "./sdk/vto-core.js?v=60";

const TERMS_VERSION = "1";
const TERMS_KEY = "eynek-vto:terms";
const INIT_WAIT_MS = 1500;
const CART_WAIT_MS = 4000;

const params = new URLSearchParams(location.search);
const store = params.get("store") || params.get("brand") || "demo";
const embedded = window.parent !== window;
const $ = (id) => document.getElementById(id);
const video = $("video");
const canvas = $("canvas");
const stage = $("stage");
const screenEl = $("screen");

const vto = createTryOn(canvas);
const manifests = new Map();
const info = new Map();
let T = strings(params.get("lang"));
let host = {};
let vtoProducts = [];
let strip = [];
let current = null;
let tracker = null;
let trackerPromise = null;
let stream = null;
let mode = "idle";
let loopId = 0;

function post(type, extra = {}) {
  if (embedded) window.parent.postMessage({ source: "eynek-vto", type, store, sku: current && current.sku, ...extra }, "*");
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

function icon(path, size = 28) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  el.setAttribute("viewBox", "0 0 24 24");
  el.setAttribute("width", size);
  el.setAttribute("height", size);
  el.setAttribute("aria-hidden", "true");
  el.innerHTML = `<path d="${path}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`;
  return el;
}
const ICON_INFO = "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v5M12 8h.01";

const ART_FACE = `<svg viewBox="0 0 120 230" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <rect x="16" y="6" width="88" height="218" rx="20"/>
  <path d="M50 16h20" opacity=".4"/>
  <path d="M36 72h10M36 72v10M84 72h-10M84 72v10M36 158h10M36 158v-10M84 158h-10M84 158v-10"/>
  <circle cx="60" cy="104" r="16"/>
  <path d="M42 140c4-14 32-14 36 0"/>
</svg>`;
const ART_CAMERA = `<svg viewBox="0 0 240 200" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <rect x="44" y="58" width="152" height="104" rx="18"/><path d="M92 58l10-18h36l10 18"/>
  <circle cx="120" cy="110" r="30"/><circle cx="120" cy="110" r="16" stroke-width="1.6" opacity=".55"/>
  <circle cx="172" cy="80" r="3" fill="currentColor" stroke="none"/>
  <path d="M184 150c10 0 18 6 18 6v12c0 9-8 14-18 18-10-4-18-9-18-18v-12s8-6 18-6z" fill="#fff"/><path d="M177 168l5 5 9-10"/></svg>`;
const ART_BLOCKED = `<svg viewBox="0 0 240 200" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <rect x="44" y="58" width="152" height="104" rx="18" opacity=".45"/><path d="M92 58l10-18h36l10 18" opacity=".45"/>
  <circle cx="120" cy="110" r="30" opacity=".45"/><path d="M52 40l136 136" stroke-width="2.6"/></svg>`;
const ICON_TICK = "M12 3l7 3v5.5c0 4.4-3 8-7 9.5-4-1.5-7-5.1-7-9.5V6zM8.8 12.2l2.2 2.2 4.4-4.6";

function closeButton() {
  return embedded
    ? h("button", { type: "button", class: "close-corner", "aria-label": T.close, onclick: closeWidget }, icon("M6 6l12 12M18 6L6 18", 18))
    : null;
}

function showScreen(...children) {
  screenEl.replaceChildren(...[closeButton(), h("div", { class: "center" }, ...children)].filter(Boolean));
  screenEl.hidden = false;
}

function svg(markup) {
  const wrap = document.createElement("div");
  wrap.innerHTML = markup;
  return wrap.firstElementChild;
}

function showSplit({ art, caption, title, lead, body = [], actions = [], artClass = "" }) {
  const artPane = h("aside", { class: "split-art" + (artClass ? " " + artClass : "") }, h("div", { class: "brand-tag" }, "EYNƏK", h("i", {}, ".")), svg(art), caption);
  const main = h(
    "section",
    { class: "split-main" },
    h("div", { class: "split-body" }, h("h2", {}, title), lead ? h("p", {}, lead) : null, ...body),
    actions.length ? h("div", { class: "split-actions" }, ...actions) : null,
  );
  screenEl.replaceChildren(...[closeButton(), h("div", { class: "split" }, artPane, main)].filter(Boolean));
  screenEl.hidden = false;
}

function pointList(items) {
  return h("ul", { class: "points" }, items.map((t) => h("li", {}, h("span", { class: "tick" }, icon(ICON_TICK, 16)), t)));
}

function hideScreen() {
  screenEl.hidden = true;
  screenEl.replaceChildren();
}

function busy(text) {
  $("busy").hidden = !text;
  $("busyText").textContent = text || "";
}

let hintTimer = 0;
function hint(text) {
  const el = $("hint");
  clearTimeout(hintTimer);
  if (!text) {
    hintTimer = setTimeout(() => (el.hidden = true), 250);
    return;
  }
  el.textContent = text;
  el.hidden = false;
}

function priceText(p) {
  if (!p) return "";
  if (p.priceText) return String(p.priceText);
  if (p.price == null || p.price === "") return "";
  const n = Number(p.price);
  return `${Number.isFinite(n) ? n.toFixed(Number.isInteger(n) ? 0 : 2) : p.price} ${p.currency || "AZN"}`;
}

/* ---------- loading ---------- */

let loadingBar = null;
let loadingStep = null;
function showLoading() {
  const pic = h("div", { class: "product-pic", id: "loadingPic" });
  const img = host.product && host.product.image;
  if (img) pic.style.backgroundImage = `url("${String(img).replace(/"/g, "%22")}")`;
  else pic.hidden = true;
  loadingBar = h("span");
  loadingStep = h("div", { class: "step" }, T.loadingProduct);
  showScreen(
    h("div", { class: "wordmark" }, "EYNƏK", h("i", {}, ".")),
    pic,
    h("div", { class: "eyebrow" }, T.title),
    h("div", { class: "progress" }, loadingBar),
    loadingStep,
  );
}

function progress(pct, step) {
  if (loadingBar) loadingBar.style.width = `${pct}%`;
  if (loadingStep && step) loadingStep.textContent = step;
}

/* ---------- terms ---------- */

function termsAccepted() {
  try {
    return localStorage.getItem(TERMS_KEY) === termsVersion();
  } catch {
    return false;
  }
}

function termsVersion() {
  return `${TERMS_VERSION}:${host.termsVersion || ""}`;
}

function termsNotice() {
  const [before, after = ""] = T.termsRead.split("{link}");
  const link = host.termsUrl
    ? h("a", { href: host.termsUrl, target: "_blank", rel: "noopener" }, T.termsLink)
    : h("b", {}, T.termsLink);
  return h("p", {}, before, link, after);
}

function askTerms() {
  return new Promise((resolve) => {
    const agree = () => {
      try {
        localStorage.setItem(TERMS_KEY, termsVersion());
      } catch {
        /* storage blocked: ask again next time */
      }
      resolve();
    };
    const decline = () => {
      if (embedded) closeWidget();
      else showMessage(T.declined, { retry: () => askTerms().then(resolve), photo: false });
    };
    showSplit({
      art: ART_FACE,
      artClass: "split-art--phone",
      caption: h("p", {}, T.termsCaption),
      title: T.termsTitle,
      body: [pointList(host.termsPoints || T.termsPoints), termsNotice()],
      actions: [
        h("button", { type: "button", class: "btn btn-secondary", onclick: decline }, T.termsDecline),
        h("button", { type: "button", class: "btn", onclick: agree }, T.termsAgree),
      ],
    });
  });
}

/* ---------- camera ---------- */

function photoButton(cls = "btn btn-secondary") {
  const input = h("input", { type: "file", accept: "image/*", hidden: true });
  input.addEventListener("change", () => usePhoto(input.files && input.files[0]));
  return h("label", { class: cls }, T.uploadPhoto, input);
}

function askCamera() {
  showSplit({
    art: ART_CAMERA,
    caption: h("p", {}, T.camCaption),
    title: T.camTitle,
    lead: T.camText,
    body: [pointList(T.camPoints)],
    actions: [photoButton(), h("button", { type: "button", class: "btn", onclick: startCamera }, T.camOpen)],
  });
}

function platformSteps() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return T.deniedIos;
  if (/Android/.test(ua)) return T.deniedAndroid;
  return T.deniedDesktop;
}

function showDenied() {
  showSplit({
    art: ART_BLOCKED,
    caption: h("p", {}, T.deniedCaption),
    title: T.deniedTitle,
    lead: T.deniedText,
    body: [h("ol", { class: "steps" }, platformSteps().map((s) => h("li", {}, s)))],
    actions: [photoButton(), h("button", { type: "button", class: "btn", onclick: startCamera }, T.retry)],
  });
}

function showMessage(text, { retry = null, photo = true } = {}) {
  const buttons = [
    photo && current ? photoButton() : null,
    retry ? h("button", { type: "button", class: "btn", onclick: retry }, T.retry) : null,
  ].filter(Boolean);
  showScreen(
    h("div", { class: "glyph" }, icon(ICON_INFO)),
    h("p", {}, text),
    buttons.length ? h("div", { class: "split-actions", style: "border:0;padding:0;width:100%;grid-template-columns:repeat(" + buttons.length + ",1fr)" }, ...buttons) : null,
  );
}

async function cameraPermission() {
  try {
    const status = await navigator.permissions.query({ name: "camera" });
    return status.state;
  } catch {
    return "prompt";
  }
}

function ensureTracker() {
  if (!trackerPromise) {
    trackerPromise = createFaceTracker().then((t) => (tracker = t));
    trackerPromise.catch(() => (trackerPromise = null));
  }
  return trackerPromise;
}

function stopCamera() {
  cancelAnimationFrame(loopId);
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
  video.srcObject = null;
}

async function startCamera() {
  hideScreen();
  busy(T.camOpening);
  try {
    stopCamera();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw Object.assign(new Error(T.camUnsupported), { name: "Unsupported" });
    const mobile = window.matchMedia("(max-width: 640px)").matches || (navigator.maxTouchPoints || 0) > 1;
    const [s] = await Promise.all([
      navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: "user",
          width: { ideal: mobile ? 960 : 1280 },
          height: { ideal: mobile ? 540 : 720 },
        },
        audio: false,
      }),
      ensureTracker(),
    ]);
    stream = s;
    video.srcObject = stream;
    await video.play().catch((err) => {
      if (err.name !== "AbortError") throw err;
    });
    if (!video.videoWidth) await new Promise((r) => video.addEventListener("loadedmetadata", r, { once: true }));
    mode = "live";
    stage.classList.remove("contain");
    vto.resize(video.videoWidth, video.videoHeight);
    vto.setSource(video, { mirror: true });
    vto.startLive();
    $("camBtn").hidden = true;
    $("hairChip").hidden = false;
    busy("");
    loop();
  } catch (err) {
    stopCamera();
    mode = "idle";
    busy("");
    const name = err && err.name;
    if (name === "NotAllowedError" || name === "SecurityError") showDenied();
    else if (name === "NotFoundError" || name === "OverconstrainedError") showMessage(T.noCamera);
    else if (name === "NotReadableError") showMessage(T.camBusy, { retry: startCamera });
    else if (name === "Unsupported") showMessage(T.camUnsupported);
    else showMessage(navigator.onLine === false ? T.offline : T.failed, { retry: startCamera });
  }
}

let lastVideoTime = -1;
let lastFaceAt = 0;
let detecting = false;
async function loop() {
  loopId = requestAnimationFrame(loop);
  if (mode !== "live" || !tracker || video.readyState < 2) {
    if (mode === "live") vto.render();
    return;
  }
  // Serialize MediaPipe work: overlapping rAF+await used to stack detects and jitter the pose.
  if (!detecting && video.currentTime !== lastVideoTime) {
    lastVideoTime = video.currentTime;
    detecting = true;
    const kicked = performance.now();
    try {
      const face = await tracker.detectVideo(video, kicked);
      if (mode !== "live") return;
      const now = performance.now();
      vto.update(face, now);
      if (face && !face.stale) lastFaceAt = now;
      hint(now - lastFaceAt > 900 ? T.faceHint : "");
      renderFit(now);
    } finally {
      detecting = false;
    }
  }
  vto.render();
}

/* ---------- measurements ---------- */

let fitDrawnAt = 0;
function fitText(m) {
  return { good: T.fitGood, wide: T.fitWide, narrow: T.fitNarrow }[m.fit] || "";
}

function mmText(value) {
  return value ? `${Math.round(value)} mm` : "—";
}

function renderFit(now = performance.now(), force = false) {
  if (!force && now - fitDrawnAt < 400) return;
  fitDrawnAt = now;
  const chip = $("fitChip");
  if (mode === "idle" || !current) {
    chip.hidden = true;
    $("fitPanel").hidden = true;
    return;
  }
  const m = vto.measurements();
  chip.hidden = false;
  chip.classList.toggle("warn", m.fit === "wide" || m.fit === "narrow");
  chip.textContent = m.pdMm ? `PD ${Math.round(m.pdMm)} mm${m.fit ? " · " + fitText(m) : ""}` : T.measuring;
  if (!$("fitPanel").hidden) fillFitPanel(m);
}

function fillFitPanel(m) {
  const panel = $("fitPanel");
  const slider = panel.querySelector("input");
  if (slider && document.activeElement !== slider) slider.value = String(Math.round((m.pdMm || 63) * 2) / 2);
  const rows = panel.querySelectorAll("[data-v]");
  const values = { pd: mmText(m.pdMm), face: mmText(m.faceWidthMm), frame: mmText(m.frameWidthMm), fit: fitText(m) || "—" };
  rows.forEach((el) => (el.textContent = values[el.dataset.v]));
  panel.querySelector(".fit-auto").classList.toggle("active", m.auto);
  syncHeightControls();
}

function heightText(mm) {
  const v = Math.round(mm * 2) / 2;
  return v === 0 ? "0 mm" : `${v > 0 ? "+" : ""}${v} mm`;
}

function syncHeightControls() {
  const panel = $("fitPanel");
  const slider = panel.querySelector(".fit-height input");
  const value = vto.getUserOffsetY();
  if (slider && document.activeElement !== slider) slider.value = String(value);
  const out = panel.querySelector("[data-v='height']");
  if (out) out.textContent = heightText(value);
}

let peekTimer = 0;
let peekHeld = false;
/** Fade the size panel to just the height controls so the glasses stay visible while moving. */
function peekPanel(on, delay = 0) {
  clearTimeout(peekTimer);
  const panel = $("fitPanel");
  if (on) panel.classList.add("peek");
  else peekTimer = setTimeout(() => panel.classList.remove("peek"), delay);
}

function holdPeek(on) {
  peekHeld = on;
  peekPanel(on, 900);
}

function setHeight(mm) {
  peekPanel(true);
  if (!peekHeld) peekPanel(false, 1200);
  vto.setUserOffsetY(mm);
  if (mode === "photo") redrawPhoto();
  syncHeightControls();
}

function toggleFitPanel() {
  const panel = $("fitPanel");
  if (!panel.hidden) {
    panel.hidden = true;
    return;
  }
  const row = (label, key) => h("div", { class: "fit-row" }, h("span", {}, label), h("b", { "data-v": key }));
  const slider = h("input", { type: "range", min: "50", max: "78", step: "0.5", "aria-label": T.pdLabel });
  slider.addEventListener("input", () => {
    vto.setManualPd(Number(slider.value));
    if (mode === "photo") redrawPhoto();
    renderFit(performance.now(), true);
  });
  const autoBtn = h("button", { type: "button", class: "fit-auto" }, T.auto);
  autoBtn.addEventListener("click", () => {
    vto.setManualPd(null);
    if (mode === "photo") redrawPhoto();
    renderFit(performance.now(), true);
  });
  const heightSlider = h("input", { type: "range", min: "-12", max: "12", step: "0.5", "aria-label": T.heightLabel });
  heightSlider.addEventListener("input", () => setHeight(Number(heightSlider.value)));
  heightSlider.addEventListener("pointerdown", () => holdPeek(true));
  ["pointerup", "pointercancel", "change"].forEach((t) => heightSlider.addEventListener(t, () => holdPeek(false)));
  const step = (delta) => setHeight(vto.getUserOffsetY() + delta);
  const arrow = (label, delta, path) =>
    h("button", { type: "button", class: "fit-step", "aria-label": label, title: label, onclick: () => step(delta) }, icon(path, 16));
  panel.replaceChildren(
    h("div", { class: "fit-head" }, h("b", {}, T.sizeTitle), h("button", { type: "button", class: "fit-close", onclick: toggleFitPanel }, T.done)),
    row(T.faceLabel, "face"),
    row(T.frameLabel, "frame"),
    row(T.pdLabel, "pd"),
    h("div", { class: "fit-slider" }, slider, autoBtn),
    h("div", { class: "fit-row fit-height-label" }, h("span", {}, T.heightLabel), h("b", { "data-v": "height" })),
    h(
      "div",
      { class: "fit-slider fit-height" },
      arrow(T.down, -0.5, "M12 5v14M6 13l6 6 6-6"),
      heightSlider,
      arrow(T.up, 0.5, "M12 19V5M6 11l6-6 6 6"),
      h("button", { type: "button", class: "fit-auto", onclick: () => setHeight(0) }, T.reset),
    ),
    h("div", { class: "fit-row fit-verdict" }, h("b", { "data-v": "fit" })),
    h("p", { class: "fit-note" }, T.sizeNote),
  );
  panel.hidden = false;
  fillFitPanel(vto.measurements());
}

let photoFace = null;
async function usePhoto(file) {
  if (!file) return;
  stopCamera();
  hideScreen();
  busy(T.analyzing);
  try {
    const img = new Image();
    img.src = URL.createObjectURL(file);
    await img.decode();
    const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const photo = document.createElement("canvas");
    photo.width = Math.round(img.naturalWidth * scale);
    photo.height = Math.round(img.naturalHeight * scale);
    photo.getContext("2d").drawImage(img, 0, 0, photo.width, photo.height);
    URL.revokeObjectURL(img.src);
    await ensureTracker();
    photoFace = await tracker.detectImage(photo);
    if (!photoFace) throw new Error(T.noFace);
    mode = "photo";
    hint("");
    stage.classList.add("contain");
    vto.resize(photo.width, photo.height);
    vto.setSource(photo, { mirror: false });
    vto.startLive();
    redrawPhoto();
    $("camBtn").hidden = false;
    $("hairChip").hidden = false;
    busy("");
    showToast(T.dragHint, true, false);
  } catch (err) {
    busy("");
    showMessage(err.message || T.failed, { retry: mode === "idle" ? startCamera : null });
  }
}

function redrawPhoto() {
  if (!photoFace) return;
  vto.startLive();
  for (let i = 0; i < 4; i += 1) vto.update(photoFace, performance.now() + i * 33);
  vto.render();
  renderFit(performance.now(), true);
}

/* ---------- products ---------- */

async function api(path) {
  const res = await fetch(path);
  if (!res.ok) throw Object.assign(new Error((await res.json().catch(() => ({}))).detail || T.failed), { status: res.status });
  return res.json();
}

function manifestFor(sku) {
  if (!manifests.has(sku)) {
    const p = api(`/v1/stores/${encodeURIComponent(store)}/products/${encodeURIComponent(sku)}`);
    p.catch(() => manifests.delete(sku));
    manifests.set(sku, p);
  }
  return manifests.get(sku);
}

function rememberInfo(p) {
  if (p && p.sku != null && p.sku !== "") info.set(String(p.sku), { ...(info.get(String(p.sku)) || {}), ...p, sku: String(p.sku) });
}

function likedSkus() {
  const raw = host.likedSkus;
  if (!raw) return new Set();
  return new Set((Array.isArray(raw) ? raw : []).map(String));
}

function syncLikeBtn() {
  const btn = $("likeBtn");
  if (!btn || btn.hidden || !current) return;
  const liked = likedSkus().has(String(current.sku));
  btn.classList.toggle("active", liked);
  btn.setAttribute("aria-pressed", liked ? "true" : "false");
  const label = liked ? T.unlike : T.like;
  btn.setAttribute("aria-label", label);
  btn.setAttribute("title", label);
}

function renderHead() {
  const i = (current && info.get(current.sku)) || {};
  $("vendor").textContent = i.vendor || "";
  $("productName").textContent = i.name || (current && (current.name || current.sku)) || T.title;
  $("productPrice").textContent = priceText(i);
  const cart = $("cartBtn");
  const unavailable = i.available === false;
  cart.disabled = unavailable;
  $("cartLabel").textContent = unavailable ? T.outOfStock : T.addToCart;
  syncLikeBtn();
}

function renderStrip() {
  const wrap = $("stripWrap");
  const el = $("strip");
  el.replaceChildren();
  if (strip.length < 2) {
    wrap.hidden = true;
    return;
  }
  wrap.hidden = false;
  $("stripLabel").textContent = host.products ? T.similar : T.models;
  const thumbs = new Map(vtoProducts.map((p) => [p.sku, p.thumb]));
  for (const sku of strip) {
    const i = info.get(sku) || {};
    const pic = h("span", { class: "pic" });
    const thumb = thumbs.get(sku) || i.image;
    if (thumb) pic.style.backgroundImage = `url("${String(thumb).replace(/"/g, "%22")}")`;
    el.append(
      h(
        "button",
        { type: "button", class: "model" + (current && sku === current.sku ? " active" : ""), title: i.name || sku, onclick: () => selectProduct(sku) },
        pic,
        h("b", {}, i.name || sku),
        priceText(i) ? h("small", {}, priceText(i)) : null,
      ),
    );
  }
}

function syncRenderToggle() {
  const el = $("renderToggle");
  if (!el) return;
  const dual = Boolean(current && current.type !== "glb" && current.autoGlb && current.model && current.texture);
  el.hidden = !dual;
  if (!dual) return;
  const active = current.renderMode === "auto3d" ? "auto3d" : "2.5d";
  el.querySelectorAll("[data-render]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.render === active);
  });
}

const HAIR_KEY = "eynek-vto-long-hair";

function setLongHair(on) {
  $("hairChip").setAttribute("aria-pressed", on ? "true" : "false");
  try {
    localStorage.setItem(HAIR_KEY, on ? "1" : "0");
  } catch {}
  vto.setHairOcclusion(on);
  if (mode === "photo") redrawPhoto();
}

async function setLiveRenderMode(nextMode) {
  if (!current || current.type === "glb" || !current.autoGlb || !current.model) return;
  if ((current.renderMode || "2.5d") === nextMode) return;
  current = { ...current, renderMode: nextMode };
  manifests.set(current.sku, current);
  syncRenderToggle();
  try {
    await vto.setProduct(current);
    if (mode === "photo") redrawPhoto();
  } catch (err) {
    console.error(err);
    showToast(err.message || T.failed, false);
  }
}

async function selectProduct(sku) {
  const m = await manifestFor(sku);
  try {
    await vto.setProduct(m);
  } catch (err) {
    console.error(err);
    showToast(err.message || T.failed, false);
    throw err;
  }
  current = m;
  rememberInfo({ sku: m.sku, name: (info.get(m.sku) || {}).name || m.name });
  $("toast").hidden = true;
  syncRenderToggle();
  renderHead();
  renderStrip();
  post("product-change");
  if (mode === "photo") redrawPhoto();
}

/* ---------- cart ---------- */

let cartWait = null;
function addToCart() {
  if (!current) return;
  const btn = $("cartBtn");
  btn.disabled = true;
  const done = (result) => {
    cartWait = null;
    btn.disabled = (info.get(current.sku) || {}).available === false;
    showToast(result && result.ok === false ? result.message || T.failed : T.added, !(result && result.ok === false));
  };
  const timer = setTimeout(() => done({ ok: true }), CART_WAIT_MS);
  cartWait = (result) => {
    clearTimeout(timer);
    done(result);
  };
  post("add-to-cart", { product: info.get(current.sku) || { sku: current.sku } });
}

function toggleLike() {
  if (!current || !embedded) return;
  const sku = String(current.sku);
  const btn = $("likeBtn");
  const next = !btn.classList.contains("active");
  const set = likedSkus();
  if (next) set.add(sku);
  else set.delete(sku);
  host = { ...host, likedSkus: [...set] };
  syncLikeBtn();
  post("like", { product: info.get(sku) || { sku }, liked: next });
  showToast(next ? T.liked : T.unliked, true, false);
}

let toastTimer = 0;
function showToast(text, ok = true, showCartLink = ok) {
  $("toastText").textContent = text;
  $("viewCartBtn").hidden = !showCartLink || host.viewCart === false;
  $("toast").classList.toggle("warn", !ok);
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").hidden = true), 6000);
}

/* ---------- host handshake ---------- */

function waitForInit() {
  if (!embedded) return Promise.resolve({});
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({}), INIT_WAIT_MS);
    window.addEventListener("message", function onInit(e) {
      if (e.source !== window.parent || !e.data || e.data.source !== "eynek-vto-host" || e.data.type !== "init") return;
      window.removeEventListener("message", onInit);
      clearTimeout(timer);
      resolve(e.data.config || {});
    });
    post("hello");
  });
}

function closeWidget() {
  stopCamera();
  post("close");
}

function applyStatic() {
  document.documentElement.lang = pickLang(host.lang || params.get("lang"));
  document.title = T.title;
  $("closeBtn").setAttribute("aria-label", T.close);
  for (const [id, text] of [["shotBtn", T.snapshot], ["selfieBtn", T.selfie], ["camBtn", T.camera]]) {
    $(id).setAttribute("aria-label", text);
    $(id).querySelector(".tool-label").textContent = text;
  }
  $("viewCartBtn").textContent = T.viewCart;
  $("hairChip").textContent = T.longHair;
  $("closeBtn").hidden = !embedded;
  const cartOff = params.get("cart") === "0" || host.cart === false;
  $("cartBtn").hidden = !embedded || cartOff;
  $("likeBtn").hidden = !embedded || host.like === false;
  syncLikeBtn();
}

/** Vertical drag on the picture moves the glasses up/down (handy on a static selfie). */
function bindDrag() {
  let drag = null;
  canvas.addEventListener("pointerdown", (e) => {
    if (mode === "idle" || !current) return;
    const ppm = vto.pxPerMm();
    if (!ppm) return;
    const rect = canvas.getBoundingClientRect();
    const fitFn = stage.classList.contains("contain") ? Math.min : Math.max;
    const cssPerPx = fitFn(rect.width / canvas.width, rect.height / canvas.height) * vto.renderer.getPixelRatio();
    drag = { id: e.pointerId, y: e.clientY, start: vto.getUserOffsetY(), cssPerMm: ppm * cssPerPx };
    canvas.setPointerCapture(e.pointerId);
    stage.classList.add("dragging");
    holdPeek(true);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id || !drag.cssPerMm) return;
    setHeight(drag.start - (e.clientY - drag.y) / drag.cssPerMm);
  });
  const end = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    stage.classList.remove("dragging");
    holdPeek(false);
  };
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);
}

function bind() {
  $("closeBtn").addEventListener("click", closeWidget);
  $("cartBtn").addEventListener("click", addToCart);
  $("likeBtn").addEventListener("click", toggleLike);
  $("viewCartBtn").addEventListener("click", () => {
    stopCamera();
    post("view-cart");
  });
  $("shotBtn").addEventListener("click", () => {
    if (mode === "idle") return;
    const url = vto.snapshot();
    post("snapshot", { image: url });
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(current && current.sku) || "eynek"}-tryon.jpg`;
    a.click();
  });
  $("camBtn").addEventListener("click", startCamera);
  $("fitChip").addEventListener("click", toggleFitPanel);
  $("renderToggle")?.querySelectorAll("[data-render]").forEach((btn) => {
    btn.addEventListener("click", () => setLiveRenderMode(btn.dataset.render));
  });
  $("hairChip").addEventListener("click", () => setLongHair($("hairChip").getAttribute("aria-pressed") !== "true"));
  let savedHair = false;
  try {
    savedHair = localStorage.getItem(HAIR_KEY) === "1";
  } catch {}
  setLongHair(savedHair);
  $("photoInput").addEventListener("change", (e) => usePhoto(e.target.files && e.target.files[0]));
  bindDrag();
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && embedded) closeWidget();
  });
  window.addEventListener("message", (e) => {
    if (e.source !== window.parent || !e.data || e.data.source !== "eynek-vto-host") return;
    if (e.data.type === "cart-result" && cartWait) cartWait(e.data);
    if (e.data.type === "set-liked" && Array.isArray(e.data.likedSkus)) {
      host = { ...host, likedSkus: e.data.likedSkus };
      syncLikeBtn();
    }
    if (e.data.type === "set-product" && e.data.sku) selectProduct(String(e.data.sku)).catch(() => {});
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && mode === "live") {
      stopCamera();
      mode = "idle";
      showMessage(T.camStopped, { retry: startCamera });
    }
  });
}

async function boot() {
  bind();
  applyStatic();
  ensureTracker().catch(() => {});
  host = await waitForInit();
  T = strings(host.lang || params.get("lang"));
  applyStatic();
  showLoading();
  progress(15);
  const started = performance.now();

  let sku;
  let notice = "";
  try {
    const list = await api(`/v1/stores/${encodeURIComponent(store)}/products`);
    vtoProducts = list.products || [];
    for (const p of vtoProducts) rememberInfo({ sku: p.sku, name: p.name });
    rememberInfo(host.product);
    (host.products || []).forEach(rememberInfo);
    const ready = new Set(vtoProducts.map((p) => p.sku));
    const wanted = (host.product && host.product.sku) || params.get("sku") || params.get("variant-id") || "";
    const pool = host.products ? host.products.map((p) => String(p.sku)) : vtoProducts.map((p) => p.sku);
    strip = [...new Set([wanted, ...pool].filter((s) => s && ready.has(String(s))).map(String))];
    sku = wanted && ready.has(String(wanted)) ? String(wanted) : "";
    if (!sku) {
      const message = wanted ? T.noVto : T.noProducts;
      if (!strip.length) {
        showMessage(message, { photo: false });
        post("error", { message, code: wanted ? "no-vto" : "empty" });
        return;
      }
      sku = strip[0];
      notice = T.noVto;
    }
    progress(45, T.loadingProduct);
    const pic = document.getElementById("loadingPic");
    const thumb = (vtoProducts.find((p) => p.sku === sku) || {}).thumb;
    if (pic && pic.hidden && thumb) {
      pic.style.backgroundImage = `url("${thumb}")`;
      pic.hidden = false;
    }
    await selectProduct(sku);
  } catch (err) {
    const offline = navigator.onLine === false;
    showMessage(offline ? T.offline : err.status === 404 ? T.noVto : err.message || T.failed, { retry: () => location.reload(), photo: false });
    post("error", { message: err.message, code: offline ? "offline" : "load" });
    return;
  }

  progress(75, T.loadingFace);
  await Promise.race([ensureTracker().catch(() => {}), new Promise((r) => setTimeout(r, 6000))]);
  progress(100, T.loadingDone);
  await new Promise((r) => setTimeout(r, Math.max(250, 900 - (performance.now() - started))));
  post("ready");

  const preview = !embedded && params.get("screen");
  if (preview === "loading") {
    showLoading();
    requestAnimationFrame(() => progress(60, T.loadingFace));
    return;
  }
  if (preview === "camera") return askCamera();
  if (preview === "denied") return showDenied();
  if (!termsAccepted() || preview === "terms") await askTerms();
  if (notice) showToast(notice, false);
  const face = params.get("face");
  if (face) return usePhoto(await (await fetch(face)).blob());
  const permission = await cameraPermission();
  if (permission === "granted") startCamera();
  else if (permission === "denied") showDenied();
  else askCamera();
}

boot();
