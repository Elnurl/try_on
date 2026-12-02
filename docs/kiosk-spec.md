# Virtual Vitrin + VTO Mirror — spec

"Mirror" = istənilən kameralı ekran (mağaza güzgüsü, mall ekranı, planşet, noutbuk, telefon brauzeri).
Kiosk yalnız onun bir formasıdır. Ünvan: `/mirror?store=` (köhnə `/kiosk` də işləyir).

Son tarix: 3 gün (production).

## Məhsul

Şirkət platforması: hər mağaza sahibi öz **virtual vitrinini** açır və məhsullarını istədiyi kimi yerləşdirir.
Əvvəl yalnız eynək idi, indi hər kateqoriya: eynək, saat, zinət, papaq, paltar, alt geyimi, ayaqqabı və s.

Vitrin: `eynek.store`.

## Kiosk axını

1. Mağaza sahibi (özü və ya bizim vasitəmizlə) kameralı touchscreen TV/monitor alır.
2. Monitorda platformaya daxil olur → öz mağazasının kiosk rejimi açılır.
3. Mağazada müştəri:
   - vitrindəki məhsullara baxır / seçir,
   - kamerada öz üzərində necə göründüyünə baxır (VTO),
   - ölçünü yoxlayır,
4. Uyğun gəlirsə yerindəcə **QR** və ya **NFC** ilə ödəyib alır.

## Mövcud baza (bu repo)

- Eynək VTO: pipeline (3 foto → 2.5D/GLB), MediaPipe üz izləmə, `/embed`, SDK, `/studio`, `/admin`.
- Mağazalar, API açarları, satıcı yükləmə linkləri.
- `eynek.store` burada ayrıca mağaza kimi qeydiyyatdadır (SDK ilə VTO qoşur).

## Qərarlar (1 dekabr 2026)

- **Vitrin:** `eynek.store`-a hələ toxunmuruq. Vitrin + kiosku bu repoda localhost-da qururuq.
- **Kateqoriya:** yalnız **geyim**. Paltar sınaması üçün **Anywear** xidmətini yoxlayırıq (hazır platforma).
- **Ödəniş:** POS və ya QR → Apple Pay / Google Pay. İlk versiyada **QR** ilə test.
- **Ölçü:** məhsulun ölçü variantları (S/M/L, 38–44) + stok. Avtomatik ölçü təyini yoxdur.
- **Avadanlıq:** hələ seçilməyib — tövsiyə lazımdır.

## Anywear API (geyim sınaması)

Sənəd: https://anywear.studio/developers

- Real-time: kamera WebRTC ilə gedir, paltar geyinilmiş video geri gəlir (~40 ms/kadr).
- `POST https://api.anywear.studio/live/s_editing/realtime` (server tərəfi, `Authorization: <API_KEY>`),
body: `image_url` (paltar şəkli), `editing_type: "virtual_tryon"`, `resolution` (540p/720p/1080p).
Cavab: `live`, `rtc` (token, kanal), `render_uid`, `client_secret` (brauzer üçün, 10 dəq).
- WebSocket `wss://api.anywear.studio/live/ws/live/connect`: `conn_init` (1) → ack (2) → kamera publish,
`render_uid` subscribe; paltar dəyişmək `switch_prompt` (13) — **pulsuz**; bitirmək `hangup` (5).
- RTC: default Alibaba (`aliyun-rtc-sdk`); `managed_rtc.provider` ilə Agora/Tencent mümkündür.
- Limitlər: **1 live maks. 120 san**, **hesab başına eyni anda 2 live**, min. 10 san.
- Qiymət: 1 kredit = 1 san. Wardrobe paketi $39.99 / 2400 kredit ≈ **$1 / dəqiqə** sınama.
Alternativ: birbaşa Decart Lucy VTON 3.5 — $0.02/san (720p).

Riskler:

- 2 eyni vaxtlı live limiti → çox kiosk üçün Anywear ilə B2B limit danışığı və ya hər mağazaya ayrı hesab.
- 120 san limit → sessiya bitəndə avtomatik yeni live açmaq.

## Avadanlıq tövsiyəsi

Geyim tam boy görünməlidir:

