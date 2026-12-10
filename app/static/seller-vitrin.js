"use strict";

/**
 * Public VİTRİN seller storefront (/s/{slug}).
 * API: GET /v1/public/stores/{slug}
 *
 * WhatsApp number is a placeholder until store meta provides one.
 * Pattern: https://wa.me/{digits}?text=...
 */
(function () {
  const DEFAULT_WA = ""; // e.g. "994501234567" — later from store meta
  const WA_FALLBACK_TEXT = "Salam, vitrininizdəki məhsullar haqqında məlumat almaq istəyirəm.";

  const $ = (id) => document.getElementById(id);

  const els = {
    hero: $("hero"),
    storeName: $("storeName"),
    storeTagline: $("storeTagline"),
    storeLogo: $("storeLogo"),
    storeLogoFallback: $("storeLogoFallback"),
    productGrid: $("productGrid"),
    productCount: $("productCount"),
    status: $("status"),
    statusTitle: $("statusTitle"),
    statusText: $("statusText"),
    waBtn: $("waBtn"),
  };

  /** Resolve slug from /s/{slug}, /static/seller-vitrin.html?slug=, or ?s= */
  function resolveSlug() {
    const params = new URLSearchParams(window.location.search);
    const fromQuery = (params.get("slug") || params.get("s") || "").trim();
    if (fromQuery) return fromQuery;

    const path = window.location.pathname.replace(/\/+$/, "");
    const match = path.match(/\/s\/([^/]+)$/i);
    if (match) return decodeURIComponent(match[1]);

    const parts = path.split("/").filter(Boolean);
    const last = parts[parts.length - 1] || "";
    if (last && !/\.html?$/i.test(last) && last !== "static") {
      return decodeURIComponent(last);
    }
    return "";
  }

  function formatPrice(price) {
    if (price == null || price === "") return "";
    if (typeof price === "number" && Number.isFinite(price)) {
      return new Intl.NumberFormat("az-AZ", {
        style: "currency",
        currency: "AZN",
        maximumFractionDigits: 2,
      }).format(price);
    }
    const text = String(price).trim();
    if (!text) return "";
    if (/azn|₼|\$|€/i.test(text)) return text;
    const num = Number(text.replace(",", "."));
    if (Number.isFinite(num)) {
      return new Intl.NumberFormat("az-AZ", {
        style: "currency",
        currency: "AZN",
        maximumFractionDigits: 2,
      }).format(num);
    }
    return text;
  }

  function setDocumentTitle(name) {
    document.title = name ? `${name} — VİTRİN` : "VİTRİN — Mağaza";
  }

  function showStatus(title, text) {
    els.status.hidden = false;
    els.statusTitle.textContent = title;
    els.statusText.textContent = text;
    els.productGrid.innerHTML = "";
    els.productCount.hidden = true;
  }

  function hideStatus() {
    els.status.hidden = true;
  }

  function buildWaHref(storeName, phone) {
    const digits = String(phone || DEFAULT_WA).replace(/\D/g, "");
    const text = encodeURIComponent(
      storeName
        ? `Salam, ${storeName} vitrini haqqında yazıram.`
        : WA_FALLBACK_TEXT
    );
    if (!digits) return `https://wa.me/?text=${text}`;
    return `https://wa.me/${digits}?text=${text}`;
  }

  function setupWhatsApp(storeName, phone) {
    const href = buildWaHref(storeName, phone);
    els.waBtn.href = href;
    els.waBtn.hidden = false;
  }

  function renderHero(store) {
    const name = (store.name || store.slug || "Mağaza").trim();
    const tagline = (store.tagline || "").trim();
    const logoUrl = (store.logoUrl || "").trim();

    els.storeName.textContent = name;
    setDocumentTitle(name);

    if (tagline) {
      els.storeTagline.hidden = false;
      els.storeTagline.textContent = tagline;
    } else {
      els.storeTagline.hidden = true;
      els.storeTagline.textContent = "";
    }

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
      { rootMargin: "0px 0px -8% 0px", threshold: 0.12 }
    );
    nodes.forEach((node, i) => {
      node.style.transitionDelay = `${Math.min(i, 8) * 55}ms`;
      io.observe(node);
    });
  }

  function productCard(product, index) {
    const name = (product.name || product.sku || "Məhsul").trim();
    const price = formatPrice(product.price);
    const thumb = (product.thumbnail || "").trim();
    const tryOnUrl = (product.tryOnUrl || product.productUrl || "").trim();
    const initial = (name.charAt(0) || "·").toUpperCase();

    const article = document.createElement("article");
    article.className = "sv-card";
    article.setAttribute("role", "listitem");
    article.style.transitionDelay = `${Math.min(index, 8) * 55}ms`;

    const media = document.createElement("div");
    media.className = "sv-card-media";

    if (thumb) {
      const img = document.createElement("img");
      img.src = thumb;
      img.alt = name;
      img.loading = "lazy";
      img.decoding = "async";
      img.addEventListener("error", () => {
        img.remove();
        const ph = document.createElement("div");
        ph.className = "sv-card-placeholder";
        ph.textContent = initial;
        ph.setAttribute("aria-hidden", "true");
        media.appendChild(ph);
      });
      media.appendChild(img);
    } else {
      const ph = document.createElement("div");
      ph.className = "sv-card-placeholder";
      ph.textContent = initial;
      ph.setAttribute("aria-hidden", "true");
      media.appendChild(ph);
    }

    const body = document.createElement("div");
    body.className = "sv-card-body";

    const meta = document.createElement("div");
    meta.className = "sv-card-meta";

    const title = document.createElement("h3");
    title.className = "sv-card-name";
    title.textContent = name;
    meta.appendChild(title);

    if (price) {
      const priceEl = document.createElement("p");
      priceEl.className = "sv-card-price";
      priceEl.textContent = price;
      meta.appendChild(priceEl);
    }

    const cta = document.createElement(tryOnUrl ? "a" : "button");
    cta.className = "sv-card-cta";
    cta.textContent = "Yoxla";
    if (tryOnUrl) {
      // Same-tab shopper try-on (eynek-like); never open admin /watch lab.
      cta.href = tryOnUrl;
    } else {
      cta.type = "button";
      cta.disabled = true;
      cta.setAttribute("aria-disabled", "true");
      cta.title = "Sınaq linki hazır deyil";
    }

    body.appendChild(meta);
    body.appendChild(cta);
    article.appendChild(media);
    article.appendChild(body);
    return article;
  }

  function renderProducts(products) {
    const list = Array.isArray(products) ? products : [];
    els.productGrid.innerHTML = "";

    if (!list.length) {
      showStatus(
        "Vitrin boşdur",
        "Bu mağazada hələ göstəriləcək məhsul yoxdur. Biraz sonra yenidən baxın."
      );
      return;
    }

    hideStatus();
    els.productCount.hidden = false;
    els.productCount.textContent = `${list.length} məhsul`;

    const cards = list.map((p, i) => productCard(p, i));
    cards.forEach((card) => els.productGrid.appendChild(card));
    observeCards(cards);
  }

  async function loadStore(slug) {
    if (!slug) {
      els.storeName.textContent = "Mağaza tapılmadı";
      setDocumentTitle("");
      requestAnimationFrame(() => els.hero.classList.add("is-in"));
      setupWhatsApp("", DEFAULT_WA);
      showStatus(
        "Ünvan natamamdır",
        "Düzgün mağaza linki belə görünür: /s/magaza-adi. Satıcıdan yeni link istəyin."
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
        setupWhatsApp("", DEFAULT_WA);
        showStatus(
          "Bu vitrin mövcud deyil",
          "Link səhv ola bilər və ya mağaza VİTRİN planında deyil. Satıcı ilə əlaqə saxlayın."
        );
        return;
      }

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const data = await res.json();
      renderHero(data || {});
      setupWhatsApp((data && data.name) || slug, (data && data.whatsapp) || DEFAULT_WA);
      renderProducts((data && data.products) || []);
    } catch (err) {
      console.warn("seller-vitrin load failed", err);
      els.storeName.textContent = slug;
      setDocumentTitle(slug);
      requestAnimationFrame(() => els.hero.classList.add("is-in"));
      setupWhatsApp(slug, DEFAULT_WA);
      showStatus(
        "Vitrin hazırda açıla bilmir",
        "Şəbəkə və ya xidmət müvəqqəti cavab vermir. Səhifəni yeniləyin və ya bir az sonra yenidən cəhd edin."
      );
    }
  }

  loadStore(resolveSlug());
})();
