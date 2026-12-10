"use strict";

(function () {
  const TOKEN_KEY = "vitrin.partners.token";
  const SESSION_KEY = "vitrin.partners.session";

  const $ = (id) => document.getElementById(id);

  const els = {
    loginScreen: $("loginScreen"),
    loginForm: $("loginForm"),
    storeId: $("storeId"),
    password: $("password"),
    loginBtn: $("loginBtn"),
    loginError: $("loginError"),
    appShell: $("appShell"),
    sidebar: $("sidebar"),
    sidebarBackdrop: $("sidebarBackdrop"),
    mobileMenuBtn: $("mobileMenuBtn"),
    logoutBtn: $("logoutBtn"),
    sidebarStoreName: $("sidebarStoreName"),
    sidebarAvatar: $("sidebarAvatar"),
    navProductCount: $("navProductCount"),
    vitrinReturnLink: $("vitrinReturnLink"),
    kpiTotal: $("kpiTotal"),
    kpiActive: $("kpiActive"),
    kpiDraft: $("kpiDraft"),
    kpiPending: $("kpiPending"),
    kpiRejected: $("kpiRejected"),
    vitrinLinkPanel: $("vitrinLinkPanel"),
    vitrinLinkNote: $("vitrinLinkNote"),
    vitrinLinkRow: $("vitrinLinkRow"),
    vitrinLinkInput: $("vitrinLinkInput"),
    copyVitrinBtn: $("copyVitrinBtn"),
    openVitrinBtn: $("openVitrinBtn"),
    recentList: $("recentList"),
    recentEmpty: $("recentEmpty"),
    productSearch: $("productSearch"),
    productsError: $("productsError"),
    productsBody: $("productsBody"),
    productsEmpty: $("productsEmpty"),
    openBulkBtn: $("openBulkBtn"),
    openNewProductBtn: $("openNewProductBtn"),
    productModal: $("productModal"),
    bulkModal: $("bulkModal"),
    toast: $("toast"),
    buyEnabledToggle: $("buyEnabledToggle"),
    whatsappInput: $("whatsappInput"),
    storeNameInput: $("storeNameInput"),
    taglineInput: $("taglineInput"),
    logoUrlInput: $("logoUrlInput"),
    instagramInput: $("instagramInput"),
    websiteInput: $("websiteInput"),
    applyLogoBtn: $("applyLogoBtn"),
    clearLogoBtn: $("clearLogoBtn"),
    logoPreviewFallback: $("logoPreviewFallback"),
    logoPreviewImg: $("logoPreviewImg"),
    saveSettingsBtn: $("saveSettingsBtn"),
    settingsError: $("settingsError"),
    themeBg: $("themeBg"),
    themeCard: $("themeCard"),
    themeText: $("themeText"),
    themeAccent: $("themeAccent"),
    themeBgPicker: $("themeBgPicker"),
    themeCardPicker: $("themeCardPicker"),
    themeTextPicker: $("themeTextPicker"),
    themeAccentPicker: $("themeAccentPicker"),
    themeFont: $("themeFont"),
    themeOverlay: $("themeOverlay"),
    overlayLabel: $("overlayLabel"),
    themeHeroUrl: $("themeHeroUrl"),
    uploadForm: $("uploadForm"),
    uploadBtn: $("uploadBtn"),
    uploadError: $("uploadError"),
    prodName: $("prodName"),
    prodSku: $("prodSku"),
    prodCategory: $("prodCategory"),
    prodStatus: $("prodStatus"),
    prodPrice: $("prodPrice"),
    prodStock: $("prodStock"),
    prodBrand: $("prodBrand"),
    prodColor: $("prodColor"),
    prodMaterial: $("prodMaterial"),
    prodGender: $("prodGender"),
    prodSize: $("prodSize"),
    prodUrl: $("prodUrl"),
    prodPhotos: $("prodPhotos"),
    photoPreviewRow: $("photoPreviewRow"),
    overviewHello: $("overviewHello"),
    mobileVitrinChip: $("mobileVitrinChip"),
    mobileStoreChip: $("mobileStoreChip"),
    mobileStoreName: $("mobileStoreName"),
    mobileProductsHead: $("mobileProductsHead"),
    mobileHeadStoreName: $("mobileHeadStoreName"),
    mobileStoreIcon: $("mobileStoreIcon"),
    mobileProductPill: $("mobileProductPill"),
    kpiTotalM: $("kpiTotalM"),
    kpiActiveM: $("kpiActiveM"),
    kpiDraftM: $("kpiDraftM"),
    kpiPendingM: $("kpiPendingM"),
    kpiRejectedM: $("kpiRejectedM"),
    openBulkBtnMobile: $("openBulkBtnMobile"),
    openNewProductBtnMobile: $("openNewProductBtnMobile"),
  };

  let token = sessionStorage.getItem(TOKEN_KEY) || "";
  let session = readSession();
  let productsCache = [];
  let toastTimer = 0;
  let currentView = "overview";
  let selectedSkin = "minimal";

  function readSession() {
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function saveAuth(payload) {
    token = payload.token || token || "";
    session = {
      storeId: payload.storeId || "",
      name: payload.name || "",
      plan: payload.plan || "",
      slug: payload.slug || "",
      buyEnabled: !!payload.buyEnabled,
      whatsapp: payload.whatsapp || "",
      tagline: payload.tagline || "",
      logoUrl: payload.logoUrl || "",
      instagram: payload.instagram || "",
      website: payload.website || "",
      theme: payload.theme || {},
    };
    sessionStorage.setItem(TOKEN_KEY, token);
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
  }

  function clearAuth() {
    token = "";
    session = null;
    productsCache = [];
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(SESSION_KEY);
  }

  function showToast(message) {
    els.toast.textContent = message;
    els.toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove("show"), 2200);
  }

  function absoluteUrl(url) {
    if (!url) return "";
    try {
      return new URL(url, location.origin).href;
    } catch {
      return String(url);
    }
  }

  async function api(path, options = {}) {
    const headers = Object.assign({ Accept: "application/json" }, options.headers || {});
    const isForm = typeof FormData !== "undefined" && options.body instanceof FormData;
    if (options.body && !isForm && !headers["Content-Type"]) {
      headers["Content-Type"] = "application/json";
    }
    if (token) headers.Authorization = `Bearer ${token}`;

    let res;
    try {
      res = await fetch(path, Object.assign({}, options, { headers }));
    } catch (err) {
      const error = new Error("Şəbəkə xətası — yenidən yoxlayın.");
      error.cause = err;
      error.status = 0;
      throw error;
    }

    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { detail: text };
      }
    }

    if (!res.ok) {
      const detail =
        (data && (data.detail || data.message || data.error)) ||
        (res.status === 401
          ? "Giriş uğursuz — ID və ya parol səhvdir."
          : `Xəta (${res.status})`);
      const error = new Error(typeof detail === "string" ? detail : "Sorğu uğursuz oldu.");
      error.status = res.status;
      error.data = data;
      throw error;
    }

    return data;
  }

  function setLoggedIn(loggedIn) {
    if (!loggedIn) {
      clearAuth();
      location.replace("/partners/login");
      return;
    }
    if (els.loginScreen) els.loginScreen.hidden = true;
    els.appShell.hidden = false;
  }

  function openSidebar() {
    els.sidebar.classList.add("is-open");
    els.sidebarBackdrop.hidden = false;
  }

  function closeSidebar() {
    els.sidebar.classList.remove("is-open");
    els.sidebarBackdrop.hidden = true;
  }

  function setView(name) {
    currentView = name || "overview";
    document.querySelectorAll(".view").forEach((view) => {
      const match = view.dataset.view === currentView;
      view.hidden = !match;
      view.classList.toggle("is-active", match);
    });
    document.querySelectorAll(".seller-nav-item[data-nav], .seller-top-nav-item[data-nav]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.nav === currentView);
    });
    if (els.mobileVitrinChip) {
      els.mobileVitrinChip.hidden = !(currentView === "overview" && session && session.slug);
    }
    if (els.mobileStoreChip) els.mobileStoreChip.hidden = currentView !== "settings";
    if (els.mobileStoreName) {
      els.mobileStoreName.hidden = currentView !== "orders";
      els.mobileStoreName.textContent = (session && session.name) || "";
    }
    if (els.mobileProductsHead) els.mobileProductsHead.hidden = currentView !== "products";
    closeSidebar();
  }

  function statusLabel(status) {
    if (status === "pending") return "Yoxlamada";
    if (status === "approved") return "Təsdiqləndi";
    if (status === "rejected") return "Rədd";
    return status || "—";
  }

  function categoryLabel(cat) {
    if (cat === "saat") return "Saat";
    if (cat === "eynek") return "Eynək";
    if (cat === "other") return "Digər";
    return cat || "—";
  }

  function formatPrice(price) {
    if (price == null || price === "") return "—";
    const num = typeof price === "number" ? price : Number(String(price).replace(",", "."));
    if (!Number.isFinite(num)) return String(price);
    return `${num} AZN`;
  }

  function initialOf(name) {
    return ((name || "V").trim().charAt(0) || "V").toUpperCase();
  }

  function renderSidebar(sess) {
    const name = (sess && sess.name) || "Mağaza";
    els.sidebarStoreName.textContent = name;
    if (els.overviewHello) els.overviewHello.textContent = `Salam, ${name}`;
    if (els.mobileHeadStoreName) els.mobileHeadStoreName.textContent = name;
    els.sidebarAvatar.textContent = initialOf(name);
    els.sidebarAvatar.classList.remove("has-logo", "store-avatar--logo");
    els.sidebarAvatar.querySelectorAll("img").forEach((n) => n.remove());
    if (els.mobileStoreIcon) {
      els.mobileStoreIcon.innerHTML = "";
      els.mobileStoreIcon.textContent = "⌚";
    }
    if (sess && sess.logoUrl) {
      const img = document.createElement("img");
      img.src = absoluteUrl(sess.logoUrl);
      img.alt = "";
      img.addEventListener("error", () => {
        img.remove();
        els.sidebarAvatar.classList.remove("has-logo", "store-avatar--logo");
        els.sidebarAvatar.textContent = initialOf(name);
      });
      els.sidebarAvatar.textContent = "";
      els.sidebarAvatar.classList.add("has-logo", "store-avatar--logo");
      els.sidebarAvatar.appendChild(img);
      if (els.mobileStoreIcon) {
        const mImg = img.cloneNode(true);
        els.mobileStoreIcon.textContent = "";
        els.mobileStoreIcon.appendChild(mImg);
      }
    }

    if (sess && sess.plan === "vitrin" && sess.slug) {
      const href = `/s/${encodeURIComponent(sess.slug)}`;
      els.vitrinReturnLink.href = href;
      if (els.mobileVitrinChip) els.mobileVitrinChip.href = href;
    } else {
      els.vitrinReturnLink.href = "/";
      if (els.mobileVitrinChip) els.mobileVitrinChip.href = "/";
    }
  }

  function renderVitrinLink(sess) {
    const plan = (sess && sess.plan) || "";
    if (plan === "vitrin" && sess.slug) {
      const href = absoluteUrl(`/s/${encodeURIComponent(sess.slug)}`);
      els.vitrinLinkNote.textContent =
        "Bu link müştərilərə göndərilir. Dizaynlı vitrin səhifəsi açıqdır — yalnız təsdiqlənmiş məhsullar görünür.";
      els.vitrinLinkInput.value = href;
      els.openVitrinBtn.href = href;
      els.vitrinLinkRow.hidden = false;
      els.copyVitrinBtn.hidden = false;
      els.openVitrinBtn.hidden = false;
      return;
    }

    els.vitrinLinkNote.textContent =
      "Planınız VTO-dur: dizaynlı mağaza yoxdur. Təsdiqlənmiş məhsulların sınama linkləri və QR-ları «Məhsullar» bölməsindədir.";
    els.vitrinLinkInput.value = "";
    els.vitrinLinkRow.hidden = true;
  }

  function syncColorPair(textEl, pickerEl) {
    const syncFromText = () => {
      let v = (textEl.value || "").trim();
      if (v && !v.startsWith("#")) v = `#${v}`;
      textEl.value = v;
      if (/^#[0-9a-fA-F]{6}$/.test(v)) pickerEl.value = v;
    };
    const syncFromPicker = () => {
      textEl.value = pickerEl.value;
    };
    textEl.addEventListener("change", syncFromText);
    textEl.addEventListener("blur", syncFromText);
    pickerEl.addEventListener("input", syncFromPicker);
  }

  function setSkin(skin) {
    selectedSkin = skin || "minimal";
    document.querySelectorAll(".skin-pill").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.skin === selectedSkin);
    });
  }

  function renderLogoPreview(url, name) {
    els.logoPreviewFallback.textContent = initialOf(name);
    if (url) {
      els.logoPreviewImg.src = absoluteUrl(url);
      els.logoPreviewImg.hidden = false;
      els.logoPreviewImg.onerror = () => {
        els.logoPreviewImg.hidden = true;
      };
    } else {
      els.logoPreviewImg.removeAttribute("src");
      els.logoPreviewImg.hidden = true;
    }
  }

  function renderSettings(sess) {
    if (!sess) return;
    els.buyEnabledToggle.checked = !!sess.buyEnabled;
    els.whatsappInput.value = sess.whatsapp || "";
    els.storeNameInput.value = sess.name || "";
    els.taglineInput.value = sess.tagline || "";
    els.logoUrlInput.value = sess.logoUrl || "";
    els.instagramInput.value = sess.instagram || "";
    els.websiteInput.value = sess.website || "";
    renderLogoPreview(sess.logoUrl, sess.name);
    els.settingsError.textContent = "";

    const theme = sess.theme || {};
    setSkin(theme.skin || "minimal");
    const bg = theme.bg || "#ffffff";
    const card = theme.card || "#ffffff";
    const text = theme.text || "#111111";
    const accent = theme.accent || "#bfd630";
    els.themeBg.value = bg;
    els.themeCard.value = card;
    els.themeText.value = text;
    els.themeAccent.value = accent;
    els.themeBgPicker.value = /^#[0-9a-fA-F]{6}$/.test(bg) ? bg : "#ffffff";
    els.themeCardPicker.value = /^#[0-9a-fA-F]{6}$/.test(card) ? card : "#ffffff";
    els.themeTextPicker.value = /^#[0-9a-fA-F]{6}$/.test(text) ? text : "#111111";
    els.themeAccentPicker.value = /^#[0-9a-fA-F]{6}$/.test(accent) ? accent : "#bfd630";
    els.themeFont.value = theme.font || "Manrope";
    const overlayPct = Math.round((Number(theme.heroOverlay) || 0.85) * 100);
    els.themeOverlay.value = String(overlayPct);
    els.overlayLabel.textContent = `${overlayPct}%`;
    els.themeHeroUrl.value = theme.heroUrl || "";
  }

  function renderHeader(sess) {
    renderSidebar(sess);
    renderVitrinLink(sess);
    renderSettings(sess);
  }

  function makeQrImg(text) {
    if (!window.qrcode || !text) return null;
    try {
      const qr = window.qrcode(0, "M");
      qr.addData(text);
      qr.make();
      const wrap = document.createElement("div");
      wrap.innerHTML = qr.createImgTag(2, 2).trim();
      const img = wrap.querySelector("img");
      if (img) {
        img.alt = "QR";
        img.width = 64;
        img.height = 64;
      }
      return img;
    } catch {
      return null;
    }
  }

  async function copyText(text, okMessage) {
    if (!text) {
      showToast("Link yoxdur");
      return;
    }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
      }
      showToast(okMessage || "Kopyalandı");
    } catch {
      showToast("Kopyalama alınmadı");
    }
  }

  function computeKpis(list) {
    let active = 0;
    let pending = 0;
    let rejected = 0;
    list.forEach((p) => {
      const s = p.status || "approved";
      if (s === "approved") active += 1;
      else if (s === "pending") pending += 1;
      else if (s === "rejected") rejected += 1;
    });
    const total = String(list.length);
    const activeS = String(active);
    const draftS = "0";
    const pendingS = String(pending);
    const rejectedS = String(rejected);
    els.kpiTotal.textContent = total;
    els.kpiActive.textContent = activeS;
    els.kpiDraft.textContent = draftS;
    els.kpiPending.textContent = pendingS;
    els.kpiRejected.textContent = rejectedS;
    if (els.kpiTotalM) els.kpiTotalM.textContent = total;
    if (els.kpiActiveM) els.kpiActiveM.textContent = activeS;
    if (els.kpiDraftM) els.kpiDraftM.textContent = draftS;
    if (els.kpiPendingM) els.kpiPendingM.textContent = pendingS;
    if (els.kpiRejectedM) els.kpiRejectedM.textContent = rejectedS;
    els.navProductCount.textContent = total;
    if (els.mobileProductPill) els.mobileProductPill.textContent = total;
  }

  function renderRecent(list) {
    const sorted = list
      .slice()
      .sort((a, b) => (b.createdAt || b.reviewedAt || 0) - (a.createdAt || a.reviewedAt || 0))
      .slice(0, 6);
    els.recentList.innerHTML = "";
    els.recentEmpty.hidden = sorted.length > 0;
    sorted.forEach((p) => {
      const row = document.createElement("div");
      row.className = "recent-row";

      if (p.thumbnail) {
        const img = document.createElement("img");
        img.className = "thumb";
        img.src = absoluteUrl(p.thumbnail);
        img.alt = "";
        img.loading = "lazy";
        row.appendChild(img);
      } else {
        const ph = document.createElement("div");
        ph.className = "thumb-ph";
        ph.textContent = "—";
        row.appendChild(ph);
      }

      const meta = document.createElement("div");
      meta.className = "recent-meta";
      const name = document.createElement("div");
      name.className = "recent-name";
      name.textContent = p.name || "Adsız";
      const sub = document.createElement("div");
      sub.className = "recent-sub";
      sub.textContent = categoryLabel(p.category);
      meta.append(name, sub);
      row.appendChild(meta);

      const price = document.createElement("div");
      price.className = "recent-price";
      price.textContent = formatPrice(p.price);
      row.appendChild(price);

      const status = document.createElement("span");
      status.className = `status-pill status-${p.status || "approved"}`;
      const dot = document.createElement("span");
      dot.className = "status-dot";
      status.append(dot, document.createTextNode(statusLabel(p.status)));
      row.appendChild(status);

      els.recentList.appendChild(row);
    });
  }

  async function deletePending(sku) {
    if (!sku) return;
    if (!confirm(`«${sku}» silinsin? (yalnız gözləyən / rədd edilmiş)`)) return;
    try {
      await api(`/v1/partners/products/${encodeURIComponent(sku)}`, { method: "DELETE" });
      showToast("Silindi");
      await loadProducts();
    } catch (err) {
      showToast(err.message || "Silinmədi");
    }
  }

  function filteredProducts() {
    const q = (els.productSearch.value || "").trim().toLowerCase();
    if (!q) return productsCache;
    return productsCache.filter((p) => {
      const blob = `${p.name || ""} ${p.sku || ""} ${p.category || ""}`.toLowerCase();
      return blob.includes(q);
    });
  }

  function renderProductsTable() {
    const list = filteredProducts();
    els.productsBody.innerHTML = "";
    els.productsEmpty.hidden = list.length > 0;

    list.forEach((p) => {
      const tr = document.createElement("tr");
      const status = p.status || "approved";

      const nameTd = document.createElement("td");
      const cell = document.createElement("div");
      cell.className = "product-cell";
      if (p.thumbnail) {
        const img = document.createElement("img");
        img.className = "thumb";
        img.src = absoluteUrl(p.thumbnail);
        img.alt = "";
        img.loading = "lazy";
        cell.appendChild(img);
      } else {
        const ph = document.createElement("div");
        ph.className = "thumb-ph";
        ph.textContent = "—";
        cell.appendChild(ph);
      }
      const texts = document.createElement("div");
      const nameEl = document.createElement("div");
      nameEl.className = "name";
      nameEl.textContent = p.name || "Adsız";
      const skuEl = document.createElement("div");
      skuEl.className = "sku";
      skuEl.textContent = p.sku || "";
      texts.append(nameEl, skuEl);
      if (status === "rejected" && p.rejectReason) {
        const reason = document.createElement("div");
        reason.className = "sku";
        reason.textContent = p.rejectReason;
        texts.appendChild(reason);
      }
      cell.appendChild(texts);
      nameTd.appendChild(cell);

      const catTd = document.createElement("td");
      catTd.textContent = categoryLabel(p.category);

      const priceTd = document.createElement("td");
      priceTd.textContent = formatPrice(p.price);

      const statusTd = document.createElement("td");
      const pill = document.createElement("span");
      pill.className = `status-pill status-${status}`;
      const dot = document.createElement("span");
      dot.className = "status-dot";
      pill.append(dot, document.createTextNode(statusLabel(status)));
      statusTd.appendChild(pill);

      const tryTd = document.createElement("td");
      const tryCell = document.createElement("div");
      tryCell.className = "tryon-cell";
      const tryOn = absoluteUrl(p.tryOnUrl);
      if (tryOn) {
        const a = document.createElement("a");
        a.href = tryOn;
        a.target = "_blank";
        a.rel = "noopener";
        a.textContent = tryOn.replace(/^https?:\/\//, "");
        tryCell.appendChild(a);
        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "btn btn-ghost small";
        copyBtn.textContent = "Kopyala";
        copyBtn.addEventListener("click", () => copyText(tryOn, "Sınama linki kopyalandı"));
        tryCell.appendChild(copyBtn);
        const qr = makeQrImg(tryOn);
        if (qr) tryCell.appendChild(qr);
      } else {
        const miss = document.createElement("span");
        miss.className = "muted";
        miss.style.fontSize = "12px";
        miss.textContent =
          status === "pending"
            ? "Admin təsdiqi gözlənilir"
            : status === "rejected"
              ? "Rədd edilib"
              : p.hasModel === false
                ? "Model yoxdur"
                : "Link yoxdur";
        tryCell.appendChild(miss);
      }
      tryTd.appendChild(tryCell);

      const actTd = document.createElement("td");
      actTd.className = "ops-cell";
      if (status === "pending" || status === "rejected") {
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "btn danger small";
        delBtn.textContent = "Sil";
        delBtn.title = "Sil";
        delBtn.addEventListener("click", () => deletePending(p.sku));
        actTd.appendChild(delBtn);
      } else {
        const dash = document.createElement("span");
        dash.className = "muted";
        dash.textContent = "—";
        actTd.appendChild(dash);
      }

      tr.append(nameTd, catTd, priceTd, statusTd, tryTd, actTd);
      els.productsBody.appendChild(tr);
    });
  }

  async function loadProducts() {
    els.productsError.textContent = "";
    try {
      const data = await api("/v1/partners/products");
      if (data && session) {
        saveAuth({
          token,
          storeId: session.storeId,
          name: session.name,
          plan: session.plan,
          slug: session.slug,
          buyEnabled: data.buyEnabled != null ? data.buyEnabled : session.buyEnabled,
          whatsapp: data.whatsapp != null ? data.whatsapp : session.whatsapp,
          tagline: session.tagline,
          logoUrl: session.logoUrl,
          instagram: session.instagram,
          website: session.website,
          theme: session.theme,
        });
      }
      productsCache = Array.isArray(data) ? data : (data && data.products) || [];
      computeKpis(productsCache);
      renderRecent(productsCache);
      renderProductsTable();
    } catch (err) {
      productsCache = [];
      computeKpis([]);
      renderRecent([]);
      renderProductsTable();
      if (err.status === 401) {
        clearAuth();
        location.replace("/partners/login");
        return;
      }
      els.productsError.textContent = err.message || "Məhsullar yüklənmədi.";
    }
  }

  function openModal(id) {
    const el = $(id);
    if (el) el.hidden = false;
  }

  function closeModal(id) {
    const el = $(id);
    if (el) el.hidden = true;
  }

  function collectThemePayload() {
    return {
      skin: selectedSkin,
      bg: els.themeBg.value.trim() || "#ffffff",
      card: els.themeCard.value.trim() || "#ffffff",
      text: els.themeText.value.trim() || "#111111",
      accent: els.themeAccent.value.trim() || "#bfd630",
      font: els.themeFont.value || "Manrope",
      heroOverlay: Number(els.themeOverlay.value || 85) / 100,
      heroUrl: els.themeHeroUrl.value.trim(),
    };
  }

  async function hydrateFromToken() {
    if (!token) {
      location.replace("/partners/login");
      return;
    }
    setLoggedIn(true);
    if (session) renderHeader(session);

    try {
      const me = await api("/v1/partners/me");
      saveAuth({ token, ...me });
      renderHeader(session);
    } catch (err) {
      if (err.status === 401) {
        clearAuth();
        location.replace("/partners/login");
        return;
      }
      if (!session) {
        renderHeader({ name: "Partnyor", plan: "", slug: "" });
      }
    }

    await loadProducts();
  }

  // ——— Events ———
  document.querySelectorAll("[data-nav]").forEach((btn) => {
    btn.addEventListener("click", () => setView(btn.dataset.nav));
  });

  document.querySelectorAll("[data-close]").forEach((btn) => {
    btn.addEventListener("click", () => closeModal(btn.dataset.close));
  });

  document.querySelectorAll(".modal-backdrop").forEach((backdrop) => {
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) backdrop.hidden = true;
    });
  });

  document.querySelectorAll(".skin-pill").forEach((btn) => {
    btn.addEventListener("click", () => setSkin(btn.dataset.skin));
  });

  syncColorPair(els.themeBg, els.themeBgPicker);
  syncColorPair(els.themeCard, els.themeCardPicker);
  syncColorPair(els.themeText, els.themeTextPicker);
  syncColorPair(els.themeAccent, els.themeAccentPicker);

  els.themeOverlay.addEventListener("input", () => {
    els.overlayLabel.textContent = `${els.themeOverlay.value}%`;
  });

  if (els.mobileMenuBtn) {
    els.mobileMenuBtn.addEventListener("click", () => {
      if (els.sidebar.classList.contains("is-open")) closeSidebar();
      else openSidebar();
    });
  }
  if (els.sidebarBackdrop) els.sidebarBackdrop.addEventListener("click", closeSidebar);

  els.copyVitrinBtn.addEventListener("click", () => {
    copyText(els.vitrinLinkInput.value, "Vitrin linki kopyalandı");
  });

  function openNewProduct() {
    els.uploadError.textContent = "";
    openModal("productModal");
  }
  els.openNewProductBtn.addEventListener("click", openNewProduct);
  if (els.openNewProductBtnMobile) els.openNewProductBtnMobile.addEventListener("click", openNewProduct);
  els.openBulkBtn.addEventListener("click", () => openModal("bulkModal"));
  if (els.openBulkBtnMobile) els.openBulkBtnMobile.addEventListener("click", () => openModal("bulkModal"));

  els.productSearch.addEventListener("input", () => renderProductsTable());

  els.applyLogoBtn.addEventListener("click", () => {
    renderLogoPreview(els.logoUrlInput.value.trim(), els.storeNameInput.value);
    showToast("Önizləmə yeniləndi — Yadda saxla basın");
  });
  els.clearLogoBtn.addEventListener("click", () => {
    els.logoUrlInput.value = "";
    renderLogoPreview("", els.storeNameInput.value);
  });

  els.prodPhotos.addEventListener("change", () => {
    els.photoPreviewRow.innerHTML = "";
    const files = els.prodPhotos.files;
    if (!files) return;
    Array.from(files)
      .slice(0, 8)
      .forEach((file) => {
        const url = URL.createObjectURL(file);
        const img = document.createElement("img");
        img.src = url;
        img.alt = file.name;
        els.photoPreviewRow.appendChild(img);
      });
  });

  els.logoutBtn.addEventListener("click", () => {
    clearAuth();
    location.replace("/partners/login");
  });

  els.saveSettingsBtn.addEventListener("click", async () => {
    els.settingsError.textContent = "";
    els.saveSettingsBtn.disabled = true;
    try {
      const me = await api("/v1/partners/me", {
        method: "PATCH",
        body: JSON.stringify({
          buyEnabled: !!els.buyEnabledToggle.checked,
          whatsapp: els.whatsappInput.value.trim(),
          name: els.storeNameInput.value.trim(),
          tagline: els.taglineInput.value.trim(),
          logoUrl: els.logoUrlInput.value.trim(),
          instagram: els.instagramInput.value.trim(),
          website: els.websiteInput.value.trim(),
          theme: collectThemePayload(),
        }),
      });
      saveAuth({ token, ...me });
      renderHeader(session);
      showToast("Ayarlar yadda saxlandı");
    } catch (err) {
      els.settingsError.textContent = err.message || "Saxlanılmadı.";
    } finally {
      els.saveSettingsBtn.disabled = false;
    }
  });

  els.uploadForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    els.uploadError.textContent = "";
    const files = els.prodPhotos.files;
    if (!files || !files.length) {
      els.uploadError.textContent = "Ən azı bir şəkil seçin.";
      return;
    }
    els.uploadBtn.disabled = true;
    const fd = new FormData();
    fd.append("name", els.prodName.value.trim());
    if (els.prodSku.value.trim()) fd.append("sku", els.prodSku.value.trim());
    fd.append("category", els.prodCategory.value || "saat");
    if (els.prodPrice.value.trim()) fd.append("price", els.prodPrice.value.trim());
    if (els.prodUrl.value.trim()) fd.append("productUrl", els.prodUrl.value.trim());
    if (els.prodStatus && els.prodStatus.value) fd.append("listingStatus", els.prodStatus.value);
    if (els.prodStock && els.prodStock.value !== "") fd.append("stock", els.prodStock.value);
    if (els.prodBrand && els.prodBrand.value.trim()) fd.append("brand", els.prodBrand.value.trim());
    if (els.prodColor && els.prodColor.value.trim()) fd.append("color", els.prodColor.value.trim());
    if (els.prodMaterial && els.prodMaterial.value) fd.append("material", els.prodMaterial.value);
    if (els.prodGender && els.prodGender.value) fd.append("gender", els.prodGender.value);
    if (els.prodSize && els.prodSize.value.trim()) fd.append("size", els.prodSize.value.trim());
    Array.from(files).forEach((f) => fd.append("photos", f));
    try {
      await api("/v1/partners/products", { method: "POST", body: fd });
      els.uploadForm.reset();
      els.prodCategory.value = "saat";
      if (els.prodMaterial) els.prodMaterial.value = "Paslanmayan polad";
      if (els.prodGender) els.prodGender.value = "Uniseks";
      if (els.prodStatus) els.prodStatus.value = "Aktiv";
      els.photoPreviewRow.innerHTML = "";
      closeModal("productModal");
      showToast("Növbəyə göndərildi");
      setView("products");
      await loadProducts();
    } catch (err) {
      els.uploadError.textContent = err.message || "Göndərilmədi.";
    } finally {
      els.uploadBtn.disabled = false;
    }
  });

  hydrateFromToken();
})();
