"""Per-store try-on usage events for admin billing analytics."""

from __future__ import annotations

import json
import secrets
import time
from calendar import monthrange
from datetime import datetime, timezone
from pathlib import Path

from app.storage import DATA, _lock, list_stores

EVENTS = DATA / "usage"
EVENTS.mkdir(parents=True, exist_ok=True)
GUESTS = DATA / "demo-guests.jsonl"

# Landing Standart estimate (admin analytics).
STANDARD_SUB_AZN = 249.0
STANDARD_INCLUDED_TRYONS = 200
STANDARD_OVERAGE_AZN = 0.80


def _month_bounds(year: int, month: int) -> tuple[int, int]:
    start = datetime(year, month, 1, tzinfo=timezone.utc)
    last = monthrange(year, month)[1]
    end = datetime(year, month, last, 23, 59, 59, tzinfo=timezone.utc)
    return int(start.timestamp()), int(end.timestamp())


def log_tryon(
    store: str,
    *,
    provider: str = "",
    garment: str = "",
    seconds: float = 0,
    status: str = "ended",
) -> dict:
    now = int(time.time())
    event = {
        "id": secrets.token_hex(6),
        "store": store,
        "provider": provider or "",
        "garment": garment or "",
        "seconds": max(0, round(float(seconds), 3)),
        "status": status,
        "createdAt": now,
    }
    path = EVENTS / f"{now}_{event['id']}.json"
    with _lock:
        path.write_text(json.dumps(event, ensure_ascii=False), encoding="utf-8")
    return event


def _iter_events() -> list[dict]:
    if not EVENTS.exists():
        return []
    out = []
    for path in EVENTS.glob("*.json"):
        try:
            out.append(json.loads(path.read_text(encoding="utf-8")))
        except Exception:  # noqa: BLE001
            continue
    return out


def store_analytics(year: int | None = None, month: int | None = None) -> dict:
    now = datetime.now(timezone.utc)
    year = year or now.year
    month = month or now.month
    start, end = _month_bounds(year, month)
    events = [e for e in _iter_events() if start <= int(e.get("createdAt") or 0) <= end]

    by_store: dict[str, dict] = {}
    for store in list_stores():
        by_store[store["id"]] = {
            "id": store["id"],
            "name": store.get("name") or store["id"],
            "products": store.get("products") or 0,
            "tryons": 0,
            "seconds": 0.0,
            "billTryons": 0.0,
            "billSub": STANDARD_SUB_AZN,
            "billTotal": STANDARD_SUB_AZN,
        }

    for event in events:
        sid = event.get("store") or ""
        if sid not in by_store:
            by_store[sid] = {
                "id": sid,
                "name": sid,
                "products": 0,
                "tryons": 0,
                "seconds": 0.0,
                "billTryons": 0.0,
                "billSub": STANDARD_SUB_AZN,
                "billTotal": STANDARD_SUB_AZN,
            }
        row = by_store[sid]
        row["tryons"] += 1
        row["seconds"] += float(event.get("seconds") or 0)

    from app.garments import list_garments

    for sid, row in by_store.items():
        try:
            row["garments"] = len(list_garments(sid))
        except Exception:  # noqa: BLE001
            row["garments"] = 0
        row["seconds"] = round(row["seconds"], 1)
        # Standart: 249 AZN includes 200 try-ons; overage 0.80 each.
        overage = max(0, int(row["tryons"]) - STANDARD_INCLUDED_TRYONS)
        row["billTryons"] = round(overage * STANDARD_OVERAGE_AZN, 2)
        row["billTotal"] = round(row["billSub"] + row["billTryons"], 2)

    rows = sorted(by_store.values(), key=lambda r: (-r["tryons"], r["id"]))
    return {
        "year": year,
        "month": month,
        "stores": rows,
        "totals": {
            "tryons": sum(r["tryons"] for r in rows),
            "seconds": round(sum(r["seconds"] for r in rows), 1),
            "billTotal": round(sum(r["billTotal"] for r in rows), 2),
        },
    }


def log_demo_guest(store_name: str, owner_name: str) -> dict:
    row = {
        "id": secrets.token_hex(6),
        "storeName": store_name,
        "ownerName": owner_name,
        "createdAt": int(time.time()),
    }
    with _lock:
        GUESTS.parent.mkdir(parents=True, exist_ok=True)
        with GUESTS.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")
    return row
