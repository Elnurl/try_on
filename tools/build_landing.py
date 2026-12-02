"""Assemble landing page from Lovable SSR snapshot + local assets."""
from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
AGENT = Path(r"C:\Users\Elnur\.cursor\projects\c-Users-Elnur-Projects-tryon-wa\agent-tools")
OUT = ROOT / "app" / "static" / "index.html"

lovable = (AGENT / "lovable-index.html").read_text(encoding="utf-8")
main = (AGENT / "main-extract.html").read_text(encoding="utf-8")

# Header: from vitrin-page-bg open through </header>
hdr_m = re.search(
    r'(<div class="vitrin-page-bg[^>]*>)\s*(<header[\s\S]*?</header>)',
    lovable,
)
if not hdr_m:
    raise SystemExit("header not found in lovable HTML")
page_open, header = hdr_m.group(1), hdr_m.group(2)

# Footer before closing vitrin-page-bg
ftr_m = re.search(r"(<footer[\s\S]*?</footer>)", lovable)
footer = ftr_m.group(1) if ftr_m else ""

main_inner = main.removeprefix("<main>").removesuffix("</main>").strip()

# SSR leaves React placeholders; mobile nav + developer need minimal hooks.
header = header.replace('aria-controls="mobile-nav"', 'aria-controls="mobile-nav" id="navToggleBtn"')
header = header.replace(
    'class="hidden md:block"',
    'class="hidden md:block desktop-nav-cta"',
)

document = f"""<!DOCTYPE html>
<html lang="az">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>VİTRİN — Mağazalar üçün virtual paltar sınağı</title>
    <meta
      name="description"
      content="Paltarı seç, özündə gör, QR ilə al. Mağaza sahibləri üçün 14 günlük risksiz virtual paltar sınağı."
    />
    <link rel="icon" href="/static/favicon.svg" />
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link
      href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=Manrope:wght@300;400;500;600;700;800&display=swap"
      rel="stylesheet"
    />
    <link rel="stylesheet" href="/static/vitrin-landing.css?v=1" />
  </head>
  <body>
    {page_open}
      {header}
      <div id="mobile-nav" hidden aria-label="Mobil menyu"></div>
      <main>
{main_inner}
      </main>
      {footer}
    </div>
    <script src="/sdk/eynek-vto.js" data-store="demo" defer></script>
    <script src="/static/home.js?v=1" defer></script>
  </body>
</html>
"""

OUT.write_text(document, encoding="utf-8")

# Developer panel is client-only in Lovable SSR; append collapsible body.
import subprocess

subprocess.run([str(ROOT / "tools" / "patch_developer.py")], check=False)

text = OUT.read_text(encoding="utf-8")
text = text.replace("Bir sınama maksimum 45 saniyə", "Bir sınama maksimum 30 saniyə (mağaza üzrə artırıla bilər)")
text = text.replace(
    "Əvvəl 2–3 mağaza ilə başlayırıq. Siz də qoşulun.",
    "Mağazanızda 14 gün risksiz sınayın.",
)
cta_sub = (
    '<p class="mx-auto mt-4 max-w-xl text-base leading-relaxed text-surface-dark-muted sm:text-lg">'
    "Abunə öhdəliyi olmadan virtual güzgünü yoxlayın — qərarı öz müştəri axınınızda verin.</p>"
)
needle = 'Mağazanızda 14 gün risksiz sınayın.</h2><div class="mt-8 flex flex-wrap items-center justify-center gap-3.5">'
if needle in text and cta_sub not in text:
    text = text.replace(needle, f'Mağazanızda 14 gün risksiz sınayın.</h2>{cta_sub}<div class="mt-8 flex flex-wrap items-center justify-center gap-3.5">')
OUT.write_text(text, encoding="utf-8")
# Custom package row under public tariffs; drop tariff footer note
subprocess.run([str(ROOT / "tools" / "patch_tarif_custom.py")], check=False)
subprocess.run([str(ROOT / "tools" / "remove_commission_note.py")], check=False)
subprocess.run([str(ROOT / "tools" / "fix_faq.py")], check=False)
subprocess.run([str(ROOT / "tools" / "remove_hardware_section.py")], check=False)
print("wrote", OUT, "bytes", OUT.stat().st_size)