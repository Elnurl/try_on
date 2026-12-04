"""Short-lived mirror↔phone pairing for remote catalog control."""

from __future__ import annotations

import secrets
import threading
import time
from dataclasses import dataclass

PAIR_TTL_SEC = 300
MEDIA_TTL_SEC = 120
VIDEO_MAX_BYTES = 25_000_000
PHOTO_MAX_BYTES = 8_000_000


@dataclass
class PairSession:
    token: str
    store: str
    created_at: float
    expires_at: float
    seq: int = 0
    garment_id: str | None = None
    size: str | None = None
    capture_kind: str | None = None  # photo | video
    control: str | None = None  # pause | resume | end
    media_bytes: bytes | None = None
    media_mime: str | None = None
    media_at: float | None = None
    phone_seen_at: float | None = None
    mirror_paused: bool = False
    mirror_live: bool = False
    mirror_timer_sec: int | None = None
    order_id: str | None = None
    pay_url: str | None = None


_lock = threading.Lock()
_pairs: dict[str, PairSession] = {}


def _purge(now: float | None = None) -> None:
    now = now or time.time()
    dead = [k for k, p in _pairs.items() if p.expires_at < now]
    for k in dead:
        del _pairs[k]


def create_pair(store: str) -> PairSession:
    now = time.time()
    with _lock:
        _purge(now)
        for k, p in list(_pairs.items()):
            if p.store == store:
                del _pairs[k]
        token = secrets.token_urlsafe(18)
        session = PairSession(
            token=token,
            store=store,
            created_at=now,
            expires_at=now + PAIR_TTL_SEC,
        )
        _pairs[token] = session
        return session


def get_pair(token: str) -> PairSession | None:
    now = time.time()
    with _lock:
        _purge(now)
        return _pairs.get(token)


def touch_phone(token: str) -> PairSession | None:
    with _lock:
        p = _pairs.get(token)
        if not p or p.expires_at < time.time():
            return None
        p.phone_seen_at = time.time()
        return p


def select_garment(token: str, garment_id: str, size: str | None = None) -> PairSession | None:
    with _lock:
        p = _pairs.get(token)
        if not p or p.expires_at < time.time():
            return None
        p.garment_id = garment_id
        p.size = size
        p.seq += 1
        p.media_bytes = None
        p.media_mime = None
        p.media_at = None
        p.capture_kind = None
        p.control = None
        p.order_id = None
        p.pay_url = None
        p.phone_seen_at = time.time()
        return p


def request_capture(token: str, kind: str = "photo") -> PairSession | None:
    kind = "video" if kind == "video" else "photo"
    with _lock:
        p = _pairs.get(token)
        if not p or p.expires_at < time.time():
            return None
        p.capture_kind = kind
        p.media_bytes = None
        p.media_mime = None
        p.media_at = None
        p.seq += 1
        p.phone_seen_at = time.time()
        return p


def request_control(token: str, action: str) -> PairSession | None:
    if action not in {"pause", "resume", "end"}:
        return None
    with _lock:
        p = _pairs.get(token)
        if not p or p.expires_at < time.time():
            return None
        p.control = action
        p.seq += 1
        p.phone_seen_at = time.time()
        return p


def save_media(token: str, data: bytes, mime: str) -> PairSession | None:
    with _lock:
        p = _pairs.get(token)
        if not p or p.expires_at < time.time():
            return None
        p.media_bytes = data
        p.media_mime = mime
        p.media_at = time.time()
        p.capture_kind = None
        p.seq += 1
        return p


def take_media_bytes(token: str) -> tuple[bytes | None, str | None, float | None]:
    with _lock:
        p = _pairs.get(token)
        if not p or p.expires_at < time.time():
            return None, None, None
        if p.media_bytes and p.media_at and time.time() - p.media_at > MEDIA_TTL_SEC:
            p.media_bytes = None
            p.media_mime = None
            p.media_at = None
            return None, None, None
        return p.media_bytes, p.media_mime, p.media_at


def set_mirror_status(
    token: str,
    *,
    paused: bool | None = None,
    live: bool | None = None,
    timer_sec: int | None = None,
    clear_control: bool = False,
) -> PairSession | None:
    with _lock:
        p = _pairs.get(token)
        if not p or p.expires_at < time.time():
            return None
        if paused is not None:
            p.mirror_paused = paused
        if live is not None:
            p.mirror_live = live
        if timer_sec is not None:
            p.mirror_timer_sec = timer_sec
        if clear_control:
            p.control = None
        return p


def set_order(token: str, order_id: str, pay_url: str) -> PairSession | None:
    with _lock:
        p = _pairs.get(token)
        if not p or p.expires_at < time.time():
            return None
        p.order_id = order_id
        p.pay_url = pay_url
        p.phone_seen_at = time.time()
        return p


def public_state(p: PairSession) -> dict:
    has_media = bool(p.media_bytes)
    kind = None
    if has_media and p.media_mime:
        kind = "video" if p.media_mime.startswith("video/") else "photo"
    return {
        "token": p.token,
        "store": p.store,
        "expires_at": p.expires_at,
        "seq": p.seq,
        "garment_id": p.garment_id,
        "size": p.size,
        "capture_kind": p.capture_kind,
        "capture_requested": bool(p.capture_kind),
        "control": p.control,
        "has_shot": has_media and kind == "photo",
        "has_media": has_media,
        "media_kind": kind,
        "phone_connected": bool(p.phone_seen_at and time.time() - p.phone_seen_at < 45),
        "mirror_paused": p.mirror_paused,
        "mirror_live": p.mirror_live,
        "mirror_timer_sec": p.mirror_timer_sec,
        "order_id": p.order_id,
        "pay_url": p.pay_url,
    }
