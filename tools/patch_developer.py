from pathlib import Path

p = Path(r"C:\Users\Elnur\Projects\tryon-wa\app\static\index.html")
h = p.read_text(encoding="utf-8")
marker = 'id="developer"'
if marker not in h:
    raise SystemExit("no developer section")

panel = '''
<div id="developer-panel" class="border-t border-border px-6 py-6 sm:px-8 sm:py-7" hidden>
  <p class="text-sm text-muted-foreground mb-4">Eynək VTO skripti, React / SPA açılışı və marketplace inteqrasiyası.</p>
  <p class="text-sm font-medium text-muted-foreground">1. SDK skripti (<code class="font-mono text-foreground">data-store</code> = mağaza ID):</p>
  <pre class="mt-2 overflow-x-auto rounded-2xl bg-code-bg p-4 text-xs text-surface-dark-foreground font-mono" data-snippet-sdk></pre>
  <p class="mt-4 text-sm font-medium text-muted-foreground">2. Düymə:</p>
  <pre class="mt-2 overflow-x-auto rounded-2xl bg-code-bg p-4 text-xs text-surface-dark-foreground font-mono">&lt;button data-eynek-vto="SKU" data-eynek-hide-missing&gt;Üzündə yoxla&lt;/button&gt;</pre>
  <div class="mt-6 flex flex-wrap gap-3">
    <a href="/studio" class="inline-flex h-10 items-center rounded-full border border-border bg-card px-5 text-sm font-medium">Studio</a>
    <a href="/admin" class="inline-flex h-10 items-center rounded-full border border-border bg-card px-5 text-sm font-medium">Admin</a>
  </div>
</div>
'''

needle = 'aria-controls="developer-panel"'
if 'id="developer-panel"' in h:
    print("already patched")
else:
    # Insert panel before closing vitrin-card in developer section (first </div></div></section> after developer)
    i = h.find('id="developer"')
    j = h.find("</section>", i)
    block = h[i:j]
    # insert before last two closing divs of card
    insert_at = h.rfind("</div>", i, j)
    insert_at = h.rfind("</div>", i, insert_at)
    h = h[:insert_at] + panel + h[insert_at:]
    p.write_text(h, encoding="utf-8")
    print("patched developer panel")