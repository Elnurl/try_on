(() => {
  const params = new URLSearchParams(location.search);
  const token = (params.get("pair") || params.get("code") || "").trim();
  const els = {
    storeName: document.getElementById("storeName"),
    status: document.getElementById("status"),
    timer: document.getElementById("timer"),
    hint: document.getElementById("hint"),
    categories: document.getElementById("categories"),
    grid: document.getElementById("grid"),
    empty: document.getElementById("empty"),
    detail: document.getElementById("detail"),
    detailImg: document.getElementById("detailImg"),
    detailName: document.getElementById("detailName"),
    detailPrice: document.getElementById("detailPrice"),
    sizes: document.getElementById("sizes"),
    applyBtn: document.getElementById("applyBtn"),
    bar: document.getElementById("bar"),
    shotBtn: document.getElementById("shotBtn"),
    videoBtn: document.getElementById("videoBtn"),
    pauseBtn: document.getElementById("pauseBtn"),
    endBtn: document.getElementById("endBtn"),
    buyBtn: document.getElementById("buyBtn"),
    barNote: document.getElementById("barNote"),
    toast: document.getElementById("toast"),
  };

  let catalog = [];
  let selected = null;
  let selectedSize = "";
  let category = "all";
  let toastTimer = 0;
  let busy = false;
  let mirrorPaused = false;

  function toast(msg) {
    els.toast.textContent = msg;
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { els.toast.hidden = true; }, 2200);
  }

  function money(g) {
    if (g == null || g.price == null || g.price === "") return "";
    const v = Number(g.price);
    if (!Number.isFinite(v)) return String(g.price);
    const cur = g.currency === "AZN" || !g.currency ? "₼" : g.currency;
    return `${v.toFixed(2).replace(/\.00$/, "")} ${cur}`;
  }

  function setStatus(text, ok) {
    els.status.textContent = text;
    els.status.style.color = ok ? "#1f7a3a" : "#6f675d";
  }

  async function api(path, opts) {
    const res = await fetch(path, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const detail = data.detail;
      throw new Error(typeof detail === "string" ? detail : (data.error || res.statusText));
    }
    return data;
  }

  function sizeLabels(g) {
    return (g.sizes || []).map((s) => (typeof s === "string" ? s : s.label)).filter(Boolean);
  }

  function filtered() {
    if (category === "all") return catalog;
    return catalog.filter((g) => (g.category || "digər") === category);
  }

  function setSessionUi(active) {
    els.bar.hidden = !active;
    els.shotBtn.disabled = !active || busy;
    els.videoBtn.disabled = !active || busy;
    els.pauseBtn.disabled = !active || busy;
    els.endBtn.disabled = !active || busy;
    const needSize = selected && sizeLabels(selected).length > 0 && !selectedSize;
    els.buyBtn.disabled = !active || busy || needSize;
    els.buyBtn.textContent = selected ? `Al · ${money(selected)}` : "Al";
    els.pauseBtn.textContent = mirrorPaused ? "Davam et" : "Pauza";
  }

  function renderCategories() {
    const cats = [...new Set(catalog.map((g) => g.category).filter(Boolean))].sort();
    if (cats.length < 2) {
      els.categories.hidden = true;
      return;
    }
    els.categories.hidden = false;
    els.categories.innerHTML = "";
    const all = document.createElement("button");
    all.type = "button";
    all.textContent = "Hamısı";
    all.className = category === "all" ? "active" : "";
    all.onclick = () => { category = "all"; render(); };
    els.categories.appendChild(all);
    for (const c of cats) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = c;
      b.className = category === c ? "active" : "";
      b.onclick = () => { category = c; render(); };
      els.categories.appendChild(b);
    }
  }

  function openDetail(g) {
    selected = g;
    const sizes = sizeLabels(g);
    selectedSize = sizes[0] || "";
    els.detailImg.src = g.thumb || g.image || "";
    els.detailName.textContent = g.name || "Məhsul";
    els.detailPrice.textContent = money(g);
    els.sizes.innerHTML = "";
    for (const s of sizes) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = s;
      b.className = s === selectedSize ? "active" : "";
      b.onclick = () => {
        selectedSize = s;
        [...els.sizes.children].forEach((el) => {
          el.classList.toggle("active", el.textContent === selectedSize);
        });
        setSessionUi(true);
      };
      els.sizes.appendChild(b);
    }
    els.detail.hidden = false;
    els.bar.hidden = true;
    renderCards();
  }

  function closeDetail() {
    els.detail.hidden = true;
    setSessionUi(!!selected);
  }

  function renderCards() {
    const items = filtered();
    els.grid.innerHTML = "";
    els.empty.hidden = items.length > 0;
    for (const g of items) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "card" + (selected && selected.id === g.id ? " active" : "");
      b.innerHTML = `
        <img src="${g.thumb || g.image || ""}" alt="" loading="lazy" />
        <div class="meta">
          <b>${g.name || "Məhsul"}</b>
          <span>${money(g)}</span>
        </div>`;
      b.onclick = () => openDetail(g);
      els.grid.appendChild(b);
    }
  }

  function render() {
    renderCategories();
    renderCards();
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async function waitForMedia(kind, waitMs) {
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 700));
      const st = await api(`/v1/mirror/pair/${encodeURIComponent(token)}`);
      syncMirror(st);
      if (st.has_media && (!kind || st.media_kind === kind || (kind === "photo" && st.has_shot))) {
        const res = await fetch(`/v1/mirror/pair/${encodeURIComponent(token)}/media`);
        if (res.ok) return { blob: await res.blob(), mime: res.headers.get("content-type") || "" };
      }
    }
    return null;
  }

  function syncMirror(st) {
    mirrorPaused = !!st.mirror_paused;
    if (st.mirror_timer_sec != null && st.mirror_live) {
      els.timer.hidden = false;
      els.timer.textContent = String(st.mirror_timer_sec);
    } else {
      els.timer.hidden = true;
    }
    if (selected) setSessionUi(true);
  }

  async function showPoseCountdown(seconds = 3) {
    for (let n = seconds; n >= 1; n--) {
      els.barNote.textContent = `Güzgüyə bax — ${n}`;
      toast(`Poz ver: ${n}`);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }

  async function requestCapture(kind) {
    if (!selected || busy) return;
    busy = true;
    setSessionUi(true);
    try {
      await api(`/v1/mirror/pair/${encodeURIComponent(token)}/capture`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind }),
      });
      // Mirror also counts 3-2-1 on the big screen before capture.
      await showPoseCountdown(3);
      els.barNote.textContent = kind === "video" ? "Video yazılır (~4 san)…" : "Çəkilir…";
      const got = await waitForMedia(kind, kind === "video" ? 22000 : 20000);
      if (!got) throw new Error(kind === "video" ? "Video hazır olmadı" : "Şəkil hazır olmadı");
      const ext = kind === "video" || got.mime.startsWith("video/") ? "webm" : "jpg";
      downloadBlob(got.blob, `vitrin-${Date.now()}.${ext}`);
      els.barNote.textContent = kind === "video" ? "Video endirildi" : "Şəkil endirildi";
      toast(kind === "video" ? "Video telefonuna endirildi" : "Şəkil telefonuna endirildi");
    } catch (e) {
      els.barNote.textContent = e.message || "Xəta";
      toast(e.message || "Alınmadı");
    } finally {
      busy = false;
      setSessionUi(true);
    }
  }

  async function sendControl(action) {
    if (busy) return;
    busy = true;
    setSessionUi(true);
    try {
      const st = await api(`/v1/mirror/pair/${encodeURIComponent(token)}/control`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (action === "end") {
        selected = null;
        selectedSize = "";
        els.bar.hidden = true;
        els.barNote.textContent = "";
        els.timer.hidden = true;
        setStatus("Bitdi — yenidən paltar seç", true);
        renderCards();
        toast("Sessiya bitdi");
      } else {
        mirrorPaused = action === "pause" ? true : action === "resume" ? false : mirrorPaused;
        els.barNote.textContent = mirrorPaused ? "Pauza" : "Davam edir";
        syncMirror(st);
        toast(mirrorPaused ? "Pauza" : "Davam");
      }
    } catch (e) {
      toast(e.message || "İdarə alınmadı");
    } finally {
      busy = false;
      setSessionUi(!!selected);
    }
  }

  els.applyBtn.addEventListener("click", async () => {
    if (!selected) return;
    els.applyBtn.disabled = true;
    try {
      await api(`/v1/mirror/pair/${encodeURIComponent(token)}/select`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ garment: selected.id, size: selectedSize || null }),
      });
      toast("Güzgüdə göstərilir");
      setStatus("Qoşulub", true);
      closeDetail();
      els.barNote.textContent = selected.name || "";
      setSessionUi(true);
    } catch (e) {
      toast(e.message || "Seçim alınmadı");
      setStatus("Yenidən QR oxut", false);
    } finally {
      els.applyBtn.disabled = false;
    }
  });

  els.shotBtn.addEventListener("click", () => requestCapture("photo"));
  els.videoBtn.addEventListener("click", () => requestCapture("video"));
  els.pauseBtn.addEventListener("click", () => sendControl(mirrorPaused ? "resume" : "pause"));
  els.endBtn.addEventListener("click", () => sendControl("end"));

  els.buyBtn.addEventListener("click", async () => {
    if (!selected || busy) return;
    const sizes = sizeLabels(selected);
    if (sizes.length && !selectedSize) {
      toast("Əvvəl ölçü seçin");
      openDetail(selected);
      return;
    }
    busy = true;
    setSessionUi(true);
    els.barNote.textContent = "Ödəniş hazırlanır…";
    try {
      const order = await api(`/v1/mirror/pair/${encodeURIComponent(token)}/order`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ size: selectedSize || null }),
      });
      const payUrl = order.payUrl || `/pay/${order.id}`;
      els.barNote.textContent = "Ödənişə keçilir…";
      location.href = payUrl;
    } catch (e) {
      els.barNote.textContent = e.message || "Xəta";
      toast(e.message || "Sifariş alınmadı");
      busy = false;
      setSessionUi(true);
    }
  });

  document.addEventListener("click", (e) => {
    if (!els.detail.hidden && !els.detail.contains(e.target) && !e.target.closest(".card")) {
      closeDetail();
    }
  });

  async function pollMirror() {
    if (!token || !selected) return;
    try {
      const st = await api(`/v1/mirror/pair/${encodeURIComponent(token)}`);
      syncMirror(st);
    } catch { /* ignore transient */ }
  }

  async function boot() {
    if (!token) {
      setStatus("Kod yoxdur", false);
      els.hint.textContent = "Güzgüdəki QR kodu oxut.";
      return;
    }
    try {
      const data = await api(`/v1/mirror/pair/${encodeURIComponent(token)}`);
      catalog = Array.isArray(data.garments) ? data.garments : [];
      els.storeName.textContent = data.store_name || "Mağaza";
      setStatus("Qoşulub", true);
      syncMirror(data);
      render();
      if (!catalog.length) els.empty.hidden = false;
      setInterval(pollMirror, 1500);
    } catch (e) {
      setStatus("Kod etibarsız", false);
      els.hint.textContent = e.message || "Yenidən QR oxut.";
    }
  }

  boot();
})();
