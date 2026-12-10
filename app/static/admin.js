/* VİTRİN marketplace admin */
(() => {
  const $ = (id) => document.getElementById(id);
  const PASS_KEY = "vitrin-admin";
  const TAB_KEY = "vitrin-admin-tab";
  const INQUIRY_KEY = "vitrin-admin-inquiries";

  const MONTHS_AZ = [
    "yanvar",
    "fevral",
    "mart",
    "aprel",
    "may",
    "iyun",
    "iyul",
    "avqust",
    "sentyabr",
    "oktyabr",
    "noyabr",
    "dekabr",
  ];

  let password = sessionStorage.getItem(PASS_KEY) || "";
  let storesCache = [];
  let pendingCache = [];
  let decisionCache = [];
  let approvedCache = [];
  let userFilter = "all";

  function categoryAz(cat) {
    if (cat === "saat") return "Saat";
    if (cat === "eynek") return "Eynək";
    if (cat === "other") return "Digər";
    return cat || "—";
  }

  function absoluteUrl(path) {
    if (!path) return "";
    if (/^https?:\/\//i.test(path)) return path;
    return `${location.origin}${path.startsWith("/") ? "" : "/"}${path}`;
  }

  function makeQrImg(text) {
    if (!window.qrcode || !text) return null;
    try {
      const qr = window.qrcode(0, "M");
      qr.addData(text);
      qr.make();
      const wrap = document.createElement("div");
      wrap.innerHTML = qr.createImgTag(3, 2).trim();
      return wrap.querySelector("img");
    } catch (_) {
      return null;
    }
  }

  async function copyText(text) {
    if (!text) return;
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
      else {
        const ta = document.createElement("textarea");
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
      }
    } catch (_) {
      /* ignore */
    }
  }

  const NAVS = ["stores", "products", "users", "subs", "analytics", "orders", "tools"];

  async function api(path, opts = {}) {
    const isForm = typeof FormData !== "undefined" && opts.body instanceof FormData;
    const headers = {
      "X-Admin-Password": password,
      ...(opts.headers || {}),
    };
    if (!isForm && opts.body != null && !headers["Content-Type"]) {
      headers["Content-Type"] = "application/json";
    }
    const res = await fetch(path, { ...opts, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(typeof data.detail === "string" ? data.detail : "Xəta");
    return data;
  }

  function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
    );
  }

  function money(n) {
    return `${Number(n || 0)
      .toFixed(2)
      .replace(/\.00$/, "")} AZN`;
  }

  function fmtDate(ts) {
    if (!ts) return "—";
    const d = new Date(typeof ts === "number" && ts < 1e12 ? ts * 1000 : ts);
    if (Number.isNaN(d.getTime())) return "—";
    const day = d.getDate();
    const mon = MONTHS_AZ[d.getMonth()];
    const year = d.getFullYear();
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    return `${day} ${mon} ${year}, ${hh}:${mm}`;
  }

  function showSecret(el, lines) {
    el.hidden = false;
    el.textContent = lines.join("\n");
    el.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function setNav(name) {
    if (!NAVS.includes(name)) name = "stores";
    document.querySelectorAll(".seller-nav-item[data-nav], .nav-item[data-nav]").forEach((b) => {
      const on = b.dataset.nav === name;
      b.classList.toggle("active", on);
      b.classList.toggle("is-active", on);
    });
    document.querySelectorAll(".view[data-view]").forEach((v) => {
      v.hidden = v.dataset.view !== name;
    });
    try {
      localStorage.setItem(TAB_KEY, name);
    } catch (_) {}
    closeMobile();
    if (name === "products") loadProducts().catch((e) => ($("productsError").textContent = e.message));
    if (name === "analytics") loadAnalytics().catch(() => {});
    if (name === "users") renderUsers();
    if (name === "stores") renderStores();
    if (name === "tools") renderToolsStores();
  }

  function openMobile() {
    $("sidebar").classList.add("is-open");
    $("sidebarBackdrop").hidden = false;
  }

  function closeMobile() {
    $("sidebar").classList.remove("is-open");
    $("sidebarBackdrop").hidden = true;
  }

  let applicationsCache = [];

  /* ——— Stores / satıcı müraciətləri ——— */
  async function loadStores() {
    const [data, apps] = await Promise.all([
      api("/v1/admin/stores"),
      api("/v1/admin/partner-applications").catch(() => ({ applications: [] })),
    ]);
    storesCache = data.stores || [];
    applicationsCache = apps.applications || [];
    const openApps = applicationsCache.filter(
      (a) => a.status === "pending" || a.status === "needs_changes",
    ).length;
    const waiting = storesCache.filter((s) => !s.hasPartnerLogin).length + openApps;
    const countEl = $("navStoresCount");
    if (waiting > 0) {
      countEl.hidden = false;
      countEl.textContent = String(waiting);
    } else {
      countEl.hidden = true;
    }
    const visibleApps = applicationsCache.filter((a) => a.status !== "rejected");
    const appsCount = $("appsSectionCount");
    if (appsCount) appsCount.textContent = `(${visibleApps.length})`;
    $("storesSectionCount").textContent = `(${storesCache.length})`;
    renderApplications();
    renderStores();
    renderToolsStores();
  }

  const APP_STATUS_LABEL = {
    pending: "Gözləmədə",
    needs_changes: "Dəyişiklik tələb olunur",
    approved: "Təsdiqləndi",
    rejected: "Rədd edildi",
  };

  function renderApplications() {
    const root = $("applicationsList");
    if (!root) return;
    const rows = applicationsCache
      .filter((a) => a.status !== "rejected")
      .slice()
      .sort((a, b) => {
        const open = (s) => (s === "pending" || s === "needs_changes" ? 0 : 1);
        const byStatus = open(a.status) - open(b.status);
        if (byStatus !== 0) return byStatus;
        return Number(b.createdAt || 0) - Number(a.createdAt || 0);
      });
    if (!rows.length) {
      root.innerHTML = `<div class="empty-state">Hələ müraciət yoxdur.</div>`;
      return;
    }
    root.innerHTML = rows
      .map((a) => {
        const open = a.status === "pending" || a.status === "needs_changes";
        const statusClass =
          open ? "pending" : a.status === "approved" ? "active" : "draft";
        const statusLabel = APP_STATUS_LABEL[a.status] || a.status || "—";
        const slugGuess = String(a.storeName || "")
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/-+/g, "-")
          .replace(/^-|-$/g, "")
          .slice(0, 40);
        return `<article class="admin-review-card" data-app-id="${esc(a.id)}">
          <div class="admin-review-heading">
            <div>
              <h3>${esc(a.storeName)}</h3>
              <span>${esc(a.ownerName)} · ${esc(a.email)} · ${esc(a.phone)}</span>
            </div>
            <span class="status-badge ${statusClass}">${esc(statusLabel)}</span>
          </div>
          <p>${esc(fmtDate(a.createdAt))} · ${esc(a.business)}</p>
          <div class="admin-review-details">
            <span><strong>Ünvan:</strong> ${esc(a.address)}</span>
            <span><strong>Kateqoriyalar:</strong> ${esc(a.categories)}</span>
            ${a.tax ? `<span><strong>VÖEN:</strong> ${esc(a.tax)}</span>` : ""}
            ${a.instagram ? `<span><strong>Instagram:</strong> ${esc(a.instagram)}</span>` : ""}
            ${a.website ? `<span><strong>Veb:</strong> ${esc(a.website)}</span>` : ""}
            ${a.storeId ? `<span><strong>Mağaza ID:</strong> <code>${esc(a.storeId)}</code></span>` : ""}
            ${a.reviewNotes ? `<span><strong>Qeyd:</strong> ${esc(a.reviewNotes)}</span>` : ""}
          </div>
          ${
            open
              ? `<textarea class="app-notes" aria-label="${esc(a.storeName)} üçün baxış qeydi" placeholder="Satıcıya göstəriləcək qeyd">${esc(a.reviewNotes || "")}</textarea>
            <div class="form-grid app-approve-fields">
              <label class="field">Partner parolu<input type="password" class="app-password" minlength="6" placeholder="min. 6 simvol (təsdiq üçün)" /></label>
              <label class="field">Plan
                <select class="app-plan">
                  <option value="vto">vto</option>
                  <option value="vitrin">vitrin</option>
                </select>
              </label>
              <label class="field">İctimai slug<input type="text" class="app-slug" value="${esc(slugGuess)}" placeholder="${esc(slugGuess || "magaza")}" /></label>
            </div>
            <div class="admin-review-actions">
              <button type="button" class="btn btn-blue" data-app-status="approved">Təsdiqləndi</button>
              <button type="button" class="btn btn-secondary" data-app-status="needs_changes">Dəyişiklik tələb olunur</button>
              <button type="button" class="btn btn-secondary" data-app-status="rejected">Sil</button>
            </div>
            <small class="field-help">Təsdiq mağazanı yaradır və e-poçt + parol ilə /partners/login girişini açır.</small>
            <p class="error app-err" hidden></p>`
              : a.status === "approved"
                ? `<div class="admin-review-actions">
              <button type="button" class="btn btn-secondary" data-app-status="rejected">Mağazanı siyahıdan sil</button>
            </div>`
                : ""
          }
        </article>`;
      })
      .join("");

    root.querySelectorAll("[data-app-status]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const card = btn.closest("[data-app-id]");
        if (!card) return;
        void reviewApplication(card.dataset.appId, btn.dataset.appStatus, card, btn);
      });
    });
  }

  async function reviewApplication(appId, status, card, btn) {
    const err = card.querySelector(".app-err");
    if (err) {
      err.hidden = true;
      err.textContent = "";
    }
    const storeName =
      card.querySelector("h3")?.textContent?.trim() || "Müraciət";
    if (status === "rejected" && !confirm(`${storeName} müraciəti silinsin?`)) return;

    const notes = card.querySelector(".app-notes")?.value?.trim() || "";
    const password = card.querySelector(".app-password")?.value || "";
    const plan = card.querySelector(".app-plan")?.value || "vto";
    const publicSlug = card.querySelector(".app-slug")?.value?.trim() || "";

    if (status === "approved" && password.length < 6) {
      if (err) {
        err.textContent = "Təsdiq üçün partner parolu ən azı 6 simvol olmalıdır.";
        err.hidden = false;
      }
      card.querySelector(".app-password")?.focus();
      return;
    }

    const buttons = card.querySelectorAll("[data-app-status]");
    buttons.forEach((b) => {
      b.disabled = true;
    });
    try {
      const r = await api(`/v1/admin/partner-applications/${encodeURIComponent(appId)}/review`, {
        method: "POST",
        body: JSON.stringify({
          status,
          reviewNotes: notes,
          password: status === "approved" ? password : "",
          plan,
          publicSlug,
        }),
      });
      if (status === "approved" && r.storeId) {
        const secretEl = $("secretBox");
        if (secretEl) {
          showSecret(secretEl, [
            `Təsdiqləndi: ${storeName}`,
            `Mağaza ID: ${r.storeId}`,
            `E-poçt / giriş: ${r.email || "—"}`,
            `Parol: ${password}`,
            `API açarı: ${r.apiKey || "—"}`,
            `Vitrin: ${location.origin}/s/${r.slug || r.storeId}`,
            `Partners: ${location.origin}/partners/login`,
          ]);
        }
      }
      await loadStores();
    } catch (ex) {
      if (err) {
        err.textContent = ex.message || "Xəta";
        err.hidden = false;
      } else {
        alert(ex.message || "Xəta");
      }
      buttons.forEach((b) => {
        b.disabled = false;
      });
    }
  }

  function renderStores() {
    const root = $("storesList");
    if (!storesCache.length) {
      root.innerHTML = `<div class="empty-state">Hələ mağaza yoxdur. Aşağıdan yaradın.</div>`;
      return;
    }
    root.innerHTML = storesCache
      .map((s, i) => {
        const ready = !!s.hasPartnerLogin;
        const status = ready
          ? `<span class="status-pill status-ok"><span class="dot"></span>Təsdiqləndi</span>`
          : `<span class="status-pill status-wait"><span class="dot"></span>Partner gözləyir</span>`;
        const created = s.created ? fmtDate(s.created) : "";
        return `<article class="admin-review-card" data-store-idx="${i}">
          <div class="admin-review-heading">
            <div>
              <h3>${esc(s.name || s.id)}</h3>
              <span><code>${esc(s.id)}</code> · Plan: ${esc(s.plan || "vto")} · Slug: ${esc(s.slug || s.id)}${created ? ` · ${esc(created)}` : ""}</span>
            </div>
            ${status}
          </div>
          <div class="admin-review-details">
            <span><strong>SKU / məhsul:</strong> ${s.products ?? 0}</span>
            <span><strong>Geyim:</strong> ${s.garments ?? 0}</span>
            <span><strong>Alış:</strong> ${s.buyEnabled ? "Açıq" : "Bağlı"}</span>
            <span><strong>Vitrin:</strong> <a href="/s/${encodeURIComponent(s.slug || s.id)}" target="_blank">/s/${esc(s.slug || s.id)}</a></span>
          </div>
          <form class="form-grid partner-form" data-partner="${esc(s.id)}">
            <label class="field">Partner parolu<input type="password" name="password" minlength="6" placeholder="min. 6 simvol" required /></label>
            <label class="field">Giriş e-poçtu<input type="email" name="email" placeholder="satıcı@email.az" /></label>
            <label class="field">Plan
              <select name="plan">
                <option value="vto"${s.plan === "vto" ? " selected" : ""}>vto</option>
                <option value="vitrin"${s.plan === "vitrin" ? " selected" : ""}>vitrin</option>
              </select>
            </label>
            <label class="field">İctimai slug<input type="text" name="publicSlug" value="${esc(s.slug || s.id)}" placeholder="${esc(s.id)}" /></label>
            <div class="full admin-review-actions btn-row">
              <button class="btn small btn-accent" type="submit">Partner təyin et</button>
              <button class="btn btn-outline small" type="button" data-key="${esc(s.id)}">API açarı</button>
              <button class="btn btn-ghost small" type="button" data-link="${esc(s.id)}">Studio link</button>
              <a class="btn btn-ghost small" href="/partners/login" target="_blank">Partners</a>
            </div>
          </form>
          <p class="error partner-err" hidden></p>
          <p class="ok-msg partner-ok" hidden></p>
        </article>`;
      })
      .join("");

    root.querySelectorAll(".partner-form").forEach((form) => {
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const card = form.closest(".admin-review-card");
        const err = card.querySelector(".partner-err");
        const ok = card.querySelector(".partner-ok");
        err.hidden = true;
        ok.hidden = true;
        const fd = new FormData(form);
        try {
          await api(`/v1/admin/stores/${encodeURIComponent(form.dataset.partner)}/partner`, {
            method: "POST",
            body: JSON.stringify({
              password: String(fd.get("password") || ""),
              plan: String(fd.get("plan") || "vto"),
              publicSlug: String(fd.get("publicSlug") || "").trim(),
              email: String(fd.get("email") || "").trim(),
            }),
          });
          ok.textContent = "Partner məlumatları yadda saxlandı.";
          ok.hidden = false;
          form.querySelector('[name="password"]').value = "";
          await loadStores();
        } catch (ex) {
          err.textContent = ex.message;
          err.hidden = false;
        }
      });
    });
    bindStoreActions(root, $("secretBox"));
  }

  function bindStoreActions(root, secretEl) {
    root.querySelectorAll("[data-key]").forEach((b) => {
      b.onclick = async () => {
        if (!confirm("Köhnə açar işləməyəcək. Davam?")) return;
        const r = await api(`/v1/admin/stores/${b.dataset.key}/key`, { method: "POST" });
        showSecret(secretEl, [
          `Mağaza: ${r.id}`,
          `API açarı: ${r.apiKey}`,
          `Geyim panel: ${location.origin}/panel`,
          `Güzgü: ${location.origin}/mirror?store=${r.id}`,
          `Eynək studio: ${location.origin}/studio`,
          `Embed: ${location.origin}/embed?store=${r.id}`,
          `Partners: ${location.origin}/partners/login`,
        ]);
      };
    });
    root.querySelectorAll("[data-link]").forEach((b) => {
      b.onclick = async () => {
        const seller = prompt("Satıcının adı / ID (boş qala bilər):", "") ?? null;
        if (seller === null) return;
        const r = await api(`/v1/admin/stores/${b.dataset.link}/upload-link`, {
          method: "POST",
          body: JSON.stringify({ seller, ttl: 7 * 24 * 3600 }),
        });
        showSecret(secretEl, [`Eynək studio linki (7 gün):`, r.studioUrl]);
      };
    });
  }

  function renderToolsStores() {
    const body = $("toolsStoresBody");
    body.innerHTML =
      storesCache
        .map(
          (s) => `<tr>
          <td><code>${esc(s.id)}</code></td>
          <td>${esc(s.name)}</td>
          <td>${esc(s.plan || "vto")}</td>
          <td style="text-align:right;white-space:nowrap">
            <a class="btn small btn-ghost" href="/mirror?store=${encodeURIComponent(s.id)}" target="_blank">Güzgü</a>
            <button class="btn small btn-outline" data-key="${esc(s.id)}">API açarı</button>
            <button class="btn small btn-ghost" data-link="${esc(s.id)}">Studio link</button>
          </td>
        </tr>`,
        )
        .join("") || `<tr><td colspan="4" class="muted">Mağaza yoxdur</td></tr>`;
    bindStoreActions(body, $("toolsSecretBox"));
  }

  async function createStore(form) {
    const errEl = $("createStoreError");
    errEl.textContent = "";
    try {
      const fd = new FormData(form);
      const r = await api("/v1/admin/stores", {
        method: "POST",
        body: JSON.stringify({
          id: String(fd.get("id") || "").trim(),
          name: String(fd.get("name") || "").trim(),
        }),
      });
      showSecret($("secretBox"), [
        `Mağaza: ${r.id}`,
        `API açarı: ${r.apiKey}`,
        "",
        `Sonra kart üzərindən partner parolu + plan (vto|vitrin) təyin edin.`,
        `Partners: ${location.origin}/partners/login`,
        `Vitrin: ${location.origin}/s/${r.id}`,
      ]);
      form.reset();
      await loadStores();
    } catch (err) {
      errEl.textContent = err.message;
    }
  }

  /* ——— Products ——— */
  function statusAz(s) {
    if (s === "pending") return "Gözləyir";
    if (s === "approved") return "Təsdiqləndi";
    if (s === "rejected") return "Rədd edildi";
    return s || "—";
  }

  async function loadProducts() {
    $("productsError").textContent = "";
    const [pending, approved, rejected] = await Promise.all([
      api("/v1/admin/partner-products?status=pending"),
      api("/v1/admin/partner-products?status=approved"),
      api("/v1/admin/partner-products?status=rejected"),
    ]);
    pendingCache = pending.products || [];
    approvedCache = approved.products || [];
    const decided = [...approvedCache, ...(rejected.products || [])];
    decided.sort((a, b) => (b.reviewedAt || b.createdAt || 0) - (a.reviewedAt || a.createdAt || 0));
    decisionCache = decided.slice(0, 40);

    $("navProductsCount").textContent = String(pendingCache.length);
    $("productsSectionCount").textContent = `(${pendingCache.length})`;
    const apprEl = $("approvedProductsCount");
    if (apprEl) apprEl.textContent = `(${approvedCache.length})`;
    renderPending();
    renderApproved();
    renderDecisionLog();
  }

  function productPhotosHtml(p) {
    return (p.photos || [])
      .slice(0, 4)
      .map(
        (u) =>
          `<a href="${esc(u)}" target="_blank" rel="noopener"><img src="${esc(u)}" alt="" /></a>`,
      )
      .join("");
  }

  function modelBadge(p) {
    return p.hasModel
      ? `<span class="model-badge model-ok">3D model var</span>`
      : `<span class="model-badge model-miss">3D model yoxdur</span>`;
  }

  function modelUploadRow(prefix, idx) {
    return `<div class="admin-vto-upload model-upload">
      <div class="admin-vto-upload-label model-upload-label">3D model (.glb) əlavə et</div>
      <div class="admin-vto-upload-row model-upload-row">
        <label class="glb-field admin-glb-pick">
          <input type="file" accept=".glb,model/gltf-binary" data-${prefix}-glb="${idx}" />
        </label>
        <button type="button" class="btn small btn-outline" data-${prefix}-attach="${idx}">Model yüklə</button>
      </div>
    </div>`;
  }

  function tryOnBoxHtml(p, idx) {
    const url = absoluteUrl(p.tryOnUrl);
    if (!url) {
      return `<div class="admin-tryon-box is-muted tryon-box tryon-box-muted">
        <div class="admin-tryon-kicker kicker">Sınama / QR</div>
        <p class="muted" style="margin:0;font-size:13px">3D model əlavə olunandan sonra link və QR burada görünəcək.</p>
      </div>`;
    }
    return `<div class="admin-tryon-box tryon-box" data-tryon-idx="${idx}">
      <div class="admin-tryon-kicker kicker">Sınama / QR</div>
      <a class="admin-tryon-link tryon-link" href="${esc(url)}" target="_blank" rel="noopener">${esc(url.replace(/^https?:\/\//, ""))}</a>
      <div class="admin-tryon-actions tryon-actions">
        <button type="button" class="btn small btn-outline" data-tryon-copy="${idx}">Kopyala</button>
        <div class="admin-tryon-qr tryon-qr" data-tryon-qr="${idx}"></div>
      </div>
    </div>`;
  }

  function renderPending() {
    const root = $("pendingProducts");
    if (!pendingCache.length) {
      root.innerHTML = `<div class="empty-state">Açıq məhsul yoxlaması yoxdur</div>`;
      return;
    }
    root.innerHTML = pendingCache
      .map((p, i) => {
        const thumb = p.thumbnail
          ? `<img class="product-thumb" src="${esc(p.thumbnail)}" alt="" />`
          : `<div class="product-thumb placeholder">Şəkil</div>`;
        const photos = productPhotosHtml(p);
        return `<article class="admin-review-card product-card" data-idx="${i}">
          <div class="admin-review-heading">
            <div style="display:flex;gap:14px;align-items:flex-start;min-width:0">
              ${thumb}
              <div>
                <h3>${esc(p.name)}</h3>
                <span>${esc(p.storeName || p.storeId)} · <code>${esc(p.sku)}</code> · ${esc(categoryAz(p.category))}${p.price != null ? ` · ${esc(p.price)} AZN` : ""} · ${modelBadge(p)}</span>
              </div>
            </div>
            <span class="status-badge pending">Yoxlamada</span>
          </div>
          ${photos ? `<div class="admin-product-media product-photos">${photos}</div>` : ""}
          <div class="admin-vto-tools">${modelUploadRow("pending", i)}</div>
          <div class="admin-review-actions product-actions">
            <button type="button" class="btn small btn-accent" data-approve="${i}">Təsdiq et</button>
            <button type="button" class="btn small btn-outline" data-reject="${i}">Rədd</button>
            <button type="button" class="btn small danger" data-remove="${i}">Sil</button>
          </div>
        </article>`;
      })
      .join("");

    root.querySelectorAll("[data-approve]").forEach((b) => {
      b.onclick = () => approveOne(Number(b.dataset.approve));
    });
    root.querySelectorAll("[data-reject]").forEach((b) => {
      b.onclick = () => rejectOne(Number(b.dataset.reject));
    });
    root.querySelectorAll("[data-remove]").forEach((b) => {
      b.onclick = () => removeOne(Number(b.dataset.remove));
    });
    root.querySelectorAll("[data-pending-attach]").forEach((b) => {
      b.onclick = () => attachModel("pending", Number(b.dataset.pendingAttach));
    });
  }

  function renderApproved() {
    const root = $("approvedProducts");
    if (!root) return;
    if (!approvedCache.length) {
      root.innerHTML = `<div class="empty-state">Təsdiqlənmiş məhsul yoxdur</div>`;
      return;
    }
    root.innerHTML = approvedCache
      .map((p, i) => {
        const thumb = p.thumbnail
          ? `<img class="product-thumb" src="${esc(p.thumbnail)}" alt="" />`
          : `<div class="product-thumb placeholder">Şəkil</div>`;
        const photos = productPhotosHtml(p);
        return `<article class="admin-review-card product-card product-card-wide">
          <div class="admin-review-heading">
            <div style="display:flex;gap:14px;align-items:flex-start;min-width:0">
              ${thumb}
              <div>
                <h3>${esc(p.name)}</h3>
                <span>${esc(p.storeName || p.storeId)} · <code>${esc(p.sku)}</code> · ${esc(categoryAz(p.category))}${p.price != null ? ` · ${esc(p.price)} AZN` : ""} · ${modelBadge(p)}</span>
              </div>
            </div>
            <span class="status-badge active">Təsdiqləndi</span>
          </div>
          ${photos ? `<div class="admin-product-media product-photos">${photos}</div>` : ""}
          <div class="admin-vto-tools">${modelUploadRow("approved", i)}</div>
          ${tryOnBoxHtml(p, i)}
        </article>`;
      })
      .join("");

    root.querySelectorAll("[data-approved-attach]").forEach((b) => {
      b.onclick = () => attachModel("approved", Number(b.dataset.approvedAttach));
    });
    root.querySelectorAll("[data-tryon-copy]").forEach((b) => {
      b.onclick = () => {
        const p = approvedCache[Number(b.dataset.tryonCopy)];
        const url = absoluteUrl(p && p.tryOnUrl);
        if (url) copyText(url);
      };
    });
    root.querySelectorAll("[data-tryon-qr]").forEach((el) => {
      const p = approvedCache[Number(el.dataset.tryonQr)];
      const url = absoluteUrl(p && p.tryOnUrl);
      const img = makeQrImg(url);
      if (img) {
        img.alt = "QR";
        el.appendChild(img);
      }
    });
  }

  function renderDecisionLog() {
    const root = $("decisionLog");
    if (!decisionCache.length) {
      root.innerHTML = `<div class="empty-state">Hələ qərar yoxdur</div>`;
      return;
    }
    root.innerHTML = decisionCache
      .map((p) => {
        const ok = p.status === "approved";
        const pill = ok
          ? `<span class="status-badge active">Təsdiqləndi</span>`
          : `<span class="status-badge draft">Rədd edildi</span>`;
        const brand = p.storeName || p.storeId || "";
        const price = p.price != null ? `${p.price} AZN` : "";
        const model = ok
          ? p.hasModel
            ? ` · 3D var`
            : ` · 3D yoxdur`
          : "";
        return `<div class="admin-log-row log-row">
          <time>${esc(fmtDate(p.reviewedAt || p.createdAt))}</time>
          <div>
            <strong>${esc(p.name)}</strong>
            <span class="muted">${esc(brand)}${price ? ` · ${esc(price)}` : ""} · ${esc(categoryAz(p.category))} · ${esc(p.sku)}${esc(model)}</span>
            ${p.rejectReason ? `<p class="muted">${esc(p.rejectReason)}</p>` : ""}
          </div>
          <div class="admin-log-actions">${pill}</div>
        </div>`;
      })
      .join("");
  }

  async function attachModel(kind, idx) {
    const list = kind === "approved" ? approvedCache : pendingCache;
    const p = list[idx];
    if (!p) return;
    const rootId = kind === "approved" ? "approvedProducts" : "pendingProducts";
    const attr = kind === "approved" ? "data-approved-glb" : "data-pending-glb";
    const fileInput = $(rootId).querySelector(`input[${attr}="${idx}"]`);
    const file = fileInput && fileInput.files && fileInput.files[0];
    if (!file) {
      $("productsError").textContent = "Əvvəl .glb faylı seçin.";
      return;
    }
    $("productsError").textContent = "";
    const fd = new FormData();
    fd.append("glb", file);
    try {
      await api(
        `/v1/admin/partner-products/${encodeURIComponent(p.storeId)}/${encodeURIComponent(p.sku)}/model`,
        { method: "POST", body: fd },
      );
      await loadProducts();
    } catch (err) {
      $("productsError").textContent = err.message;
    }
  }

  async function approveOne(idx) {
    const p = pendingCache[idx];
    if (!p) return;
    $("productsError").textContent = "";
    const fileInput = $("pendingProducts").querySelector(`input[data-pending-glb="${idx}"]`);
    const file = fileInput && fileInput.files && fileInput.files[0];
    try {
      if (file) {
        const fd = new FormData();
        fd.append("glb", file);
        await api(
          `/v1/admin/partner-products/${encodeURIComponent(p.storeId)}/${encodeURIComponent(p.sku)}/approve`,
          { method: "POST", body: fd },
        );
      } else {
        await api(
          `/v1/admin/partner-products/${encodeURIComponent(p.storeId)}/${encodeURIComponent(p.sku)}/approve`,
          { method: "POST", body: "{}" },
        );
      }
      await loadProducts();
    } catch (err) {
      $("productsError").textContent = err.message;
    }
  }

  async function rejectOne(idx) {
    const p = pendingCache[idx];
    if (!p) return;
    const reason = prompt("Rədd səbəbi (opsional):", "") ?? null;
    if (reason === null) return;
    $("productsError").textContent = "";
    try {
      await api(
        `/v1/admin/partner-products/${encodeURIComponent(p.storeId)}/${encodeURIComponent(p.sku)}/reject`,
        { method: "POST", body: JSON.stringify({ reason }) },
      );
      await loadProducts();
    } catch (err) {
      $("productsError").textContent = err.message;
    }
  }

  async function removeOne(idx) {
    const p = pendingCache[idx];
    if (!p) return;
    if (!confirm(`${p.storeId}/${p.sku} silinsin?`)) return;
    $("productsError").textContent = "";
    try {
      await api(
        `/v1/admin/partner-products/${encodeURIComponent(p.storeId)}/${encodeURIComponent(p.sku)}`,
        { method: "DELETE" },
      );
      await loadProducts();
    } catch (err) {
      $("productsError").textContent = err.message;
    }
  }

  async function batchApprovePending() {
    $("productsError").textContent = "";
    await loadProducts();
    const list = pendingCache.slice();
    if (!list.length) {
      $("productsError").textContent = "Gözləyən məhsul yoxdur.";
      return;
    }
    if (!confirm(`${list.length} məhsul ardıcıl təsdiq edilsin? (GLB olmadan)`)) return;
    for (const p of list) {
      try {
        await api(
          `/v1/admin/partner-products/${encodeURIComponent(p.storeId)}/${encodeURIComponent(p.sku)}/approve`,
          { method: "POST", body: "{}" },
        );
      } catch (err) {
        $("productsError").textContent = `${p.sku}: ${err.message}`;
        break;
      }
    }
    await loadProducts();
  }

  /* ——— Users / inquiries (local) ——— */
  function loadInquiries() {
    try {
      const raw = localStorage.getItem(INQUIRY_KEY);
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list : [];
    } catch (_) {
      return [];
    }
  }

  function saveInquiries(list) {
    localStorage.setItem(INQUIRY_KEY, JSON.stringify(list));
  }

  function renderUsers() {
    const all = loadInquiries();
    $("navUsersCount").textContent = String(all.length);
    $("usersSectionCount").textContent = `(${all.length})`;
    const filtered =
      userFilter === "all" ? all : all.filter((x) => x.role === userFilter);
    const root = $("usersList");
    if (!filtered.length) {
      root.innerHTML = `<div class="empty-state">Sorğu yoxdur. Aşağıdan sınaq mesajı əlavə edə bilərsiniz.</div>`;
      return;
    }
    root.innerHTML = filtered
      .map((q) => {
        const roleAz = q.role === "seller" ? "Satıcı" : "Alıcı";
        return `<article class="app-card">
          <div class="app-card-top">
            <h3 class="app-card-title">${esc(q.name)}</h3>
            <span class="status-pill status-closed"><span class="dot"></span>Bağlanıb</span>
          </div>
          <div class="app-card-meta">
            ${q.phone ? `<span>${esc(q.phone)}</span>` : ""}
            ${q.email ? `<span>${esc(q.email)}</span>` : ""}
            <span>${roleAz}</span>
            <span>${esc(fmtDate(q.at))}</span>
          </div>
          <p style="margin:0;font-size:14px">${esc(q.message)}</p>
        </article>`;
      })
      .join("");
  }

  /* ——— Analytics ——— */
  async function loadAnalytics() {
    const data = await api("/v1/admin/analytics");
    $("periodLabel").textContent = `(${data.month}.${data.year})`;
    $("analyticsTotals").innerHTML = `
      <article class="kpi-card"><div class="kpi-label">Sınama</div><div class="kpi-value">${data.totals.tryons}</div></article>
      <article class="kpi-card"><div class="kpi-label">Saniyə</div><div class="kpi-value">${data.totals.seconds}</div></article>
      <article class="kpi-card"><div class="kpi-label">Təxmini cəm</div><div class="kpi-value">${money(data.totals.billTotal)}</div></article>`;
    $("analyticsBody").innerHTML =
      data.stores
        .map(
          (s) => `<tr>
          <td><b>${esc(s.name)}</b><div class="muted">${esc(s.id)}</div></td>
          <td>${s.garments ?? 0}</td>
          <td>${s.tryons}</td>
          <td>${s.seconds}</td>
          <td>${money(s.billTotal)}<div class="muted">249 + max(0,${s.tryons}-200)×0.80</div></td>
          <td style="text-align:right;white-space:nowrap">
            <a class="btn small btn-ghost" href="/mirror?store=${encodeURIComponent(s.id)}" target="_blank">Güzgü</a>
          </td>
        </tr>`,
        )
        .join("") || `<tr><td colspan="6" class="muted">Hələ məlumat yoxdur</td></tr>`;
  }

  /* ——— Boot ——— */
  async function enterApp() {
    await loadStores();
    loadProducts().catch(() => {});
    renderUsers();
    $("loginScreen").hidden = true;
    $("appShell").hidden = false;
    $("adminEmailLabel").textContent = "admin · VİTRİN";
    const saved = localStorage.getItem(TAB_KEY) || "stores";
    setNav(NAVS.includes(saved) ? saved : "stores");
  }

  document.querySelectorAll(".seller-nav-item[data-nav], .nav-item[data-nav]").forEach((b) => {
    b.addEventListener("click", () => setNav(b.dataset.nav));
  });

  $("mobileMenuBtn").addEventListener("click", openMobile);
  $("sidebarBackdrop").addEventListener("click", closeMobile);

  $("logoutBtn").addEventListener("click", () => {
    sessionStorage.removeItem(PASS_KEY);
    password = "";
    location.reload();
  });

  $("loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    password = $("password").value;
    $("loginError").textContent = "";
    try {
      await enterApp();
      sessionStorage.setItem(PASS_KEY, password);
    } catch (err) {
      $("loginError").textContent = err.message;
    }
  });

  $("createStoreForm").addEventListener("submit", (e) => {
    e.preventDefault();
    createStore(e.target);
  });

  $("productsRefreshBtn").addEventListener("click", () => {
    loadProducts().catch((e) => ($("productsError").textContent = e.message));
  });
  $("batchApproveBtn").addEventListener("click", () => batchApprovePending());

  document.querySelectorAll("[data-user-filter]").forEach((b) => {
    b.addEventListener("click", () => {
      userFilter = b.dataset.userFilter;
      document.querySelectorAll("[data-user-filter]").forEach((x) => {
        x.classList.toggle("is-active", x === b);
      });
      renderUsers();
    });
  });

  $("inquiryForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const list = loadInquiries();
    list.unshift({
      id: `q-${Date.now()}`,
      name: String(fd.get("name") || "").trim(),
      role: String(fd.get("role") || "buyer"),
      email: String(fd.get("email") || "").trim(),
      phone: String(fd.get("phone") || "").trim(),
      message: String(fd.get("message") || "").trim(),
      at: Date.now(),
    });
    saveInquiries(list.slice(0, 100));
    e.target.reset();
    renderUsers();
  });

  // Auto-login if session password works (or ADMIN_PASSWORD unset)
  if (password) {
    enterApp().catch(() => {
      sessionStorage.removeItem(PASS_KEY);
      password = "";
    });
  }
})();
