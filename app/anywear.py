"""Anywear realtime virtual try-on: server-side live creation (the API key never reaches the browser)."""

from __future__ import annotations

import base64
import json
import logging
import os
import urllib.error
import urllib.request

log = logging.getLogger("vto")
API_BASE = "https://api.anywear.studio"
WS_URL = "wss://api.anywear.studio/live/ws/live/connect"
RESOLUTIONS = {"540p", "720p", "1080p", "2K"}


class AnywearError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


def api_key() -> str:
    return os.environ.get("ANYWEAR_API_KEY", "").strip()


def image_data_uri(jpeg: bytes) -> str:
    return "data:image/jpeg;base64," + base64.b64encode(jpeg).decode()


def create_live(reference_jpeg: bytes) -> dict:
    key = api_key()
    if not key:
        raise AnywearError(503, "Canlı sınama qoşulmayıb: serverdə ANYWEAR_API_KEY təyin olunmayıb.")
    resolution = os.environ.get("ANYWEAR_RESOLUTION", "720p")
    body = {
        "image_url": image_data_uri(reference_jpeg),
        "editing_type": "virtual_tryon",
        "resolution": resolution if resolution in RESOLUTIONS else "720p",
        "managed_rtc": {"provider": "agora"},
    }
    req = urllib.request.Request(
        f"{API_BASE}/live/s_editing/realtime",
        data=json.dumps(body).encode(),
        headers={"Authorization": key, "Content-Type": "application/json", "User-Agent": "eynek-vto/2.0"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            data = json.loads(resp.read())
    except urllib.error.HTTPError as exc:
        raw = exc.read()
        try:
            err = json.loads(raw)
        except Exception:  # noqa: BLE001
            err = {}
        log.warning("Anywear %s (server=%s): %s", exc.code, exc.headers.get("server"), raw[:300])
        reason = err.get("reason", "")
        if reason == "CreditInsufficient":
            raise AnywearError(402, "Anywear balansında kredit bitib.") from exc
        if exc.code == 429:
            raise AnywearError(429, "Eyni anda çox sınama gedir. Bir az sonra yenidən cəhd edin.") from exc
        raise AnywearError(502, f"Anywear xətası: {err.get('message') or reason or exc.code}") from exc
    except (urllib.error.URLError, TimeoutError) as exc:
        raise AnywearError(503, "Anywear serverinə qoşulmaq olmadı.") from exc
    return {
        "live": data.get("live") or {},
        "rtc": data.get("rtc"),
        "renderUid": data.get("render_uid", ""),
        "clientSecret": data.get("client_secret", ""),
        "wsUrl": WS_URL,
    }
