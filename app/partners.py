"""VİTRİN partner portal: login, stock upload, approval queue, public shopfront.

Local demo store (seeded on boot):
  storeId  = demo-watch
  password = demo1234
  plan     = vitrin
  slug     = demo-watch

Flow: seller uploads photos (pending) → admin approves (+ optional GLB) → live on
partner table + /s/{slug} vitrin.
"""

from __future__ import annotations

import json
import logging
import os
import re
import time
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from app.auth import require_admin
from app.storage import (
    PARTNER_TOKEN_TTL,
    PRODUCTS,
    approve_partner_product,
    delete_product,
    ensure_store,
    get_product,
    get_store,
    issue_partner_token,
    list_all_products,
    list_products,
    list_stores,
    normalize_partner_plan,
    partner_profile,
    plan_has_vitrin,
    product_dir,
    product_has_model,
    product_status,
    read_partner_token,
    register_partner,
    reject_partner_product,
    save_partner_submission,
    set_partner_credentials,
    set_partner_plan,
    set_partner_status,
    set_store_commerce,
    store_id_for_slug,
    update_product_manifest,
    valid_public_slug,
    valid_sku,
    valid_store_id,
    verify_partner_password,
)

log = logging.getLogger("vto")
ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"

MAX_PHOTO = 12 * 1024 * 1024
MAX_PHOTOS = 8
MAX_GLB = 50 * 1024 * 1024

router = APIRouter(tags=["partners"])


class PartnerLoginRequest(BaseModel):
    storeId: str
    password: str


class PartnerRegisterRequest(BaseModel):
    storeId: str = Field(min_length=2, max_length=48)
    password: str = Field(min_length=6, max_length=128)
    name: str = Field(default="", max_length=120)
    plan: str = "both"
    publicSlug: str = ""


class PartnerAdminRequest(BaseModel):
    password: str = Field(min_length=6)
    plan: str = "both"
    publicSlug: str = ""
    partnerStatus: str | None = None


class PartnerThemePatch(BaseModel):
    skin: str | None = None
    bg: str | None = None
    card: str | None = None
    text: str | None = None
    accent: str | None = None
    font: str | None = None
    heroOverlay: float | None = None
    heroUrl: str | None = None


class PartnerMePatch(BaseModel):
    buyEnabled: bool | None = None
    whatsapp: str | None = None
    name: str | None = None
    tagline: str | None = None
    logoUrl: str | None = None
    instagram: str | None = None
    website: str | None = None
    plan: str | None = None
    theme: PartnerThemePatch | None = None


class PartnerStatusBody(BaseModel):
    status: str = Field(min_length=1)


class RejectBody(BaseModel):
    reason: str = ""


def _bearer(request: Request) -> str:
    auth = request.headers.get("authorization", "")
    return auth[7:].strip() if auth.lower().startswith("bearer ") else ""


def require_partner(request: Request) -> str:
    """FastAPI dependency: Authorization Bearer partner token → store_id."""
    token = _bearer(request)
    store_id = read_partner_token(token) if token else None
    if not store_id:
        raise HTTPException(status_code=401, detail="Partner sessiyası yanlışdır və ya vaxtı bitib.")
    return store_id


PartnerStore = Annotated[str, Depends(require_partner)]


def _base_url(request: Request) -> str:
    env = os.environ.get("PUBLIC_URL", "").rstrip("/")
    if env:
        return env
    proto = request.headers.get("x-forwarded-proto") or request.url.scheme
    host = request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc
    return f"{proto}://{host}"


def _product_category(m: dict) -> str:
    cat = (m.get("category") or "").strip().lower()
    if cat in ("eynek", "saat", "other"):
        return cat
    blob = f"{m.get('name', '')} {m.get('sku', '')}".lower()
    if any(w in blob for w in ("saat", "watch", "wrist", "qolsaat")):
        return "saat"
    if m.get("type") == "glb" or m.get("lenses") or m.get("templeSides") or m.get("temple"):
        return "eynek"
    return "other"


