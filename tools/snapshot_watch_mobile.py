"""Reproduce isolated mobile modules from an original watch release."""

import argparse
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STATIC = "app/static/watch-vto"
RELEASES = {"30": "72c6dd7", "32": "000d2ff"}
FILES = ("main.js", "watch-engine.js", "skin-occlusion.js", "bracelet-fit.js")


def snapshot(release: str, name: str) -> str:
    source = subprocess.check_output(
        ["git", "show", f"{release}:{STATIC}/{name}"], cwd=ROOT,
    ).decode("utf-8")
    # Keep changed release modules together. Other runtime dependencies
    # are identical to the original release and can be shared.
    return re.sub(
        r'(?<=["\'])\./([\w-]+\.js)(\?[^"\']+)?(?=["\'])',
        lambda match: match[0] if match[1] in FILES else "../" + match[0][2:],
        source,
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("version", choices=RELEASES)
    version = parser.parse_args().version
    destination = ROOT / STATIC / f"mobile-v{version}"
    destination.mkdir(exist_ok=True)
    for filename in FILES:
        (destination / filename).write_text(snapshot(RELEASES[version], filename), encoding="utf-8", newline="\n")
