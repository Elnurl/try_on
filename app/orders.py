"""Simple storefront orders for QR checkout (provider-ready)."""

from __future__ import annotations

import json
import re
import secrets
import time
from pathlib import Path

from app.storage import DATA, _lock

ORDERS = DATA / "orders"
ORDERS.mkdir(parents=True, exist_ok=True)
ORDER_RE = re.compile(r"^[a-z0-9]{10,24}$")


def valid_order_id(value: str) -> bool:
    return bool(ORDER_RE.match(value or ""))


def _path(order_id: str) -> Path:
    return ORDERS / f"{order_id}.json"


def create_order(store: str, garment: dict, size: str | None, base_url: str) -> dict:
    order_id = secrets.token_hex(6)
    now = int(time.time())
    order = {
        "id": order_id,
        "store": store,
        "garmentId": garment["id"],
        "name": garment.get("name") or garment["id"],
        "thumb": garment.get("thumb") or "",
        "price": garment.get("price"),
        "currency": garment.get("currency") or "AZN",
        "size": size,
        "status": "pending",
        "createdAt": now,
        "paidAt": None,
        "payUrl": f"{base_url.rstrip('/')}/pay/{order_id}",
    }
    with _lock:
        _path(order_id).write_text(json.dumps(order, ensure_ascii=False, indent=2), encoding="utf-8")
    return order


def get_order(order_id: str) -> dict | None:
    path = _path(order_id)
    if not path.exists():
        return None
    return json.loads(path.read_text(encoding="utf-8"))


def mark_paid(order_id: str) -> dict | None:
    with _lock:
        order = get_order(order_id)
        if not order:
            return None
        if order["status"] != "paid":
            order["status"] = "paid"
            order["paidAt"] = int(time.time())
            _path(order_id).write_text(json.dumps(order, ensure_ascii=False, indent=2), encoding="utf-8")
        return order


def public_order(order: dict) -> dict:
    return {
        "id": order["id"],
        "name": order["name"],
        "thumb": order.get("thumb") or "",
        "price": order.get("price"),
        "currency": order.get("currency") or "AZN",
        "size": order.get("size"),
        "status": order["status"],
        "payUrl": order.get("payUrl") or "",
        "store": order["store"],
    }
