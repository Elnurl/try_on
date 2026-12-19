"""Eynek VTO: photo → 2.5D virtual try-on service, SDK and seller studio."""

from __future__ import annotations

import logging
import mimetypes
import os
import re
import threading
import time
from io import BytesIO
from pathlib import Path
from typing import Annotated

from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parents[1] / ".env")

from fastapi import Depends, FastAPI, File, Form, HTTPException, Request, UploadFile  # noqa: E402
from fastapi.middleware.cors import CORSMiddleware  # noqa: E402
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response  # noqa: E402
from fastapi.staticfiles import StaticFiles  # noqa: E402
from pydantic import BaseModel, Field  # noqa: E402
from starlette.concurrency import run_in_threadpool  # noqa: E402

from app.anywear import AnywearError, create_live  # noqa: E402
from app.auth import caller, require_admin  # noqa: E402
from app import anywear, ikawn  # noqa: E402
from app.partners import router as partners_router, seed_partner_demo  # noqa: E402
from app.analytics import log_demo_guest, log_tryon, store_analytics  # noqa: E402
from app import pair as mirror_pair  # noqa: E402
from app.orders import create_order, get_order, mark_paid, public_order, valid_order_id  # noqa: E402
from app.garments import (  # noqa: E402
    IMAGE_FILES,
    delete_garment,
    garment_dir,
    get_garment,
    list_garments,
    new_garment_id,
    parse_size_stock,
    save_garment,
    valid_garment_id,
)
from app.pipeline import (  # noqa: E402
    DEFAULT_WIDTH_MM,
    MAX_WIDTH_MM,
    MIN_WIDTH_MM,
    PIPELINE_VERSION,
    PipelineError,
    Sizes,
    build_asset,
    load_image,
    parse_sizes,
    resolve_width,
)
from app.storage import (  # noqa: E402
    create_store,
    delete_product,
    ensure_store,
    consume_demo_try,
    demo_try_status,
    get_product,
    get_store,
    issue_upload_token,
    mark_store_demo,
    refund_demo_try,
    list_products,
    list_stores,
    live_budget_seconds,
    partner_profile,
    product_dir,
    rotate_key,
    set_store_live_budget,
    save_glb_product,
    save_product,
    set_render_mode,
    valid_sku,
    valid_store_id,
)
from app.vendor_assets import ensure_vendor  # noqa: E402

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
DEMO = ROOT / "demo"
MAX_UPLOAD = 15 * 1024 * 1024
MAX_GLB = 80 * 1024 * 1024
ASSET_FILE_RE = re.compile(
    r"^(front|thumb)\.png$|^model\.glb$|^photo-[A-Za-z0-9_-]+\.jpe?g$|^temple-(cut-)?(left|right)\.png$"
)

mimetypes.add_type("application/javascript", ".mjs")
mimetypes.add_type("application/wasm", ".wasm")
mimetypes.add_type("model/gltf-binary", ".glb")

log = logging.getLogger("vto")
app = FastAPI(title="Eynek VTO", version="2.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["*"],
)
app.mount("/static", StaticFiles(directory=STATIC), name="static")
app.include_router(partners_router)


@app.middleware("http")
async def embed_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["Content-Security-Policy"] = "frame-ancestors *"
    response.headers["Permissions-Policy"] = "camera=*"
    return response


def _bootstrap() -> None:
    try:
        ensure_vendor()
    except Exception as exc:  # noqa: BLE001
        log.warning("Vendor bootstrap failed: %s", exc)
    try:
        seed_demo()
    except Exception as exc:  # noqa: BLE001
        log.warning("Demo seed failed: %s", exc)
    rebuild_outdated()


def rebuild_outdated() -> None:
    """Re-run the current pipeline on products built by an older one, from their saved photos."""
    for store in list_stores():
        for m in list_products(store["id"]):
            if m.get("type") == "glb" or m.get("pipeline") == PIPELINE_VERSION or "front" not in m.get("photos", []):
                continue
            folder = product_dir(m["store"], m["sku"])
            try:
                photos = {name: (folder / f"photo-{name}.jpg").read_bytes() for name in m["photos"]}
                images = {name: load_image(data) for name, data in photos.items()}
                given = m.get("sizes") or {}
                width = m.get("widthMm") if m.get("widthSource") == "given" else None
                sizes = Sizes(given.get("lens"), given.get("bridge"), given.get("temple"), width)
                asset = build_asset(images.pop("front"), images, sizes)
                if m.get("renderMode") in ("2.5d", "auto3d") and asset.manifest.get("autoGlb"):
                    asset.manifest["renderMode"] = m["renderMode"]
                meta = {k: m[k] for k in ("name", "seller", "productUrl") if k in m}
                save_product(m["store"], m["sku"], meta, asset, photos)
                log.info("Rebuilt %s/%s with pipeline %s", m["store"], m["sku"], PIPELINE_VERSION)
            except Exception as exc:  # noqa: BLE001
                log.warning("Rebuild failed for %s/%s: %s", m["store"], m["sku"], exc)


