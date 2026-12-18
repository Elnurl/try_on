"use strict";

const $ = (id) => document.getElementById(id);
const AUTH_KEY = "kiosk.auth";
const GUEST_KEY = "kiosk.guest";
const IDLE_MS = 20000;
const RENEW_BEFORE_MS = 4000;
const DEFAULT_LIVE_BUDGET_MS = 30000;
let liveBudgetMs = DEFAULT_LIVE_BUDGET_MS;
const ABSENT_MS = 5000;
const PERSON_MIN_SHARE = 0.04;

const params = new URLSearchParams(location.search);
let auth = JSON.parse(localStorage.getItem(AUTH_KEY) || "null");
const state = {
  garments: [], category: "", selected: null, size: null, paused: false, lastTouch: Date.now(),
  liveUsed: 0, budgetOut: false, waitingPerson: false, fit: null,
};
const presence = { ready: false, lastSeen: 0 };
let camTrack = null;
let session = null;
let starting = null;
let pendingGarment = null;
let liveUnavailable = "";

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (auth?.key) headers["X-API-Key"] = auth.key;
  if (readGuest()) headers["X-Demo-Guest"] = "1";
  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new HttpError(res.status, data.detail || `Xəta ${res.status}`);
  return data;
}

let demoStatus = null;

function isDemoBlocked(err) {
  return err instanceof HttpError && err.status === 403 && /demo limiti/i.test(err.message || "");
}

function showDemoBlock() {
  endSession();
  $("login").hidden = true;
  $("guestGate").hidden = true;
  if ($("rail")) $("rail").hidden = true;
  if ($("idle")) $("idle").hidden = true;
  if ($("demoLimit")) $("demoLimit").hidden = false;
}

function noteDemo(status) {
  demoStatus = status && status.demo ? status : null;
}

let toastTimer = 0;
function toast(text, ms = 4000) {
  $("toast").textContent = text;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, ms);
}

function loading(text) {
  $("loading").hidden = !text;
  if (text) $("loadingText").textContent = text;
}

function money(g) {
  if (g.price == null) return "";
  return `${Number(g.price).toFixed(2).replace(/\.00$/, "")} ${g.currency === "AZN" ? "₼" : g.currency}`;
}

function toDataUri(url) {
  return fetch(url).then((r) => r.blob()).then((blob) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  }));
}

/* ---------- Anywear live session ---------- */

class LiveSession {
  constructor(info, onEnd) {
    this.info = info;
    this.onEnd = onEnd;
    this.seq = 1;
    this.connId = "kiosk-" + Math.random().toString(36).slice(2, 10);
    this.ended = false;
    this.endsAt = Date.now() + (info.live.live_duration || 120) * 1000;
  }

  send(type, payload) {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    const seq = this.seq;
    this.seq += 2;
    this.ws.send(JSON.stringify({ type, live_id: this.info.live.id, conn_id: this.connId, seq_id: seq, payload }));
  }

  connect() {
    const url = `${this.info.wsUrl}?live_id=${encodeURIComponent(this.info.live.id)}&conn_id=${this.connId}` +
      `&client_secret=${encodeURIComponent(this.info.clientSecret)}`;
    return new Promise((resolve, reject) => {
      let tries = 0;
      const timer = setTimeout(() => reject(new Error("Canlı sınama vaxtında başlamadı.")), 20000);
      const init = () => this.send(1, { conn_init: { version: 1 } });
      this.ws = new WebSocket(url);
      this.ws.onopen = init;
      this.ws.onmessage = (event) => {
        const msg = JSON.parse(event.data);
        if (msg.type === 2) {
          const ack = msg.payload?.conn_init_ack;
          if (ack?.success) { clearTimeout(timer); this.startedAt = Date.now(); resolve(); return; }
          const code = msg.payload?.error_code || ack?.error_code;
          if (code === "NOT_READY" && tries++ < 15) { setTimeout(init, 600); return; }
          clearTimeout(timer);
          reject(new Error(`Canlı sınama başlamadı (${code || "naməlum"}).`));
        } else if (msg.type === 14) {
          toast("Bu geyimi yükləmək olmadı. Başqasını seçin.");
        } else if (msg.type === 6) {
          this.close(false);
        }
      };
      this.ws.onclose = () => { clearTimeout(timer); reject(new Error("Bağlantı kəsildi.")); this.close(false); };
    });
  }

  async joinRtc() {
    const { rtc, renderUid } = this.info;
    if (!rtc) throw new Error("RTC məlumatı gəlmədi.");
    if (!window.AgoraRTC) throw new Error("Video SDK yüklənmədi (internet?).");
    AgoraRTC.setLogLevel(3);
    this.client = AgoraRTC.createClient({ mode: "rtc", codec: "vp8" });
    this.client.on("user-published", async (user, mediaType) => {
      if (mediaType !== "video" || String(user.uid) !== String(renderUid)) return;
      await this.client.subscribe(user, "video");
      if (this.ended) return;
      user.videoTrack.play($("render"), { fit: "cover" });
      $("render").classList.add("on");
      loading("");
    });
    const uid = /^\d+$/.test(String(rtc.user_id)) ? Number(rtc.user_id) : rtc.user_id;
    await this.client.join(rtc.app_id, rtc.channel_id, rtc.token, uid);
    this.track = AgoraRTC.createCustomVideoTrack({ mediaStreamTrack: camTrack.clone() });
    await this.client.publish(this.track);
  }

