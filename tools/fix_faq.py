from pathlib import Path
import re

p = Path(r"C:\Users\Elnur\Projects\tryon-wa\app\static\index.html")
h = p.read_text(encoding="utf-8")

faq = r'''id="faq" class="py-16 lg:py-24"><div class="mx-auto max-w-4xl px-5 sm:px-8"><div class="vitrin-reveal"><h2 class="text-3xl font-bold tracking-[-0.03em] text-foreground sm:text-4xl lg:text-[2.75rem] lg:leading-[1.1]">Tez-tez verilən suallar</h2></div><div class="vitrin-reveal vitrin-card mt-10 px-6 py-2 sm:px-8" id="faq-list">
<details class="faq-item border-b border-border last:border-b-0" open>
<summary class="flex cursor-pointer list-none items-center justify-between gap-4 py-5 text-left text-base font-semibold text-foreground sm:text-[17px]">Virtual try-on necə işləyir?<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="faq-chevron h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true"><path d="m6 9 6 6 6-6"></path></svg></summary>
<p class="pb-5 pt-0 text-[15px] leading-relaxed text-muted-foreground">Müştəri güzgüdə və ya telefonda paltar seçir. Sistem onu canlı kamerada və ya şəkildə geyindirir. Ölçü seçib QR ilə sifariş edə bilir.</p>
</details>
<details class="faq-item border-b border-border last:border-b-0">
<summary class="flex cursor-pointer list-none items-center justify-between gap-4 py-5 text-left text-base font-semibold text-foreground sm:text-[17px]">Yalnız mağazada işləyir?<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="faq-chevron h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true"><path d="m6 9 6 6 6-6"></path></svg></summary>
<p class="pb-5 pt-0 text-[15px] leading-relaxed text-muted-foreground">Xeyr. Eyni vitrin ayrıca linklə də açılır: adam QR oxuyur, sınayır və sifariş edir. Güzgü mağazada əlavə kanal kimi qalır.</p>
</details>
<details class="faq-item border-b border-border last:border-b-0">
<summary class="flex cursor-pointer list-none items-center justify-between gap-4 py-5 text-left text-base font-semibold text-foreground sm:text-[17px]">Bir neçə mağaza eyni anda işləyə bilər?<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="faq-chevron h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true"><path d="m6 9 6 6 6-6"></path></svg></summary>
<p class="pb-5 pt-0 text-[15px] leading-relaxed text-muted-foreground">Vitrin, panel və ödəniş paralel işləyir. Canlı seanslar provayder limitinə görə növbəyə düşə bilər; trafik artdıqca paralel seans artırılır.</p>
</details>
<details class="faq-item border-b border-border last:border-b-0">
<summary class="flex cursor-pointer list-none items-center justify-between gap-4 py-5 text-left text-base font-semibold text-foreground sm:text-[17px]">Eynək VTO qaldımı?<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="faq-chevron h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true"><path d="m6 9 6 6 6-6"></path></svg></summary>
<p class="pb-5 pt-0 text-[15px] leading-relaxed text-muted-foreground">Bəli. Köhnə eynək SDK və Studio Developer bölməsindədir. Geyim güzgüsü isə /mirror və /panel üzərindədir.</p>
</details>
</div></div></section>'''

# Replace from id="faq" through end of faq section
m = re.search(r'id="faq" class="py-16 lg:py-24">.*?</section>', h, re.DOTALL)
if not m:
    raise SystemExit("faq section not found")
h = h[: m.start()] + faq + h[m.end() :]
p.write_text(h, encoding="utf-8")
print("faq replaced", len(faq))