def _try_on_url(store_id: str, sku: str, category: str) -> str:
    # Watch buyers use shopper embed — never the admin /watch lab UI.
    if category == "saat":
        return f"/embed/watch?store={store_id}&sku={sku}"
    return f"/embed?store={store_id}&sku={sku}"


def _slugify_sku(raw: str) -> str:
    text = (raw or "").strip().lower()
    text = re.sub(r"[^a-z0-9._-]+", "-", text)
    text = re.sub(r"-{2,}", "-", text).strip("-._")
    return text[:72] or f"p-{int(time.time())}"


def _partner_product(m: dict, base: str = "", buy_enabled: bool | None = None) -> dict:
    store_id = m.get("store") or ""
    sku = m.get("sku") or ""
    category = _product_category(m)
    status = product_status(m)
    v = m.get("updatedAt", 0)
    folder = product_dir(store_id, sku)
    thumb = None
    thumb_path = folder / "thumb.png"
    if thumb_path.exists():
        thumb = f"{base}/assets/{store_id}/{sku}/thumb.png?v={v}" if base else f"/assets/{store_id}/{sku}/thumb.png?v={v}"

    photos = []
    for name in m.get("photos") or []:
        key = str(name)
        rel = f"photo-{key}.jpg"
        if (folder / rel).exists():
            url = f"{base}/assets/{store_id}/{sku}/{rel}?v={v}" if base else f"/assets/{store_id}/{sku}/{rel}?v={v}"
            photos.append(url)

    has_model = product_has_model(store_id, sku, m)
    live = status == "approved"
    out: dict = {
        "sku": sku,
        "storeId": store_id,
        "name": m.get("name", sku),
        "category": category,
        "status": status,
        "thumbnail": thumb,
        "photos": photos,
        "hasModel": has_model,
        "createdAt": m.get("createdAt") or m.get("updatedAt"),
        "reviewedAt": m.get("reviewedAt"),
    }
    if m.get("price") is not None:
        out["price"] = m["price"]
    if m.get("productUrl"):
        out["productUrl"] = m["productUrl"]
    if m.get("rejectReason"):
        out["rejectReason"] = m["rejectReason"]
    if buy_enabled is not None:
        out["buyEnabled"] = bool(buy_enabled)
    # Try-on / QR only when approved and a 3D (or VTO) model exists.
    if live and has_model:
        out["tryOnUrl"] = _try_on_url(store_id, sku, category)
    return out


def _session_payload(store_id: str, token: str | None = None, api_key: str | None = None) -> dict:
    profile = partner_profile(store_id)
    if not profile or not profile.get("hasPartnerLogin"):
        raise HTTPException(status_code=401, detail="Partner girişi aktiv deyil.")
    out = {
        "storeId": profile["storeId"],
        "name": profile["name"],
        "plan": profile["plan"],
        "slug": profile["slug"],
        "partnerStatus": profile.get("partnerStatus") or "pending",
        "vtoEnabled": bool(profile.get("vtoEnabled")),
        "vitrinEnabled": bool(profile.get("vitrinEnabled")),
        "buyEnabled": bool(profile.get("buyEnabled")),
        "whatsapp": profile.get("whatsapp") or "",
        "tagline": profile.get("tagline") or "",
        "logoUrl": profile.get("logoUrl") or "",
        "instagram": profile.get("instagram") or "",
        "website": profile.get("website") or "",
        "theme": profile.get("theme") or {},
    }
    if token is not None:
        out["token"] = token
    if api_key is not None:
        out["apiKey"] = api_key
    return out


async def _read_bytes(file: UploadFile | None, label: str, limit: int) -> bytes | None:
    if file is None or not getattr(file, "filename", None):
        return None
    data = await file.read()
    if len(data) > limit:
        raise HTTPException(status_code=413, detail=f"{label} faylı {limit // (1024 * 1024)} MB-dan böyükdür.")
    return data or None