  async switchTo(garment) {
    const content = await toDataUri(garment.image);
    this.send(13, { switch_prompt: { prompts: [{ type: "image", content }] } });
  }

  close(hangup = true) {
    if (this.ended) return;
    this.ended = true;
    if (hangup) this.send(5, { hangup: { hangup_reason: "user_end" } });
    try { this.ws?.close(); } catch { /* already closed */ }
    this.track?.close();
    this.client?.leave().catch(() => {});
    $("render").classList.remove("on");
    $("render").replaceChildren();
    this.onEnd(this);
  }
}

/* ---------- iKawn Mirror live session ---------- */

const IKAWN_SDK_URL = "https://api.ikawn.com/sdk/mirror.js";
let provider = "";
let ikawnSdk = null;
let connecting = null;

class CancelledStart extends Error {}
const garmentBlobs = new Map();

function loadIkawn() {
  ikawnSdk ||= import(IKAWN_SDK_URL).then(async (sdk) => {
    await sdk.prepareMirrorRuntime();
    return sdk;
  }).catch((err) => {
    ikawnSdk = null;
    throw new Error("iKawn SDK yüklənmədi (internet?).", { cause: err });
  });
  return ikawnSdk;
}

function garmentBlob(garment) {
  if (!garmentBlobs.has(garment.image)) {
    const blob = fetch(garment.image).then((r) => {
      if (!r.ok) throw new Error("Geyim şəkli yüklənmədi.");
      return r.blob();
    });
    blob.catch(() => garmentBlobs.delete(garment.image));
    garmentBlobs.set(garment.image, blob);
  }
  return garmentBlobs.get(garment.image);
}

class IkawnSession {
  constructor(onEnd) {
    this.onEnd = onEnd;
    this.ended = false;
    this.endsAt = Infinity;
    this.abort = new AbortController();
    this.stream = new MediaStream([camTrack.clone()]);
    this.updates = Promise.resolve();
  }

