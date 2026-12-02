from pathlib import Path

p = Path(r"C:\Users\Elnur\Projects\tryon-wa\app\static\index.html")
h = p.read_text(encoding="utf-8")

old_sub = "14 gün risksiz sınaqla başlayın, mağazanızın axınına uyğun paketi seçin."
new_sub = "Mağaza üçün açıq paketlər. Şəbəkə, brend və ya tədbir üçün — sizə özəl təklif."

if old_sub in h:
    h = h.replace(old_sub, new_sub, 1)

wa = (
    "https://wa.me/994773219816?text="
    "Salam%2C%20V%C4%B0TR%C4%B0N%20%C3%BCz%C9%99r%C9%99%20%C3%B6z%C9%99l%20paket%20"
    "%28%C5%9F%C9%99b%C9%99k%C9%99%2C%20tam%20sistem%20v%C9%99%20ya%20t%C9%99dbir%29%20"
    "haqq%C4%B1nda%20m%C9%99lumat%20almaq%20ist%C9%99yir%C9%99m."
)

custom_card = f'''</div><div style="transition-delay:200ms" class="vitrin-reveal vitrin-card mt-5 flex flex-col gap-5 p-7 sm:mt-6 sm:flex-row sm:items-center sm:justify-between sm:p-8 lg:gap-8"><div class="min-w-0 max-w-2xl"><div class="flex flex-wrap items-center gap-3"><h3 class="text-xl font-bold tracking-[-0.02em]">Sizə özəl paket</h3><span class="rounded-full border border-border bg-secondary px-3 py-1 text-xs font-medium text-foreground">Şəbəkə · Turnkey · Tədbir</span></div><p class="mt-3 text-[15px] leading-relaxed text-muted-foreground">Bir neçə mağaza, brend totemi / tam sistem, mall və ya korporativ tədbir — ehtiyacınıza uyğun fərdi təklif. Qiymət görüş və ya WhatsApp-da razılaşdırılır.</p></div><div class="shrink-0"><a href="{wa}" target="_blank" rel="noopener noreferrer" class="inline-flex w-full items-center justify-center gap-2 whitespace-nowrap rounded-full border border-border bg-primary px-7 text-[15px] font-medium text-primary-foreground transition-all duration-200 hover:bg-primary/88 active:scale-[0.99] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring h-12 sm:w-auto">Fərdi təklif al</a></div>'''

# Insert after the 3-card grid closes: first occurrence of this pattern after tarif
needle = (
    'h-12 px-7 text-[15px] w-full">14 gün pulsuz sına</a></div></div></div>'
    '<div class="mt-7 flex flex-col gap-2 text-sm text-muted-foreground'
)

# The Standart card is dark and ends differently - find commission footer after tarif
marker = 'Satışdan komissiya: 0%'
idx = h.find(marker)
if idx < 0:
    raise SystemExit("commission marker not found")

# Find the start of the footer div before commission (the mt-7 flex after pricing grid)
footer_start = h.rfind('<div class="mt-7 flex flex-col gap-2 text-sm text-muted-foreground', 0, idx)
if footer_start < 0:
    raise SystemExit("footer start not found")

# Grid closes just before footer: ...</div></div> then footer
# We need to insert custom card BETWEEN grid close and footer
# Looking at structure: </div> (standart) </div> (grid) then footer
# footer_start points to footer; characters before should be </div> closing grid

if "Sizə özəl paket" in h:
    print("already has custom package")
else:
    # Insert custom card so it sits after grid: replace `</div>` + footer with custom + footer
    # Actually custom_card starts with </div> which would close grid early wrongly.
    # Better: insert AFTER the grid-closing </div>
    insert_at = footer_start
    # Verify we're right after grid
    before = h[insert_at - 20 : insert_at]
    print("before footer:", repr(before))
    card = f'''<div style="transition-delay:200ms" class="vitrin-reveal vitrin-card mt-5 flex flex-col gap-5 p-7 sm:mt-6 sm:flex-row sm:items-center sm:justify-between sm:p-8 lg:gap-8"><div class="min-w-0 max-w-2xl"><div class="flex flex-wrap items-center gap-3"><h3 class="text-xl font-bold tracking-[-0.02em]">Sizə özəl paket</h3><span class="rounded-full border border-border bg-secondary px-3 py-1 text-xs font-medium text-foreground">Şəbəkə · Turnkey · Tədbir</span></div><p class="mt-3 text-[15px] leading-relaxed text-muted-foreground">Bir neçə mağaza, brend totemi / tam sistem, mall və ya korporativ tədbir — ehtiyacınıza uyğun fərdi təklif. Qiymət görüş və ya WhatsApp-da razılaşdırılır.</p></div><div class="shrink-0"><a href="{wa}" target="_blank" rel="noopener noreferrer" class="inline-flex w-full items-center justify-center gap-2 whitespace-nowrap rounded-full bg-primary px-7 text-[15px] font-medium text-primary-foreground transition-all duration-200 hover:bg-primary/88 active:scale-[0.99] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring h-12 sm:w-auto">Fərdi təklif al</a></div></div>'''
    h = h[:insert_at] + card + h[insert_at:]
    p.write_text(h, encoding="utf-8")
    print("patched ok")
