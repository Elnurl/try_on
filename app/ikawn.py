"""iKawn Mirror realtime try-on: server-side session creation (the API key never reaches the browser)."""

from __future__ import annotations

import json
import logging
import os
import re
import urllib.error
import urllib.request

log = logging.getLogger("vto")
API_BASE = "https://api.ikawn.com/v1"
IDEMPOTENCY_RE = re.compile(r"^[A-Za-z0-9_-]{8,128}$")


class IkawnError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


def api_key() -> str:
    return os.environ.get("IKAWN_API_KEY", "").strip()


def _request(method: str, path: str, body: dict | None = None, headers: dict | None = None) -> tuple[int, dict]:
    key = api_key()
    if not key:
        raise IkawnError(503, "Canlı sınama qoşulmayıb: serverdə IKAWN_API_KEY təyin olunmayıb.")
    req = urllib.request.Request(
        f"{API_BASE}{path}",
        data=None if body is None else json.dumps(body).encode(),
        headers={
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
            "User-Agent": "eynek-vto/2.0",
            **(headers or {}),
        },
        method=method,
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return resp.status, json.loads(resp.read() or b"{}")
    except urllib.error.HTTPError as exc:
        raw = exc.read()
        try:
            err = json.loads(raw)
        except Exception:  # noqa: BLE001
            err = {}
        log.warning("iKawn %s %s -> %s: %s", method, path, exc.code, raw[:300])
        if exc.code == 402:
            raise IkawnError(402, "iKawn balansında saniyə bitib.") from exc
        if exc.code == 429:
            raise IkawnError(429, "Eyni anda çox sınama gedir. Bir az sonra yenidən cəhd edin.") from exc
        detail = err.get("message") or err.get("error") or exc.code
        if isinstance(detail, dict):
            detail = detail.get("message") or detail.get("code") or exc.code
        raise IkawnError(502, f"iKawn xətası: {detail}") from exc
    except (urllib.error.URLError, TimeoutError) as exc:
        raise IkawnError(503, "iKawn serverinə qoşulmaq olmadı.") from exc


def create_session(idempotency_key: str, queue: bool = True) -> tuple[int, dict]:
    if not IDEMPOTENCY_RE.match(idempotency_key or ""):
        raise IkawnError(400, "Yanlış Idempotency-Key.")
    return _request(
        "POST",
        "/sessions",
        {"capability": "tryon", "queue": bool(queue)},
        {"Idempotency-Key": idempotency_key},
    )


def usage() -> dict:
    return _request("GET", "/usage")[1]