- **Vertikal** touchscreen 43–55" (portret rejimi).
- Windows mini-PC (i5 / Ryzen 5, 16 GB) + **Chrome kiosk rejimi** (`--kiosk`). Android TV-də WebRTC/kamera dəstəyi qeyri-sabitdir.
- 1080p USB kamera, ekranın üstündə ~1.6 m hündürlükdə; müştəri ~2 m məsafədə durur.
- Sabit internet (≥ 20 Mbit upload).

## 3 günlük plan

**Gün 1 — Vitrin + məhsullar**

- Geyim məhsul modeli: ad, qiymət, şəkil(lər), kateqoriya, ölçü variantları + stok.
- Mağaza paneli: geyim əlavə et / redaktə et / stok.
- Kiosk ekranı (`/kiosk?store=`): tam ekran, toxunuşla kateqoriya + məhsul grid-i, boş vaxtda "attract" ekranı.

**Gün 2 — Canlı sınama**

- Server: Anywear live yaradan endpoint (API açarı serverdə qalır).
- Kiosk: kamera → Anywear → geyinilmiş video tam ekran; məhsul dəyişəndə `switch_prompt`.
- Sessiya taymeri, 120 san bitəndə yeniləmə, xəta/limit halları.

**Gün 3 — Ölçü + ödəniş + production**

- Ölçü seçimi (yalnız stokda olanlar).
- Sifariş + QR → telefonda ödəniş səhifəsi (Apple Pay / Google Pay) → kioskda "ödənildi" ekranı.
- Deploy, real kiosk avadanlığında test.

## Görülən iş

- `app/garments.py` — geyim kataloqu (ad, kateqoriya, qiymət, ölçü+stok, şəkil ≤1280 px).
- `app/anywear.py` — Anywear live serverdə yaradılır (açar brauzerə getmir), Agora RTC.
- API: `GET /v1/stores/{store}/garments` (public), `GET|POST /v1/garments`, `DELETE /v1/garments/{id}`,
`POST /v1/kiosk/live` (mağaza açarı ilə).
- `/kiosk?store=` — kamera + canlı sınama, yan panel (kateqoriya, geyim, ölçü, "Al"),
45 san toxunuş olmasa sessiya bağlanır, 120 san limitində avtomatik yenilənir.
Mağaza adına 5 dəfə toxunmaq → ekranı hesabdan çıxarmaq.
- `/panel` — mağaza sahibi geyim əlavə edir / redaktə / silir.
- Localhost demo mağaza: `demo-geyim` (4 yer tutucu geyim).
- Anywear API açarı `.env`-də. Sorğuda `User-Agent` mütləqdir (Python default UA → Cloudflare 403).
Live yaradılır (`provider=agora`). Balans azdır: `live_duration` 20 san-a qısaldılır → kredit almaq lazımdır.

Yoxlanmayıb: kamerada tam canlı axın (WebSocket → Agora → render) — real Chrome + webcam ilə test.

## Öz mühərrikimiz (Anywear-dən asılılığı aradan qaldırmaq)

Anywear = Decart Lucy VTON (qapalı, real-time video model, böyük GPU klasteri). Onu sıfırdan təkrarlamaq
araşdırma laboratoriyası səviyyəsində işdir. Real yol: açıq kommersiya modeli + öz real-time sxemimiz.

Lisenziya (kommersiya):

- **FASHN VTON v1.5 — Apache-2.0** (kod + çəkilər), 972M, ~8 GB VRAM, ~5 san/şəkil (H100), 576×864.
`fashn-human-parser`-in ayrıca şərtləri var — kommersiyadan əvvəl yoxlamaq.
- Leffa — MIT, amma DressCode/VITON-HD üzərində öyrədilib (qeyri-kommersiya data) → riskli.
- IDM-VTON, CatVTON, OOTDiffusion, FitDiT, MagicTryOn — **CC BY-NC-SA, kommersiya olmaz**.

Real-time sxem — LiveMirror (arXiv 2611.30461): tək 16 GB GPU-da (RTX 4080) canlı güzgü.

- Generator ayrıca axında açar kadr (keyframe) yaradır, ekranı heç vaxt bloklamır.
- Hər göstərilən kadr = son açar kadrın DIS optical flow ilə cari kadra əyilməsi (warp), 25 FPS @720p.
- Yeni açar kadr yalnız cross-fade ilə girir; "hold" rejimi: yalnız geyim dəyişəndə / böyük hərəkətdə yenilə.

Mərhələlər:

1. **Şəkil rejimi (öz):** kiosk "Şəkil çək" → FASHN ilə HD sınama şəkli (5–15 san). Lisenziya xərci yoxdur.
2. **Canlı güzgü (öz):** LiveMirror sxemi + FASHN açar kadrları (hold rejimi), MediaPipe seqmentasiya, DIS flow.
3. **Sürət:** FASHN-ı az addıma distill etmək / öz modelimizi öyrətmək (FASHN: sıfırdan $5–10k);

   öz kommersiya datasetimiz lazımdır (VITON-HD, DressCode qeyri-kommersiyadır).

Mühərrik seçimi kioskda: `anywear` (canlı, ödənişli) | `own` (öz GPU).

GPU: dev — RTX 4070 Laptop 8 GB (sərhəddə). Production — kiosk başına RTX 4080/4090 PC
və ya mərkəzi GPU server (bir neçə kiosk).

## Test nəticələri (1 dekabr 2026, pulsuz HF Spaces)

Giriş: FASHN nümunəsi (model.webp + garment.webp), `tmp_qa/vto/`.

- **Leffa** (`franciszzj/Leffa`): OK, 14.6 san, keyfiyyət çox yaxşı (loqo, poza, üz, fon qorunur).
Lisenziya riski: çəkilər qeyri-kommersiya dataset üzərində.
- **FASHN v1.5** (`fashn-ai/fashn-vton-1.5`): 9 cəhd — hamısı "Queue is full". Pulsuz demo etibarsızdır;
özümüz host etməliyik (lokal RTX 4070 və ya bulud GPU).
- **Kolors** (`Kwai-Kolors/Kolors-Virtual-Try-On`): API bağlıdır.

## Alternativ servislər

| Servis | Növ | Qiymət | Pulsuz |
| --- | --- | --- | --- |
| Anywear (Decart) | canlı video | ~$0.0167/san (paketlə) | 3 sınama |
| **iKawn Mirror** | canlı video, kiosk SDK | **$0.008/san** | 300 san |
| Decart Lucy 2.1 VTON (fal.ai) | canlı video | $0.02/san | — |
| TryItOn | canlı + şəkil API | kredit | pulsuz hesab |
| Style3D AI | şəkil (StyleNext Garment Try-On) | ¥49.9/ay (300 kredit), sınama = 20 kredit | 50 kredit (~2 sınama), watermark |
| Google Vertex Virtual Try-On | şəkil | $0.06/şəkil | — |
| FASHN API | şəkil | $0.075/kredit | — |
| Lightchain (Scroll, Yaponiya/Çin) | dizayn + kataloq şəkli | sorğu ilə | — (kiosk üçün deyil) |

## Mağazada axın (ilk satış üçün)

1. Müştəri ekranda paltar seçir **və ya** rəfdən paltarı götürüb etiketindəki QR-ı kameraya göstərir.
2. Paltar dərhal VTO-da üstündə görünür (iKawn).
3. "Ölçümü tap": boy + çəki → tövsiyə olunan ölçü (S/M/L... və 46/48/50). Bitibsə ən yaxın, bərabərdirsə böyük ölçü.
4. Bəyənsə → QR ilə ödəniş (provayder hələ qoşulmayıb).

- QR etiket: paneldə hər paltarda "QR etiket" → 70×100 mm çap. Məzmun `EYNEK:G:<store>:<garment>`.
  Güzgü kameranı 400 ms-dən bir tam kadrda oxuyur (jsQR, öz serverimizdə). Etiketi kameraya 30–60 sm yaxın tutmaq lazımdır.
- Ölçü tövsiyəsi çəki cədvəli + boy düzəlişi ilə işləyir (kamera ilə ölçmə miqyas olmadan dəqiq deyil). Pilotda real alınan ölçüləri
  yazıb cədvəli kalibrləməliyik.

## Provayderlər

- **iKawn Mirror** (əsas): açar `.env`-də `IKAWN_API_KEY`, 300 pulsuz san, $0.008/san. Server `POST /v1/sessions`
  (Idempotency-Key) → güzgü `https://api.ikawn.com/sdk/mirror.js` (`createMirrorClient`, `connect`, `live.set`).
  Seansın max müddəti yoxdur, default 1 eyni anda seans, artığı pulsuz növbədə gözləyir.
- **Anywear** (ehtiyat): `ANYWEAR_API_KEY`. Seçim: `MIRROR_PROVIDER=ikawn|anywear`, boşdursa açarı olan birinci.