  async start(garment) {
    const sdk = await loadIkawn();
    const requestKey = "mirror-" + crypto.randomUUID();
    const client = sdk.createMirrorClient({
      sessionProvider: async ({ capability, queue }) => {
        const headers = { "Content-Type": "application/json", "Idempotency-Key": requestKey, "X-API-Key": auth.key };
        if (readGuest()) headers["X-Demo-Guest"] = "1";
        if (this.renew) headers["X-Demo-Renew"] = "1";
        const res = await fetch("/v1/mirror/ikawn/session", {
          method: "POST",
          headers,
          body: JSON.stringify({ capability, queue }),
          cache: "no-store",
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new HttpError(res.status, data.detail || `Xəta ${res.status}`);
        return data;
      },
      onQueue: ({ position, status }) => {
        if (this.ended) return;
        loading(status === "admitted" ? "Qoşulur…" : `Növbədəsiniz: ${position}`);
      },
      onError: (err) => {
        if (this.ended) return;
        toast(err?.message || "Canlı sınama dayandı.", 6000);
        if (this.live) this.close();
      },
    });
    this.live = await client.connect(this.stream, {
      capability: "tryon",
      referenceImage: await garmentBlob(garment),
      signal: this.abort.signal,
      onRemoteStream: (stream) => {
        if (this.ended) return;
        const video = document.createElement("video");
        video.autoplay = true;
        video.playsInline = true;
        video.muted = true;
        video.srcObject = stream;
        $("render").replaceChildren(video);
        video.play().catch(() => {});
        $("render").classList.add("on");
        loading("");
      },
    });
    this.startedAt = Date.now();
    if (this.ended) this.live.disconnect().catch(() => {});
  }

  switchTo(garment) {
    this.updates = this.updates.catch(() => {}).then(async () => {
      if (this.ended) return;
      await this.live.set({ referenceImage: await garmentBlob(garment) });
    });
    return this.updates;
  }

  close() {
    if (this.ended) return;
    this.ended = true;
    this.abort.abort();
    this.live?.disconnect().catch(() => {});
    this.stream.getTracks().forEach((t) => t.stop());
    $("render").classList.remove("on");
    $("render").replaceChildren();
    this.onEnd(this);
  }
}

function endSession() {
  session?.close();
  session = null;
}

function onSessionEnd(s) {
  const ran = s.startedAt ? Date.now() - s.startedAt : 0;
  if (ran) state.liveUsed += ran;
  if (session === s) session = null;
  renderControls();
  if (ran >= 1000 && auth?.key) {
    const seconds = Math.min(600, Math.round(ran / 100) / 10);
    fetch("/v1/mirror/usage", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": auth.key },
      body: JSON.stringify({
        seconds,
        garment: state.selected?.id || "",
        provider: provider || "",
      }),
      keepalive: true,
    }).catch(() => {});
  }
  if (demoStatus?.blocked && !session) showDemoBlock();
}

function budgetLeft() {
  const running = session?.startedAt ? Date.now() - session.startedAt : 0;
  return liveBudgetMs - state.liveUsed - running;
}

function personPresent() {
  return !presence.ready || Date.now() - presence.lastSeen < 1500 || Date.now() - state.lastTouch < 3000;
}

function stopForBudget() {
  pendingGarment = null;
  endSession();
  loading("");
  state.paused = true;
  state.budgetOut = true;
  toast("Sınama vaxtı bitdi. Davam etmək üçün «Davam et» düyməsinə toxunun.", 8000);
  renderControls();
}

async function startSession(garment, opts = {}) {
  if (demoStatus?.blocked && !opts.renew) throw new HttpError(403, "Demo limiti aşılıb.");
  if (!camTrack || camTrack.readyState !== "live") throw new Error("Kamera işləmir. Kameranı yoxlayın.");
  if (!provider) throw new HttpError(503, "Canlı sınama qoşulmayıb: serverdə provayder açarı yoxdur.");
  loading("Geyim hazırlanır…");
  let s;
  if (provider === "ikawn") {
    s = new IkawnSession(onSessionEnd);
    s.renew = Boolean(opts.renew);
    connecting = s;
    try {
      await s.start(garment);
    } catch (err) {
      s.close();
      throw s.ended && (state.paused || !state.selected) ? new CancelledStart() : err;
    } finally {
      connecting = null;
    }
  } else {
    const headers = { "Content-Type": "application/json" };
    if (opts.renew) headers["X-Demo-Renew"] = "1";
    const info = await api("/v1/mirror/live", {
      method: "POST",
      headers,
      body: JSON.stringify({ garment: garment.id }),
    });
    s = new LiveSession(info, onSessionEnd);
    try {
      await s.connect();
      await s.joinRtc();
    } catch (err) {
      s.close();
      throw err;
    }
  }
  if (state.paused || !state.selected) {
    s.close();
    loading("");
    return;
  }
  session = s;
  if (demoStatus?.demo && !opts.renew) {
    demoStatus.used = (demoStatus.used || 0) + 1;
    demoStatus.left = Math.max(0, (demoStatus.limit || 7) - demoStatus.used);
    demoStatus.blocked = demoStatus.used >= (demoStatus.limit || 7);
  }
  renderControls();
}

async function tryOn(garment, opts = {}) {
  if (demoStatus?.blocked && !session && !opts.renew) { showDemoBlock(); return; }
  state.paused = false;
  renderControls();
  if (liveUnavailable) return;
  if (budgetLeft() <= 0) { stopForBudget(); return; }
  if (!personPresent()) {
    state.waitingPerson = true;
    toast("Ekranın qarşısında dayanın.");
    return;
  }
  state.waitingPerson = false;
  if (starting) { pendingGarment = garment; return; }
  if (session && session.endsAt - Date.now() > RENEW_BEFORE_MS + 2000) {
    session.switchTo(garment).catch(() => toast("Geyim dəyişmədi."));
    return;
  }
  endSession();
  starting = startSession(garment, opts)
    .catch((err) => {
      loading("");
      if (err instanceof CancelledStart) return;
      if (isDemoBlocked(err)) { showDemoBlock(); return; }
      if (err instanceof HttpError && err.status === 503) liveUnavailable = err.message;
      toast(err.message, 6000);
    })
    .finally(() => {
      starting = null;
      const next = pendingGarment;
      pendingGarment = null;
      if (next && next !== garment) tryOn(next);
    });
}

function renderControls() {
  $("controls").hidden = !state.selected;
  $("pauseBtn").textContent = state.paused ? "Davam et" : "Pauza";
  $("timer").hidden = !session;
  if (session) $("timer").textContent = Math.max(0, Math.ceil(budgetLeft() / 1000));
}

function togglePause() {
  if (state.paused) {
    if (state.budgetOut) { state.liveUsed = 0; state.budgetOut = false; }
    tryOn(state.selected);
    return;
  }
  pendingGarment = null;
  endSession();
  connecting?.close();
  loading("");
  state.paused = true;
  renderControls();
}

function captureFrameBlob() {
  const remote = $("render").classList.contains("on") && $("render").querySelector("video");
  const video = remote || $("cam");
  if (!video?.videoWidth) return Promise.resolve(null);
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext("2d");
  ctx.translate(canvas.width, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(video, 0, 0);
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
}

async function takeShot() {
  const blob = await captureFrameBlob();
  if (!blob) return null;
  const url = URL.createObjectURL(blob);
  $("shotImg").src = url;
  $("shot").hidden = false;
  clearTimeout(takeShot.timer);
  takeShot.timer = setTimeout(() => {
    $("shot").hidden = true;
    URL.revokeObjectURL(url);
  }, 5000);
  return blob;
}

setInterval(() => {
  renderControls();
  const now = Date.now();
  const absent = presence.ready && now - presence.lastSeen > ABSENT_MS && now - state.lastTouch > ABSENT_MS;
  const idle = now - state.lastTouch > IDLE_MS && (presence.ready ? absent : !session && !starting);
  if (state.selected && idle) { resetToIdle(); return; }
  if (session && budgetLeft() <= 0) { stopForBudget(); return; }
  if (session && absent) {
    endSession();
    state.waitingPerson = true;
    return;
  }
  if (!session && !starting && state.waitingPerson && state.selected && !state.paused && personPresent()) {
    tryOn(state.selected);
    return;
  }
  if (session && !starting && session.endsAt - now < RENEW_BEFORE_MS && state.selected) {
    const g = state.selected;
    endSession();
    tryOn(g, { renew: true });
  }
}, 1000);

/* ---------- Storefront UI ---------- */

function categories() {
  return [...new Set(state.garments.map((g) => g.category).filter(Boolean))];
}

function renderCategories() {
  const cats = categories();
  $("categories").hidden = cats.length < 2;
  $("categories").replaceChildren(...["", ...cats].map((cat) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = cat || "Hamısı";
    b.className = cat === state.category ? "active" : "";
    b.onclick = () => { state.category = cat; renderCategories(); renderGrid(); };
    return b;
  }));
}

function renderGrid() {
  const items = state.garments.filter((g) => !state.category || g.category === state.category);
  $("empty").hidden = state.garments.length > 0;
  $("grid").replaceChildren(...items.map((g) => {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "thumb" + (state.selected?.id === g.id ? " active" : "");
    card.setAttribute("aria-label", `${g.name} ${money(g)}`);
    const img = document.createElement("img");
    img.src = g.thumb;
    img.alt = "";
    img.loading = "lazy";
    card.append(img);
    let press = null;
    card.onpointerdown = (e) => { press = { x: e.clientX, y: e.clientY }; };
    card.onpointerup = (e) => {
      if (!press) return;
      const moved = Math.hypot(e.clientX - press.x, e.clientY - press.y) > 12;
      press = null;
      if (!moved) select(g);
    };
    card.onpointercancel = () => { press = null; };
    return card;
  }));
}

function select(g) {
  const same = state.selected?.id === g.id;
  state.selected = g;
  if (!same) state.size = adviseSize(g)?.label || null;
  $("idle").hidden = true;
  $("detailImg").src = g.thumb;
  $("detailName").textContent = g.name;
  $("detailPrice").textContent = money(g);
  showDetail(true);
  renderSizes();
  renderGrid();
  if (!same || (!session && !starting)) tryOn(g);
}

function showDetail(open) {
  $("detail").hidden = !open;
  $("reopen").hidden = open || !state.selected;
}

/* ---------- Size advice (height + weight → letter size) ---------- */

const SIZE_ORDER = ["XXS", "XS", "S", "M", "L", "XL", "XXL", "3XL", "4XL"];
const SIZE_ALIASES = { "2XL": "XXL", "XXXL": "3XL", "XXXXL": "4XL", "2XS": "XXS" };
const NUMERIC_SIZES = { 42: "XXS", 44: "XS", 46: "S", 48: "M", 50: "L", 52: "XL", 54: "XXL", 56: "3XL", 58: "4XL" };

function letterSize(label) {
  const key = String(label).trim().toUpperCase();
  return SIZE_ALIASES[key] || NUMERIC_SIZES[key] || (SIZE_ORDER.includes(key) ? key : null);
}

function bodySize(height, weight) {
  const byWeight = [[52, "XS"], [62, "S"], [73, "M"], [84, "L"], [95, "XL"], [106, "XXL"], [118, "3XL"], [Infinity, "4XL"]];
  let i = SIZE_ORDER.indexOf(byWeight.find(([max]) => weight <= max)[1]);
  if (height >= 186 && i < SIZE_ORDER.indexOf("L")) i++;
  if (height <= 162 && i > SIZE_ORDER.indexOf("S")) i--;
  return SIZE_ORDER[i];
}

function adviseSize(garment) {
  if (!state.fit) return null;
  const want = SIZE_ORDER.indexOf(state.fit.size);
  const options = (garment.sizes || [])
    .map((s) => ({ s, rank: SIZE_ORDER.indexOf(letterSize(s.label)) }))
    .filter((o) => o.rank >= 0);
  if (!options.length) return { label: null, note: `Sizə təxminən ${state.fit.size} ölçüsü uyğundur.` };
  const exact = options.find((o) => o.rank === want);
  if (exact && exact.s.stock !== 0) return { label: exact.s.label, note: `Sizə uyğun ölçü: ${exact.s.label}` };
  const inStock = options.filter((o) => o.s.stock !== 0);
  if (!inStock.length) return { label: null, note: "Bu modelin ölçüləri bitib." };
  const near = inStock.reduce((a, b) => (Math.abs(b.rank - want) <= Math.abs(a.rank - want) && b.rank > a.rank) || Math.abs(b.rank - want) < Math.abs(a.rank - want) ? b : a);
  const missing = exact ? `${exact.s.label} bitib` : `${state.fit.size} yoxdur`;
  return { label: near.s.label, note: `${missing} — ən yaxın ölçü: ${near.s.label}` };
}

const fitDraft = { height: 175, weight: 70 };
const FIT_LIMITS = { height: [140, 210], weight: [35, 160] };

function renderFitDraft() {
  $("fitHeight").textContent = fitDraft.height;
  $("fitWeight").textContent = fitDraft.weight;
}

function openFit() {
  if (state.fit) Object.assign(fitDraft, { height: state.fit.height, weight: state.fit.weight });
  renderFitDraft();
  $("fit").hidden = false;
}

function applyFit() {
  state.fit = { ...fitDraft, size: bodySize(fitDraft.height, fitDraft.weight) };
  $("fit").hidden = true;
  const advice = state.selected && adviseSize(state.selected);
  if (advice?.label) state.size = advice.label;
  renderSizes();
}

for (const btn of document.querySelectorAll("[data-step]")) {
  let timer = 0;
  const step = () => {
    const field = btn.dataset.step;
    const [min, max] = FIT_LIMITS[field];
    fitDraft[field] = Math.min(max, Math.max(min, fitDraft[field] + Number(btn.dataset.by)));
    renderFitDraft();
  };
  const stop = () => clearInterval(timer);
  btn.addEventListener("pointerdown", () => { step(); stop(); timer = setInterval(step, 120); });
  for (const ev of ["pointerup", "pointerleave", "pointercancel"]) btn.addEventListener(ev, stop);
}

function renderSizes() {
  const g = state.selected;
  const sizes = g.sizes || [];
  const advice = adviseSize(g);
  $("sizes").replaceChildren(...sizes.map((s) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = s.label;
    b.disabled = s.stock === 0;
    b.className = [state.size === s.label && "active", advice?.label === s.label && "rec"].filter(Boolean).join(" ");
    b.onclick = () => { state.size = s.label; renderSizes(); };
    return b;
  }));
  $("sizes").previousElementSibling.hidden = sizes.length === 0;
  $("fitNote").hidden = !advice;
  $("fitNote").textContent = advice?.note || "";
  $("fitBtn").textContent = state.fit ? `${state.fit.height} sm · ${state.fit.weight} kq` : "Ölçümü tap";
  const needSize = sizes.length > 0 && !state.size;
  $("buy").disabled = needSize;
  $("buy").textContent = needSize ? "Ölçü seçin" : `Al · ${money(g)}`;
}