def seed_demo_geyim() -> None:
    """Public clothing demo store used by /mirror?store=demo-geyim."""
    from io import BytesIO

    from PIL import Image, ImageDraw

    ensure_store("demo-geyim", "Demo Geyim")
    mark_store_demo("demo-geyim")
    if list_garments("demo-geyim"):
        return
    samples = [
        ("qara-oversize-futbolka", "Qara oversize futbolka", "Üst geyim", (32, 32, 34)),
        ("ag-koynek", "Ağ köynək", "Köynək", (236, 236, 232)),
        ("bej-hudi", "Bej hudi", "Hudi və sviter", (196, 168, 130)),
        ("tund-godcekce", "Tünd gödəkcə", "Gödəkcə", (48, 56, 72)),
    ]
    for gid, name, category, color in samples:
        img = Image.new("RGB", (720, 960), (245, 242, 236))
        draw = ImageDraw.Draw(img)
        draw.rounded_rectangle((140, 120, 580, 840), radius=48, fill=color)
        buf = BytesIO()
        img.save(buf, "JPEG", quality=88)
        save_garment(
            "demo-geyim",
            gid,
            {"name": name, "category": category, "price": None, "currency": "AZN", "sizes": []},
            buf.getvalue(),
        )


def seed_demo() -> None:
    ensure_store("demo", "Demo")
    ensure_store("eynek-store", "eynek.store", os.environ.get("VTO_EYNEK_STORE_KEY", "").strip())
    try:
        seed_demo_geyim()
    except Exception as exc:  # noqa: BLE001
        log.warning("Demo geyim seed failed: %s", exc)
    try:
        seed_partner_demo()
    except Exception as exc:  # noqa: BLE001
        log.warning("Partner demo seed failed: %s", exc)
    current = get_product("demo", "ql2009-c1")
    if current and current.get("pipeline") == PIPELINE_VERSION:
        return
    front = (DEMO / "ql2009-front.png").read_bytes()
    side = (DEMO / "ql2009-side.png").read_bytes()
    asset = build_asset(load_image(front), {"left": load_image(side)}, parse_sizes("49-18-142"))
    save_product(
        "demo",
        "ql2009-c1",
        {"name": "QL2009 C1", "seller": ""},
        asset,
        {"front": _jpeg(front), "left": _jpeg(side)},
    )


def _jpeg(data: bytes) -> bytes:
    buf = BytesIO()
    load_image(data).convert("RGB").save(buf, "JPEG", quality=88)
    return buf.getvalue()


def base_url(request: Request) -> str:
    env = os.environ.get("PUBLIC_URL", "").rstrip("/")
    if env:
        return env
    proto = request.headers.get("x-forwarded-proto") or request.url.scheme
    host = request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc
    return f"{proto}://{host}"


def public_manifest(m: dict, base: str) -> dict:
    root = f"{base}/assets/{m['store']}/{m['sku']}"
    v = m.get("updatedAt", 0)
    out = {k: v2 for k, v2 in m.items() if k not in ("photos", "background", "seller")}
    out["thumb"] = f"{root}/thumb.png?v={v}"
    if m.get("type") == "glb":
        out["model"] = f"{root}/model.glb?v={v}"
        return out
    if m.get("autoGlb"):
        out["model"] = f"{root}/model.glb?v={v}"
    out["texture"] = f"{root}/front.png?v={v}"
    out["photos"] = {name: f"{root}/photo-{name}.jpg?v={v}" for name in m.get("photos", [])}
    textures, cuts = {}, {}
    for side, info in (m.get("templeSides") or {}).items():
        if side in ("left", "right") and info.get("texture"):
            textures[side] = f"{root}/temple-{side}.png?v={v}"
        if side in ("left", "right") and info.get("cut"):
            cuts[side] = f"{root}/temple-cut-{side}.png?v={v}"
    if textures:
        out["templeTextures"] = textures
    if cuts:
        out["templeCuts"] = cuts
    return out


def page(name: str) -> FileResponse:
    return FileResponse(STATIC / name, headers={"Cache-Control": "no-cache"})


@app.get("/", include_in_schema=False)
def home():
    return page("index.html")


@app.get("/embed", include_in_schema=False)
def embed():
    return page("embed.html")


@app.get("/embed/watch", include_in_schema=False)
@app.get("/try/watch", include_in_schema=False)
def embed_watch():
    """Shopper-only watch try-on (no admin GLB / setup sidebar)."""
    return page("embed-watch.html")


@app.get("/watch", include_in_schema=False)
def watch_vto():
    """Standalone wrist VTO lab (outside eyewear pipeline)."""
    return FileResponse(STATIC / "watch-vto" / "index.html", headers={"Cache-Control": "no-cache"})

@app.get("/studio", include_in_schema=False)
def studio():
    return page("studio.html")


@app.get("/admin", include_in_schema=False)
def admin():
    return page("admin.html")


@app.get("/mirror", include_in_schema=False)
@app.get("/kiosk", include_in_schema=False)
def mirror():
    return page("kiosk.html")


@app.get("/remote", include_in_schema=False)
def remote_control():
    return page("remote.html")


@app.get("/panel", include_in_schema=False)
def panel():
    return page("panel.html")


