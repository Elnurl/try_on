"use strict";

const HERO_STEPS = [
  { id: "sec", label: "Seç", status: "Paltar seçildi", detail: "Ölçü: S · M · L", sheen: true, scan: false },
  { id: "gor", label: "Gör", status: "Özündə göstərilir", detail: "Canlı güzgü sınağı", sheen: false, scan: true },
  { id: "qr", label: "QR ilə al", status: "Sifariş QR-ı hazır", detail: "Telefonla skan et", sheen: false, scan: false },
];

const ACTIVE_BTN =
  "scale-105 bg-surface-dark text-surface-dark-foreground ring-2 ring-accent/80";
const IDLE_BTN = "bg-surface-dark/82 text-surface-dark-foreground/90 hover:bg-surface-dark";

function initReveal() {
  const nodes = document.querySelectorAll(".vitrin-reveal:not(.vitrin-reveal-in)");
  if (!nodes.length) return;
  const io = new IntersectionObserver(
    (entries) => {
      entries.forEach((e) => {
        if (!e.isIntersecting) return;
        e.target.classList.add("vitrin-reveal-in");
        io.unobserve(e.target);
      });
    },
    { threshold: 0.12, rootMargin: "0px 0px -32px 0px" }
  );
  nodes.forEach((el) => io.observe(el));
}

function initMobileNav() {
  const btn = document.querySelector('[aria-controls="mobile-nav"]');
  if (!btn) return;
  const panel = document.getElementById("mobile-nav");
  if (!panel) return;

  panel.className =
    "fixed inset-x-0 top-[4.5rem] z-40 border-b border-border bg-background/95 px-5 py-4 backdrop-blur-xl md:hidden";
  panel.hidden = true;
  panel.innerHTML = `
    <nav class="flex flex-col gap-1" aria-label="Mobil menyu">
      <a href="#nece" class="rounded-lg px-3 py-3 text-base font-medium text-foreground">Necə işləyir</a>
      <a href="#niye" class="rounded-lg px-3 py-3 text-base font-medium text-foreground">Niyə</a>
      <a href="#tarif" class="rounded-lg px-3 py-3 text-base font-medium text-foreground">Tarif</a>
      <a href="#faq" class="rounded-lg px-3 py-3 text-base font-medium text-foreground">FAQ</a>
      <a href="/panel" class="mt-2 inline-flex h-11 items-center justify-center rounded-full bg-primary px-5 text-sm font-medium text-primary-foreground">Mağazama gir</a>
    </nav>`;

  const close = () => {
    panel.hidden = true;
    btn.setAttribute("aria-expanded", "false");
  };
  const open = () => {
    panel.hidden = false;
    btn.setAttribute("aria-expanded", "true");
  };

  btn.addEventListener("click", () => {
    if (panel.hidden) open();
    else close();
  });
  panel.querySelectorAll("a").forEach((a) => a.addEventListener("click", close));
  window.addEventListener("resize", () => {
    if (window.innerWidth >= 768) close();
  });
}

function initDeveloper() {
  const section = document.getElementById("developer");
  if (!section) return;
  const toggle = section.querySelector('button[aria-controls="developer-panel"]');
  const panel = document.getElementById("developer-panel");
  if (!toggle || !panel) return;
  const chevron = toggle.querySelector("svg.lucide-chevron-down");
  let open = false;
  panel.hidden = true;
  toggle.setAttribute("aria-expanded", "false");

  toggle.addEventListener("click", () => {
    open = !open;
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
    chevron?.classList.toggle("rotate-180", open);
  });
}