def _jpeg_or_png_to_jpeg(data: bytes) -> bytes:
    """Normalize uploads to JPEG for photo-*.jpg storage."""
    from io import BytesIO

    from PIL import Image

    img = Image.open(BytesIO(data))
    if img.mode in ("RGBA", "LA", "P"):
        bg = Image.new("RGB", img.size, (255, 255, 255))
        if img.mode == "P":
            img = img.convert("RGBA")
        bg.paste(img, mask=img.split()[-1] if img.mode in ("RGBA", "LA") else None)
        img = bg
    else:
        img = img.convert("RGB")
    buf = BytesIO()
    img.save(buf, format="JPEG", quality=88, optimize=True)
    return buf.getvalue()


def seed_partner_demo() -> None:
    """Ensure demo-watch partner store exists (password demo1234, plan=both)."""
    ensure_store("demo-watch", "Demo Watch Vitrin")
    # Always re-apply known local demo credentials so QA stays predictable.
    set_partner_credentials(
        "demo-watch",
        "demo1234",
        plan="both",
        public_slug="demo-watch",
        partner_status="approved",
    )
    set_store_commerce("demo-watch", buy_enabled=False, whatsapp="994501234567")
    log.info("Seeded partner store demo-watch (plan=both, password=demo1234)")

    # Stub watch SKUs so partner product list is non-empty before real uploads.
    demo_glb = STATIC / "watch-vto" / "demo" / "model.glb"
    for sku, name in (
        ("dw-classic-40", "Demo Classic 40"),
        ("dw-sport-42", "Demo Sport 42"),
    ):
        folder = PRODUCTS / "demo-watch" / sku
        folder.mkdir(parents=True, exist_ok=True)
        existing = get_product("demo-watch", sku)
        if not existing:
            manifest = {
                "version": 1,
                "store": "demo-watch",
                "sku": sku,
                "name": name,
                "category": "saat",
                "type": "glb",
                "status": "approved",
                "updatedAt": int(time.time()),
                "createdAt": int(time.time()),
            }
            (folder / "manifest.json").write_text(
                json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8"
            )
            log.info("Seeded stub watch product demo-watch/%s", sku)
        else:
            # Keep demos live even if older manifests lack status.
            if product_status(existing) != "approved" or not existing.get("status"):
                update_product_manifest("demo-watch", sku, {"status": "approved", "category": "saat"})
        # Copy demo GLB into product folder when missing so shopper can load store assets.
        dest = folder / "model.glb"
        if demo_glb.exists() and not dest.exists():
            dest.write_bytes(demo_glb.read_bytes())
            man_path = folder / "manifest.json"
            try:
                man = json.loads(man_path.read_text(encoding="utf-8"))
            except Exception:  # noqa: BLE001
                man = {"store": "demo-watch", "sku": sku, "name": name, "category": "saat"}
            man["type"] = "glb"
            man["category"] = "saat"
            man["status"] = "approved"
            man["updatedAt"] = int(time.time())
            man_path.write_text(json.dumps(man, indent=2, ensure_ascii=False), encoding="utf-8")
            log.info("Seeded demo GLB for demo-watch/%s", sku)


# --- Pages -----------------------------------------------------------------


@router.get("/partners", include_in_schema=False)
def partners_page():
    # Serve the full UI shell (partners.js / partners.css). Do not regenerate stubs.
    path = STATIC / "partners.html"
    if not path.exists():
        raise HTTPException(status_code=404, detail="partners.html tapılmadı.")
    return FileResponse(path, headers={"Cache-Control": "no-cache"})


@router.get("/s/{slug}", include_in_schema=False)
def seller_vitrin_page(slug: str):
    # Slug is resolved client-side; page shell is shared for all stores.
    _ = slug
    path = STATIC / "seller-vitrin.html"
    if not path.exists():
        raise HTTPException(status_code=404, detail="seller-vitrin.html tapılmadı.")
    return FileResponse(path, headers={"Cache-Control": "no-cache"})


