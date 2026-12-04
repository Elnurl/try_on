"""Short-lived mirror↔phone pairing for remote catalog control."""

from __future__ import annotations

import secrets
import threading
import time
from dataclasses import dataclass, field

PAIR_TTL_SEC = 300
SHOT_TTL_SEC = 120


@dataclass
class PairSession:
    token: str
    store: str
    created_at: float
    expires_at: float
    seq: int = 0
    garment_id: str | None = None
    size: str | None = None
    capture_requested: bool = False
    shot_jpeg: bytes | None = None
    shot_at: float | None = None
    phone_seen_at: float | None = None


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
        # One active pair per store display — replace older.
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
        p.shot_jpeg = None
        p.shot_at = None
        p.capture_requested = False
        p.phone_seen_at = time.time()
        return p


def request_capture(token: str) -> PairSession | None:
    with _lock:
        p = _pairs.get(token)
        if not p or p.expires_at < time.time():
            return None
        p.capture_requested = True
        p.shot_jpeg = None
        p.shot_at = None
        p.seq += 1
        p.phone_seen_at = time.time()
        return p


def save_shot(token: str, jpeg: bytes) -> PairSession | None:
    with _lock:
        p = _pairs.get(token)
        if not p or p.expires_at < time.time():
            return None
        p.shot_jpeg = jpeg
        p.shot_at = time.time()
        p.capture_requested = False
        p.seq += 1
        return p


def take_shot_bytes(token: str) -> tuple[bytes | None, float | None]:
    with _lock:
        p = _pairs.get(token)
        if not p or p.expires_at < time.time():
            return None, None
        if p.shot_jpeg and p.shot_at and time.time() - p.shot_at > SHOT_TTL_SEC:
            p.shot_jpeg = None
            p.shot_at = None
            return None, None
        return p.shot_jpeg, p.shot_at


def public_state(p: PairSession) -> dict:
    return {
        "token": p.token,
        "store": p.store,
        "expires_at": p.expires_at,
        "seq": p.seq,
        "garment_id": p.garment_id,
        "size": p.size,
        "capture_requested": p.capture_requested,
        "has_shot": bool(p.shot_jpeg),
        "phone_connected": bool(p.phone_seen_at and time.time() - p.phone_seen_at < 45),
    }
