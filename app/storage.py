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


PARTNER_PLANS = frozenset({"vto", "vitrin", "both"})
PARTNER_STATUSES = frozenset({"pending", "approved", "rejected"})
SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,47}$")
PARTNER_TOKEN_TTL = 7 * 24 * 3600


def valid_public_slug(value: str) -> bool:
    return bool(SLUG_RE.match(value or ""))


def normalize_partner_plan(plan: str | None) -> str:
    value = (plan or "both").strip().lower()
    if value in ("vto+vitrin", "all", "full"):
        value = "both"
    if value not in PARTNER_PLANS:
        raise ValueError("Plan yalnız 'vto', 'vitrin' və ya 'both' ola bilər.")
    return value


def plan_has_vto(plan: str | None) -> bool:
    return normalize_partner_plan(plan or "vto") in ("vto", "both")


def plan_has_vitrin(plan: str | None) -> bool:
    return normalize_partner_plan(plan or "vto") in ("vitrin", "both")


def _hash_password(password: str) -> str:
    return hashlib.sha256(password.encode()).hexdigest()


def set_partner_credentials(
    store_id: str,
    password: str,
    plan: str = "both",
    public_slug: str = "",
    *,
    partner_status: str | None = None,
) -> dict:
    """Set partner portal password, plan (vto|vitrin|both), and optional publicSlug."""
    plan = normalize_partner_plan(plan)
    if not password or len(password) < 6:
        raise ValueError("Partner parolu ən azı 6 simvol olmalıdır.")
    slug = (public_slug or store_id).strip().lower()
    if not valid_public_slug(slug):
        raise ValueError("Slug: kiçik hərf, rəqəm və '-' (2-48 simvol).")
    status = None
    if partner_status is not None:
        status = (partner_status or "").strip().lower()
        if status not in PARTNER_STATUSES:
            raise ValueError("Partner status yalnız pending, approved və ya rejected ola bilər.")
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
        if status is not None:
            stores[store_id]["partnerStatus"] = status
        elif "partnerStatus" not in stores[store_id]:
            stores[store_id]["partnerStatus"] = "approved"
        _write_stores(stores)
    return partner_profile(store_id)  # type: ignore[return-value]


def register_partner(
    store_id: str,
    password: str,
    name: str = "",
    plan: str = "both",
    public_slug: str = "",
) -> tuple[dict, str]:
    """Self-serve signup: create store + partner login. Returns (profile, api_key)."""
    store_id = (store_id or "").strip().lower()
    if not valid_store_id(store_id):
        raise ValueError("Mağaza ID: kiçik hərf, rəqəm və '-' (2-48 simvol).")
    if get_store(store_id):
        raise ValueError("Bu mağaza ID artıq mövcuddur.")
    plan = normalize_partner_plan(plan)
    display = (name or store_id).strip()[:120] or store_id
    slug = (public_slug or store_id).strip().lower()
    api_key = create_store(store_id, display)
    try:
        profile = set_partner_credentials(
            store_id,
            password,
            plan=plan,
            public_slug=slug,
            partner_status="pending",
        )
    except Exception:
        # Best-effort cleanup if credential setup fails after store create.
        with _lock:
            stores = _read_stores()
            stores.pop(store_id, None)
            _write_stores(stores)
        raise
    return profile, api_key


def set_partner_plan(store_id: str, plan: str) -> dict:
    plan = normalize_partner_plan(plan)
    with _lock:
        stores = _read_stores()
        if store_id not in stores:
            raise KeyError(store_id)
        stores[store_id]["plan"] = plan
        _write_stores(stores)
    return partner_profile(store_id)  # type: ignore[return-value]


def set_partner_status(store_id: str, status: str) -> dict:
    status = (status or "").strip().lower()
    if status not in PARTNER_STATUSES:
        raise ValueError("Partner status yalnız pending, approved və ya rejected ola bilər.")
    with _lock:
        stores = _read_stores()
        if store_id not in stores:
            raise KeyError(store_id)
        stores[store_id]["partnerStatus"] = status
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


def partner_status(store: dict | None) -> str:
    """Normalize partner approval. Legacy stores with login default to approved."""
    if not store:
        return "pending"
    raw = (store.get("partnerStatus") or "").strip().lower()
    if raw in PARTNER_STATUSES:
        return raw
    if store.get("partnerPasswordHash"):
        return "approved"
    return "pending"


def partner_profile(store_id: str) -> dict | None:
    """Public partner fields for a store (None if store missing)."""
    store = _read_stores().get(store_id)
    if not store:
        return None
    try:
        plan = normalize_partner_plan(store.get("plan") or "vto")
    except ValueError:
        plan = "vto"
    # buyEnabled defaults false — Vitrin is not a marketplace checkout.
    buy = store.get("buyEnabled")
    if buy is None:
        buy = False
    status = partner_status(store)
    return {
        "storeId": store_id,
        "name": store.get("name", store_id),
        "plan": plan,
        "slug": store.get("publicSlug") or store_id,
        "hasPartnerLogin": bool(store.get("partnerPasswordHash")),
        "partnerStatus": status,
        "vtoEnabled": plan_has_vto(plan),
        "vitrinEnabled": plan_has_vitrin(plan),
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
    folder = product_dir(store_id, sku)
    if (folder / "model.glb").exists():
        return True
    m = manifest if manifest is not None else get_product(store_id, sku)
    return bool(m and (m.get("type") == "glb" or m.get("autoGlb")))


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