# --- Partner JSON API ------------------------------------------------------


@router.post("/v1/partners/login")
def partner_login(body: PartnerLoginRequest):
    store_id = body.storeId.strip().lower()
    if not valid_store_id(store_id):
        raise HTTPException(status_code=400, detail="Yanlış mağaza ID.")
    if not get_store(store_id):
        raise HTTPException(status_code=401, detail="Mağaza və ya parol yanlışdır.")
    if not verify_partner_password(store_id, body.password):
        raise HTTPException(status_code=401, detail="Mağaza və ya parol yanlışdır.")
    token = issue_partner_token(store_id, PARTNER_TOKEN_TTL)
    return _session_payload(store_id, token)


@router.post("/v1/partners/register")
def partner_register(body: PartnerRegisterRequest):
    """Public self-serve signup → partner session + one-time API key."""
    store_id = body.storeId.strip().lower()
    try:
        plan = normalize_partner_plan(body.plan)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    slug = (body.publicSlug or store_id).strip().lower()
    try:
        _profile, api_key = register_partner(
            store_id,
            body.password,
            name=body.name,
            plan=plan,
            public_slug=slug,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    token = issue_partner_token(store_id, PARTNER_TOKEN_TTL)
    return _session_payload(store_id, token, api_key=api_key)


@router.get("/v1/partners/me")
def partner_me(store_id: PartnerStore):
    return _session_payload(store_id)


@router.patch("/v1/partners/me")
def partner_patch_me(store_id: PartnerStore, body: PartnerMePatch):
    has_any = any(
        v is not None
        for v in (
            body.buyEnabled,
            body.whatsapp,
            body.name,
            body.tagline,
            body.logoUrl,
            body.instagram,
            body.website,
            body.plan,
            body.theme,
        )
    )
    if not has_any:
        raise HTTPException(status_code=400, detail="Yenilənəcək sahə göndərin.")
    if body.plan is not None:
        try:
            set_partner_plan(store_id, body.plan)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Mağaza tapılmadı.") from exc
    theme_dict = body.theme.model_dump(exclude_none=True) if body.theme is not None else None
    # Merge partial theme onto existing so omitted keys stay.
    if theme_dict is not None:
        profile = partner_profile(store_id) or {}
        merged = dict(profile.get("theme") or {})
        merged.update(theme_dict)
        theme_dict = merged
    try:
        set_store_commerce(
            store_id,
            buy_enabled=body.buyEnabled,
            whatsapp=body.whatsapp,
            name=body.name,
            tagline=body.tagline,
            logo_url=body.logoUrl,
            instagram=body.instagram,
            website=body.website,
            theme=theme_dict,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="Mağaza tapılmadı.") from exc
    return _session_payload(store_id)


@router.get("/v1/partners/products")
def partner_products(store_id: PartnerStore, request: Request):
    """All own items (pending/approved/rejected) with status badges; tryOn only when live."""
    base = _base_url(request)
    profile = partner_profile(store_id) or {}
    buy = bool(profile.get("buyEnabled"))
    items = [_partner_product(m, base, buy_enabled=buy) for m in list_products(store_id)]
    return {
        "storeId": store_id,
        "buyEnabled": buy,
        "whatsapp": profile.get("whatsapp") or "",
        "products": items,
    }


@router.post("/v1/partners/products")
async def partner_create_product(
    store_id: PartnerStore,
    request: Request,
    name: Annotated[str, Form()] = "",
    sku: Annotated[str, Form()] = "",
    category: Annotated[str, Form()] = "saat",
    price: Annotated[str, Form()] = "",
    productUrl: Annotated[str, Form()] = "",
    photos: Annotated[list[UploadFile] | None, File()] = None,
):
    """Seller stock upload — creates pending submission (not live until admin approves)."""
    photo_files = [f for f in (photos or []) if f is not None and getattr(f, "filename", None)]

    if not photo_files:
        raise HTTPException(status_code=400, detail="Ən azı bir şəkil lazımdır.")
    if len(photo_files) > MAX_PHOTOS:
        raise HTTPException(status_code=400, detail=f"Maksimum {MAX_PHOTOS} şəkil.")

    sku_raw = (sku or "").strip() or _slugify_sku(name) or f"p-{int(time.time())}"
    if not valid_sku(sku_raw):
        sku_raw = _slugify_sku(sku_raw)
    if not valid_sku(sku_raw):
        raise HTTPException(status_code=400, detail="SKU yalnız hərf, rəqəm, '.', '_' və '-' ola bilər.")
    if get_product(store_id, sku_raw):
        raise HTTPException(status_code=409, detail="Bu SKU artıq mövcuddur.")

    price_val: float | None = None
    if str(price).strip():
        try:
            price_val = float(str(price).replace(",", ".").strip())
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="Qiymət rəqəm olmalıdır.") from exc

    blobs: list[bytes] = []
    for i, f in enumerate(photo_files):
        raw = await _read_bytes(f, f"Şəkil {i + 1}", MAX_PHOTO)
        if not raw:
            continue
        try:
            blobs.append(_jpeg_or_png_to_jpeg(raw))
        except Exception as exc:  # noqa: BLE001
            raise HTTPException(status_code=422, detail=f"Şəkil {i + 1} oxunmadı.") from exc
    if not blobs:
        raise HTTPException(status_code=400, detail="Ən azı bir şəkil lazımdır.")

    try:
        manifest = save_partner_submission(
            store_id,
            sku_raw,
            name=(name or "").strip() or sku_raw,
            category=category,
            price=price_val,
            product_url=(productUrl or "").strip(),
            photos=blobs,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    base = _base_url(request)
    profile = partner_profile(store_id) or {}
    return _partner_product(manifest, base, buy_enabled=bool(profile.get("buyEnabled")))


@router.delete("/v1/partners/products/{sku}")
def partner_delete_product(store_id: PartnerStore, sku: str):
    """Seller may delete only pending (or rejected) submissions — not live approved items."""
    sku = (sku or "").strip()
    if not valid_sku(sku):
        raise HTTPException(status_code=400, detail="Yanlış SKU.")
    m = get_product(store_id, sku)
    if not m:
        raise HTTPException(status_code=404, detail="Məhsul tapılmadı.")
    status = product_status(m)
    if status == "approved":
        raise HTTPException(
            status_code=403,
            detail="Təsdiqlənmiş məhsulu silə bilməzsiniz — adminə müraciət edin.",
        )
    delete_product(store_id, sku)
    return {"ok": True, "sku": sku}


# --- Public shopfront (vitrin only) ----------------------------------------


@router.get("/v1/public/stores/{slug}")
def public_store_by_slug(slug: str, request: Request):
    sid = store_id_for_slug(slug.strip().lower())
    if not sid:
        raise HTTPException(status_code=404, detail="Mağaza tapılmadı.")
    profile = partner_profile(sid)
    if not profile or not plan_has_vitrin(profile.get("plan")):
        raise HTTPException(status_code=404, detail="Mağaza tapılmadı.")
    if (profile.get("partnerStatus") or "") != "approved":
        raise HTTPException(status_code=404, detail="Mağaza tapılmadı.")
    base = _base_url(request)
    buy = bool(profile.get("buyEnabled"))
    # Only approved (live) products on public vitrin.
    live = [m for m in list_products(sid) if product_status(m) == "approved"]
    return {
        "storeId": profile["storeId"],
        "name": profile["name"],
        "plan": profile["plan"],
        "slug": profile["slug"],
        "buyEnabled": buy,
        "whatsapp": profile.get("whatsapp") or "",
        "tagline": profile.get("tagline") or "",
        "logoUrl": profile.get("logoUrl") or "",
        "instagram": profile.get("instagram") or "",
        "website": profile.get("website") or "",
        "theme": profile.get("theme") or {},
        "products": [_partner_product(m, base, buy_enabled=buy) for m in live],
    }


@router.get("/v1/public/tryon/watch")
def public_watch_tryon_meta(store: str, sku: str, request: Request):
    """Shopper meta: product name/model + store buy CTA flags (no admin fields)."""
    store_id = (store or "").strip().lower()
    sku_id = (sku or "").strip()
    if not valid_store_id(store_id) or not valid_sku(sku_id):
        raise HTTPException(status_code=404, detail="Məhsul tapılmadı.")
    if not get_store(store_id):
        raise HTTPException(status_code=404, detail="Məhsul tapılmadı.")
    m = get_product(store_id, sku_id)
    if not m or product_status(m) != "approved":
        raise HTTPException(status_code=404, detail="Məhsul tapılmadı.")
    profile = partner_profile(store_id) or {}
    base = _base_url(request)
    v = m.get("updatedAt", 0)
    model_path = product_dir(store_id, sku_id) / "model.glb"
    model = None
    if model_path.exists():
        model = f"{base}/assets/{store_id}/{sku_id}/model.glb?v={v}"
    elif store_id == "demo-watch" or sku_id.startswith("dw-"):
        model = f"{base}/static/watch-vto/demo/model.glb"
    out = {
        "storeId": store_id,
        "storeName": profile.get("name") or store_id,
        "sku": sku_id,
        "name": m.get("name") or sku_id,
        "category": _product_category(m),
        "buyEnabled": bool(profile.get("buyEnabled")),
        "whatsapp": profile.get("whatsapp") or "",
        "tryOnUrl": _try_on_url(store_id, sku_id, "saat"),
    }
    if model:
        out["model"] = model
    if m.get("productUrl"):
        out["productUrl"] = m["productUrl"]
    return out


# --- Admin: partner credentials + approval queue ---------------------------


@router.post("/v1/admin/stores/{store_id}/partner", dependencies=[Depends(require_admin)])
def admin_set_partner(store_id: str, body: PartnerAdminRequest):
    store_id = store_id.strip().lower()
    if not valid_store_id(store_id) or not get_store(store_id):
        raise HTTPException(status_code=404, detail="Mağaza tapılmadı.")
    slug = (body.publicSlug or store_id).strip().lower()
    if body.publicSlug and not valid_public_slug(slug):
        raise HTTPException(status_code=400, detail="Slug: kiçik hərf, rəqəm və '-' (2-48 simvol).")
    try:
        profile = set_partner_credentials(
            store_id,
            body.password,
            body.plan,
            slug,
            partner_status=body.partnerStatus or "approved",
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="Mağaza tapılmadı.") from exc
    return {
        "storeId": profile["storeId"],
        "name": profile["name"],
        "plan": profile["plan"],
        "slug": profile["slug"],
        "partnerStatus": profile.get("partnerStatus"),
        "ok": True,
    }


@router.post("/v1/admin/stores/{store_id}/partner-status", dependencies=[Depends(require_admin)])
def admin_partner_status(store_id: str, body: PartnerStatusBody):
    store_id = store_id.strip().lower()
    if not valid_store_id(store_id) or not get_store(store_id):
        raise HTTPException(status_code=404, detail="Mağaza tapılmadı.")
    try:
        profile = set_partner_status(store_id, body.status)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="Mağaza tapılmadı.") from exc
    return {
        "storeId": profile["storeId"],
        "name": profile["name"],
        "plan": profile["plan"],
        "slug": profile["slug"],
        "partnerStatus": profile.get("partnerStatus"),
        "ok": True,
    }