## Öz mühərrik — FASHN lokal (noutbuk)

- Quraşdırılıb: `C:\Users\Elnur\Projects\fashn-vton-1.5` (öz `.venv`, torch 2.6 cu124, çəkilər `weights/` ~2.2 GB).
- RTX 4070 Laptop 8 GB: 30 addım ≈ 40 san/şəkil (1.3 san/addım), 576×864. Keyfiyyət yaxşıdır (loqo, qırışlar, üz qorunur).
- Gözlənti: RTX 4090 ~3 dəfə sürətli (~10–13 san), H100 ~5 san. Realtime üçün tək başına yavaşdır → LiveMirror üsulu
  (az addım + açar kadr + optik axın) lazımdır.

## Xərc modeli (real-time, ən ucuz: iKawn $0.008/san)

- 1 müştəri ≈ 75 san aktiv axın ≈ $0.60 (≈1 AZN). Ekran: 20/50/120 müştəri/gün → $360 / $900 / $2,160 ayda.
- Satış arqumenti: orta 50 nəfər/gün, 10–20% alır, çek 60 AZN → 300–600 AZN satış/gün, xərc ≈51 AZN/gün →
  **"hər 1 AZN sınama xərcinə 6–12 AZN satış"**.

Qorumalar (güzgüdə hazırdır):
- İnsan detektoru (MediaPipe `selfie_multiclass`, istənilən məsafə): kadrda insan yoxdursa seans açılmır,
  5 san insan + toxunuş yoxdursa seans bağlanır, insan qayıdanda avtomatik davam edir.
- Toxunuş 20 san yoxdursa (və insan getdisə) güzgü başlanğıca qayıdır.
- Müştəri başına **30 san** canlı büdcə (default; mağaza/admin `live_budget_sec` 15–120) → sonra "Davam et" (yeni paket). Sayğac qalan büdcəni göstərir. Global default: env `LIVE_BUDGET_SECONDS=30`.
- Paltar dəyişmək eyni seans daxilində (pulsuz switch).

Növbəti optimallaşdırma (planda):
- "10 san canlı + klip": ilk paltar canlı; sonra 5–6 san kamera klipi yazılır, digər paltarlar həmin klip
  üzərində qısa seansla hazırlanır və nəticə lokal loop olunur. Anywear-də hər seans min. 10 san ödənir →
  paltar başına ≈10 san. 4 paltar ≈ 40 san ≈ $0.32 (iKawn), indikinin təxminən yarısı.
- HD şəkil: öz FASHN modelimizlə (servisə pul getmir).

## GPU server icarəsi (öz mühərrikimiz üçün)

| Provayder | GPU | Qiymət | Qeyd |
| --- | --- | --- | --- |
| Vast.ai | RTX 4090 24 GB | $0.27–0.47/saat (≈$197/ay) | marketplace, saniyəlik ödəniş |
| RunPod Community | RTX 4090 | $0.34/saat | Secure Cloud $0.89/saat |
| TensorDock | RTX 4090 | $0.35/saat | $5 min. depozit |
| Salad | RTX 4090 | $0.44/saat (spot $0.16) | |
| Unihost AZM-04 | RTX 4090, ayrılmış server | €359.90/ay | aylıq, Avropa |
| Hetzner | RTX PRO 4000 | €214/ay + quraşdırma | 4090 yoxdur |
| AzInTelecom / AZINCLOUD (Bakı) | NVIDIA H200 superkompüter | qiymət açıq deyil | dövlət/iri şirkətlər üçün; info@azincloud.az |

Saatlıq və aylıq: 4090 üçün gündə ~15 saatdan çox işləyirsə aylıq server sərfəlidir (Unihost vs RunPod Secure).

## Açıq suallar

- Anywear API açarı (hesab sənin adına açılmalıdır).
- QR ödəniş üçün provayder (test üçün Stripe test mode, real üçün yerli bank/Payriff/Epoint?).     iKawn hələ sınanmayıb. Saniyəlik qiyməti onların saytından götürmüşəm, real hesablamanı onların API-si ilə 300 pulsuz saniyədə yoxlayacağıq.
- Həcm endirimi: iKawn böyük alışlarda endirim verdiyini yazır. Bu, yuxarıdakı xərcləri aşağı salar.
- Valyuta məzənnəsi: hesablamada 1 USD = 1.70 AZN götürmüşəm.