@app.get("/sdk/eynek-vto.js", include_in_schema=False)
@app.get("/vto-widget.js", include_in_schema=False)
def sdk_script():
    return FileResponse(
        STATIC / "sdk" / "eynek-vto.js",
        media_type="application/javascript",
        headers={"Cache-Control": "public, max-age=300"},
    )


@app.get("/try", include_in_schema=False)
def legacy_try():
    return RedirectResponse("/")


@app.get("/api/health")
def health():
    return {"ok": True, "service": "eynek-vto", "version": app.version}


@app.get("/assets/{store}/{sku}/{filename}", include_in_schema=False)
def asset_file(store: str, sku: str, filename: str):
    if not (valid_store_id(store) and valid_sku(sku) and ASSET_FILE_RE.match(filename)):
        raise HTTPException(status_code=404)
    path = product_dir(store, sku) / filename
    if not path.exists():
        raise HTTPException(status_code=404)
    return FileResponse(path, headers={"Cache-Control": "public, max-age=31536000, immutable"})


@app.get("/v1/stores/{store}/products")
def public_products(store: str, request: Request):
    if not get_store(store):
        raise HTTPException(status_code=404, detail="Mağaza tapılmadı.")
    base = base_url(request)
    return {
        "store": store,
        "products": [
            {"sku": m["sku"], "name": m.get("name", m["sku"]), "thumb": public_manifest(m, base)["thumb"]}
            for m in list_products(store)
        ],
    }


@app.get("/v1/stores/{store}/products/{sku}")
def public_product(store: str, sku: str, request: Request):
    m = get_product(store, sku) if valid_store_id(store) and valid_sku(sku) else None
    if not m:
        raise HTTPException(status_code=404, detail="Bu məhsul üçün VTO hazır deyil.")
    return JSONResponse(public_manifest(m, base_url(request)), headers={"Cache-Control": "public, max-age=60"})


Caller = Annotated[dict, Depends(caller)]


def _demo_block(store_id: str) -> None:
    status = demo_try_status(store_id)
    if status.get("blocked"):
        raise HTTPException(status_code=403, detail="Demo limiti aşılıb.")


_demo_try_keys: dict[str, float] = {}
_demo_try_lock = threading.Lock()


def _demo_begin_try(store_id: str, request: Request) -> bool:
    """Return True if this start consumed a demo try-on."""
    renew = (request.headers.get("x-demo-renew") or "").strip() == "1"
    status = demo_try_status(store_id)
    if not status.get("demo"):
        return False
    idem = (request.headers.get("idempotency-key") or "").strip()[:80]
    cache_key = f"{store_id}:{idem}" if idem else ""
    now = time.time()
    if cache_key:
        with _demo_try_lock:
            for key, stamp in list(_demo_try_keys.items()):
                if now - stamp > 180:
                    _demo_try_keys.pop(key, None)
            if cache_key in _demo_try_keys:
                used = int(status.get("used") or 0)
                limit = int(status.get("limit") or 0)
                if used > limit:
                    raise HTTPException(status_code=403, detail="Demo limiti aşılıb.")
                return False
    if renew:
        used = int(status.get("used") or 0)
        limit = int(status.get("limit") or 0)
        if used < 1 or used > limit:
            raise HTTPException(status_code=403, detail="Demo limiti aşılıb.")
        return False
    try:
        consume_demo_try(store_id)
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail="Demo limiti aşılıb.") from exc
    if cache_key:
        with _demo_try_lock:
            _demo_try_keys[cache_key] = now
    return True


@app.get("/v1/me")
def me(who: Caller, request: Request):
    if who["seller"] is None and request.headers.get("x-demo-guest"):
        try:
            mark_store_demo(who["store"])
        except KeyError:
            raise HTTPException(status_code=404, detail="Mağaza tapılmadı.") from None
    _demo_block(who["store"])
    status = demo_try_status(who["store"])
    return {
        **who,
        "name": (get_store(who["store"]) or {}).get("name"),
        "demo": status,
    }


async def _read_upload(file: UploadFile | None, label: str, limit: int = MAX_UPLOAD) -> bytes | None:
    if file is None or not file.filename:
        return None
    data = await file.read()
    if len(data) > limit:
        raise HTTPException(status_code=413, detail=f"{label} faylı {limit // (1024 * 1024)} MB-dan böyükdür.")
    return data or None


