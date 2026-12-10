"use strict";

(function () {
  const TOKEN_KEY = "vitrin.partners.token";
  const SESSION_KEY = "vitrin.partners.session";

  const $ = (id) => document.getElementById(id);

  const API_KEY_STORAGE = "vitrin.partners.apiKey";

  const els = {
    loginScreen: $("loginScreen"),
    loginForm: $("loginForm"),
    registerForm: $("registerForm"),
    storeId: $("storeId"),
    password: $("password"),
    loginBtn: $("loginBtn"),
    registerBtn: $("registerBtn"),
    regName: $("regName"),
    regStoreId: $("regStoreId"),
    regPassword: $("regPassword"),
    authTitle: $("authTitle"),
    authLead: $("authLead"),
    loginHint: $("loginHint"),
    tabLogin: $("tabLogin"),
    tabRegister: $("tabRegister"),
    loginError: $("loginError"),
    appShell: $("appShell"),
    sidebar: $("sidebar"),
    sidebarBackdrop: $("sidebarBackdrop"),
    mobileMenuBtn: $("mobileMenuBtn"),
    logoutBtn: $("logoutBtn"),
    sidebarStoreName: $("sidebarStoreName"),
    sidebarAvatar: $("sidebarAvatar"),
    navProductCount: $("navProductCount"),
    navVto: $("navVto"),
    navVitrin: $("navVitrin"),
    vitrinReturnLink: $("vitrinReturnLink"),
    partnerStatusBanner: $("partnerStatusBanner"),
    dashVtoToggle: $("dashVtoToggle"),
    dashVitrinToggle: $("dashVitrinToggle"),
    acctVtoToggle: $("acctVtoToggle"),
    acctVitrinToggle: $("acctVitrinToggle"),
    servicesError: $("servicesError"),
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
    embedSnippet: $("embedSnippet"),
    copyEmbedBtn: $("copyEmbedBtn"),
    apiKeyNote: $("apiKeyNote"),
    apiKeyRow: $("apiKeyRow"),
    apiKeyInput: $("apiKeyInput"),
    copyApiKeyBtn: $("copyApiKeyBtn"),
    uploadForm: $("uploadForm"),
    uploadBtn: $("uploadBtn"),
    uploadError: $("uploadError"),
    prodName: $("prodName"),
    prodSku: $("prodSku"),
    prodCategory: $("prodCategory"),
    prodPrice: $("prodPrice"),
    prodUrl: $("prodUrl"),
    prodPhotos: $("prodPhotos"),
    photoPreviewRow: $("photoPreviewRow"),
  };

  let token = sessionStorage.getItem(TOKEN_KEY) || "";
  let session = readSession();
  let productsCache = [];
  let toastTimer = 0;
  let currentView = "overview";
  let selectedSkin = "minimal";
  let rememberedApiKey = sessionStorage.getItem(API_KEY_STORAGE) || "";
  let authMode = "login";
  let savingPlan = false;

  function readSession() {
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function planFromToggles(vtoOn, vitrinOn) {
    if (vtoOn && vitrinOn) return "both";
    if (vtoOn) return "vto";
    if (vitrinOn) return "vitrin";
    return "";
  }

  function saveAuth(payload) {
    token = payload.token || token || "";
    const plan = payload.plan || "both";
    const vtoEnabled =
      payload.vtoEnabled != null ? !!payload.vtoEnabled : plan === "vto" || plan === "both";
    const vitrinEnabled =
      payload.vitrinEnabled != null
        ? !!payload.vitrinEnabled
        : plan === "vitrin" || plan === "both";
    session = {
      storeId: payload.storeId || "",
      name: payload.name || "",
      plan,
      slug: payload.slug || "",
      partnerStatus: payload.partnerStatus || "pending",
      vtoEnabled,
      vitrinEnabled,
      buyEnabled: !!payload.buyEnabled,
      whatsapp: payload.whatsapp || "",
      tagline: payload.tagline || "",
      logoUrl: payload.logoUrl || "",
      instagram: payload.instagram || "",
      website: payload.website || "",
      theme: payload.theme || {},
    };
    if (payload.apiKey) {
      rememberedApiKey = payload.apiKey;
      sessionStorage.setItem(API_KEY_STORAGE, rememberedApiKey);
    }
    sessionStorage.setItem(TOKEN_KEY, token);
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
  }

  function clearAuth() {
    token = "";
    session = null;
    productsCache = [];
    rememberedApiKey = "";
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(SESSION_KEY);
    sessionStorage.removeItem(API_KEY_STORAGE);
  }

  function setAuthMode(mode) {
    authMode = mode === "register" ? "register" : "login";
    const register = authMode === "register";
    if (els.loginForm) els.loginForm.hidden = register;
    if (els.registerForm) els.registerForm.hidden = !register;
    if (els.tabLogin) els.tabLogin.classList.toggle("is-active", !register);
    if (els.tabRegister) els.tabRegister.classList.toggle("is-active", register);
    if (els.authTitle) els.authTitle.textContent = register ? "Vitrinə qoşul" : "Partnyor girişi";
    if (els.authLead) {
      els.authLead.textContent = register
        ? "Qeydiyyatdan sonra satıcı paneli açılır."
        : "Mağaza ID və parolla daxil olun.";
    }
    if (els.loginHint) els.loginHint.hidden = register;
    if (els.loginError) els.loginError.textContent = "";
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
    els.loginScreen.hidden = loggedIn;
    els.appShell.hidden = !loggedIn;
    if (!loggedIn) closeSidebar();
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
    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.nav === currentView);
    });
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
    els.sidebarAvatar.textContent = initialOf(name);
    els.sidebarAvatar.querySelectorAll("img").forEach((n) => n.remove());
    if (sess && sess.logoUrl) {
      const img = document.createElement("img");
      img.src = absoluteUrl(sess.logoUrl);
      img.alt = "";
      img.addEventListener("error", () => img.remove());
      els.sidebarAvatar.textContent = "";
      els.sidebarAvatar.appendChild(img);
    }

    const vitrinOn = !!(sess && sess.vitrinEnabled);
    const vtoOn = !!(sess && sess.vtoEnabled);
    if (els.navVto) els.navVto.hidden = !vtoOn;
    if (els.navVitrin) els.navVitrin.hidden = !vitrinOn;

    if (vitrinOn && sess && sess.slug) {
      els.vitrinReturnLink.href = `/s/${encodeURIComponent(sess.slug)}`;
    } else {
      els.vitrinReturnLink.href = "/";
    }
  }

  function renderStatusBanner(sess) {
    if (!els.partnerStatusBanner) return;
    const status = (sess && sess.partnerStatus) || "";
    if (status === "pending") {
      els.partnerStatusBanner.hidden = false;
      els.partnerStatusBanner.className = "status-banner is-pending";
      els.partnerStatusBanner.textContent =
        "Partnyor hesabınız admin təsdiqi gözləyir. Paneldən hazırlana bilərsiniz; ictimai vitrin təsdiqdən sonra açılır.";
    } else if (status === "rejected") {
      els.partnerStatusBanner.hidden = false;
      els.partnerStatusBanner.className = "status-banner is-rejected";
      els.partnerStatusBanner.textContent =
        "Partnyor müraciəti rədd edilib. Dəstək üçün adminə müraciət edin.";
    } else {
      els.partnerStatusBanner.hidden = true;
      els.partnerStatusBanner.textContent = "";
    }
  }

  function syncServiceToggles(sess, exceptEl) {
    const vtoOn = !!(sess && sess.vtoEnabled);
    const vitrinOn = !!(sess && sess.vitrinEnabled);
    [els.dashVtoToggle, els.acctVtoToggle].forEach((el) => {
      if (el && el !== exceptEl) el.checked = vtoOn;
    });
    [els.dashVitrinToggle, els.acctVitrinToggle].forEach((el) => {
      if (el && el !== exceptEl) el.checked = vitrinOn;
    });
  }

  function renderIntegration(sess) {
    const storeId = (sess && sess.storeId) || "STORE_ID";
    const snippet = `<script src="${location.origin}/sdk/eynek-vto.js" data-store="${storeId}" async><\\/script>
<button data-eynek-vto="SKU" data-eynek-hide-missing>Üzündə yoxla</button>`;
    if (els.embedSnippet) els.embedSnippet.textContent = snippet.replace("<\\/script>", "</script>");
    if (els.apiKeyRow && els.apiKeyInput) {
      if (rememberedApiKey) {
        els.apiKeyRow.hidden = false;
        els.apiKeyInput.value = rememberedApiKey;
        if (els.apiKeyNote) {
          els.apiKeyNote.textContent =
            "Bu açar yalnız bu brauzer sessiyasında saxlanır. Təhlükəsiz yerdə saxlayın — yenidən göstərilmir.";
        }
      } else {
        els.apiKeyRow.hidden = true;
        els.apiKeyInput.value = "";
        if (els.apiKeyNote) {
          els.apiKeyNote.textContent =
            "Açar yalnız qeydiyyat anında bir dəfə göstərilir. İtirsəniz admin paneldən yeni açar verə bilər.";
        }
      }
    }
  }

  function renderVitrinLink(sess) {
    const vitrinOn = !!(sess && sess.vitrinEnabled);
    if (vitrinOn && sess.slug) {
      const href = absoluteUrl(`/s/${encodeURIComponent(sess.slug)}`);
      const approved = (sess.partnerStatus || "") === "approved";
      els.vitrinLinkNote.textContent = approved
        ? "Bu link müştərilərə göndərilir. Dizaynlı vitrin səhifəsi açıqdır — yalnız təsdiqlənmiş məhsullar görünür. Alış sizin kanalınızdadır."
        : "Vitrin linki hazırdır, amma ictimai səhifə admin təsdiqindən sonra açılacaq.";
      els.vitrinLinkInput.value = href;
      els.openVitrinBtn.href = href;
      els.vitrinLinkRow.hidden = false;
      els.copyVitrinBtn.hidden = false;
      els.openVitrinBtn.hidden = false;
      return;
    }

    els.vitrinLinkNote.textContent =
      "Virtual Vitrin sönülüdür. Aktiv etmək üçün yuxarıdakı xidmət açarını yandırın və ya Hesab bölməsinə keçin.";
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
    if (els.servicesError) els.servicesError.textContent = "";
    syncServiceToggles(sess);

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
    renderStatusBanner(sess);
    renderVitrinLink(sess);
    renderSettings(sess);
    renderIntegration(sess);
  }

  async function savePlanFromToggles(sourceEl) {
    if (!session || savingPlan) return;
    let nextVto = !!(session.vtoEnabled);
    let nextVitrin = !!(session.vitrinEnabled);
    if (sourceEl === els.dashVtoToggle || sourceEl === els.dashVitrinToggle) {
      nextVto = !!els.dashVtoToggle.checked;
      nextVitrin = !!els.dashVitrinToggle.checked;
    } else if (sourceEl === els.acctVtoToggle || sourceEl === els.acctVitrinToggle) {
      nextVto = !!els.acctVtoToggle.checked;
      nextVitrin = !!els.acctVitrinToggle.checked;
    }

    const plan = planFromToggles(nextVto, nextVitrin);
    if (!plan) {
      if (els.servicesError) els.servicesError.textContent = "Ən azı bir xidmət aktiv olmalıdır.";
      if (els.settingsError) els.settingsError.textContent = "Ən azı bir xidmət aktiv olmalıdır.";
      syncServiceToggles(session, null);
      return;
    }
    savingPlan = true;
    if (els.servicesError) els.servicesError.textContent = "";
    try {
      const me = await api("/v1/partners/me", {
        method: "PATCH",
        body: JSON.stringify({ plan }),
      });
      saveAuth({ token, ...me });
      renderHeader(session);
      showToast("Xidmətlər yeniləndi");
    } catch (err) {
      if (els.servicesError) els.servicesError.textContent = err.message || "Saxlanılmadı.";
      syncServiceToggles(session, null);
    } finally {
      savingPlan = false;
    }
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
    els.kpiTotal.textContent = String(list.length);
    els.kpiActive.textContent = String(active);
    els.kpiDraft.textContent = "0";
    els.kpiPending.textContent = String(pending);
    els.kpiRejected.textContent = String(rejected);
    els.navProductCount.textContent = String(list.length);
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
        setLoggedIn(false);
        els.loginError.textContent = "Sessiya bitib — yenidən daxil olun.";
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
      setLoggedIn(false);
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
        setLoggedIn(false);
        els.loginError.textContent = "Sessiya bitib — yenidən daxil olun.";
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

  els.mobileMenuBtn.addEventListener("click", () => {
    if (els.sidebar.classList.contains("is-open")) closeSidebar();
    else openSidebar();
  });
  els.sidebarBackdrop.addEventListener("click", closeSidebar);

  els.copyVitrinBtn.addEventListener("click", () => {
    copyText(els.vitrinLinkInput.value, "Vitrin linki kopyalandı");
  });

  els.openNewProductBtn.addEventListener("click", () => {
    els.uploadError.textContent = "";
    openModal("productModal");
  });
  els.openBulkBtn.addEventListener("click", () => openModal("bulkModal"));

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

  function enterApp(data) {
    saveAuth(data);
    setLoggedIn(true);
    setView("overview");
    renderHeader(session);
    return loadProducts();
  }

  els.loginForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    els.loginError.textContent = "";
    els.loginBtn.disabled = true;
    try {
      const data = await api("/v1/partners/login", {
        method: "POST",
        body: JSON.stringify({
          storeId: els.storeId.value.trim(),
          password: els.password.value,
        }),
      });
      els.password.value = "";
      await enterApp(data);
    } catch (err) {
      els.loginError.textContent = err.message || "Giriş alınmadı.";
    } finally {
      els.loginBtn.disabled = false;
    }
  });

  if (els.registerForm) {
    els.registerForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      els.loginError.textContent = "";
      els.registerBtn.disabled = true;
      const planEl = els.registerForm.querySelector('input[name="regPlan"]:checked');
      try {
        const data = await api("/v1/partners/register", {
          method: "POST",
          body: JSON.stringify({
            storeId: els.regStoreId.value.trim().toLowerCase(),
            password: els.regPassword.value,
            name: els.regName.value.trim(),
            plan: (planEl && planEl.value) || "both",
          }),
        });
        els.regPassword.value = "";
        await enterApp(data);
        if (data.apiKey) {
          setView("integration");
          showToast("API açarını saxlayın — bir dəfə göstərilir");
        }
      } catch (err) {
        els.loginError.textContent = err.message || "Qeydiyyat alınmadı.";
      } finally {
        els.registerBtn.disabled = false;
      }
    });
  }

  if (els.tabLogin) els.tabLogin.addEventListener("click", () => setAuthMode("login"));
  if (els.tabRegister) els.tabRegister.addEventListener("click", () => setAuthMode("register"));

  [els.dashVtoToggle, els.dashVitrinToggle, els.acctVtoToggle, els.acctVitrinToggle].forEach((el) => {
    if (!el) return;
    el.addEventListener("change", () => savePlanFromToggles(el));
  });

  if (els.copyEmbedBtn) {
    els.copyEmbedBtn.addEventListener("click", () => {
      copyText(els.embedSnippet ? els.embedSnippet.textContent : "", "Snippet kopyalandı");
    });
  }
  if (els.copyApiKeyBtn) {
    els.copyApiKeyBtn.addEventListener("click", () => {
      copyText(els.apiKeyInput ? els.apiKeyInput.value : "", "API açarı kopyalandı");
    });
  }

  els.logoutBtn.addEventListener("click", () => {
    clearAuth();
    els.productsBody.innerHTML = "";
    els.productsError.textContent = "";
    els.loginError.textContent = "";
    els.uploadError.textContent = "";
    setLoggedIn(false);
    setAuthMode("login");
    els.storeId.focus();
  });

  els.saveSettingsBtn.addEventListener("click", async () => {
    els.settingsError.textContent = "";
    els.saveSettingsBtn.disabled = true;
    const plan = planFromToggles(!!els.acctVtoToggle.checked, !!els.acctVitrinToggle.checked);
    if (!plan) {
      els.settingsError.textContent = "Ən azı bir xidmət aktiv olmalıdır.";
      els.saveSettingsBtn.disabled = false;
      syncServiceToggles(session, null);
      return;
    }
    try {
      const me = await api("/v1/partners/me", {
        method: "PATCH",
        body: JSON.stringify({
          plan,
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
    Array.from(files).forEach((f) => fd.append("photos", f));
    try {
      await api("/v1/partners/products", { method: "POST", body: fd });
      els.uploadForm.reset();
      els.prodCategory.value = "saat";
      els.photoPreviewRow.innerHTML = "";
      closeModal("productModal");
      showToast("Növbəyə göndərildi");
      setView("vitrin");
      await loadProducts();
    } catch (err) {
      els.uploadError.textContent = err.message || "Göndərilmədi.";
    } finally {
      els.uploadBtn.disabled = false;
    }
  });

  const params = new URLSearchParams(location.search);
  if (params.get("mode") === "register" || params.get("register") === "1") {
    setAuthMode("register");
  } else {
    setAuthMode("login");
  }
  hydrateFromToken();
})();
