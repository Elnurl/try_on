"""Clothing catalogue for the virtual try-on mirror.

data/garments/{store}/{id}/  manifest.json, image.jpg (try-on reference, ≤1280 px), thumb.jpg
"""

from __future__ import annotations

import json
import re
import secrets
import shutil
import time
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageOps

from app.storage import DATA, _atomic_replace_folder, _lock

GARMENTS = DATA / "garments"
GARMENTS.mkdir(parents=True, exist_ok=True)

GARMENT_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
IMAGE_FILES = {"image.jpg", "thumb.jpg"}
MAX_SIDE = 1280
THUMB_SIDE = 480


def valid_garment_id(value: str) -> bool:
    return bool(GARMENT_ID_RE.match(value or ""))


AZ_TRANSLIT = str.maketrans("əğıöüşç", "egiousc")


def new_garment_id(name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower().translate(AZ_TRANSLIT)).strip("-")[:40]
    return f"{slug or 'geyim'}-{secrets.token_hex(3)}"


def parse_size_stock(text: str) -> list[dict]:
    """'S:3, M:5, L:0' → [{label, stock}]; a bare label ('XL') means stock is not tracked (None)."""
    sizes, seen = [], set()
    for part in re.split(r"[,;\n]+", text or ""):
        part = part.strip()
        if not part:
            continue
        label, _, stock = part.partition(":")
        label = label.strip()[:16]
        if not label or label.lower() in seen:
            continue
        seen.add(label.lower())
        stock = stock.strip()
        sizes.append({"label": label, "stock": max(0, int(stock)) if stock.isdigit() else None})
    return sizes


def _prepare(data: bytes) -> tuple[bytes, bytes]:
    try:
        img = ImageOps.exif_transpose(Image.open(BytesIO(data)))
    except Exception as exc:  # noqa: BLE001
        raise ValueError("Şəkil oxunmadı (JPEG, PNG və ya WebP olmalıdır).") from exc
    if img.mode in ("RGBA", "LA", "P"):
        rgba = img.convert("RGBA")
        img = Image.new("RGB", rgba.size, (255, 255, 255))
        img.paste(rgba, mask=rgba.split()[-1])
    img = img.convert("RGB")
    full, thumb = img.copy(), img.copy()
    full.thumbnail((MAX_SIDE, MAX_SIDE), Image.LANCZOS)
    thumb.thumbnail((THUMB_SIDE, THUMB_SIDE), Image.LANCZOS)
    out_full, out_thumb = BytesIO(), BytesIO()
    full.save(out_full, "JPEG", quality=90)
    thumb.save(out_thumb, "JPEG", quality=85)
    return out_full.getvalue(), out_thumb.getvalue()


def garment_dir(store_id: str, garment_id: str) -> Path:
    return GARMENTS / store_id / garment_id


def save_garment(store_id: str, garment_id: str, meta: dict, image: bytes | None) -> dict:
    folder = garment_dir(store_id, garment_id)
    if image is None and not (folder / "image.jpg").exists():
        raise ValueError("Geyim şəkli mütləqdir.")
    tmp = folder.with_name(f".{garment_id}.tmp")
    shutil.rmtree(tmp, ignore_errors=True)
    if folder.exists():
        shutil.copytree(folder, tmp)
    else:
        tmp.mkdir(parents=True)
    if image is not None:
        full, thumb = _prepare(image)
        (tmp / "image.jpg").write_bytes(full)
        (tmp / "thumb.jpg").write_bytes(thumb)
    manifest = {"store": store_id, "id": garment_id, **meta, "updatedAt": int(time.time())}
    (tmp / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    with _lock:
        _atomic_replace_folder(tmp, folder, garment_id)
    return manifest


def get_garment(store_id: str, garment_id: str) -> dict | None:
    path = garment_dir(store_id, garment_id) / "manifest.json"
    if not path.exists():
        return None
    return json.loads(path.read_text(encoding="utf-8"))


def list_garments(store_id: str) -> list[dict]:
    root = GARMENTS / store_id
    if not root.exists():
        return []
    items = [
        json.loads(p.read_text(encoding="utf-8"))
        for p in root.glob("*/manifest.json")
        if not p.parent.name.startswith(".")
    ]
    items.sort(key=lambda m: (m.get("category", ""), -m.get("updatedAt", 0)))
    return items


def delete_garment(store_id: str, garment_id: str) -> bool:
    folder = garment_dir(store_id, garment_id)
    if not folder.exists():
        return False
    shutil.rmtree(folder)
    return True