@app.post("/v1/products")
async def create_product(
    who: Caller,
    request: Request,
    sku: Annotated[str, Form()],
    front: Annotated[UploadFile | None, File()] = None,
    name: Annotated[str, Form()] = "",
    sizes: Annotated[str, Form()] = "",
    width_mm: Annotated[float | None, Form()] = None,
    product_url: Annotated[str, Form()] = "",
    left: Annotated[UploadFile | None, File()] = None,
    right: Annotated[UploadFile | None, File()] = None,
    model: Annotated[UploadFile | None, File()] = None,
):
    sku = sku.strip()
    if not valid_sku(sku):
        raise HTTPException(status_code=400, detail="SKU yalnız hərf, rəqəm, '.', '_' və '-' ola bilər.")
    existing = get_product(who["store"], sku)
    if existing and who["seller"] is not None and existing.get("seller") != who["seller"]:
        raise HTTPException(status_code=403, detail="Bu SKU başqa satıcıya aiddir.")
    glb_bytes = await _read_upload(model, "3D model (.glb)", MAX_GLB)
    raw = {"front": await _read_upload(front, "Ön"), "left": await _read_upload(left, "Sol"), "right": await _read_upload(right, "Sağ")}
    parsed = parse_sizes(sizes)
    parsed = Sizes(parsed.lens_mm, parsed.bridge_mm, parsed.temple_mm, width_mm)
    meta = {"name": name.strip() or sku, "seller": who["seller"] or "", "productUrl": product_url.strip()}

    if glb_bytes:
        w_mm, w_src = resolve_width([], parsed)
        w_mm = max(MIN_WIDTH_MM, min(MAX_WIDTH_MM, w_mm or DEFAULT_WIDTH_MM))
        size_dict = {"lens": parsed.lens_mm, "bridge": parsed.bridge_mm, "temple": parsed.temple_mm}

        def work_glb():
            thumb_img = load_image(raw["front"]) if raw["front"] else None
            return save_glb_product(who["store"], sku, meta, glb_bytes, w_mm, w_src, size_dict, thumb_img)

        try:
            manifest = await run_in_threadpool(work_glb)
        except (ValueError, PipelineError) as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        return public_manifest(manifest, base_url(request))

    if not raw["front"]:
        raise HTTPException(status_code=400, detail="Ön şəkil və ya 3D .glb model mütləqdir.")

    def work():
        images = {k: load_image(v) for k, v in raw.items() if v}
        asset = build_asset(images.pop("front"), images, parsed)
        photos = {k: _jpeg(v) for k, v in raw.items() if v}
        return save_product(who["store"], sku, meta, asset, photos)

    try:
        manifest = await run_in_threadpool(work)
    except PipelineError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return public_manifest(manifest, base_url(request))


@app.get("/v1/products")
def my_products(who: Caller, request: Request):
    base = base_url(request)
    items = list_products(who["store"])
    if who["seller"] is not None:
        items = [m for m in items if m.get("seller") == who["seller"]]
    return {"store": who["store"], "products": [public_manifest(m, base) for m in items]}


class RenderModeRequest(BaseModel):
    renderMode: str


@app.post("/v1/products/{sku}/render-mode")
def update_render_mode(sku: str, body: RenderModeRequest, who: Caller, request: Request):
    existing = get_product(who["store"], sku) if valid_sku(sku) else None
    if not existing:
        raise HTTPException(status_code=404, detail="Məhsul tapılmadı.")
    if who["seller"] is not None and existing.get("seller") != who["seller"]:
        raise HTTPException(status_code=403, detail="Bu SKU başqa satıcıya aiddir.")
    try:
        updated = set_render_mode(who["store"], sku, body.renderMode.strip())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return public_manifest(updated, base_url(request))


@app.delete("/v1/products/{sku}")
def remove_product(sku: str, who: Caller):
    existing = get_product(who["store"], sku) if valid_sku(sku) else None
    if not existing:
        raise HTTPException(status_code=404, detail="Məhsul tapılmadı.")
    if who["seller"] is not None and existing.get("seller") != who["seller"]:
        raise HTTPException(status_code=403, detail="Bu SKU başqa satıcıya aiddir.")
    delete_product(who["store"], sku)
    return {"ok": True}


class TokenRequest(BaseModel):
    seller: str = ""
    ttl: int = 3600


@app.post("/v1/upload-tokens")
def upload_token(body: TokenRequest, who: Caller, request: Request):
    if who["seller"] is not None:
        raise HTTPException(status_code=403, detail="Token yalnız mağaza API açarı ilə yaradılır.")
    ttl = max(300, min(body.ttl, 7 * 24 * 3600))
    token = issue_upload_token(who["store"], body.seller.strip()[:80], ttl)
    return {"token": token, "expiresIn": ttl, "studioUrl": f"{base_url(request)}/studio?token={token}"}


class StoreRequest(BaseModel):
    id: str
    name: str = ""


@app.get("/v1/admin/stores", dependencies=[Depends(require_admin)])
def admin_stores():
    stores = list_stores()
    for s in stores:
        try:
            s["garments"] = len(list_garments(s["id"]))
        except Exception:  # noqa: BLE001
            s["garments"] = 0
        profile = partner_profile(s["id"]) or {}
        s["plan"] = profile.get("plan") or "vto"
        s["slug"] = profile.get("slug") or s["id"]
        s["hasPartnerLogin"] = bool(profile.get("hasPartnerLogin"))
        s["buyEnabled"] = bool(profile.get("buyEnabled"))
        s["whatsapp"] = profile.get("whatsapp") or ""
        s["tagline"] = profile.get("tagline") or ""
    return {"stores": stores}


@app.post("/v1/admin/stores", dependencies=[Depends(require_admin)])
def admin_create_store(body: StoreRequest):
    store_id = body.id.strip().lower()
    if not valid_store_id(store_id):
        raise HTTPException(status_code=400, detail="ID: kiçik hərf, rəqəm, '-' və '_' (2-48 simvol).")
    try:
        key = create_store(store_id, body.name.strip())
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return {"id": store_id, "apiKey": key}


