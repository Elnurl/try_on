from pathlib import Path
import re

p = Path(r"C:\Users\Elnur\Projects\tryon-wa\app\static\index.html")
h = p.read_text(encoding="utf-8")

# Prefer id if present; otherwise match by heading
pat = re.compile(
    r'<section[^>]*>\s*<div class="mx-auto max-w-6xl[^"]*"[^>]*>\s*'
    r'<div class="vitrin-reveal[^"]*"[^>]*>\s*'
    r'<h2[^>]*>Avadanlıq və quraşdırma</h2>.*?</section>',
    re.DOTALL,
)
new, n = pat.subn("", h, count=1)
if n != 1:
    i = h.find("Avadanlıq və quraşdırma")
    if i < 0:
        raise SystemExit("section not found")
    start = h.rfind("<section", 0, i)
    end = h.find("</section>", i) + len("</section>")
    new = h[:start] + h[end:]
    print("removed via span", start, end)
else:
    print("removed via regex")

p.write_text(new, encoding="utf-8")