@router.get("/v1/admin/partners", dependencies=[Depends(require_admin)])
def admin_list_partners():
    """Partner stores for admin approval queue."""
    out = []
    for store in list_stores():
        profile = partner_profile(store["id"])
        if not profile or not profile.get("hasPartnerLogin"):
            continue
        out.append(
            {
                "storeId": profile["storeId"],
                "name": profile["name"],
                "plan": profile["plan"],
                "slug": profile["slug"],
                "partnerStatus": profile.get("partnerStatus") or "pending",
                "vtoEnabled": bool(profile.get("vtoEnabled")),
                "vitrinEnabled": bool(profile.get("vitrinEnabled")),
                "created": store.get("created"),
            }
        )
    out.sort(key=lambda row: (0 if row["partnerStatus"] == "pending" else 1, row["name"].lower()))
    return {"partners": out}


@router.get("/v1/admin/partner-products", dependencies=[Depends(require_admin)])
def admin_partner_products(request: Request, status: str = "pending"):
    """Approval queue across stores. Default status=pending."""
    want = (status or "pending").strip().lower()
    if want == "all":
        want = ""
    try:
        items = list_all_products(want or None)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    # Prefer partner-sourced + watch stock; still include any pending regardless of source.
    base = _base_url(request)
    out = []
    for m in items:
        row = _partner_product(m, base)
        store = m.get("store") or ""
        profile = partner_profile(store) if store else None
        row["storeName"] = (profile or {}).get("name") or store
        row["plan"] = (profile or {}).get("plan") or ""
        out.append(row)
    return {"status": want or "all", "products": out}