class LiveBudgetRequest(BaseModel):
    seconds: int = Field(ge=15, le=120)


@app.patch("/v1/admin/stores/{store_id}/live-budget", dependencies=[Depends(require_admin)])
def admin_live_budget(store_id: str, body: LiveBudgetRequest):
    try:
        set_store_live_budget(store_id, body.seconds)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="Mağaza tapılmadı.") from exc
    return {"id": store_id, "live_budget_seconds": body.seconds}


@app.post("/v1/admin/stores/{store_id}/key", dependencies=[Depends(require_admin)])
def admin_rotate_key(store_id: str):
    try:
        return {"id": store_id, "apiKey": rotate_key(store_id)}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="Mağaza tapılmadı.") from exc


@app.post("/v1/admin/stores/{store_id}/upload-link", dependencies=[Depends(require_admin)])
def admin_upload_link(store_id: str, body: TokenRequest, request: Request):
    if not get_store(store_id):
        raise HTTPException(status_code=404, detail="Mağaza tapılmadı.")
    ttl = max(300, min(body.ttl, 30 * 24 * 3600))
    token = issue_upload_token(store_id, body.seller.strip()[:80], ttl)
    return {"token": token, "expiresIn": ttl, "studioUrl": f"{base_url(request)}/studio?token={token}"}


def public_garment(m: dict, base: str) -> dict:
    root = f"{base}/garment-assets/{m['store']}/{m['id']}"
    v = m.get("updatedAt", 0)
    return {
        "id": m["id"],
        "name": m.get("name", m["id"]),
        "category": m.get("category", ""),
        "price": m.get("price"),
        "currency": m.get("currency", "AZN"),
        "sizes": m.get("sizes", []),
        "image": f"{root}/image.jpg?v={v}",
        "thumb": f"{root}/thumb.jpg?v={v}",
        "demoGuest": bool(m.get("demoGuest")),
    }


@app.get("/garment-assets/{store}/{garment_id}/{filename}", include_in_schema=False)
def garment_file(store: str, garment_id: str, filename: str):
    if not (valid_store_id(store) and valid_garment_id(garment_id) and filename in IMAGE_FILES):
        raise HTTPException(status_code=404)
    path = garment_dir(store, garment_id) / filename
    if not path.exists():
        raise HTTPException(status_code=404)
    return FileResponse(path, headers={"Cache-Control": "public, max-age=31536000, immutable"})


@app.get("/v1/stores/{store}/garments")
def public_garments(store: str, request: Request):
    info = get_store(store) if valid_store_id(store) else None
    if not info:
        raise HTTPException(status_code=404, detail="Mağaza tapılmadı.")
    base = base_url(request)
    return {"store": store, "name": info["name"], "garments": [public_garment(m, base) for m in list_garments(store)]}


DEMO_GUEST_CAP = 40
DEMO_UPLOAD_WINDOW_SEC = 600
DEMO_UPLOAD_MAX_PER_IP = 12
_demo_upload_hits: dict[str, list[float]] = {}


def _client_ip(request: Request) -> str:
    forwarded = (request.headers.get("x-forwarded-for") or "").split(",")[0].strip()
    if forwarded:
        return forwarded[:80]
    return (request.client.host if request.client else "unknown")[:80]


def _allow_demo_upload(ip: str) -> bool:
    now = time.time()
    hits = [t for t in _demo_upload_hits.get(ip, []) if now - t < DEMO_UPLOAD_WINDOW_SEC]
    if len(hits) >= DEMO_UPLOAD_MAX_PER_IP:
        _demo_upload_hits[ip] = hits
        return False
    hits.append(now)
    _demo_upload_hits[ip] = hits
    return True


def _trim_demo_guests(store: str) -> None:
    guests = [m for m in list_garments(store) if m.get("demoGuest")]
    guests.sort(key=lambda m: int(m.get("updatedAt") or 0))
    overflow = len(guests) - DEMO_GUEST_CAP + 1
    if overflow <= 0:
        return
    for row in guests[:overflow]:
        gid = str(row.get("id") or "")
        if valid_garment_id(gid):
            delete_garment(store, gid)


@app.post("/v1/public/stores/{store}/demo-garments")
async def public_demo_garment_upload(
    store: str,
    request: Request,
    name: Annotated[str, Form()] = "",
    image: Annotated[UploadFile | None, File()] = None,
):
    """Demo: shopper adds their own clothing photo from the phone gallery."""
    store = (store or "").strip().lower()
    if not valid_store_id(store) or not get_store(store):
        raise HTTPException(status_code=404, detail="Mağaza tapılmadı.")
    _demo_block(store)
    if not _allow_demo_upload(_client_ip(request)):
        raise HTTPException(status_code=429, detail="Çox yükləmə oldu. Bir az sonra yenidən cəhd edin.")
    data = await _read_upload(image, "Şəkil")
    if not data:
        raise HTTPException(status_code=400, detail="Qalereyadan geyim şəkli seçin.")
    label = (name or "").strip()[:80] or "Demo geyim"
    _trim_demo_guests(store)
    garment_id = new_garment_id(label)
    meta = {
        "name": label,
        "category": "Demo",
        "price": None,
        "currency": "AZN",
        "sizes": [],
        "demoGuest": True,
    }
    try:
        manifest = await run_in_threadpool(save_garment, store, garment_id, meta, data)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return public_garment(manifest, base_url(request))


