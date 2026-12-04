# Remote güzgü — telefon pult + selfie / endirmə

Qısa spesifikasiya (MVP). Vizyon: FXMirror tipli — telefon kataloq, böyük ekran VTO.

## Axın

1. Alıcı rəfdə paltarı bəyənir → paltar QR-ını **telefonla** oxuyur.
2. Telefonda **/remote?store=&add=** açılır → məhsul **Seçdiklərim**-ə düşür.
3. Alıcı güzgüyə yaxınlaşır → güzgü QR-ını oxuyur (`/remote?store=&pair=`).
4. Telefon güzgüyə qoşulur → seçilmiş paltar güzgüdə VTO-da açılır.
5. Telefonda **Şəkil / Video / Pauza / Bitir / Al**.

## Ekranlar

### A) Güzgü (`/mirror?store=ID&mode=display`)
- Tam ekran kamera + iKawn live.
- Yuxarı/alt: status (“Telefonda seçin”, qalan saniyə).
- Attract: QR (`/remote?store=ID&pair=TOKEN`).
- Kataloq paneli gizlidir və ya oxumaq üçündür; seçim telefonda.
- Snapshot/video nəticəsi qısa önizləmə (opsional).

### B) Telefon pult (`/remote?store=ID&pair=TOKEN`)
- Kataloq grid (şəkil, ad, qiymət).
- Ölçü seçimi.
- Aktiv paltar işarəsi.
- Düymələr:
  - **Şəkil çək** — güzgü kadrı (VTO overlay ilə) → telefona JPEG.
  - **Qısa video** — 3–5 san klip (mümkünsə) → MP4/WebM.
  - **Endir** / **Paylaş** — brauzer download / Web Share API.
  - **Bitir** — pair bağlanır.

## Pairing

| Addım | Davranış |
|---|---|
| Güzgü açılır | Server `pair_token` (TTL 2–5 dəq, bir dəfəlik) + QR |
| Telefon QR | Token validate → `session_id` |
| Seçim | `POST/WS garment_id` → güzgü `live.set(referenceImage)` |
| Timeout | 90–120 san hərəkətsizlik və ya live budget bitəndə pair düşür |
| Konflikt | Eyni güzgü = 1 aktiv remote; ikincisi “növbədə” / “məşğuldur” |

## API (minimal)

```
POST /v1/mirror/pair          → { pair_token, qr_url, expires_at }
GET  /v1/mirror/pair/:token   → { store, session_id, status }
WS   /v1/mirror/pair/:id      → events: garment_selected, size_selected, capture_photo, capture_video, ended
POST /v1/mirror/capture       → { type: photo|video } → job → download_url (short TTL)
```

Auth: store public mirror + short-lived pair token (API key telefona getmir).

## Şəkil / video endirmə

- **Şəkil:** güzgü canvas və ya iKawn frame capture → server/opt. birbaşa client → telefon `download` / Share.
- **Video:** MVP-də 3–5 san MediaRecorder (güzgü tabında və ya remote-a stream preview). Əgər iKawn frame export vermirsə: əvvəl **yalnız şəkil**; video Faza 1.1.
- Bir düymə: “Yadda saxla” = hazır faylı endirir (əlavə app yox).
- Fayl adı: `vitrin-{store}-{garment}-{timestamp}.jpg|.mp4`.
- Məxfilik: URL 10–15 dəqiqəlik; serverdə uzun saxlama yox (MVP).

## Avadanlıq

Monitor (sensor optional) + webcam + mini-PC + Chrome kiosk + Wi‑Fi.  
Sensor: adam yoxdursa attract; gələndə QR (MediaPipe artıq plana uyğun).

## MVP sərhədi / sonra

| MVP | Sonra |
|---|---|
| QR pair + telefon kataloq + güzgüdə paltar | NFC, native app |
| Şəkil çək + endir / paylaş | Stabil 5 san video |
| 1 remote / 1 güzgü | Multi-mirror, növbə UI |
| iKawn live | FASHN foto eyni pultla |

## Uğur meyarı

Alıcı 30 saniyədə: QR → paltar seç → güzgüdə görür → şəkil endirir.  
Ekrana toxunmadan tam axın işləyir.