@router.post(
    "/v1/admin/partner-products/{store_id}/{sku}/approve",
    dependencies=[Depends(require_admin)],
)
async def admin_approve_partner_product(store_id: str, sku: str, request: Request):
    """Approve one product; optional multipart GLB → data/products/{store}/{sku}/model.glb.

    Accepts empty JSON body, or multipart with field ``glb``.
    """
    store_id = store_id.strip().lower()
    sku = sku.strip()
    if not valid_store_id(store_id) or not valid_sku(sku):
        raise HTTPException(status_code=400, detail="Yanlış mağaza və ya SKU.")
    m = get_product(store_id, sku)
    if not m:
        raise HTTPException(status_code=404, detail="Məhsul tapılmadı.")

    glb_bytes: bytes | None = None
    ctype = (request.headers.get("content-type") or "").lower()
    if "multipart/form-data" in ctype:
        form = await request.form()
        upload = form.get("glb")
        if upload is not None and hasattr(upload, "read"):
            glb_bytes = await _read_bytes(upload, "3D model (.glb)", MAX_GLB)  # type: ignore[arg-type]

    try:
        updated = approve_partner_product(store_id, sku, glb_bytes)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if not updated:
        raise HTTPException(status_code=404, detail="Məhsul tapılmadı.")
    return _partner_product(updated)