@app.get("/v1/garments")
def my_garments(who: Caller, request: Request):
    base = base_url(request)
    return {"store": who["store"], "garments": [public_garment(m, base) for m in list_garments(who["store"])]}


@app.post("/v1/garments")
async def upsert_garment(
    who: Caller,
    request: Request,
    name: Annotated[str, Form()],
    id: Annotated[str, Form()] = "",
    category: Annotated[str, Form()] = "",
    price: Annotated[float | None, Form()] = None,
    currency: Annotated[str, Form()] = "AZN",
    sizes: Annotated[str, Form()] = "",
    image: Annotated[UploadFile | None, File()] = None,
):
    if who["seller"] is not None:
        raise HTTPException(status_code=403, detail="Geyimləri yalnız mağaza API açarı ilə idarə etmək olar.")
    name = name.strip()[:120]
    if not name:
        raise HTTPException(status_code=400, detail="Ad mütləqdir.")
    garment_id = id.strip().lower() or new_garment_id(name)
    if not valid_garment_id(garment_id):
        raise HTTPException(status_code=400, detail="ID yalnız kiçik hərf, rəqəm, '-' və '_' ola bilər.")
    if price is not None and price < 0:
        raise HTTPException(status_code=400, detail="Qiymət mənfi ola bilməz.")
    meta = {
        "name": name,
        "category": category.strip()[:40],
        "price": round(price, 2) if price is not None else None,
        "currency": (currency.strip().upper() or "AZN")[:3],
        "sizes": parse_size_stock(sizes),
    }
    data = await _read_upload(image, "Şəkil")
    try:
        manifest = await run_in_threadpool(save_garment, who["store"], garment_id, meta, data)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return public_garment(manifest, base_url(request))


@app.delete("/v1/garments/{garment_id}")
def remove_garment(garment_id: str, who: Caller):
    if who["seller"] is not None:
        raise HTTPException(status_code=403, detail="Geyimləri yalnız mağaza API açarı ilə idarə etmək olar.")
    if not (valid_garment_id(garment_id) and delete_garment(who["store"], garment_id)):
        raise HTTPException(status_code=404, detail="Geyim tapılmadı.")
    return {"ok": True}


class LiveRequest(BaseModel):
    garment: str


@app.post("/v1/mirror/live")
@app.post("/v1/kiosk/live")
async def kiosk_live(body: LiveRequest, request: Request, who: Caller):
    m = get_garment(who["store"], body.garment) if valid_garment_id(body.garment) else None
    if not m:
        raise HTTPException(status_code=404, detail="Geyim tapılmadı.")
    consumed = _demo_begin_try(who["store"], request)
    reference = (garment_dir(who["store"], body.garment) / "image.jpg").read_bytes()
    try:
        return await run_in_threadpool(create_live, reference)
    except AnywearError as exc:
        if consumed:
            refund_demo_try(who["store"])
        raise HTTPException(status_code=exc.status, detail=str(exc)) from exc


def mirror_provider() -> str:
    wanted = os.environ.get("MIRROR_PROVIDER", "").strip().lower()
    available = [p for p, mod in (("ikawn", ikawn), ("anywear", anywear)) if mod.api_key()]
    if wanted in available:
        return wanted
    return available[0] if available else ""


@app.get("/v1/mirror/config")
def mirror_config(who: Caller):
    _demo_block(who["store"])
    return {
        "provider": mirror_provider(),
        "live_budget_seconds": live_budget_seconds(who["store"]),
        "demo": demo_try_status(who["store"]),
    }


class IkawnSessionRequest(BaseModel):
    capability: str = "tryon"
    queue: bool = True


@app.post("/v1/mirror/ikawn/session")
async def mirror_ikawn_session(body: IkawnSessionRequest, request: Request, who: Caller):
    if body.capability != "tryon":
        raise HTTPException(status_code=400, detail="Yalnız tryon dəstəklənir.")
    consumed = _demo_begin_try(who["store"], request)
    key = request.headers.get("Idempotency-Key", "")
    try:
        status, data = await run_in_threadpool(ikawn.create_session, key, body.queue)
    except ikawn.IkawnError as exc:
        if consumed:
            refund_demo_try(who["store"])
        raise HTTPException(status_code=exc.status, detail=str(exc)) from exc
    if consumed and status >= 400:
        refund_demo_try(who["store"])
    return JSONResponse(data, status_code=status, headers={"Cache-Control": "no-store"})


class TryonUsageRequest(BaseModel):
    seconds: float = 0
    garment: str = ""
    provider: str = ""


@app.post("/v1/mirror/usage")
def mirror_usage(body: TryonUsageRequest, who: Caller):
    """Record a finished try-on for per-store admin analytics / billing."""
    event = log_tryon(
        who["store"],
        provider=(body.provider or mirror_provider() or "").strip()[:32],
        garment=(body.garment or "").strip()[:80],
        seconds=max(0, min(body.seconds, 600)),
        status="ended",
    )
    return {"ok": True, "id": event["id"]}


