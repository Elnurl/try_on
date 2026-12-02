from pathlib import Path
import re

p = Path(r"C:\Users\Elnur\Projects\tryon-wa\app\static\index.html")
h = p.read_text(encoding="utf-8")
# Remove the footer note under tariffs
pat = re.compile(
    r'<div class="mt-7 flex flex-col gap-2 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between">'
    r'<p class="font-semibold text-foreground">Satışdan komissiya: 0%</p>'
    r'<p>Bir sınama maksimum 30 saniyə \(mağaza üzrə artırıla bilər\); boş seans avtomatik bağlanır\.</p>'
    r"</div>",
    re.DOTALL,
)
new, n = pat.subn("", h, count=1)
if n != 1:
    # try looser match
    i = h.find("Satışdan komissiya: 0%")
    if i < 0:
        raise SystemExit("not found")
    start = h.rfind("<div", 0, i)
    end = h.find("</div>", i) + len("</div>")
    new = h[:start] + h[end:]
    print("removed via span", start, end)
else:
    print("removed via regex")
p.write_text(new, encoding="utf-8")