function initHeroDemo() {
  const figure = document.querySelector("#top figure.vitrin-card");
  if (!figure) return;

  const img = figure.querySelector("img");
  const stage = img?.parentElement;
  if (!img || !stage) return;

  let sheen = stage.querySelector(".vitrin-sheen-sweep");
  let scanWrap = stage.querySelector(".vitrin-scan-wrap");
  if (!sheen) {
    sheen = document.createElement("div");
    sheen.className = "vitrin-sheen-sweep pointer-events-none absolute inset-y-0 left-0 w-1/3";
    sheen.setAttribute("aria-hidden", "true");
    stage.appendChild(sheen);
  }
  if (!scanWrap) {
    scanWrap = document.createElement("div");
    scanWrap.className =
      "vitrin-scan-wrap pointer-events-none absolute top-[9%] bottom-[14%] left-[48.5%] w-[21.5%] overflow-hidden rounded-[14px] ring-1 ring-accent/70";
    scanWrap.hidden = true;
    scanWrap.setAttribute("aria-hidden", "true");
    scanWrap.innerHTML = '<div class="vitrin-scan-line h-12 w-full"></div>';
    stage.appendChild(scanWrap);
  }

  const badge = stage.querySelector('[aria-live="polite"].vitrin-float-badge') ||
    stage.querySelector('[aria-live="polite"]');
  const statusEl = badge?.querySelector("p.font-semibold") || badge?.querySelectorAll("p")[0];
  const detailEl = badge?.querySelectorAll("p")[1];
  const bar = badge?.querySelector(".vitrin-step-bar")?.parentElement?.querySelector(".bg-accent");

  const floatBtns = [...stage.querySelectorAll("button.vitrin-float-badge")].filter(
    (b) => HERO_STEPS.some((s) => b.textContent.includes(s.label))
  );

  const mobileRow = figure.querySelector(".sm\\:hidden");
  const mobileCounter = mobileRow?.querySelector("span.text-accent");

  let step = 0;
  let paused = false;
  let parallax = { x: 0, y: 0 };
  let timer = 0;

  const applyStep = (idx) => {
    step = idx;
    const s = HERO_STEPS[idx];
    sheen.hidden = !s.sheen;
    scanWrap.hidden = !s.scan;
    if (statusEl) statusEl.textContent = s.status;
    if (detailEl) detailEl.textContent = s.detail;
    if (mobileCounter) mobileCounter.textContent = `${idx + 1} / ${HERO_STEPS.length}`;
    if (bar) {
      bar.classList.remove("vitrin-step-bar");
      if (!paused) {
        void bar.offsetWidth;
        bar.classList.add("vitrin-step-bar");
      }
    }
    floatBtns.forEach((btn, i) => {
      const on = i === idx;
      btn.setAttribute("aria-pressed", on ? "true" : "false");
      btn.className = btn.className
        .replace(ACTIVE_BTN, "")
        .replace(IDLE_BTN, "")
        .replace(/\s+/g, " ")
        .trim();
      const base =
        "vitrin-float-badge inline-flex cursor-pointer items-center gap-2 rounded-full px-3.5 py-1.5 text-xs font-semibold tracking-wide backdrop-blur-md transition-all duration-300 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent sm:text-sm";
      const float = i === 0 ? "vitrin-float-slow" : i === 1 ? "vitrin-float-mid" : "vitrin-float-alt";
      btn.className = `${base} ${float} ${on ? ACTIVE_BTN : IDLE_BTN}`;
      const dot = btn.querySelector(".vitrin-pulse-dot");
      if (dot) dot.remove();
      if (on && !paused) {
        const pulse = document.createElement("span");
        pulse.className = "vitrin-pulse-dot absolute inline-flex h-full w-full rounded-full bg-accent";
        pulse.setAttribute("aria-hidden", "true");
        const wrap = btn.querySelector(".relative.flex.h-2");
        if (wrap) wrap.prepend(pulse);
      }
    });
    img.style.transform = `scale(1.02) translate3d(${parallax.x * -1}px, ${parallax.y * -1}px, 0)`;
    floatBtns.forEach((btn, i) => {
      const slot = btn.parentElement;
      if (!slot) return;
      const k = i === 1 ? 1.2 : 1.2;
      slot.style.transform = `translate3d(${parallax.x * k}px, ${parallax.y * k}px, 0)`;
    });
  };

  const schedule = () => {
    clearInterval(timer);
    if (paused) return;
    timer = window.setInterval(() => applyStep((step + 1) % HERO_STEPS.length), 2800);
  };

  floatBtns.forEach((btn, i) => {
    btn.addEventListener("click", () => {
      applyStep(i);
      schedule();
    });
  });

  figure.addEventListener("pointerenter", () => {
    paused = true;
    clearInterval(timer);
    applyStep(step);
  });
  figure.addEventListener("pointerleave", () => {
    paused = false;
    parallax = { x: 0, y: 0 };
    applyStep(step);
    schedule();
  });
  figure.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse") return;
    const r = figure.getBoundingClientRect();
    parallax = {
      x: Math.round(((e.clientX - r.left) / r.width - 0.5) * 6),
      y: Math.round(((e.clientY - r.top) / r.height - 0.5) * 6),
    };
    applyStep(step);
  });

  applyStep(0);
  schedule();
}

function initCopyButtons() {
  document.querySelectorAll("[data-copy]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const text = btn.getAttribute("data-copy") || "";
      try {
        await navigator.clipboard.writeText(text);
        const prev = btn.textContent;
        btn.textContent = "Kopyalandı";
        setTimeout(() => {
          btn.textContent = prev;
        }, 1800);
      } catch {
        /* ignore */
      }
    });
  });
}

function initFaq() {
  const list = document.getElementById("faq-list");
  if (!list) return;
  list.querySelectorAll("details.faq-item").forEach((item) => {
    item.addEventListener("toggle", () => {
      if (!item.open) return;
      list.querySelectorAll("details.faq-item").forEach((other) => {
        if (other !== item) other.open = false;
      });
    });
  });
}

document.addEventListener("DOMContentLoaded", () => {
  initReveal();
  initMobileNav();
  initDeveloper();
  initHeroDemo();
  initCopyButtons();
  initFaq();

  const snippet = document.querySelector("[data-snippet-sdk]");
  if (snippet) {
    snippet.textContent = `<script src="${location.origin}/sdk/eynek-vto.js" data-store="MAĞAZA_ID" async><\/script>`;
  }
});