function resetToIdle() {
  endSession();
  connecting?.close();
  pendingGarment = null;
  loading("");
  state.selected = null;
  state.size = null;
  state.fit = null;
  state.paused = false;
  state.liveUsed = 0;
  state.budgetOut = false;
  state.waitingPerson = false;
  $("checkout").hidden = true;
  $("fit").hidden = true;
  $("qrSheet").hidden = true;
  $("shot").hidden = true;
  showDetail(false);
  renderGrid();
  renderControls();
  $("idle").hidden = false;
}

let payPoll = 0;

function drawPayQr(text) {
  if (!window.qrcode) throw new Error("QR kitabxanası yüklənmədi.");
  const qr = window.qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const canvas = $("payQr");
  const n = qr.getModuleCount();
  const cell = Math.floor(Math.min(canvas.width, canvas.height) / (n + 2));
  const offset = Math.floor((canvas.width - n * cell) / 2);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#111";
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.isDark(r, c)) ctx.fillRect(offset + c * cell, offset + r * cell, cell, cell);
    }
  }
}

function stopPayPoll() {
  clearInterval(payPoll);
  payPoll = 0;
}

function onPaid(order) {
  stopPayPoll();
  endSession();
  $("payQr").hidden = true;
  $("payHint").hidden = true;
  $("payStatus").hidden = false;
  $("payStatus").textContent = "Ödəniş alındı. Təşəkkürlər!";
  $("checkoutTitle").textContent = "Uğurlu";
  toast(`${order.name} · ${order.size || ""} ödənildi`.replace(/\s+·\s+$/, ""), 5000);
}