class DemoGuestRequest(BaseModel):
    storeName: str
    ownerName: str


@app.post("/v1/mirror/guest")
def mirror_guest(body: DemoGuestRequest):
    store_name = (body.storeName or "").strip()[:80]
    owner_name = (body.ownerName or "").strip()[:80]
    if len(store_name) < 2 or len(owner_name) < 2:
        raise HTTPException(status_code=400, detail="Mağaza adı və sahibkarın adı mütləqdir.")
    row = log_demo_guest(store_name, owner_name)
    return {"ok": True, "id": row["id"]}


def _pair_or_404(token: str):
    p = mirror_pair.get_pair(token)
    if not p:
        raise HTTPException(status_code=404, detail="QR vaxtı bitib. Güzgüdə yenisini oxuyun.")
    return p


@app.post("/v1/mirror/pair")
def mirror_pair_create(who: Caller, request: Request):
    """Display creates a short-lived QR token for phone remote control."""
    if who["seller"] is not None:
        raise HTTPException(status_code=403, detail="Yalnız mağaza açarı ilə.")
    _demo_block(who["store"])
    p = mirror_pair.create_pair(who["store"])
    public = base_url(request)
    remote_url = f"{public}/remote?store={p.store}&pair={p.token}"
    return {
        **mirror_pair.public_state(p),
        "remote_url": remote_url,
        "ttl_seconds": mirror_pair.PAIR_TTL_SEC,
    }


@app.get("/v1/mirror/pair/{token}")
def mirror_pair_get(token: str, request: Request):
    p = _pair_or_404(token)
    mirror_pair.touch_phone(token)
    store_info = get_store(p.store)
    base = base_url(request)
    return {
        **mirror_pair.public_state(p),
        "store_name": (store_info or {}).get("name") or p.store,
        "garments": [public_garment(m, base) for m in list_garments(p.store)],
    }


class PairSelectRequest(BaseModel):
    garment: str
    size: str | None = None


class PairCaptureRequest(BaseModel):
    kind: str = "photo"


class PairControlRequest(BaseModel):
    action: str


class PairDisplayRequest(BaseModel):
    paused: bool | None = None
    live: bool | None = None
    timer_sec: int | None = None
    clear_control: bool = False


class PairOrderRequest(BaseModel):
    size: str | None = None


@app.post("/v1/mirror/pair/{token}/select")
def mirror_pair_select(token: str, body: PairSelectRequest):
    p = _pair_or_404(token)
    _demo_block(p.store)
    if not valid_garment_id(body.garment) or not get_garment(p.store, body.garment):
        raise HTTPException(status_code=404, detail="Geyim tapılmadı.")
    if body.size:
        sizes = (get_garment(p.store, body.garment) or {}).get("sizes") or []
        if sizes and not any(s.get("label") == body.size for s in sizes):
            raise HTTPException(status_code=422, detail="Bu ölçü yoxdur.")
    updated = mirror_pair.select_garment(token, body.garment, body.size)
    return mirror_pair.public_state(updated)


@app.post("/v1/mirror/pair/{token}/capture")
def mirror_pair_capture(token: str, body: PairCaptureRequest | None = None):
    kind = (body.kind if body else "photo") or "photo"
    if kind not in {"photo", "video"}:
        raise HTTPException(status_code=422, detail="kind photo və ya video olmalıdır.")
    p = mirror_pair.request_capture(token, kind)
    if not p:
        raise HTTPException(status_code=404, detail="QR vaxtı bitib. Güzgüdə yenisini oxuyun.")
    return mirror_pair.public_state(p)


@app.post("/v1/mirror/pair/{token}/control")
def mirror_pair_control(token: str, body: PairControlRequest):
    if body.action not in {"pause", "resume", "end"}:
        raise HTTPException(status_code=422, detail="action: pause, resume və ya end.")
    p = mirror_pair.request_control(token, body.action)
    if not p:
        raise HTTPException(status_code=404, detail="QR vaxtı bitib. Güzgüdə yenisini oxuyun.")
    return mirror_pair.public_state(p)


@app.post("/v1/mirror/pair/{token}/order")
def mirror_pair_order(token: str, body: PairOrderRequest, request: Request):
    """Phone creates checkout from the active pair garment (no store API key)."""
    p = _pair_or_404(token)
    mirror_pair.touch_phone(token)
    garment_id = p.garment_id
    if not garment_id or not valid_garment_id(garment_id):
        raise HTTPException(status_code=422, detail="Əvvəl paltar seçin.")
    m = get_garment(p.store, garment_id)
    if not m:
        raise HTTPException(status_code=404, detail="Geyim tapılmadı.")
    size = body.size if body.size is not None else p.size
    sizes = m.get("sizes") or []
    if sizes:
        if not size:
            raise HTTPException(status_code=422, detail="Ölçü seçin.")
        match = next((s for s in sizes if s.get("label") == size), None)
        if not match:
            raise HTTPException(status_code=422, detail="Bu ölçü yoxdur.")
        if match.get("stock") == 0:
            raise HTTPException(status_code=422, detail="Bu ölçü bitib.")
    public = base_url(request)
    garment = public_garment(m, public)
    order = create_order(p.store, garment, size, public)
    mirror_pair.set_order(token, order["id"], order["payUrl"])
    return public_order(order)


