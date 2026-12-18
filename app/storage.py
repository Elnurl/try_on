"""JSON-on-disk storage for tenants (stores) and their try-on products.

data/
  secret.key                    HMAC secret for upload tokens
  stores.json                   {store_id: {name, key_hash, created}}
  products/{store}/{sku}/       manifest.json, front.png, thumb.png, photo-*.jpg
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import io
import json
import os
import re
import secrets
import shutil
import threading
import time
from pathlib import Path

from PIL import Image, ImageDraw

from app.pipeline import Asset

DATA = Path(os.environ.get("VTO_DATA_DIR", Path(__file__).resolve().parent / "data"))
PRODUCTS = DATA / "products"
STORES_FILE = DATA / "stores.json"
SECRET_FILE = DATA / "secret.key"
PRODUCTS.mkdir(parents=True, exist_ok=True)

ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{1,47}$")
SKU_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")
_lock = threading.Lock()


def valid_store_id(value: str) -> bool:
    return bool(ID_RE.match(value or ""))


def valid_sku(value: str) -> bool:
    return bool(SKU_RE.match(value or ""))


def _secret() -> bytes:
    env = os.environ.get("VTO_SECRET", "")
    if env:
        return env.encode()
    if not SECRET_FILE.exists():
        SECRET_FILE.write_bytes(secrets.token_bytes(32))
    return SECRET_FILE.read_bytes()


def _read_stores() -> dict:
    if not STORES_FILE.exists():
        return {}
    return json.loads(STORES_FILE.read_text(encoding="utf-8"))


def _write_stores(stores: dict) -> None:
    tmp = STORES_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(stores, indent=2, ensure_ascii=False), encoding="utf-8")
    tmp.replace(STORES_FILE)


def _hash_key(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


def list_stores() -> list[dict]:
    stores = _read_stores()
    return [
        {
            "id": sid,
            "name": s.get("name", sid),
            "created": s.get("created"),
            "products": len(list_products(sid)),
            "live_budget_seconds": live_budget_seconds(sid),
        }
        for sid, s in sorted(stores.items())
    ]


def get_store(store_id: str) -> dict | None:
    store = _read_stores().get(store_id)
    return {"id": store_id, "name": store.get("name", store_id)} if store else None


DEMO_TRY_LIMIT = 7
DEMO_COUNTERS = DATA / "demo-tryons.json"


def mark_store_demo(store_id: str, limit: int = DEMO_TRY_LIMIT) -> None:
    with _lock:
        stores = _read_stores()
        store = stores.get(store_id)
        if not store:
            raise KeyError(store_id)
        store["demoAccount"] = True
        store["demoTryLimit"] = int(limit)
        stores[store_id] = store
        _write_stores(stores)


def store_demo_limit(store_id: str) -> int | None:
    store = _read_stores().get(store_id) or {}
    if store.get("demoAccount") or store_id == "demo-geyim":
        try:
            return max(1, int(store.get("demoTryLimit") or DEMO_TRY_LIMIT))
        except (TypeError, ValueError):
            return DEMO_TRY_LIMIT
    return None


def _read_demo_counters() -> dict:
    if not DEMO_COUNTERS.exists():
        return {}
    try:
        raw = json.loads(DEMO_COUNTERS.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return {}
    return raw if isinstance(raw, dict) else {}


def demo_try_count(store_id: str) -> int:
    try:
        return max(0, int(_read_demo_counters().get(store_id) or 0))
    except (TypeError, ValueError):
        return 0


def demo_try_status(store_id: str) -> dict:
    limit = store_demo_limit(store_id)
    used = demo_try_count(store_id) if limit else 0
    blocked = bool(limit is not None and used >= limit)
    return {
        "demo": limit is not None,
        "limit": limit,
        "used": used,
        "left": None if limit is None else max(0, limit - used),
        "blocked": blocked,
    }


def consume_demo_try(store_id: str) -> dict:
    limit = store_demo_limit(store_id)
    if limit is None:
        return demo_try_status(store_id)
    with _lock:
        counts = _read_demo_counters()
        used = max(0, int(counts.get(store_id) or 0))
        if used >= limit:
            raise PermissionError("Demo limiti aşılıb.")
        counts[store_id] = used + 1
        DEMO_COUNTERS.parent.mkdir(parents=True, exist_ok=True)
        tmp = DEMO_COUNTERS.with_suffix(".tmp")
        tmp.write_text(json.dumps(counts, indent=2), encoding="utf-8")
        tmp.replace(DEMO_COUNTERS)
    return demo_try_status(store_id)


def refund_demo_try(store_id: str) -> None:
    if store_demo_limit(store_id) is None:
        return
    with _lock:
        counts = _read_demo_counters()
        used = max(0, int(counts.get(store_id) or 0))
        if used <= 0:
            return
        counts[store_id] = used - 1
        DEMO_COUNTERS.parent.mkdir(parents=True, exist_ok=True)
        tmp = DEMO_COUNTERS.with_suffix(".tmp")
        tmp.write_text(json.dumps(counts, indent=2), encoding="utf-8")
        tmp.replace(DEMO_COUNTERS)


def live_budget_seconds(store_id: str) -> int:
    """Per-store live try-on cap (iKawn billing); default from LIVE_BUDGET_SECONDS env."""
    try:
        default = int(os.environ.get("LIVE_BUDGET_SECONDS", "30"))
    except ValueError:
        default = 30
    default = max(15, min(120, default))
    store = _read_stores().get(store_id) or {}
    raw = store.get("live_budget_sec")
    if raw is None:
        return default
    try:
        return max(15, min(120, int(raw)))
    except (TypeError, ValueError):
        return default


def set_store_live_budget(store_id: str, seconds: int) -> None:
    seconds = max(15, min(120, int(seconds)))
    with _lock:
        stores = _read_stores()
        if store_id not in stores:
            raise KeyError(store_id)
        stores[store_id]["live_budget_sec"] = seconds
        _write_stores(stores)


def create_store(store_id: str, name: str) -> str:
    with _lock:
        stores = _read_stores()
        if store_id in stores:
            raise ValueError("Bu ID ilə mağaza artıq var.")
        key = f"ek_{store_id}_{secrets.token_urlsafe(24)}"
        stores[store_id] = {"name": name or store_id, "key_hash": _hash_key(key), "created": int(time.time())}
        _write_stores(stores)
    return key


def rotate_key(store_id: str) -> str:
    with _lock:
        stores = _read_stores()
        if store_id not in stores:
            raise KeyError(store_id)
        key = f"ek_{store_id}_{secrets.token_urlsafe(24)}"
        stores[store_id]["key_hash"] = _hash_key(key)
        _write_stores(stores)
    return key


def ensure_store(store_id: str, name: str, key: str = "") -> None:
    with _lock:
        stores = _read_stores()
        current = stores.get(store_id)
        if current is None:
            stores[store_id] = {"name": name, "key_hash": _hash_key(key) if key else "", "created": int(time.time())}
            _write_stores(stores)
            return
        changed = False
        if name and current.get("name") != name:
            current["name"] = name
            changed = True
        if key:
            current["key_hash"] = _hash_key(key)
            changed = True
        if changed:
            stores[store_id] = current
            _write_stores(stores)


def store_for_key(key: str) -> str | None:
    if not key:
        return None
    digest = _hash_key(key)
    for sid, store in _read_stores().items():
        if store.get("key_hash") and hmac.compare_digest(store["key_hash"], digest):
            return sid
    return None


PARTNER_PLANS = frozenset({"vto", "vitrin"})
SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,47}$")
PARTNER_TOKEN_TTL = 7 * 24 * 3600


def valid_public_slug(value: str) -> bool:
    return bool(SLUG_RE.match(value or ""))


def _hash_password(password: str) -> str:
    return hashlib.sha256(password.encode()).hexdigest()


def set_partner_credentials(
    store_id: str,
    password: str,
    plan: str = "vto",
    public_slug: str = "",
) -> dict:
    """Set partner portal password, plan (vto|vitrin), and optional publicSlug."""
    plan = (plan or "vto").strip().lower()
    if plan not in PARTNER_PLANS:
        raise ValueError("Plan yalnız 'vto' və ya 'vitrin' ola bilər.")
    if not password or len(password) < 6:
        raise ValueError("Partner parolu ən azı 6 simvol olmalıdır.")
    slug = (public_slug or store_id).strip().lower()
    if not valid_public_slug(slug):
        raise ValueError("Slug: kiçik hərf, rəqəm və '-' (2-48 simvol).")
    with _lock:
        stores = _read_stores()
        if store_id not in stores:
            raise KeyError(store_id)
        for sid, other in stores.items():
            if sid != store_id and (other.get("publicSlug") or "").lower() == slug:
                raise ValueError("Bu slug artıq istifadə olunur.")
        stores[store_id]["partnerPasswordHash"] = _hash_password(password)
        stores[store_id]["plan"] = plan
        stores[store_id]["publicSlug"] = slug
        _write_stores(stores)
    return partner_profile(store_id)  # type: ignore[return-value]


def _normalize_theme(raw: dict | None) -> dict:
    """Clamp vitrin theme JSON to known keys with safe string values."""
    src = raw if isinstance(raw, dict) else {}
    skin = str(src.get("skin") or "minimal").strip().lower()
    if skin not in ("minimal", "dark", "ink", "blush"):
        skin = "minimal"
    font = str(src.get("font") or "Manrope").strip()[:64] or "Manrope"
    try:
        overlay = float(src.get("heroOverlay", 0.85))
    except (TypeError, ValueError):
        overlay = 0.85
    overlay = max(0.0, min(1.0, overlay))

    def _color(key: str, default: str) -> str:
        val = str(src.get(key) or default).strip()
        if not val.startswith("#"):
            val = f"#{val}" if val else default
        return val[:32]

    return {
        "skin": skin,
        "bg": _color("bg", "#ffffff"),
        "card": _color("card", "#ffffff"),
        "text": _color("text", "#111111"),
        "accent": _color("accent", "#bfd630"),
        "font": font,
        "heroOverlay": overlay,
        "heroUrl": str(src.get("heroUrl") or "").strip()[:500],
    }


def partner_profile(store_id: str) -> dict | None:
    """Public partner fields for a store (None if store missing)."""
    store = _read_stores().get(store_id)
    if not store:
        return None
    plan = store.get("plan") or "vto"
    # buyEnabled defaults false (VTO-only). Explicit true, or vitrin demo opt-in.
    buy = store.get("buyEnabled")
    if buy is None:
        buy = False
    return {
        "storeId": store_id,
        "name": store.get("name", store_id),
        "plan": plan,
        "slug": store.get("publicSlug") or store_id,
        "hasPartnerLogin": bool(store.get("partnerPasswordHash")),
        "buyEnabled": bool(buy),
        "whatsapp": (store.get("whatsapp") or "").strip(),
        "tagline": (store.get("tagline") or "").strip(),
        "logoUrl": (store.get("logoUrl") or "").strip(),
        "instagram": (store.get("instagram") or "").strip(),
        "website": (store.get("website") or "").strip(),
        "theme": _normalize_theme(store.get("theme")),
    }


def set_store_commerce(
    store_id: str,
    *,
    buy_enabled: bool | None = None,
    whatsapp: str | None = None,
    name: str | None = None,
    tagline: str | None = None,
    logo_url: str | None = None,
    instagram: str | None = None,
    website: str | None = None,
    theme: dict | None = None,
) -> dict:
    """Update shopper commerce flags and optional vitrin profile fields."""
    with _lock:
        stores = _read_stores()
        if store_id not in stores:
            raise KeyError(store_id)
        if buy_enabled is not None:
            stores[store_id]["buyEnabled"] = bool(buy_enabled)
        if whatsapp is not None:
            stores[store_id]["whatsapp"] = "".join(ch for ch in whatsapp if ch.isdigit())
        if name is not None:
            cleaned = (name or "").strip()[:120]
            if cleaned:
                stores[store_id]["name"] = cleaned
        if tagline is not None:
            stores[store_id]["tagline"] = (tagline or "").strip()[:240]
        if logo_url is not None:
            stores[store_id]["logoUrl"] = (logo_url or "").strip()[:500]
        if instagram is not None:
            stores[store_id]["instagram"] = (instagram or "").strip()[:240]
        if website is not None:
            stores[store_id]["website"] = (website or "").strip()[:240]
        if theme is not None:
            stores[store_id]["theme"] = _normalize_theme(theme)
        _write_stores(stores)
    return partner_profile(store_id)  # type: ignore[return-value]


def verify_partner_password(store_id: str, password: str) -> bool:
    store = _read_stores().get(store_id) or {}
    digest = store.get("partnerPasswordHash") or ""
    if not digest or not password:
        return False
    return hmac.compare_digest(digest, _hash_password(password))


def store_id_for_slug(slug: str) -> str | None:
    slug = (slug or "").strip().lower()
    if not slug:
        return None
    for sid, store in _read_stores().items():
        if (store.get("publicSlug") or sid).lower() == slug:
            return sid
    return None


def issue_partner_token(store_id: str, ttl: int = PARTNER_TOKEN_TTL) -> str:
    payload = json.dumps(
        {"t": "partner", "s": store_id, "e": int(time.time()) + ttl},
        separators=(",", ":"),
    ).encode()
    sig = hmac.new(_secret(), payload, hashlib.sha256).digest()[:18]
    return (
        base64.urlsafe_b64encode(payload).decode().rstrip("=")
        + "."
        + base64.urlsafe_b64encode(sig).decode().rstrip("=")
    )


def read_partner_token(token: str) -> str | None:
    """Return store_id if partner session token is valid."""
    try:
        body, sig = token.split(".", 1)
        payload = base64.urlsafe_b64decode(body + "=" * (-len(body) % 4))
        given = base64.urlsafe_b64decode(sig + "=" * (-len(sig) % 4))
    except Exception:  # noqa: BLE001
        return None
    if not hmac.compare_digest(hmac.new(_secret(), payload, hashlib.sha256).digest()[:18], given):
        return None
    data = json.loads(payload)
    if data.get("t") != "partner" or data.get("e", 0) < time.time():
        return None
    store_id = data.get("s", "")
    if not get_store(store_id):
        return None
    store = _read_stores().get(store_id) or {}
    if not store.get("partnerPasswordHash"):
        return None
    return store_id


def issue_upload_token(store_id: str, seller: str = "", ttl: int = 3600) -> str:
    payload = json.dumps({"s": store_id, "u": seller, "e": int(time.time()) + ttl}, separators=(",", ":")).encode()
    sig = hmac.new(_secret(), payload, hashlib.sha256).digest()[:18]
    return base64.urlsafe_b64encode(payload).decode().rstrip("=") + "." + base64.urlsafe_b64encode(sig).decode().rstrip("=")


def read_upload_token(token: str) -> dict | None:
    try:
        body, sig = token.split(".", 1)
        payload = base64.urlsafe_b64decode(body + "=" * (-len(body) % 4))
        given = base64.urlsafe_b64decode(sig + "=" * (-len(sig) % 4))
    except Exception:  # noqa: BLE001
        return None
    if not hmac.compare_digest(hmac.new(_secret(), payload, hashlib.sha256).digest()[:18], given):
        return None
    data = json.loads(payload)
    if data.get("e", 0) < time.time() or not get_store(data.get("s", "")):
        return None
    return {"store": data["s"], "seller": data.get("u", "")}


def product_dir(store_id: str, sku: str) -> Path:
    return PRODUCTS / store_id / sku


def _atomic_replace_folder(tmp: Path, folder: Path, sku: str) -> None:
    """Windows-safe folder swap: MoveFileEx cannot replace a non-empty directory, so the old
    folder is first renamed aside (.bak), the new one moved in, then the backup removed."""
    bak = folder.with_name(f".{sku}.bak")
    shutil.rmtree(bak, ignore_errors=True)
    if folder.exists():
        folder.replace(bak)
    tmp.replace(folder)
    shutil.rmtree(bak, ignore_errors=True)


def save_product(store_id: str, sku: str, meta: dict, asset: Asset, photos: dict[str, bytes]) -> dict:
    folder = product_dir(store_id, sku)
    tmp = folder.with_name(f".{sku}.tmp")
    shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir(parents=True, exist_ok=True)
    asset.front.save(tmp / "front.png", "PNG", optimize=True)
    thumb = asset.front.copy()
    thumb.thumbnail((480, 240), Image.LANCZOS)
    thumb.save(tmp / "thumb.png", "PNG", optimize=True)
    for name, data in photos.items():
        (tmp / f"photo-{name}.jpg").write_bytes(data)
    for name, strip in asset.temple_strips.items():
        if name in {"left", "right"}:
            strip.save(tmp / f"temple-{name}.png", "PNG", optimize=True)
    for name, cut in asset.temple_cuts.items():
        if name in {"left", "right"}:
            cut.save(tmp / f"temple-cut-{name}.png", "PNG", optimize=True)
    if asset.glb:
        (tmp / "model.glb").write_bytes(asset.glb)
    manifest = {
        "version": 2,
        "store": store_id,
        "sku": sku,
        **meta,
        **asset.manifest,
        "photos": sorted(photos),
        "updatedAt": int(time.time()),
    }
    (tmp / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    with _lock:
        _atomic_replace_folder(tmp, folder, sku)
    return manifest


def _glb_placeholder_thumb() -> Image.Image:
    """Clean minimalist eyewear icon when a GLB is uploaded without a separate cover photo."""
    img = Image.new("RGBA", (480, 240), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    ink = (30, 28, 25, 235)
    glass = (30, 28, 25, 32)
    d.rounded_rectangle((46, 66, 212, 174), radius=34, fill=glass, outline=ink, width=8)
    d.rounded_rectangle((268, 66, 434, 174), radius=34, fill=glass, outline=ink, width=8)
    d.arc((206, 94, 274, 146), start=200, end=340, fill=ink, width=8)
    d.line((22, 92, 48, 92), fill=ink, width=8)
    d.line((432, 92, 458, 92), fill=ink, width=8)
    return img


def save_glb_product(
    store_id: str,
    sku: str,
    meta: dict,
    glb_bytes: bytes,
    width_mm: float,
    width_source: str,
    sizes: dict,
    thumb_image: Image.Image | None = None,
) -> dict:
    if len(glb_bytes) < 20 or glb_bytes[:4] != b"glTF":
        raise ValueError("Fayl etibarlı 3D .glb modeli deyil.")
    folder = product_dir(store_id, sku)
    tmp = folder.with_name(f".{sku}.tmp")
    shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir(parents=True, exist_ok=True)
    (tmp / "model.glb").write_bytes(glb_bytes)
    thumb = thumb_image.copy() if thumb_image is not None else _glb_placeholder_thumb()
    thumb.thumbnail((480, 240), Image.LANCZOS)
    thumb.save(tmp / "thumb.png", "PNG", optimize=True)
    manifest = {
        "version": 2,
        "store": store_id,
        "sku": sku,
        **meta,
        "type": "glb",
        "widthMm": round(float(width_mm), 2),
        "widthSource": width_source,
        "sizes": sizes,
        "fit": {"offsetY": 0, "offsetZ": 0, "scale": 1},
        "updatedAt": int(time.time()),
    }
    (tmp / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    with _lock:
        _atomic_replace_folder(tmp, folder, sku)
    return manifest


def get_product(store_id: str, sku: str) -> dict | None:
    path = product_dir(store_id, sku) / "manifest.json"
    if not path.exists():
        return None
    return json.loads(path.read_text(encoding="utf-8"))


PRODUCT_STATUSES = frozenset({"pending", "approved", "rejected"})


def product_status(manifest: dict | None) -> str:
    """Normalize status. Legacy manifests without status are treated as approved (live)."""
    if not manifest:
        return "pending"
    status = (manifest.get("status") or "").strip().lower()
    if status in PRODUCT_STATUSES:
        return status
    return "approved"


def product_has_model(store_id: str, sku: str, manifest: dict | None = None) -> bool:
    """True when the SKU can power a try-on (uploaded GLB, auto-GLB, or 2.5D front asset)."""
    folder = product_dir(store_id, sku)
    if (folder / "model.glb").exists():
        return True
    if (folder / "front.png").exists():
        return True
    m = manifest if manifest is not None else get_product(store_id, sku)
    if not m:
        return False
    if m.get("type") == "glb" or m.get("autoGlb"):
        return True
    # Photo → 2.5D eyewear (no GLB required).
    if m.get("type") == "2.5d" or m.get("lenses") or m.get("temple") or m.get("templeSides"):
        return True
    return False


def list_products(store_id: str, status: str | None = None) -> list[dict]:
    root = PRODUCTS / store_id
    if not root.exists():
        return []
    items = []
    want = (status or "").strip().lower() or None
    if want and want not in PRODUCT_STATUSES:
        raise ValueError("status yalnız pending, approved və ya rejected ola bilər.")
    for path in root.glob("*/manifest.json"):
        if path.parent.name.startswith("."):
            continue
        m = json.loads(path.read_text(encoding="utf-8"))
        if want and product_status(m) != want:
            continue
        items.append(m)
    items.sort(key=lambda m: m.get("updatedAt", 0), reverse=True)
    return items


def list_all_products(status: str | None = None) -> list[dict]:
    """Admin queue: products across all stores, optionally filtered by status."""
    if not PRODUCTS.exists():
        return []
    want = (status or "").strip().lower() or None
    if want and want not in PRODUCT_STATUSES:
        raise ValueError("status yalnız pending, approved və ya rejected ola bilər.")
    items: list[dict] = []
    for store_root in PRODUCTS.iterdir():
        if not store_root.is_dir() or store_root.name.startswith("."):
            continue
        for path in store_root.glob("*/manifest.json"):
            if path.parent.name.startswith("."):
                continue
            m = json.loads(path.read_text(encoding="utf-8"))
            if want and product_status(m) != want:
                continue
            items.append(m)
    items.sort(key=lambda m: (m.get("createdAt") or m.get("updatedAt") or 0), reverse=True)
    return items


def _write_manifest(folder: Path, manifest: dict) -> dict:
    path = folder / "manifest.json"
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    tmp.replace(path)
    return manifest


def _thumb_from_image_bytes(data: bytes) -> Image.Image:
    img = Image.open(io.BytesIO(data)).convert("RGBA")
    thumb = img.copy()
    thumb.thumbnail((480, 480), Image.LANCZOS)
    return thumb


def save_partner_submission(
    store_id: str,
    sku: str,
    *,
    name: str,
    category: str = "saat",
    price: float | None = None,
    product_url: str = "",
    photos: list[bytes],
    brand: str = "",
    color: str = "",
    material: str = "",
    gender: str = "",
    size: str = "",
    stock: int | None = None,
    listing_status: str = "",
) -> dict:
    """Seller stock upload: photos + meta, status=pending (not live until admin approves)."""
    if not photos:
        raise ValueError("Ən azı bir şəkil lazımdır.")
    category = (category or "saat").strip().lower() or "saat"
    if category not in ("saat", "eynek", "other"):
        category = "saat"
    folder = product_dir(store_id, sku)
    tmp = folder.with_name(f".{sku}.tmp")
    shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir(parents=True, exist_ok=True)

    photo_names: list[str] = []
    for i, data in enumerate(photos):
        key = f"stock{i}"
        (tmp / f"photo-{key}.jpg").write_bytes(data)
        photo_names.append(key)

    try:
        thumb = _thumb_from_image_bytes(photos[0])
    except Exception:  # noqa: BLE001
        thumb = Image.new("RGBA", (480, 240), (245, 242, 236, 255))
    thumb.thumbnail((480, 240), Image.LANCZOS)
    thumb.save(tmp / "thumb.png", "PNG", optimize=True)

    now = int(time.time())
    manifest: dict = {
        "version": 1,
        "store": store_id,
        "sku": sku,
        "name": (name or sku).strip() or sku,
        "category": category,
        "status": "pending",
        "photos": photo_names,
        "createdAt": now,
        "updatedAt": now,
        "source": "partner",
    }
    if price is not None:
        manifest["price"] = float(price)
    if product_url:
        manifest["productUrl"] = product_url.strip()
    if brand.strip():
        manifest["brand"] = brand.strip()[:80]
    if color.strip():
        manifest["color"] = color.strip()[:80]
    if material.strip():
        manifest["material"] = material.strip()[:80]
    if gender.strip():
        manifest["gender"] = gender.strip()[:40]
    if size.strip():
        manifest["size"] = size.strip()[:80]
    if stock is not None:
        manifest["stock"] = max(0, int(stock))
    if listing_status.strip():
        manifest["listingStatus"] = listing_status.strip()[:40]

    (tmp / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    with _lock:
        if folder.exists():
            shutil.rmtree(tmp, ignore_errors=True)
            raise ValueError("Bu SKU artıq mövcuddur.")
        tmp.replace(folder)
    return manifest


def update_product_manifest(store_id: str, sku: str, updates: dict) -> dict | None:
    folder = product_dir(store_id, sku)
    path = folder / "manifest.json"
    if not path.exists():
        return None
    with _lock:
        m = json.loads(path.read_text(encoding="utf-8"))
        m.update(updates)
        m["updatedAt"] = int(time.time())
        return _write_manifest(folder, m)


def attach_product_glb(store_id: str, sku: str, glb_bytes: bytes) -> dict | None:
    if len(glb_bytes) < 20 or glb_bytes[:4] != b"glTF":
        raise ValueError("Fayl etibarlı 3D .glb modeli deyil.")
    folder = product_dir(store_id, sku)
    path = folder / "manifest.json"
    if not path.exists():
        return None
    with _lock:
        (folder / "model.glb").write_bytes(glb_bytes)
        m = json.loads(path.read_text(encoding="utf-8"))
        m["type"] = "glb"
        m["updatedAt"] = int(time.time())
        return _write_manifest(folder, m)


def approve_partner_product(store_id: str, sku: str, glb_bytes: bytes | None = None) -> dict | None:
    if glb_bytes:
        attach_product_glb(store_id, sku, glb_bytes)
    now = int(time.time())
    return update_product_manifest(
        store_id,
        sku,
        {"status": "approved", "reviewedAt": now, "rejectReason": ""},
    )


def reject_partner_product(store_id: str, sku: str, reason: str = "") -> dict | None:
    now = int(time.time())
    return update_product_manifest(
        store_id,
        sku,
        {
            "status": "rejected",
            "reviewedAt": now,
            "rejectReason": (reason or "").strip()[:500],
        },
    )


def set_render_mode(store_id: str, sku: str, render_mode: str) -> dict | None:
    if render_mode not in ("2.5d", "auto3d"):
        raise ValueError("Yanlış render rejimi (2.5d və ya auto3d olmalıdır).")
    folder = product_dir(store_id, sku)
    path = folder / "manifest.json"
    if not path.exists():
        return None
    with _lock:
        m = json.loads(path.read_text(encoding="utf-8"))
        if m.get("type") == "glb":
            return m
        if render_mode == "auto3d" and not m.get("autoGlb"):
            raise ValueError("Bu məhsul üçün Avto 3D modeli mövcud deyil.")
        m["renderMode"] = render_mode
        m["updatedAt"] = int(time.time())
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(m, indent=2, ensure_ascii=False), encoding="utf-8")
        tmp.replace(path)
    return m


def delete_product(store_id: str, sku: str) -> bool:
    folder = product_dir(store_id, sku)
    if not folder.exists():
        return False
    shutil.rmtree(folder)
    return True


# --- Partner applications (satıcı müraciətləri) -----------------------------

APPLICATIONS_FILE = DATA / "partner-applications.json"


def _read_applications() -> list[dict]:
    if not APPLICATIONS_FILE.exists():
        return []
    try:
        raw = json.loads(APPLICATIONS_FILE.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return []
    return raw if isinstance(raw, list) else []


def _write_applications(rows: list[dict]) -> None:
    APPLICATIONS_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = APPLICATIONS_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(rows, indent=2, ensure_ascii=False), encoding="utf-8")
    tmp.replace(APPLICATIONS_FILE)


def list_partner_applications(status: str | None = None) -> list[dict]:
    rows = _read_applications()
    if status:
        want = status.strip().lower()
        rows = [r for r in rows if str(r.get("status") or "").lower() == want]
    return sorted(rows, key=lambda r: int(r.get("createdAt") or 0), reverse=True)


def save_partner_application(payload: dict) -> dict:
    now = int(time.time())
    app_id = f"app-{now}-{secrets.token_hex(3)}"
    row = {
        "id": app_id,
        "storeName": str(payload.get("storeName") or "").strip()[:120],
        "ownerName": str(payload.get("ownerName") or "").strip()[:120],
        "phone": str(payload.get("phone") or "").strip()[:40],
        "email": str(payload.get("email") or "").strip().lower()[:160],
        "business": str(payload.get("business") or "").strip()[:2000],
        "tax": str(payload.get("tax") or "").strip()[:40],
        "address": str(payload.get("address") or "").strip()[:240],
        "instagram": str(payload.get("instagram") or "").strip()[:160],
        "website": str(payload.get("website") or "").strip()[:200],
        "categories": str(payload.get("categories") or "").strip()[:240],
        "status": "pending",
        "createdAt": now,
        "updatedAt": now,
        "reviewNotes": "",
        "storeId": "",
    }
    with _lock:
        rows = _read_applications()
        rows.append(row)
        _write_applications(rows)
    return row


def _slugify_store_id(name: str) -> str:
    raw = re.sub(r"[^a-z0-9]+", "-", (name or "").lower())
    raw = re.sub(r"-+", "-", raw).strip("-")[:40]
    if valid_store_id(raw):
        return raw
    return f"store-{secrets.token_hex(3)}"


def _unique_store_id(preferred: str) -> str:
    stores = _read_stores()
    base = preferred if valid_store_id(preferred) else _slugify_store_id(preferred)
    if base not in stores:
        return base
    for n in range(2, 1000):
        candidate = f"{base}-{n}"[:48]
        if valid_store_id(candidate) and candidate not in stores:
            return candidate
    return f"store-{secrets.token_hex(4)}"


def get_partner_application(app_id: str) -> dict | None:
    want = (app_id or "").strip()
    if not want:
        return None
    for row in _read_applications():
        if str(row.get("id") or "") == want:
            return dict(row)
    return None


def review_partner_application(
    app_id: str,
    status: str,
    review_notes: str = "",
    *,
    password: str = "",
    plan: str = "vto",
    public_slug: str = "",
) -> dict:
    """Update application status. On approve: create store + partner login."""
    status = (status or "").strip().lower()
    if status not in ("approved", "needs_changes", "rejected"):
        raise ValueError("Status yalnız approved, needs_changes və ya rejected ola bilər.")
    notes = (review_notes or "").strip()[:2000]
    now = int(time.time())

    with _lock:
        rows = _read_applications()
        idx = next((i for i, r in enumerate(rows) if str(r.get("id") or "") == app_id), None)
        if idx is None:
            raise KeyError(app_id)
        row = dict(rows[idx])

    if status != "approved":
        with _lock:
            rows = _read_applications()
            idx = next((i for i, r in enumerate(rows) if str(r.get("id") or "") == app_id), None)
            if idx is None:
                raise KeyError(app_id)
            row = dict(rows[idx])
            row["status"] = status
            row["reviewNotes"] = notes
            row["updatedAt"] = now
            rows[idx] = row
            _write_applications(rows)
        return {"application": row}

    if row.get("status") == "approved" and row.get("storeId"):
        raise ValueError("Bu müraciət artıq təsdiqlənib.")
    if not password or len(password) < 6:
        raise ValueError("Təsdiq üçün partner parolu ən azı 6 simvol olmalıdır.")

    store_name = str(row.get("storeName") or "").strip() or "Mağaza"
    store_id = _unique_store_id(_slugify_store_id(store_name))
    slug = (public_slug or store_id).strip().lower()
    api_key = create_store(store_id, store_name)
    try:
        set_partner_credentials(store_id, password, plan=plan or "vto", public_slug=slug)
        email = str(row.get("email") or "").strip()
        if email:
            set_partner_email(store_id, email)
        set_store_commerce(
            store_id,
            name=store_name,
            whatsapp=str(row.get("phone") or ""),
            instagram=str(row.get("instagram") or ""),
            website=str(row.get("website") or ""),
            tagline=str(row.get("business") or "")[:240],
        )
    except Exception:
        # Best-effort cleanup if credential setup fails after create_store.
        with _lock:
            stores = _read_stores()
            stores.pop(store_id, None)
            _write_stores(stores)
        raise

    with _lock:
        rows = _read_applications()
        idx = next((i for i, r in enumerate(rows) if str(r.get("id") or "") == app_id), None)
        if idx is None:
            raise KeyError(app_id)
        row = dict(rows[idx])
        row["status"] = "approved"
        row["reviewNotes"] = notes
        row["updatedAt"] = now
        row["storeId"] = store_id
        rows[idx] = row
        _write_applications(rows)

    return {
        "application": row,
        "storeId": store_id,
        "apiKey": api_key,
        "slug": slug,
        "email": str(row.get("email") or ""),
    }


def clear_partner_login(store_id: str) -> bool:
    """Remove partner portal credentials from a store (keeps products)."""
    with _lock:
        stores = _read_stores()
        store = stores.get(store_id)
        if not store:
            return False
        for key in (
            "partnerPasswordHash",
            "plan",
            "publicSlug",
            "partnerStatus",
            "partnerEmail",
            "buyEnabled",
            "whatsapp",
            "tagline",
            "theme",
            "logoUrl",
            "instagram",
            "website",
        ):
            store.pop(key, None)
        stores[store_id] = store
        _write_stores(stores)
    return True


def find_store_id_for_partner_login(login: str) -> str | None:
    """Resolve Mağaza ID or partner email to a store that has partner login."""
    value = (login or "").strip().lower()
    if not value:
        return None
    stores = _read_stores()
    if value in stores and stores[value].get("partnerPasswordHash"):
        return value
    for sid, store in stores.items():
        email = (store.get("partnerEmail") or "").strip().lower()
        if email and email == value and store.get("partnerPasswordHash"):
            return sid
    return None


def set_partner_email(store_id: str, email: str) -> None:
    with _lock:
        stores = _read_stores()
        if store_id not in stores:
            raise KeyError(store_id)
        stores[store_id]["partnerEmail"] = (email or "").strip().lower()[:160]
        _write_stores(stores)


def set_public_vitrin_plan(store_id: str, *, public_slug: str = "", buy_enabled: bool = True) -> None:
    """Expose a store on /s/{slug} without partner portal credentials."""
    plan = "vitrin"
    slug = (public_slug or store_id).strip().lower()
    if not valid_public_slug(slug):
        raise ValueError("Slug: kiçik hərf, rəqəm və '-' (2-48 simvol).")
    with _lock:
        stores = _read_stores()
        if store_id not in stores:
            raise KeyError(store_id)
        for sid, other in stores.items():
            if sid != store_id and (other.get("publicSlug") or "").lower() == slug:
                raise ValueError("Bu slug artıq istifadə olunur.")
        stores[store_id]["plan"] = plan
        stores[store_id]["publicSlug"] = slug
        stores[store_id]["buyEnabled"] = bool(buy_enabled)
        _write_stores(stores)
