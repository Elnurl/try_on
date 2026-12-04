(() => {
  const params = new URLSearchParams(location.search);
  const token = (params.get("pair") || params.get("code") || "").trim();
  const storeNameEl = document.getElementById("storeName");
  const statusEl = document.getElementById("status");
  const hintEl = document.getElementById("hint");
  const categoriesEl = document.getElementById("categories");
  const gridEl = document.getElementById("grid");
  const emptyEl = document.getElementById("empty");
  const detailEl = document.getElementById("detail");
  const detailImg = document.getElementById("detailImg");
  const detailName = document.getElementById("detailName");
  const detailPrice = document.getElementById("detailPrice");
  const sizesEl = document.getElementById("sizes");
  const applyBtn = document.getElementById("applyBtn");
  const barEl = document.getElementById("bar");
  const shotBtn = document.getElementById("shotBtn");
  const barNote = document.getElementById("barNote");
  const toastEl = document.getElementById("toast");

  let catalog = [];
  let selected = null;
  let selectedSize = "";
  let category = "all";
  let toastTimer = 0;

  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, 2200);
  }

  function money(g) {
    if (g == null || g.price == null || g.price === "") return "";
    const v = Number(g.price);
    if (!Number.isFinite(v)) return String(g.price);
    const cur = g.currency === "AZN" || !g.currency ? "₼" : g.currency;
    return `${v.toFixed(2).replace(/\.00$/, "")} ${cur}`;
  }

  function setStatus(text, ok) {
    statusEl.textContent = text;
    statusEl.style.color = ok ? "#1f7a3a" : "#6f675d";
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

  function renderCategories() {
    const cats = [...new Set(catalog.map((g) => g.category).filter(Boolean))].sort();
    if (cats.length < 2) {
      categoriesEl.hidden = true;
      return;
    }
    categoriesEl.hidden = false;
    categoriesEl.innerHTML = "";
    const all = document.createElement("button");
    all.type = "button";
    all.textContent = "Hamısı";
    all.className = category === "all" ? "active" : "";
    all.onclick = () => { category = "all"; render(); };
    categoriesEl.appendChild(all);
    for (const c of cats) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = c;
      b.className = category === c ? "active" : "";
      b.onclick = () => { category = c; render(); };
      categoriesEl.appendChild(b);
    }
  }

  function openDetail(g) {
    selected = g;
    const sizes = sizeLabels(g);
    selectedSize = sizes[0] || "";
    detailImg.src = g.thumb || g.image || "";
    detailName.textContent = g.name || "Məhsul";
    detailPrice.textContent = money(g);
    sizesEl.innerHTML = "";
    for (const s of sizes) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = s;
      b.className = s === selectedSize ? "active" : "";
      b.onclick = () => {
        selectedSize = s;
        [...sizesEl.children].forEach((el) => {
          el.classList.toggle("active", el.textContent === selectedSize);
        });
      };
      sizesEl.appendChild(b);
    }
    detailEl.hidden = false;
    barEl.hidden = true;
    renderCards();
  }

  function closeDetail() {
    detailEl.hidden = true;
    barEl.hidden = !selected;
  }

  function renderCards() {
    const items = filtered();
    gridEl.innerHTML = "";
    emptyEl.hidden = items.length > 0;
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
      gridEl.appendChild(b);
    }
  }

  function render() {
    renderCategories();
    renderCards();
  }

  applyBtn.addEventListener("click", async () => {
    if (!selected) return;
    applyBtn.disabled = true;
    try {
      await api(`/v1/mirror/pair/${encodeURIComponent(token)}/select`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          garment: selected.id,
          size: selectedSize || null,
        }),
      });
      toast("Güzgüdə göstərilir");
      setStatus("Qoşulub", true);
      closeDetail();
      barEl.hidden = false;
      shotBtn.disabled = false;
      barNote.textContent = selected.name || "";
    } catch (e) {
      toast(e.message || "Seçim alınmadı");
      setStatus("Yenidən QR oxut", false);
    } finally {
      applyBtn.disabled = false;
    }
  });

  shotBtn.addEventListener("click", async () => {
    shotBtn.disabled = true;
    barNote.textContent = "Şəkil gözlənilir…";
    try {
      await api(`/v1/mirror/pair/${encodeURIComponent(token)}/capture`, { method: "POST" });
      const deadline = Date.now() + 25000;
      let blob = null;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 700));
        const st = await api(`/v1/mirror/pair/${encodeURIComponent(token)}`);
        if (st.has_shot) {
          const shot = await fetch(`/v1/mirror/pair/${encodeURIComponent(token)}/shot.jpg`);
          if (shot.ok) {
            blob = await shot.blob();
            break;
          }
        }
      }
      if (!blob) throw new Error("Şəkil hazır olmadı");
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `vitrin-${Date.now()}.jpg`;
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      barNote.textContent = "Şəkil endirildi";
      toast("Şəkil telefonuna endirildi");
    } catch (e) {
      barNote.textContent = e.message || "Xəta";
      toast(e.message || "Şəkil alınmadı");
    } finally {
      shotBtn.disabled = false;
    }
  });

  document.addEventListener("click", (e) => {
    if (!detailEl.hidden && !detailEl.contains(e.target) && !e.target.closest(".card")) {
      closeDetail();
    }
  });

  async function boot() {
    if (!token) {
      setStatus("Kod yoxdur", false);
      hintEl.textContent = "Güzgüdəki QR kodu oxut.";
      return;
    }
    try {
      const data = await api(`/v1/mirror/pair/${encodeURIComponent(token)}`);
      catalog = Array.isArray(data.garments) ? data.garments : [];
      storeNameEl.textContent = data.store_name || "Mağaza";
      setStatus("Qoşulub", true);
      render();
      if (!catalog.length) emptyEl.hidden = false;
    } catch (e) {
      setStatus("Kod etibarsız", false);
      hintEl.textContent = e.message || "Yenidən QR oxut.";
    }
  }

  boot();
})();