@router.post(
    "/v1/admin/partner-products/{store_id}/{sku}/reject",
    dependencies=[Depends(require_admin)],
)
def admin_reject_partner_product(store_id: str, sku: str, body: RejectBody | None = None):
    store_id = store_id.strip().lower()
    sku = sku.strip()
    if not valid_store_id(store_id) or not valid_sku(sku):
        raise HTTPException(status_code=400, detail="Yanlış mağaza və ya SKU.")
    if not get_product(store_id, sku):
        raise HTTPException(status_code=404, detail="Məhsul tapılmadı.")
    reason = (body.reason if body else "") or ""
    updated = reject_partner_product(store_id, sku, reason)
    if not updated:
        raise HTTPException(status_code=404, detail="Məhsul tapılmadı.")
    return _partner_product(updated)


@router.delete(
    "/v1/admin/partner-products/{store_id}/{sku}",
    dependencies=[Depends(require_admin)],
)
def admin_delete_partner_product(store_id: str, sku: str):
    """Admin hard-delete (pending, rejected, or live)."""
    store_id = store_id.strip().lower()
    sku = sku.strip()
    if not valid_store_id(store_id) or not valid_sku(sku):
        raise HTTPException(status_code=400, detail="Yanlış mağaza və ya SKU.")
    if not delete_product(store_id, sku):
        raise HTTPException(status_code=404, detail="Məhsul tapılmadı.")
    return {"ok": True, "storeId": store_id, "sku": sku}
