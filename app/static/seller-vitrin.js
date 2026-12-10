"use strict";

/**
 * Public VİTRİN seller storefront (/s/{slug}) — EYNƏK /v/:slug parity.
 * API: GET /v1/public/stores/{slug}
 */
(function () {
  const $ = (id) => document.getElementById(id);

  const els = {
    page: $("vitrinePage"),
    hero: $("hero"),
    heroMedia: $("heroMedia"),
    heroImg: $("heroImg"),
    storeName: $("storeName"),
    storeTagline: $("storeTagline"),
    storeLogo: $("storeLogo"),
    storeLogoFallback: $("storeLogoFallback"),
    storeMeta: $("storeMeta"),
    linkHint: $("linkHint"),
    productGrid: $("productGrid"),
    status: $("status"),
    statusTitle: $("statusTitle"),
    statusText: $("statusText"),
    shareBtn: $("shareBtn"),
    shareLabel: $("shareLabel"),
  };

  let shareUrl = location.href;

  function resolveSlug() {
    const params = new URLSearchParams(window.location.search);
    const fromQuery = (params.get("slug") || params.get("s") || "").trim();
    if (fromQuery) return fromQuery;
    const path = window.location.pathname.replace(/\/+$/, "");
    const match = path.match(/\/s\/([^/]+)$/i);
    if (match) return decodeURIComponent(match[1]);
    return "";
  }

  function formatPrice(price) {
    if (price == null || price === "") return "";
    if (typeof price === "number" && Number.isFinite(price)) {
      return `${price.toLocaleString("az-AZ")} AZN`;
    }
    const text = String(price).trim();
    if (!text) return "";
    if (/azn|₼|\$|€/i.test(text)) return text;
    const num = Number(text.replace(",", "."));
    if (Number.isFinite(num)) return `${num.toLocaleString("az-AZ")} AZN`;
    return text;
  }

  function brandFromName(name) {
    const first = String(name || "").trim().split(/\s+/)[0] || "";
    return first.length <= 18 ? first : "";
  }

  function instagramHref(value) {
    const trimmed = String(value || "").trim();
    if (!trimmed) return null;
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    return `https://instagram.com/${trimmed.replace(/^@/, "")}`;
  }

  function applyTheme(theme) {
    const t = theme && typeof theme === "object" ? theme : {};
    const root = els.page;
    if (t.bg) root.style.setProperty("--vt-bg", t.bg);
    if (t.card) root.style.setProperty("--vt-card", t.card);
    if (t.text) root.style.setProperty("--vt-text", t.text);
    if (t.accent) root.style.setProperty("--vt-accent", t.accent);
    if (t.font) root.style.setProperty("--vt-font", `"${t.font}", system-ui, sans-serif`);
    if (t.heroOverlay != null) root.style.setProperty("--vt-overlay", String(t.heroOverlay));
  }

  function setDocumentTitle(name) {
    document.title = name ? `${name} — vitrin | VİTRİN` : "VİTRİN — Mağaza";
  }

  function showStatus(title, text) {
    els.status.hidden = false;
    els.statusTitle.textContent = title;
    els.statusText.textContent = text;
    els.productGrid.innerHTML = "";
  }

  function hideStatus() {
    els.status.hidden = true;
  }

  function renderMeta(store, count) {
    const parts = [];
    parts.push(`<span>📍 Bakı</span>`);
    parts.push(`<span>🛍 ${count} model</span>`);
    const ig = instagramHref(store.instagram);
    if (ig) parts.push(`<a href="${ig}" target="_blank" rel="noopener noreferrer">Instagram</a>`);
    const waDigits = String(store.whatsapp || "").replace(/\D/g, "");
    if (waDigits) {
      parts.push(
        `<a href="https://wa.me/${waDigits}" target="_blank" rel="noopener noreferrer">WhatsApp</a>`,
      );
    }
    els.storeMeta.innerHTML = parts.join("");
    els.storeMeta.hidden = false;

    const hint = shareUrl.replace(/^https?:\/\//, "");
    els.linkHint.innerHTML = `🔗 ${hint}`;
    els.linkHint.hidden = false;
  }

  function renderHero(store, productCount) {
    const name = (store.name || store.slug || "Mağaza").trim();
    const tagline =
      (store.tagline || "").trim() || "Saatları seçin, əlinizdə yoxlayın və sifariş edin.";
    const logoUrl = (store.logoUrl || "").trim();
    const theme = store.theme || {};
    const heroUrl = (theme.heroUrl || "").trim();

    applyTheme(theme);
    els.storeName.textContent = name;
    els.storeTagline.textContent = tagline;
    setDocumentTitle(name);
    renderMeta(store, productCount);

    const initial = (name.charAt(0) || "V").toUpperCase();
    els.storeLogoFallback.textContent = initial;
    els.storeLogoFallback.hidden = false;
    const existing = els.storeLogo.querySelector("img");
    if (existing) existing.remove();

    if (logoUrl) {
      const img = document.createElement("img");
      img.src = logoUrl;
      img.alt = `${name} loqosu`;
      img.loading = "lazy";
      img.decoding = "async";
      img.addEventListener("load", () => {
        els.storeLogoFallback.hidden = true;
      });
      img.addEventListener("error", () => {
        img.remove();
        els.storeLogoFallback.hidden = false;
      });
      els.storeLogo.appendChild(img);
    }

    els.page.classList.toggle("has-hero-media", Boolean(heroUrl));
    els.hero.classList.toggle("vitrine-hero--campaign", Boolean(heroUrl));
    if (heroUrl) {
      els.heroMedia.hidden = false;
      els.heroImg.src = heroUrl;
      els.heroImg.onerror = () => {
        els.heroMedia.hidden = true;
        els.page.classList.remove("has-hero-media");
        els.hero.classList.remove("vitrine-hero--campaign");
      };
    } else {
      els.heroMedia.hidden = true;
      els.heroImg.removeAttribute("src");
    }

    requestAnimationFrame(() => els.hero.classList.add("is-in"));
  }

  function observeCards(nodes) {
    if (!("IntersectionObserver" in window)) {
      nodes.forEach((node) => node.classList.add("is-in"));
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          entry.target.classList.add("is-in");
          io.unobserve(entry.target);
        });
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.08 },
    );
    nodes.forEach((node, i) => {
      node.style.transitionDelay = `${Math.min(i, 8) * 45}ms`;
      io.observe(node);
    });
  }

  function productCard(product, storeName, index) {
    const name = (product.name || product.sku || "Məhsul").trim();
    const price = formatPrice(product.price);
    const thumb = (product.thumbnail || (product.photos && product.photos[0]) || "").trim();
    const tryOnUrl = (product.tryOnUrl || "").trim();
    const brand = brandFromName(name);
    const initial = (name.charAt(0) || "·").toUpperCase();

    const article = document.createElement("article");
    article.className = "product-card";
    article.setAttribute("role", "listitem");
    article.style.transitionDelay = `${Math.min(index, 8) * 45}ms`;

    const media = document.createElement("div");
    media.className = "product-image";

    const mediaLink = document.createElement(tryOnUrl ? "a" : "div");
    mediaLink.className = "product-image-link";
    if (tryOnUrl) {
      mediaLink.href = tryOnUrl;
      mediaLink.setAttribute("aria-label", `${name} — əlində yoxla`);
    }

    if (thumb) {
      const img = document.createElement("img");
      img.className = "product-photo";
      img.src = thumb;
      img.alt = name;
      img.loading = "lazy";
      img.decoding = "async";
      img.addEventListener("error", () => {
        img.remove();
        const ph = document.createElement("span");
        ph.className = "product-photo-fallback";
        ph.textContent = initial;
        ph.setAttribute("aria-hidden", "true");
        mediaLink.appendChild(ph);
      });
      mediaLink.appendChild(img);
    } else {
      const ph = document.createElement("span");
      ph.className = "product-photo-fallback";
      ph.textContent = initial;
      ph.setAttribute("aria-hidden", "true");
      mediaLink.appendChild(ph);
    }
    media.appendChild(mediaLink);

    if (tryOnUrl) {
      const tryBtn = document.createElement("a");
      tryBtn.className = "card-action";
      tryBtn.href = tryOnUrl;
      tryBtn.setAttribute("aria-label", "Əlində yoxla");
      tryBtn.innerHTML =
        '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M9 10a3 3 0 1 0 6 0 3 3 0 0 0-6 0Z" stroke="currentColor" stroke-width="1.6"/><path d="M4 20c1.6-3 4-4.5 8-4.5s6.4 1.5 8 4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><rect x="3" y="4" width="18" height="16" rx="4" stroke="currentColor" stroke-width="1.6"/></svg>';
      media.appendChild(tryBtn);
    }

    const info = document.createElement("div");
    info.className = "product-info";
    if (brand) {
      const brandEl = document.createElement("span");
      brandEl.className = "product-brand";
      brandEl.textContent = brand;
      info.appendChild(brandEl);
    }
    const title = document.createElement("h3");
    title.className = "product-name";
    title.textContent = name;
    info.appendChild(title);

    if (price) {
      const priceEl = document.createElement("span");
      priceEl.className = "product-price";
      priceEl.textContent = price;
      info.appendChild(priceEl);
    }

    const seller = document.createElement("p");
    seller.className = "product-seller";
    seller.textContent = `Satıcı: ${storeName}`;
    info.appendChild(seller);

    const cta = document.createElement(tryOnUrl ? "a" : "span");
    cta.className = tryOnUrl ? "product-cta" : "product-cta is-disabled";
    cta.textContent = tryOnUrl ? "Əlində yoxla" : "Tezliklə";
    if (tryOnUrl) cta.href = tryOnUrl;
    info.appendChild(cta);

    article.appendChild(media);
    article.appendChild(info);
    return article;
  }

  function renderProducts(products, storeName) {
    const list = Array.isArray(products) ? products : [];
    els.productGrid.innerHTML = "";
    if (!list.length) {
      showStatus("Hələ məhsul yoxdur", "Mağaza məhsulları təsdiqlənəndə burada görünəcək.");
      return;
    }
    hideStatus();
    const cards = list.map((p, i) => productCard(p, storeName, i));
    cards.forEach((card) => els.productGrid.appendChild(card));
    observeCards(cards);
  }

  async function copyShareLink() {
    try {
      await navigator.clipboard.writeText(shareUrl);
      els.shareLabel.textContent = "Kopyalandı";
      els.shareBtn.classList.add("is-copied");
      window.setTimeout(() => {
        els.shareLabel.textContent = "Linki kopyala";
        els.shareBtn.classList.remove("is-copied");
      }, 2000);
    } catch (_) {
      /* ignore */
    }
  }

  els.shareBtn.addEventListener("click", () => {
    void copyShareLink();
  });

  async function loadStore(slug) {
    shareUrl = `${location.origin}/s/${encodeURIComponent(slug || "")}`;
    if (!slug) {
      els.storeName.textContent = "Mağaza tapılmadı";
      setDocumentTitle("");
      requestAnimationFrame(() => els.hero.classList.add("is-in"));
      showStatus(
        "Ünvan natamamdır",
        "Düzgün mağaza linki belə görünür: /s/magaza-adi. Satıcıdan yeni link istəyin.",
      );
      return;
    }

    try {
      const res = await fetch(`/v1/public/stores/${encodeURIComponent(slug)}`, {
        headers: { Accept: "application/json" },
      });

      if (res.status === 404) {
        els.storeName.textContent = "Mağaza tapılmadı";
        setDocumentTitle("");
        requestAnimationFrame(() => els.hero.classList.add("is-in"));
        showStatus(
          "Bu vitrin mövcud deyil",
          "Link səhv ola bilər və ya mağaza VİTRİN planında deyil. Satıcı ilə əlaqə saxlayın.",
        );
        return;
      }

      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      const data = await res.json();
      const products = (data && data.products) || [];
      shareUrl = `${location.origin}/s/${encodeURIComponent(data.slug || slug)}`;
      renderHero(data || {}, products.length);
      renderProducts(products, (data && data.name) || slug);
    } catch (err) {
      console.warn("seller-vitrin load failed", err);
      els.storeName.textContent = slug;
      setDocumentTitle(slug);
      requestAnimationFrame(() => els.hero.classList.add("is-in"));
      showStatus(
        "Vitrin hazırda açıla bilmir",
        "Şəbəkə və ya xidmət müvəqqəti cavab vermir. Səhifəni yeniləyin və ya bir az sonra yenidən cəhd edin.",
      );
    }
  }

  loadStore(resolveSlug());
})();