async function openCheckout() {
  const g = state.selected;
  if (!g) return;
  const sizes = g.sizes || [];
  if (sizes.length && !state.size) { toast("Əvvəl ölçü seçin."); return; }
  stopPayPoll();
  $("payQr").hidden = false;
  $("payHint").hidden = false;
  $("payStatus").hidden = true;
  $("checkoutTitle").textContent = "Ödəniş";
  const img = document.createElement("img");
  img.src = g.thumb;
  img.alt = "";
  const text = document.createElement("div");
  text.innerHTML = "<b></b><br /><span class='muted'></span><br /><b></b>";
  text.children[0].textContent = g.name;
  text.children[2].textContent = state.size ? `Ölçü: ${state.size}` : "";
  text.children[4].textContent = money(g);
  $("orderSummary").replaceChildren(img, text);
  $("payHint").textContent = "Sifariş hazırlanır…";
  $("checkout").hidden = false;
  try {
    const order = await api("/v1/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ garment: g.id, size: state.size }),
    });
    const payUrl = order.payUrl || `${location.origin}/pay/${order.id}`;
    drawPayQr(payUrl);
    $("payHint").textContent = "Telefonunuzla QR-ı oxudun — ödəniş səhifəsi açılacaq.";
    payPoll = setInterval(async () => {
      try {
        const latest = await fetch(`/v1/orders/${order.id}`).then((r) => r.json());
        if (latest.status === "paid") onPaid(latest);
      } catch { /* keep waiting */ }
    }, 2000);
  } catch (err) {
    $("checkout").hidden = true;
    toast(err.message, 6000);
  }
}

/* ---------- Remote phone pair (QR attract) ---------- */

const pair = {
  token: "",
  remoteUrl: "",
  expiresAt: 0,
  seq: 0,
  pollTimer: 0,
  creating: false,
  capturing: false,
  lastDisplay: "",
};

function drawPairQr(text) {
  const canvas = $("pairQr");
  if (!canvas || !window.qrcode) return;
  const qr = window.qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const cell = Math.floor(Math.min(canvas.width, canvas.height) / (n + 2));
  const offset = Math.floor((canvas.width - n * cell) / 2);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#111";
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.isDark(r, c)) ctx.fillRect(offset + c * cell, offset + r * cell, cell, cell);
    }
  }
}

function setPairStatus(text) {
  if ($("pairStatus")) $("pairStatus").textContent = text;
}

function displayVideoEl() {
  const remote = $("render").classList.contains("on") && $("render").querySelector("video");
  return remote || $("cam");
}