@app.get("/v1/mirror/pair/{token}/poll")
def mirror_pair_poll(token: str, who: Caller):
    """Mirror display polls for phone commands (select / capture / control)."""
    p = _pair_or_404(token)
    if p.store != who["store"]:
        raise HTTPException(status_code=403, detail="Bu QR başqa mağazaya aiddir.")
    return mirror_pair.public_state(p)


@app.post("/v1/mirror/pair/{token}/display")
def mirror_pair_display(token: str, body: PairDisplayRequest, who: Caller):
    """Mirror pushes live/pause/timer state for the phone UI."""
    p = _pair_or_404(token)
    if p.store != who["store"]:
        raise HTTPException(status_code=403, detail="Bu QR başqa mağazaya aiddir.")
    updated = mirror_pair.set_mirror_status(
        token,
        paused=body.paused,
        live=body.live,
        timer_sec=body.timer_sec,
        clear_control=body.clear_control,
    )
    return mirror_pair.public_state(updated)


@app.post("/v1/mirror/pair/{token}/shot")
async def mirror_pair_shot(token: str, who: Caller, request: Request):
    """Mirror uploads JPEG/WebM after fulfilling a capture request."""
    p = _pair_or_404(token)
    if p.store != who["store"]:
        raise HTTPException(status_code=403, detail="Bu QR başqa mağazaya aiddir.")
    data = await request.body()
    ctype = (request.headers.get("content-type") or "").split(";")[0].strip().lower()
    if data[:5] == b"data:":
        import base64

        try:
            header, b64 = data.split(b",", 1)
            if b"video" in header:
                ctype = "video/webm"
            else:
                ctype = "image/jpeg"
            data = base64.b64decode(b64)
        except Exception as exc:  # noqa: BLE001
            raise HTTPException(status_code=400, detail="Media oxunmadı.") from exc
    if not ctype or ctype == "application/octet-stream":
        ctype = "video/webm" if data[:4] == b"\x1aE\xdf\xa3" else "image/jpeg"
    limit = mirror_pair.VIDEO_MAX_BYTES if ctype.startswith("video/") else mirror_pair.PHOTO_MAX_BYTES
    if not data or len(data) > limit:
        raise HTTPException(status_code=400, detail="Media göndərilmədi.")
    updated = mirror_pair.save_media(token, data, ctype)
    return mirror_pair.public_state(updated)


@app.get("/v1/mirror/pair/{token}/shot.jpg")
@app.get("/v1/mirror/pair/{token}/media")
def mirror_pair_media_download(token: str):
    data, mime, _at = mirror_pair.take_media_bytes(token)
    if not data:
        raise HTTPException(status_code=404, detail="Media hələ hazır deyil.")
    return Response(data, media_type=mime or "application/octet-stream", headers={"Cache-Control": "no-store"})


@app.get("/v1/admin/analytics", dependencies=[Depends(require_admin)])
def admin_analytics(year: int | None = None, month: int | None = None):
    return store_analytics(year, month)


class OrderRequest(BaseModel):
    garment: str
    size: str | None = None


@app.post("/v1/orders")
async def create_store_order(body: OrderRequest, request: Request, who: Caller):
    m = get_garment(who["store"], body.garment) if valid_garment_id(body.garment) else None
    if not m:
        raise HTTPException(status_code=404, detail="Geyim tapılmadı.")
    sizes = m.get("sizes") or []
    if sizes:
        if not body.size:
            raise HTTPException(status_code=422, detail="Ölçü seçin.")
        match = next((s for s in sizes if s.get("label") == body.size), None)
        if not match:
            raise HTTPException(status_code=422, detail="Bu ölçü yoxdur.")
        if match.get("stock") == 0:
            raise HTTPException(status_code=422, detail="Bu ölçü bitib.")
    public = base_url(request)
    garment = public_garment(m, public)
    order = create_order(who["store"], garment, body.size, public)
    return public_order(order)


@app.get("/v1/orders/{order_id}")
def read_order(order_id: str):
    order = get_order(order_id) if valid_order_id(order_id) else None
    if not order:
        raise HTTPException(status_code=404, detail="Sifariş tapılmadı.")
    return public_order(order)


@app.post("/v1/orders/{order_id}/pay")
def pay_order(order_id: str):
    """Demo payment confirmation until a real QR provider is connected."""
    order = mark_paid(order_id) if valid_order_id(order_id) else None
    if not order:
        raise HTTPException(status_code=404, detail="Sifariş tapılmadı.")
    return public_order(order)


@app.get("/pay/{order_id}")
def pay_page(order_id: str):
    if not (valid_order_id(order_id) and get_order(order_id)):
        raise HTTPException(status_code=404, detail="Sifariş tapılmadı.")
    return FileResponse(STATIC / "pay.html", media_type="text/html", headers={"Cache-Control": "no-cache"})


threading.Thread(target=_bootstrap, name="bootstrap", daemon=True).start()
