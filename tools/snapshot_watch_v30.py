"""Reproduce the mobile-only v30 modules from the original release."""

import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STATIC = "app/static/watch-vto"
RELEASE = "72c6dd7"
FILES = ("main.js", "watch-engine.js", "skin-occlusion.js", "bracelet-fit.js")


def snapshot(name: str) -> str:
    source = subprocess.check_output(
        ["git", "show", f"{RELEASE}:{STATIC}/{name}"], cwd=ROOT,
    ).decode("utf-8")
    # Keep changed release modules together. Other runtime dependencies
    # are identical to the v30 release and can be shared.
    return re.sub(
        r'(?<=["\'])\./([\w-]+\.js)(\?[^"\']+)?(?=["\'])',
        lambda match: match[0] if match[1] in FILES else "../" + match[0][2:],
        source,
    )


if __name__ == "__main__":
    destination = ROOT / STATIC / "mobile-v30"
    destination.mkdir(exist_ok=True)
    for filename in FILES:
        (destination / filename).write_text(snapshot(filename), encoding="utf-8", newline="\n")