async function recordClip(ms = 4000) {
  const video = displayVideoEl();
  if (!video?.videoWidth || typeof MediaRecorder === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext("2d");
  const stream = canvas.captureStream(12);
  const mime = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"]
    .find((t) => MediaRecorder.isTypeSupported(t)) || "";
  if (!mime) return null;
  const chunks = [];
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 1_400_000 });
  rec.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
  const stopped = new Promise((resolve) => {
    rec.onstop = () => resolve(new Blob(chunks, { type: mime.split(";")[0] }));
  });
  let drawing = true;
  const draw = () => {
    if (!drawing) return;
    ctx.save();
    ctx.translate(canvas.width, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(video, 0, 0);
    ctx.restore();
    requestAnimationFrame(draw);
  };
  rec.start(250);
  draw();
  await new Promise((r) => setTimeout(r, ms));
  drawing = false;
  if (rec.state === "recording") rec.stop();
  stream.getTracks().forEach((t) => t.stop());
  return stopped;
}

async function createRemotePair() {
  if (!auth?.key || pair.creating) return;
  pair.creating = true;
  setPairStatus("QR hazırlanır…");
  try {
    const data = await api("/v1/mirror/pair", { method: "POST" });
    pair.token = data.token;
    pair.remoteUrl = data.remote_url;
    pair.expiresAt = (data.expires_at || 0) * 1000;
    pair.seq = data.seq || 0;
    pair.lastDisplay = "";
    drawPairQr(data.remote_url);
    setPairStatus(data.phone_connected ? "Telefon qoşulub" : "QR oxut");
  } catch (err) {
    setPairStatus(err.message || "QR alınmadı");
  } finally {
    pair.creating = false;
  }
}

async function pushMirrorDisplay(extra = {}) {
  if (!pair.token || !auth?.key) return;
  const timer = session ? Math.max(0, Math.ceil(budgetLeft() / 1000)) : null;
  const payload = {
    paused: !!state.paused,
    live: !!session,
    timer_sec: timer,
    ...extra,
  };
  const key = JSON.stringify(payload);
  if (key === pair.lastDisplay && !extra.clear_control) return;
  pair.lastDisplay = key;
  try {
    await api(`/v1/mirror/pair/${encodeURIComponent(pair.token)}/display`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch { /* pair may expire mid-session */ }
}

async function uploadPairMedia(blob, contentType) {
  const res = await fetch(`/v1/mirror/pair/${encodeURIComponent(pair.token)}/shot`, {
    method: "POST",
    headers: { "X-API-Key": auth.key, "Content-Type": contentType },
    body: blob,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.detail || `Xəta ${res.status}`);
  }
}

async function poseCountdown(seconds = 3) {
  const root = $("countdown");
  const num = $("countdownNum");
  if (!root || !num) {
    await new Promise((r) => setTimeout(r, seconds * 1000));
    return;
  }
  root.hidden = false;
  for (let n = seconds; n >= 1; n--) {
    num.textContent = String(n);
    num.style.animation = "none";
    void num.offsetWidth;
    num.style.animation = "";
    state.lastTouch = Date.now();
    await new Promise((r) => setTimeout(r, 1000));
  }
  root.hidden = true;
}

async function fulfillRemoteCapture(kind = "photo") {
  if (pair.capturing || !pair.token) return;
  pair.capturing = true;
  try {
    await poseCountdown(3);
    if (kind === "video") {
      toast("Video yazılır…", 3500);
      const blob = await recordClip(4000);
      if (!blob) throw new Error("Video yazılmadı — brauzer dəstəkləmir.");
      await uploadPairMedia(blob, blob.type || "video/webm");
      toast("Video telefona göndərildi", 2500);
    } else {
      const blob = await takeShot();
      if (!blob) throw new Error("Şəkil çəkilmədi — kamera hazır deyil.");
      await uploadPairMedia(blob, "image/jpeg");
      toast("Şəkil telefona göndərildi", 2500);
    }
  } catch (err) {
    toast(err.message || "Media göndərilmədi", 5000);
  } finally {
    const cd = $("countdown");
    if (cd) cd.hidden = true;
    pair.capturing = false;
  }
}

async function fulfillRemoteControl(action) {
  state.lastTouch = Date.now();
  if (action === "end") {
    resetToIdle();
  } else if (action === "pause") {
    if (!state.paused) togglePause();
  } else if (action === "resume") {
    if (state.paused && state.selected) togglePause();
  }
  await pushMirrorDisplay({ clear_control: true });
}

async function pollRemotePair() {
  if (!auth?.key) return;
  if (!pair.token || Date.now() > pair.expiresAt - 15000) {
    await createRemotePair();
    return;
  }
  try {
    const st = await api(`/v1/mirror/pair/${encodeURIComponent(pair.token)}/poll`);
    if (st.phone_connected) setPairStatus("Telefon qoşulub");
    else if (!$("idle").hidden) setPairStatus("QR oxut");
    await pushMirrorDisplay();
    if (st.seq === pair.seq) return;
    pair.seq = st.seq;
    if (st.control) {
      await fulfillRemoteControl(st.control);
      return;
    }
    if (st.capture_kind || st.capture_requested) {
      await fulfillRemoteCapture(st.capture_kind || "photo");
      return;
    }
    if (st.garment_id) {
      let g = state.garments.find((x) => x.id === st.garment_id);
      if (!g) {
        try {
          const data = await api(`/v1/stores/${encodeURIComponent(auth.store)}/garments`);
          state.garments = data.garments || [];
          renderCategories();
          renderGrid();
          g = state.garments.find((x) => x.id === st.garment_id);
        } catch { /* keep previous catalog */ }
      }
      if (!g) { toast("Telefondan gələn paltar tapılmadı."); return; }
      const sameGarment = state.selected?.id === g.id;
      const sameSize = !st.size || state.size === st.size;
      if (sameGarment && sameSize && !state.paused) return;
      state.lastTouch = Date.now();
      state.paused = false;
      if (!sameGarment) select(g);
      if (st.size) {
        state.size = st.size;
        renderSizes();
      }
      await pushMirrorDisplay();
    }
  } catch (err) {
    if (err.status === 404) {
      pair.token = "";
      await createRemotePair();
      return;
    }
    setPairStatus(err.message || "Bağlantı zəifdir");
  }
}

function startRemotePair() {
  clearInterval(pair.pollTimer);
  createRemotePair().then(() => {
    pair.pollTimer = setInterval(() => { pollRemotePair(); }, 1200);
  });
}

/* ---------- Boot ---------- */

async function startCamera() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: "user" },
      audio: false,
    });
    camTrack = stream.getVideoTracks()[0];
    $("cam").srcObject = stream;
    startPresence();
    startQrScan();
  } catch {
    toast("Kameraya icazə verilmədi. Brauzer ayarlarından kameranı açın.", 10000);
  }
}

