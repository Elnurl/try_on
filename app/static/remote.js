(() => {
  const params = new URLSearchParams(location.search);
  const token = (params.get("pair") || params.get("code") || "").trim();
  const addId = (params.get("add") || "").trim();
  let storeId = (params.get("store") || "").trim();

  const els = {
    storeName: document.getElementById("storeName"),
    status: document.getElementById("status"),
    timer: document.getElementById("timer"),
    hint: document.getElementById("hint"),
    demoAdd: document.getElementById("demoAdd"),
    demoAddForm: document.getElementById("demoAddForm"),
    demoImage: document.getElementById("demoImage"),
    demoPhotoLabel: document.getElementById("demoPhotoLabel"),
    demoPreview: document.getElementById("demoPreview"),
    demoName: document.getElementById("demoName"),
    demoAddBtn: document.getElementById("demoAddBtn"),
    demoError: document.getElementById("demoError"),
    picksSection: document.getElementById("picksSection"),
    picksList: document.getElementById("picksList"),
    picksEmpty: document.getElementById("picksEmpty"),
    clearPicks: document.getElementById("clearPicks"),
    connectBox: document.getElementById("connectBox"),
    connectText: document.getElementById("connectText"),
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
  let paired = false;

  function pickKey(store) {
    return `vitrin.picks.${store || "_"}`;
  }

  function loadPicks(store) {
    try {
      const raw = JSON.parse(localStorage.getItem(pickKey(store)) || "[]");
      return Array.isArray(raw) ? raw.filter((x) => x && x.id) : [];
    } catch {
      return [];
    }
  }

  function savePicks(store, picks) {
    localStorage.setItem(pickKey(store), JSON.stringify(picks.slice(0, 20)));
  }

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

  function renderPicks() {
    if (!storeId) {
      els.picksSection.hidden = true;
      return;
    }
    const picks = loadPicks(storeId);
    els.picksSection.hidden = false;
    els.clearPicks.hidden = picks.length === 0;
    els.picksEmpty.hidden = picks.length > 0;
    els.picksList.innerHTML = "";
    for (const g of picks) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "pick" + (selected && selected.id === g.id ? " active" : "");
      row.innerHTML = `
        <img src="${g.thumb || g.image || ""}" alt="" />
        <span class="pick-meta"><b>${g.name || "Məhsul"}</b><small>${money(g)}</small></span>
        <span class="pick-action">${paired ? "Göstər" : "Seçilib"}</span>`;
      row.onclick = async () => {
        selected = catalog.find((x) => x.id === g.id) || g;
        const sizes = sizeLabels(selected);
        selectedSize = sizes[0] || "";
        renderPicks();
        if (paired) {
          await pushToMirror(selected);
        } else {
          toast("Güzgüdəki QR-ı oxut");
        }
      };
      els.picksList.appendChild(row);
    }
    els.connectBox.hidden = paired || picks.length === 0;
  }

  function addPick(g) {
    if (!storeId || !g?.id) return;
    const picks = loadPicks(storeId).filter((x) => x.id !== g.id);
    picks.unshift({
      id: g.id,
      name: g.name,
      price: g.price,
      currency: g.currency,
      thumb: g.thumb,
      image: g.image,
      sizes: g.sizes,
    });
    savePicks(storeId, picks);
    selected = g;
    const sizes = sizeLabels(g);
    selectedSize = sizes[0] || "";
  }

  function filtered() {
    if (category === "all") return catalog;
    return catalog.filter((g) => (g.category || "digər") === category);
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
        setSessionUi(paired);
      };
      els.sizes.appendChild(b);
    }
    els.applyBtn.textContent = paired ? "Güzgüdə göstər" : "Seçdiklərimə əlavə et";
    els.detail.hidden = false;
    if (paired) els.bar.hidden = true;
    renderCards();
  }

  function closeDetail() {
    els.detail.hidden = true;
    setSessionUi(paired && !!selected);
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

  function isDemoStore() {
    return (storeId || "").trim().toLowerCase() === "demo-geyim";
  }

  function syncDemoAdd() {
    if (!els.demoAdd) return;
    els.demoAdd.hidden = !isDemoStore();
  }

  function render() {
    syncDemoAdd();
    renderCategories();
    renderCards();
    renderPicks();
  }

  if (els.demoImage) {
    els.demoImage.addEventListener("change", () => {
      const file = els.demoImage.files && els.demoImage.files[0];
      if (!file) {
        els.demoPreview.hidden = true;
        els.demoPreview.removeAttribute("src");
        els.demoPhotoLabel.textContent = "Qalereyadan şəkil seç";
        return;
      }
      els.demoPhotoLabel.textContent = file.name || "Şəkil seçildi";
      els.demoPreview.src = URL.createObjectURL(file);
      els.demoPreview.hidden = false;
    });
  }

  if (els.demoAddForm) {
    els.demoAddForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!isDemoStore()) return;
      const file = els.demoImage.files && els.demoImage.files[0];
      els.demoError.hidden = true;
      if (!file) {
        els.demoError.textContent = "Qalereyadan geyim şəkli seçin.";
        els.demoError.hidden = false;
        return;
      }
      els.demoAddBtn.disabled = true;
      els.demoAddBtn.textContent = "Sistemə düşür…";
      try {
        const fd = new FormData();
        fd.append("image", file);
        fd.append("name", (els.demoName.value || "").trim());
        const garment = await api(`/v1/public/stores/${encodeURIComponent(storeId)}/demo-garments`, {
          method: "POST",
          body: fd,
        });
        await loadCatalogForStore(storeId);
        addPick(garment);
        render();
        els.demoAddForm.reset();
        els.demoPreview.hidden = true;
        els.demoPhotoLabel.textContent = "Qalereyadan şəkil seç";
        toast(`${garment.name} sistemə düşdü`);
        if (paired) {
          await pushToMirror(garment);
        } else {
          els.hint.textContent = "Geyimin hazırdır. Güzgüdəki QR-ı oxut — üzərində görəcəksən.";
          setStatus("Güzgü QR gözlənilir", true);
        }
      } catch (e) {
        els.demoError.textContent = e.message || "Yüklənmədi";
        els.demoError.hidden = false;
      } finally {
        els.demoAddBtn.disabled = false;
        els.demoAddBtn.textContent = "Sistemə əlavə et";
      }
    });
  }

  async function pushToMirror(g) {
    if (!token || !g) return;
    await api(`/v1/mirror/pair/${encodeURIComponent(token)}/select`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ garment: g.id, size: selectedSize || null }),
    });
    els.barNote.textContent = g.name || "";
    setSessionUi(true);
    toast("Güzgüdə göstərilir");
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
    if (paired && selected) setSessionUi(true);
  }

  async function showPoseCountdown(seconds = 3) {
    for (let n = seconds; n >= 1; n--) {
      els.barNote.textContent = `Güzgüyə bax — ${n}`;
      toast(`Poz ver: ${n}`);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }

  async function requestCapture(kind) {
    if (!selected || busy || !paired) return;
    busy = true;
    setSessionUi(true);
    try {
      await api(`/v1/mirror/pair/${encodeURIComponent(token)}/capture`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind }),
      });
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
    if (busy || !paired) return;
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
        renderPicks();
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
      setSessionUi(paired && !!selected);
    }
  }

  els.applyBtn.addEventListener("click", async () => {
    if (!selected) return;
    els.applyBtn.disabled = true;
    try {
      addPick(selected);
      renderPicks();
      if (paired) {
        await pushToMirror(selected);
        closeDetail();
      } else {
        closeDetail();
        toast("Seçdiklərimə əlavə olundu");
        setStatus("Güzgü QR gözlənilir", true);
      }
    } catch (e) {
      toast(e.message || "Alınmadı");
    } finally {
      els.applyBtn.disabled = false;
    }
  });

  els.clearPicks.addEventListener("click", () => {
    if (!storeId) return;
    savePicks(storeId, []);
    if (!paired) selected = null;
    renderPicks();
    toast("Seçdiklərim təmizləndi");
  });

  els.shotBtn.addEventListener("click", () => requestCapture("photo"));
  els.videoBtn.addEventListener("click", () => requestCapture("video"));
  els.pauseBtn.addEventListener("click", () => sendControl(mirrorPaused ? "resume" : "pause"));
  els.endBtn.addEventListener("click", () => sendControl("end"));

  els.buyBtn.addEventListener("click", async () => {
    if (!selected || busy || !paired) return;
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
      location.href = order.payUrl || `/pay/${order.id}`;
    } catch (e) {
      els.barNote.textContent = e.message || "Xəta";
      toast(e.message || "Sifariş alınmadı");
      busy = false;
      setSessionUi(true);
    }
  });

  document.addEventListener("click", (e) => {
    if (!els.detail.hidden && !els.detail.contains(e.target) && !e.target.closest(".card") && !e.target.closest(".pick")) {
      closeDetail();
    }
  });

  async function pollMirror() {
    if (!token || !paired) return;
    try {
      const st = await api(`/v1/mirror/pair/${encodeURIComponent(token)}`);
      syncMirror(st);
    } catch { /* ignore */ }
  }

  async function loadCatalogForStore(store) {
    const data = await api(`/v1/stores/${encodeURIComponent(store)}/garments`);
    catalog = Array.isArray(data.garments) ? data.garments : [];
    els.storeName.textContent = data.name || store;
    return data;
  }

  async function bootPickOnly() {
    if (!storeId) {
      setStatus("Mağaza yoxdur", false);
      els.hint.textContent = "Paltarın QR-ını və ya güzgüdəki QR-ı oxut.";
      return;
    }
    syncDemoAdd();
    try {
      await loadCatalogForStore(storeId);
      if (addId) {
        const g = catalog.find((x) => x.id === addId);
        if (g) {
          addPick(g);
          toast(`${g.name} — Seçdiklərimə düşdü`);
        } else {
          toast("Bu paltar vitrində tapılmadı");
        }
        // Clean add= from URL so refresh doesn't re-toast awkwardly
        const clean = new URL(location.href);
        clean.searchParams.delete("add");
        history.replaceState({}, "", clean.pathname + "?" + clean.searchParams.toString());
      }
      setStatus("Seçilib", true);
      els.hint.textContent = "Seçdiklərim hazırdır. Güzgüyə yaxınlaşıb ekrandakı QR-ı oxut.";
      els.connectText.textContent = "İndi güzgüyə yaxınlaş və ekrandakı QR-ı oxut — seçdiyin paltar güzgüdə açılacaq.";
      render();
      if (!catalog.length) els.empty.hidden = false;
    } catch (e) {
      setStatus("Xəta", false);
      els.hint.textContent = e.message || "Yenidən QR oxut.";
    }
  }

  async function bootPaired() {
    try {
      const data = await api(`/v1/mirror/pair/${encodeURIComponent(token)}`);
      paired = true;
      storeId = data.store || storeId;
      syncDemoAdd();
      catalog = Array.isArray(data.garments) ? data.garments : [];
      els.storeName.textContent = data.store_name || storeId || "Mağaza";
      setStatus("Güzgü qoşulub", true);
      els.hint.textContent = "Seçdiyin paltar güzgüdə görünür. Şəkil/video çək və ya Al.";
      els.connectBox.hidden = true;
      syncMirror(data);

      const picks = loadPicks(storeId);
      if (addId) {
        const g = catalog.find((x) => x.id === addId);
        if (g) addPick(g);
      }
      const active =
        (addId && catalog.find((x) => x.id === addId)) ||
        (picks[0] && (catalog.find((x) => x.id === picks[0].id) || picks[0])) ||
        null;
      if (active) {
        selected = active;
        selectedSize = sizeLabels(active)[0] || "";
        await pushToMirror(active);
      }
      render();
      if (!catalog.length) els.empty.hidden = false;
      setInterval(pollMirror, 1500);
    } catch (e) {
      setStatus("Kod etibarsız", false);
      els.hint.textContent = e.message || "Yenidən güzgü QR oxut.";
    }
  }

  if (token) bootPaired();
  else bootPickOnly();
})();