async function startPresence() {
  try {
    const mp = await import("/static/vendor/mediapipe/vision_bundle.mjs");
    const vision = await mp.FilesetResolver.forVisionTasks("/static/vendor/mediapipe/wasm");
    const opts = (delegate) => ({
      baseOptions: { modelAssetPath: "/static/vendor/mediapipe/selfie_multiclass_256x256.tflite", delegate },
      runningMode: "VIDEO",
      outputCategoryMask: true,
      outputConfidenceMasks: false,
    });
    let segmenter;
    try {
      segmenter = await mp.ImageSegmenter.createFromOptions(vision, opts("GPU"));
    } catch {
      segmenter = await mp.ImageSegmenter.createFromOptions(vision, opts("CPU"));
    }
    const video = $("cam");
    presence.lastSeen = Date.now();
    presence.ready = true;
    setInterval(() => {
      if (video.readyState < 2) return;
      segmenter.segmentForVideo(video, performance.now(), (result) => {
        const mask = result.categoryMask?.getAsUint8Array();
        if (!mask) return;
        let person = 0;
        for (let i = 0; i < mask.length; i += 4) if (mask[i]) person++;
        if ((person * 4) / mask.length >= PERSON_MIN_SHARE) presence.lastSeen = Date.now();
      });
    }, 330);
  } catch {
    presence.ready = false;
  }
}

const QR_PREFIX = "EYNEK:G:";
const QR_REPEAT_MS = 5000;

function startQrScan() {
  if (!window.jsQR) return;
  const video = $("cam");
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  let last = { code: "", at: 0 };
  setInterval(() => {
    if (video.readyState < 2 || !auth || !$("login").hidden || !$("checkout").hidden || !$("fit").hidden || !$("qrSheet").hidden) return;
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    ctx.drawImage(video, 0, 0);
    const hit = window.jsQR(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height, {
      inversionAttempts: "dontInvert",
    });
    if (!hit?.data?.startsWith(QR_PREFIX)) return;
    const now = Date.now();
    if (hit.data === last.code && now - last.at < QR_REPEAT_MS) return;
    last = { code: hit.data, at: now };
    state.lastTouch = now;
    const [store, id] = hit.data.slice(QR_PREFIX.length).split(":");
    const g = store === auth.store ? state.garments.find((x) => x.id === id) : null;
    if (!g) { toast("Bu paltar vitrində tapılmadı."); return; }
    toast(`Tapıldı: ${g.name}`, 2500);
    if (state.selected?.id !== g.id || state.paused) { state.paused = false; select(g); }
  }, 400);
}

async function loadStore() {
  const me = await api("/v1/me");
  noteDemo(me.demo);
  if (me.demo?.blocked) { showDemoBlock(); return; }
  const [data, config] = await Promise.all([
    api(`/v1/stores/${encodeURIComponent(auth.store)}/garments`),
    api("/v1/mirror/config"),
  ]);
  noteDemo(config.demo);
  if (config.demo?.blocked) { showDemoBlock(); return; }
  provider = config.provider;
  const sec = Number(config.live_budget_seconds);
  liveBudgetMs = Number.isFinite(sec) ? Math.max(15000, Math.min(120000, sec * 1000)) : DEFAULT_LIVE_BUDGET_MS;
  if (provider === "ikawn") loadIkawn().catch((err) => toast(err.message, 6000));
  state.garments = data.garments;
  $("brand").textContent = "";
  $("brand").title = data.name || "";
  if ($("rail")) $("rail").hidden = false;
  renderCategories();
  renderGrid();
  startRemotePair();
}

async function addGuestGarment(file) {
  if (!file || !auth?.store) return;
  const fd = new FormData();
  fd.append("image", file);
  fd.append("name", "Demo geyim");
  const garment = await api(`/v1/public/stores/${encodeURIComponent(auth.store)}/demo-garments`, {
    method: "POST",
    body: fd,
  });
  const data = await api(`/v1/stores/${encodeURIComponent(auth.store)}/garments`);
  state.garments = data.garments || [];
  renderCategories();
  renderGrid();
  toast(`${garment.name} sistemə düşdü`);
  select(garment);
}

async function login(store, key) {
  const prev = auth;
  auth = { store, key };
  try {
    const me = await api("/v1/me");
    if (me.store !== store || me.seller !== null) throw new Error("Açar bu mağazaya aid deyil.");
    noteDemo(me.demo);
    if (me.demo?.blocked) throw new HttpError(403, "Demo limiti aşılıb.");
  } catch (err) {
    auth = prev;
    throw err;
  }
  localStorage.setItem(AUTH_KEY, JSON.stringify(auth));
}

function readGuest() {
  try {
    const raw = JSON.parse(localStorage.getItem(GUEST_KEY) || "null");
    const storeName = String(raw?.storeName || "").trim();
    const ownerName = String(raw?.ownerName || "").trim();
    if (!storeName || !ownerName) return null;
    return { storeName, ownerName };
  } catch {
    return null;
  }
}

function showGuestGate() {
  $("login").hidden = true;
  $("guestGate").hidden = false;
  const guest = readGuest();
  $("guestStoreName").value = guest?.storeName || "";
  $("guestOwnerName").value = guest?.ownerName || "";
  $("guestError").textContent = "";
}

function showLogin() {
  if (!readGuest()) {
    showGuestGate();
    return;
  }
  $("guestGate").hidden = true;
  $("login").hidden = false;
  $("loginStore").value = params.get("store") || auth?.store || "";
  const guest = readGuest();
  if ($("loginGuestNote") && guest) {
    $("loginGuestNote").textContent = `${guest.storeName} · ${guest.ownerName} · Demo: 7 yoxlama`;
  }
}

$("guestForm").onsubmit = async (event) => {
  event.preventDefault();
  const storeName = $("guestStoreName").value.trim();
  const ownerName = $("guestOwnerName").value.trim();
  if (storeName.length < 2 || ownerName.length < 2) {
    $("guestError").textContent = "Mağaza adı və sahibkarın adı mütləqdir.";
    return;
  }
  $("guestError").textContent = "";
  try {
    await api("/v1/mirror/guest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ storeName, ownerName }),
    });
  } catch (err) {
    $("guestError").textContent = err.message || "Qeyd alınmadı.";
    return;
  }
  localStorage.setItem(GUEST_KEY, JSON.stringify({ storeName, ownerName }));
  $("guestGate").hidden = true;
  showLogin();
};

$("loginForm").onsubmit = async (event) => {
  event.preventDefault();
  $("loginError").textContent = "";
  if (!readGuest()) {
    showGuestGate();
    return;
  }
  try {
    await login($("loginStore").value.trim().toLowerCase(), $("loginKey").value.trim());
    $("login").hidden = true;
    await loadStore();
  } catch (err) {
    if (isDemoBlocked(err)) { showDemoBlock(); return; }
    $("loginError").textContent = err.message;
  }
};

let brandTaps = [];
$("brand").onclick = () => {
  const now = Date.now();
  brandTaps = [...brandTaps.filter((t) => now - t < 1500), now];
  if (brandTaps.length >= 5 && confirm("Bu ekranı mağaza hesabından çıxarmaq?")) {
    localStorage.removeItem(AUTH_KEY);
    localStorage.removeItem(GUEST_KEY);
    location.reload();
  }
};

if ($("railAddImage")) {
  $("railAddImage").onchange = async () => {
    const file = $("railAddImage").files && $("railAddImage").files[0];
    $("railAddImage").value = "";
    try {
      await addGuestGarment(file);
    } catch (err) {
      toast(err.message || "Şəkil yüklənmədi", 6000);
    }
  };
}
$("detailClose").onclick = () => showDetail(false);
$("reopen").onclick = () => showDetail(true);
$("shotBtn").onclick = takeShot;
$("pauseBtn").onclick = togglePause;
$("endBtn").onclick = resetToIdle;
$("buy").onclick = openCheckout;
$("checkoutClose").onclick = () => { stopPayPoll(); $("checkout").hidden = true; };
$("fitBtn").onclick = openFit;
$("fitApply").onclick = applyFit;
$("fitClose").onclick = () => { $("fit").hidden = true; };
$("showQr").onclick = () => { if (state.selected) showGarmentQr(state.selected); };
$("qrClose").onclick = () => { $("qrSheet").hidden = true; };

function showGarmentQr(g) {
  if (!window.qrcode) { toast("QR kitabxanası yüklənmədi."); return; }
  const qr = window.qrcode(0, "M");
  qr.addData(`${location.origin}/remote?store=${encodeURIComponent(auth.store)}&add=${encodeURIComponent(g.id)}`);
  qr.make();
  const canvas = $("qrCanvas");
  const n = qr.getModuleCount();
  const cell = Math.floor(Math.min(canvas.width, canvas.height) / (n + 2));
  const offset = Math.floor((canvas.width - n * cell) / 2);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#111";
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.isDark(r, c)) ctx.fillRect(offset + c * cell, offset + r * cell, cell, cell);
    }
  }
  $("qrTitle").textContent = g.name;
  $("qrSheet").hidden = false;
}
document.addEventListener("pointerdown", () => { state.lastTouch = Date.now(); }, { capture: true });
document.addEventListener("contextmenu", (e) => e.preventDefault());
window.addEventListener("pagehide", endSession);

(async () => {
  startCamera();
  if (!readGuest()) { showGuestGate(); return; }
  const wanted = params.get("store");
  if (!auth || (wanted && wanted !== auth.store)) { showLogin(); return; }
  try {
    await loadStore();
  } catch (err) {
    if (isDemoBlocked(err)) { showDemoBlock(); return; }
    if (err.status === 401 || err.status === 404) { showLogin(); return; }
    toast(err.message, 8000);
  }
})();
