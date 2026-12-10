"""Product photos → 2.5D try-on asset.

Front photo  → frame texture (background removed, temple tips cropped, lenses made
               translucent so eyes stay visible even through tinted lenses) plus
               millimetre geometry (lens boxes, bridge anchor, hinge height).
Side photos  → per-side temple silhouette (mm) + texture, colour/finish (3/4 or profile).
Sizes        → "49-18-142" style numbers; lens width calibrates real frame width.
"""

from __future__ import annotations

import colorsys
import logging
import os
from dataclasses import dataclass, field
from io import BytesIO

import cv2
import numpy as np
from PIL import Image, ImageOps

PIPELINE_VERSION = 30
log = logging.getLogger("vto.pipeline")
MAX_SIDE = 1600
DEFAULT_WIDTH_MM = 138.0
DEFAULT_TEMPLE_MM = 145.0
MIN_WIDTH_MM, MAX_WIDTH_MM = 100.0, 175.0
CLEAR_SHEEN_ALPHA = 10
LENS_ALPHA_MIN, LENS_ALPHA_MAX = 0.10, 0.68
# Dark sunglasses: keep real shade, but never fully opaque so eyes remain faintly visible.
LENS_ALPHA_SUNGLASS_MAX = 0.58
LENS_GAMMA = 1.0
LENS_COLOR_KEEP = 0.62
LENS_SUNGLASS_RGB_FLOOR = 16.0
LENS_WIDTH_FACTOR = 1.04

_REMBG_SESSION = None


class PipelineError(ValueError):
    """Photo cannot be turned into an asset; message is shown to the seller."""


@dataclass
class Sizes:
    lens_mm: float | None = None
    bridge_mm: float | None = None
    temple_mm: float | None = None
    width_mm: float | None = None


@dataclass
class Asset:
    front: Image.Image
    manifest: dict
    sides: dict[str, Image.Image] = field(default_factory=dict)
    temple_strips: dict[str, Image.Image] = field(default_factory=dict)
    temple_cuts: dict[str, Image.Image] = field(default_factory=dict)
    glb: bytes | None = None


def load_image(data: bytes) -> Image.Image:
    try:
        img = ImageOps.exif_transpose(Image.open(BytesIO(data)))
    except Exception as exc:  # noqa: BLE001
        raise PipelineError("Şəkil oxunmadı (JPG, PNG və ya WEBP yükləyin).") from exc
    img = img.convert("RGBA")
    scale = MAX_SIDE / max(img.size)
    if scale < 1:
        img = img.resize((round(img.width * scale), round(img.height * scale)), Image.LANCZOS)
    return img


def _hex(rgb) -> str:
    r, g, b = (int(np.clip(c, 0, 255)) for c in rgb[:3])
    return f"#{r:02x}{g:02x}{b:02x}"


def _border_pixels(rgb: np.ndarray) -> np.ndarray:
    h, w = rgb.shape[:2]
    b = max(2, int(min(h, w) * 0.02))
    return np.concatenate(
        [rgb[:b].reshape(-1, 3), rgb[-b:].reshape(-1, 3), rgb[:, :b].reshape(-1, 3), rgb[:, -b:].reshape(-1, 3)]
    ).astype(np.float32)


def _cut_uniform(px: np.ndarray, bg: np.ndarray) -> np.ndarray:
    """Matte against a flat backdrop and strip the backdrop colour out of edge pixels."""
    rgb = px[..., :3].astype(np.float32)
    dist = np.linalg.norm(rgb - bg, axis=2)
    ramp = np.clip((dist - 26) / 32, 0, 1)
    solid = (dist > 90).astype(np.float32)
    sigma = max(2.0, max(px.shape[:2]) * 0.004)
    weight = cv2.GaussianBlur(solid, (0, 0), sigma)
    fg = cv2.GaussianBlur(rgb * solid[..., None], (0, 0), sigma) / np.maximum(weight, 1e-4)[..., None]
    near = weight > 0.02
    fg = np.where(near[..., None], fg, rgb)
    span = fg - bg
    span_sq = (span**2).sum(axis=2)
    projected = np.clip(((rgb - bg) * span).sum(axis=2) / np.maximum(span_sq, 1.0), 0, 1)
    usable = near & (span_sq > 90**2) & (solid == 0)
    alpha = np.where(usable, projected, ramp)
    alpha = np.where(alpha < 0.06, 0, alpha)
    edge = usable & (alpha < 0.98)
    out = px.copy()
    out[..., :3] = np.where(edge[..., None], np.clip(fg, 0, 255), rgb).astype(np.uint8)
    out[..., 3] = (alpha * 255).astype(np.uint8)
    return out


def _rembg(img: Image.Image) -> np.ndarray:
    global _REMBG_SESSION
    from rembg import new_session, remove

    if _REMBG_SESSION is None:
        model = os.environ.get("VTO_REMBG_MODEL", "isnet-general-use").strip() or "isnet-general-use"
        try:
            _REMBG_SESSION = new_session(model)
        except Exception:  # noqa: BLE001
            _REMBG_SESSION = new_session("u2net")
    return np.array(remove(img, session=_REMBG_SESSION).convert("RGBA"))


def remove_background(img: Image.Image) -> tuple[np.ndarray, str]:
    px = np.array(img.convert("RGBA"))
    if (px[..., 3] < 10).mean() > 0.05:
        return px, "alpha"
    border = _border_pixels(px[..., :3])
    bg = np.median(border, axis=0)
    spread = np.linalg.norm(border - bg, axis=1)
    if np.percentile(spread, 90) < 18:
        return _cut_uniform(px, bg), "uniform"
    try:
        return _rembg(img), "rembg"
    except Exception:  # noqa: BLE001
        return _cut_uniform(px, bg), "uniform-fallback"


def _drop_specks(px: np.ndarray) -> np.ndarray:
    mask = (px[..., 3] > 40).astype(np.uint8)
    n, labels, stats, _ = cv2.connectedComponentsWithStats(mask, 8)
    if n <= 2:
        return px
    total = stats[1:, cv2.CC_STAT_AREA].sum()
    keep = np.zeros(n, bool)
    keep[1:] = stats[1:, cv2.CC_STAT_AREA] >= max(40, total * 0.0015)
    out = px.copy()
    out[..., 3] = np.where(keep[labels] | (labels == 0), out[..., 3], 0)
    return out


def _crop_alpha(px: np.ndarray, pad: int = 2) -> np.ndarray:
    ys, xs = np.nonzero(px[..., 3] > 20)
    if len(xs) == 0:
        raise PipelineError("Şəkildə eynək tapılmadı. Ağ və ya sadə fonda çəkin.")
    h, w = px.shape[:2]
    return px[max(0, ys.min() - pad) : min(h, ys.max() + pad + 1), max(0, xs.min() - pad) : min(w, xs.max() + pad + 1)]


def _crop_temple_tips(px: np.ndarray) -> np.ndarray:
    """Front shots often show thin temple ends beyond the hinges; cut them off."""
    h, w = px.shape[:2]
    solid = px[..., 3] > 60
    any_rows = solid.any(axis=0)
    top = np.where(any_rows, solid.argmax(axis=0), 0)
    bottom = np.where(any_rows, h - 1 - solid[::-1].argmax(axis=0), 0)
    extent = np.convolve(np.where(any_rows, bottom - top + 1, 0).astype(np.float32), np.ones(5) / 5, "same")
    thick = extent >= h * 0.06
    zone = int(w * 0.14)
    x0 = next((x for x in range(zone) if thick[x]), 0)
    x1 = next((x for x in range(w - 1, w - 1 - zone, -1) if thick[x]), w - 1)
    return _crop_alpha(px[:, x0 : x1 + 1])


def _crop_temple_stubs(px: np.ndarray) -> np.ndarray:
    """Temples seen in perspective or folded behind the rim stick up above the outer top line; trim them."""
    h, w = px.shape[:2]
    solid = px[..., 3] > 90
    cols = solid.any(axis=0)
    top = np.where(cols, solid.argmax(axis=0), h).astype(np.float32)
    out = px.copy()
    zone = int(w * 0.22)
    for ref_cols, zone_cols, is_left in (
        (np.arange(int(w * 0.22), int(w * 0.36)), np.arange(0, zone), True),
        (np.arange(int(w * 0.64), int(w * 0.78)), np.arange(w - zone, w), False),
    ):
        ref = top[ref_cols]
        ok = ref < h
        if ok.sum() < 5:
            continue
        slope, icept = np.polyfit(ref_cols[ok], ref[ok], 1)
        # Preserve genuine upward-sweeping cat-eye frames (steep outward rise along ref_cols).
        # Near-frame temples on cat-eye are removed by `_crop_near_frame_temples` via colour.
        outward_rise = -slope if is_left else slope
        if outward_rise < -0.18:
            continue
        line = slope * zone_cols + icept - h * 0.008
        protruding = top[zone_cols] < line - h * 0.012
        if protruding.sum() < max(3, int(w * 0.005)):
            continue
        rows = np.arange(h, dtype=np.float32)[:, None]
        keep = np.clip(rows - line[None, :] + 1.5, 0, 1)
        out[:, zone_cols, 3] = (out[:, zone_cols, 3] * keep).astype(np.uint8)
    return _crop_alpha(out)


def _crop_near_frame_temples(px: np.ndarray) -> np.ndarray:
    """Erase temple arms that sit against the front rim in the seller's front photo.

    Folded temples often touch the endpiece in 2D; rembg keeps them and they become fake
    VTO protrusions. On metal frames the ear-tip is dark while the rim is bright — clear dark
    pixels in the upper-outer band that sit above the main lens line (cat-eye gold spikes do
    not protect them). Detached outer-corner islands are dropped.
    """
    h, w = px.shape[:2]
    out = px.copy()
    alpha = out[..., 3]
    solid = alpha > 80
    if solid.sum() < 200:
        return out
    luma = out[..., :3].astype(np.float32).mean(axis=2)
    opaque_luma = luma[solid]
    # True metal highlight — not sunglass mid-grey (~80) and not a few silver rivets on black acetate.
    bright = solid & (luma >= max(125.0, float(np.percentile(opaque_luma, 88)) - 5.0))
    edge = np.zeros_like(solid)
    ew = max(8, int(w * 0.12))
    edge[:, :ew] = solid[:, :ew]
    edge[:, w - ew :] = solid[:, w - ew :]
    edge_luma = luma[edge]
    # Use upper-quartile of the outer band so dark folded temples don't hide a gold rim.
    use_bright = (
        bright.sum() >= max(60, int(0.02 * solid.sum()))
        and edge_luma.size >= 50
        and float(np.percentile(edge_luma, 75)) >= 140.0
    )

    # Main front top from the central span (lens/rim), ignoring outer cat-eye spikes & temples.
    top_all = np.where(solid.any(axis=0), solid.argmax(axis=0).astype(np.float32), float(h))
    c0, c1 = int(w * 0.28), int(w * 0.72)
    mid = top_all[c0:c1]
    mid = mid[mid < h]
    if len(mid) < 8:
        return out
    main_top = float(np.median(mid))

    # Dark acetate frames have no safe colour cue — nibbling the top rim opens lens holes
    # into the background. Only the metal (bright-rim) path strips dark ear-tips here.
    if use_bright:
        zone = max(14, int(w * 0.32))
        tip_depth = max(8.0, 0.07 * h)
        dt = cv2.distanceTransform(solid.astype(np.uint8), cv2.DIST_L2, 5)
        for x0, x1 in ((0, zone), (w - zone, w)):
            local_top = np.full(x1 - x0, main_top, np.float32)
            for i, x in enumerate(range(x0, x1)):
                ys = np.flatnonzero(bright[:, x])
                if len(ys):
                    local_top[i] = float(ys[0])
            local_top = _smooth(local_top, max(7, int((x1 - x0) * 0.08) | 1))
            for i, x in enumerate(range(x0, x1)):
                rows = np.arange(h)
                # Ear-tips are matte black/grey; gold rim is >> 120. Keep cut below lens mid-grey.
                dark = solid[:, x] & (luma[:, x] < 95.0)
                # Never carve the deep lens body — only silhouette tips (low dt) / above the lens line.
                clear = dark & (rows < main_top + 1.0)
                clear |= dark & (rows < main_top + tip_depth) & (dt[:, x] <= 4.0)
                # Under a gold cat-eye spike: still only thin dark tips, not the lens fill.
                clear |= dark & (rows < local_top[i] + tip_depth) & (dt[:, x] <= 4.0)
                # Tiny detached tips with a small gap (not a lens opening).
                ys = np.flatnonzero(solid[:, x])
                if len(ys):
                    cuts = np.flatnonzero(np.diff(ys) > 1)
                    starts = np.r_[ys[0], ys[cuts + 1]]
                    ends = np.r_[ys[cuts], ys[-1]]
                    if len(starts) >= 2 and ends[0] < main_top + tip_depth:
                        top_h = int(ends[0] - starts[0] + 1)
                        gap = int(starts[1] - ends[0] - 1)
                        if top_h <= max(12, int(0.09 * h)) and gap <= max(8, int(0.045 * h)):
                            clear |= (rows >= starts[0]) & (rows <= ends[0])
                alpha[clear, x] = 0

    out[..., 3] = alpha
    # Drop only tiny fully-detached flecks near the outer corners.
    mask = (out[..., 3] > 40).astype(np.uint8)
    n, labels, stats, cents = cv2.connectedComponentsWithStats(mask, 8)
    if n > 2:
        main = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
        main_area = float(stats[main, cv2.CC_STAT_AREA])
        keep = np.zeros(n, bool)
        keep[main] = True
        for i in range(1, n):
            if i == main:
                continue
            area = float(stats[i, cv2.CC_STAT_AREA])
            cx, cy = float(cents[i][0]), float(cents[i][1])
            near_edge = cx < w * 0.30 or cx > w * 0.70
            near_top = cy < h * 0.55
            if area >= max(120.0, main_area * 0.03):
                keep[i] = True
            elif not (near_edge and near_top and area < main_area * 0.02):
                keep[i] = area >= 80
        out[..., 3] = np.where(keep[labels] | (labels == 0), out[..., 3], 0)
    return _crop_alpha(out)


def _fill_holes(mask: np.ndarray) -> np.ndarray:
    contours, _ = cv2.findContours(mask.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    out = np.zeros(mask.shape, np.uint8)
    cv2.drawContours(out, contours, -1, 1, -1)
    return out.astype(bool)


def _bridge_column(mask: np.ndarray) -> int:
    w = mask.shape[1]
    lo, hi = int(w * 0.36), int(w * 0.64)
    cols = np.convolve(mask.sum(axis=0).astype(np.float32), np.ones(7) / 7, "same")
    return lo + int(np.argmin(cols[lo:hi]))


def _regularize_lens_blob(blob: np.ndarray, silhouette: np.ndarray | None = None) -> np.ndarray:
    """Repair rim-gap truncations: thin metal rims break on light backgrounds and the lens
    mask loses a wedge. Robust ellipse fit (iterative outlier rejection) restores the true
    rim from the surviving boundary; non-elliptical shapes keep the original blob."""
    cnts, _ = cv2.findContours(blob.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    if not cnts:
        return blob
    cnt = max(cnts, key=cv2.contourArea).reshape(-1, 2).astype(np.float64)
    if len(cnt) < 30:
        return blob
    # One boundary point per angle bin: the leak chord spans many pixels but few bins,
    # so uniform angular weighting keeps the fit on the true rim.
    cx0, cy0 = cnt.mean(axis=0)
    ang_all = np.arctan2(cnt[:, 1] - cy0, cnt[:, 0] - cx0)
    rad_all = np.hypot(cnt[:, 0] - cx0, cnt[:, 1] - cy0)
    nb = 72
    bidx = ((ang_all + np.pi) / (2 * np.pi) * nb).astype(int) % nb
    bx, by = [], []
    for i in range(nb):
        sel = bidx == i
        if sel.any():
            k = int(np.argmax(rad_all[sel]))
            bx.append(cnt[sel][k, 0])
            by.append(cnt[sel][k, 1])
    pts = np.stack([bx, by], axis=1)
    if len(pts) < 20:
        return blob

    def _resid(points, ellipse):
        (ex, ey), (a2, b2), a0 = ellipse
        a_, b_ = a2 / 2, b2 / 2
        th = np.deg2rad(a0)
        dx, dy = points[:, 0] - ex, points[:, 1] - ey
        xr = dx * np.cos(th) + dy * np.sin(th)
        yr = -dx * np.sin(th) + dy * np.cos(th)
        rn = (xr / max(a_, 1e-3)) ** 2 + (yr / max(b_, 1e-3)) ** 2
        return np.abs(np.sqrt(np.maximum(rn, 0)) - 1.0) * max(a_, b_)

    # Hinge/temple bulges span many angular bins, so one 20% trim is not enough:
    # repeatedly drop the worst 30% until the fit stabilises on the true rim arc.
    keep = np.ones(len(pts), bool)
    ell = None
    for _ in range(3):
        if keep.sum() < 16:
            break
        ell = cv2.fitEllipse(pts[keep].astype(np.float32))
        resid = _resid(pts[keep], ell)
        drop = resid > np.percentile(resid, 70)
        if not drop.any():
            break
        idxs = np.nonzero(keep)[0]
        keep[idxs[drop]] = False
    if ell is None:
        return blob
    (ecx, ecy), (ma, MA), ang = ell
    # Sanity: a grossly wrong axis ratio means the fit failed (e.g. tall fit on a wide lens).
    xs_b, ys_b = cnt[:, 0], cnt[:, 1]
    bbox_ratio = max(float(np.ptp(xs_b)), 1.0) / max(float(np.ptp(ys_b)), 1.0)
    if max(ma, MA) / max(min(ma, MA), 1e-3) > 1.45 * max(bbox_ratio, 1.0 / max(bbox_ratio, 1e-3)):
        return blob
    em = np.zeros(blob.shape, np.uint8)
    cv2.ellipse(em, ((ecx, ecy), (max(ma, 2.0), max(MA, 2.0)), ang), 1, -1)
    emb = em.astype(bool)
    # The algebraic fit can overshoot (taller than the photo, clipped flat); keep only the
    # part within a small margin of the real blob — the wedge stays restored by the ellipse.
    near = cv2.dilate(blob.astype(np.uint8), np.ones((13, 13), np.uint8), iterations=1).astype(bool)
    emb &= near
    if silhouette is not None:
        # Never grow past the frame's own outline (a polluted fit overshoots thin top rims);
        # closing first bridges leak bites so wedge restoration is not clipped away.
        kc = max(15, int(blob.shape[1] * 0.05)) | 1
        sil = cv2.morphologyEx(
            silhouette.astype(np.uint8), cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (kc, kc))
        )
        sil = cv2.dilate(sil, np.ones((5, 5), np.uint8), iterations=1)
        emb &= sil.astype(bool)
    inter = float((emb & blob).sum())
    union = float((emb | blob).sum())
    if union and inter / union > 0.86:
        return emb
    return blob


def _lens_blobs(alpha: np.ndarray) -> tuple[list[np.ndarray], int]:
    h, w = alpha.shape
    opaque = alpha > 100
    filled = _fill_holes(opaque)
    split = _bridge_column(opaque)
    filled[:, max(0, split - 2) : split + 3] = False
    k = max(5, int(w * 0.07)) | 1
    opened = cv2.morphologyEx(
        filled.astype(np.uint8), cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
    )
    blobs = []
    for x0, x1 in ((0, split), (split, w)):
        part = np.zeros_like(opened)
        part[:, x0:x1] = opened[:, x0:x1]
        n, labels, stats, _ = cv2.connectedComponentsWithStats(part, 8)
        if n <= 1:
            continue
        idx = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
        if stats[idx, cv2.CC_STAT_AREA] < 0.015 * h * w:
            continue
        blobs.append(_regularize_lens_blob(labels == idx, filled))
    return blobs, split


def _rim_safe(blob: np.ndarray, dt: np.ndarray, frac: float = 0.13) -> np.ndarray:
    """Erosion-based rim guard: unlike a dt threshold, cv2.erode treats the image border as
    background, so blobs clipped by the photo edge still lose their outer band."""
    guard = max(2, int(round(max(2.5, float(dt.max()) * frac))))
    k = 2 * guard + 1
    return cv2.erode(
        blob.astype(np.uint8), np.ones((k, k), np.uint8), iterations=1,
        borderType=cv2.BORDER_CONSTANT, borderValue=0,
    ).astype(bool)


def _metal_lens_opening(blob: np.ndarray, bright_rim: np.ndarray, dt: np.ndarray) -> np.ndarray:
    """Glass = the full opening inside a thin bright wire rim (ellipse-regularised).

    Colour clustering alone leaves a weird smaller figure in the middle and an opaque dark
    ring between gold and glass. Geometry fills the frame hole instead.
    """
    # Only the bright wire (+1px AA) stays opaque; glass must reach the inner rim edge.
    keep_rim = cv2.dilate(bright_rim.astype(np.uint8), np.ones((3, 3), np.uint8), iterations=1).astype(bool)
    opening = blob & ~keep_rim
    # Tiny geometric trim — large frac left a visible gap under the top rim.
    opening = opening & _rim_safe(blob, dt, frac=0.02)
    if opening.sum() < 0.2 * blob.sum():
        opening = blob & ~keep_rim
    # Round/ellipse glass matching the rim — kills jagged “weird figure” interiors.
    cleaned = _regularize_lens_blob(opening, blob)
    if cleaned.sum() >= 0.5 * blob.sum():
        # Grow ellipse slightly so glass seats flush against the wire (no halo gap).
        cleaned = cv2.dilate(cleaned.astype(np.uint8), np.ones((3, 3), np.uint8), iterations=1).astype(bool)
        cleaned &= blob & ~keep_rim
        return cleaned
    return opening


def _geometric_lens_opening(blob: np.ndarray, dt: np.ndarray, frac: float = 0.10) -> np.ndarray:
    """Full glass opening inside the rim — ignores temples/reflections that break colour masks."""
    opening = _rim_safe(blob, dt, frac=frac)
    if opening.sum() < 20:
        return opening
    cleaned = _regularize_lens_blob(opening, blob)
    if cleaned.sum() >= 0.5 * max(opening.sum(), 1):
        return cleaned & blob
    # Ellipse fallback when morphology left a bite: fill the blob's best-fit ellipse, then rim-safe.
    cnts, _ = cv2.findContours(blob.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    if cnts and len(max(cnts, key=cv2.contourArea)) >= 30:
        ell = cv2.fitEllipse(max(cnts, key=cv2.contourArea).astype(np.float32))
        em = np.zeros(blob.shape, np.uint8)
        cv2.ellipse(em, ell, 1, -1)
        opening = _rim_safe(em.astype(bool) & blob, dt, frac=frac)
    return opening


def _lens_interior(blob: np.ndarray, px: np.ndarray, width: int) -> tuple[np.ndarray, bool]:
    alpha = px[..., 3]
    dt = cv2.distanceTransform(blob.astype(np.uint8), cv2.DIST_L2, 5)
    geo = _geometric_lens_opening(blob, dt)
    inner = cv2.erode(blob.astype(np.uint8), np.ones((5, 5), np.uint8), iterations=2).astype(bool)
    trans = inner & (alpha < 40)
    if trans.sum() > 0.25 * blob.sum():
        hull = cv2.convexHull(cv2.findNonZero(trans.astype(np.uint8)))
        interior = np.zeros(blob.shape, np.uint8)
        cv2.fillPoly(interior, [hull], 1)
        return interior.astype(bool) & blob & _rim_safe(blob, dt), True
    rgb = px[..., :3].astype(np.float32)
    core = dt > dt.max() * 0.55
    if core.sum() < 20:
        return geo if geo.sum() >= 20 else np.zeros(blob.shape, bool), False
    lens_rgb = np.median(rgb[core], axis=0)
    luma = rgb.mean(axis=2)
    core_std = float(np.mean(np.std(rgb[core], axis=0)))
    chroma = float(np.max(lens_rgb) - np.min(lens_rgb))
    mean_l = float(np.mean(lens_rgb))

    # Thin gold/silver wire: glass must fill the whole rim opening, not a colour-cluster blob.
    rim_band = blob & (dt < max(2.5, dt.max() * 0.2)) & (alpha > 200)
    if rim_band.sum() > 30:
        bright_cut = max(95.0, float(np.percentile(luma[rim_band], 90)))
        bright_rim = rim_band & (luma >= bright_cut)
        if bright_rim.sum() > 20:
            rim_rgb = np.median(rgb[bright_rim], axis=0)
            rim_contrast = float(np.linalg.norm(rim_rgb - lens_rgb))
            if rim_contrast >= 22 and float(np.mean(rim_rgb)) > 100:
                return _metal_lens_opening(blob, bright_rim, dt), False

    # Clear optical glass: temples show through → high variance, weak chroma (not blue/green tint).
    if geo.sum() >= 20 and chroma < 28 and (
        (mean_l > 145 and core_std > 22) or (mean_l > 100 and core_std > 48)
    ):
        return geo, True

    # Tinted / sunglass acetate: always paint the geometric opening. Colour clustering leaves
    # crescent leftovers where temples or sky show through light blue/grey lenses.
    if geo.sum() >= 0.35 * blob.sum():
        return geo, False

    close = (np.linalg.norm(rgb - lens_rgb, axis=2) < 34) & (dt > max(2.0, width * 0.006))
    close = cv2.morphologyEx(close.astype(np.uint8), cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
    n, labels = cv2.connectedComponents(close, 8)
    if n <= 1:
        return geo if geo.any() else np.zeros(blob.shape, bool), False
    counts = np.bincount(labels[core & (labels > 0)], minlength=n)
    seed = int(np.argmax(counts)) if counts.any() else 1 + int(np.argmax(np.bincount(labels[labels > 0])[1:]))
    areas = np.bincount(labels.ravel(), minlength=n)
    pieces = [i for i in range(1, n) if i == seed or areas[i] > 0.15 * areas[seed]]
    region = np.isin(labels, pieces).astype(np.uint8)
    rim = blob & (dt < max(2.0, dt.max() * 0.12)) & (alpha > 200)
    if rim.sum() > 30:
        rim_rgb = np.median(rgb[rim], axis=0)
        if float(np.linalg.norm(rim_rgb - lens_rgb)) >= 22:
            allowed = (blob & (np.linalg.norm(rgb - rim_rgb, axis=2) > 20)).astype(np.uint8)
            hull = np.zeros(blob.shape, np.uint8)
            cv2.fillPoly(hull, [cv2.convexHull(cv2.findNonZero(region))], 1)
            region = hull & allowed
            cross = cv2.getStructuringElement(cv2.MORPH_CROSS, (3, 3))
            for _ in range(max(3, int(width * 0.03))):
                grown = cv2.dilate(region, cross) & allowed
                if (grown == region).all():
                    break
                region = grown
    k = max(5, int(width * 0.02)) | 1
    region = cv2.morphologyEx(region, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k)))
    interior = _fill_holes(region.astype(bool)) & blob & _rim_safe(blob, dt)
    # Never leave unpainted crescents: union with geometry when colour mask is incomplete.
    if geo.sum() > interior.sum() * 1.05:
        interior = (interior | geo) & blob
    return interior, False


def _cut_lens_leaks(interior: np.ndarray) -> np.ndarray:
    """Drop thin leak channels escaping through rim gaps (hinge/temple) from a lens mask."""
    if interior.sum() < 50:
        return interior
    core = cv2.erode(interior.astype(np.uint8), np.ones((5, 5), np.uint8), iterations=1)
    n, labels, stats, _ = cv2.connectedComponentsWithStats(core, 8)
    if n <= 1:
        return interior
    keep = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
    body = cv2.dilate((labels == keep).astype(np.uint8), np.ones((5, 5), np.uint8), iterations=1).astype(bool)
    return interior & body


def _polygon(mask: np.ndarray, w: int, h: int) -> list[list[float]]:
    contours, _ = cv2.findContours(mask.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    if not contours:
        return []
    cnt = max(contours, key=cv2.contourArea)
    approx = cv2.approxPolyDP(cnt, 0.003 * cv2.arcLength(cnt, True), True).reshape(-1, 2)
    return [[round(float(x) / w, 4), round(float(y) / h, 4)] for x, y in approx]


def _smooth_tint(rgb: np.ndarray, mask: np.ndarray) -> np.ndarray:
    """Low-order colour field over the lens: keeps the tint gradient, drops whatever the photo
    showed through or on the lens (temples, logos, reflections)."""
    ys, xs = np.nonzero(mask)
    if len(xs) < 30:
        return rgb.astype(np.float32)
    h, w = mask.shape
    luma = rgb.mean(axis=2)
    sample_luma = luma[ys, xs]
    # Drop dark temple-through-glass and hot specular outliers before fitting the tint field.
    lo, hi = np.percentile(sample_luma, [12, 92])
    keep0 = (sample_luma >= lo) & (sample_luma <= hi)
    if keep0.sum() < 30:
        keep0 = np.ones(len(xs), bool)
    u, v = xs / w, ys / h
    basis = np.stack([np.ones_like(u), u, v, u * u, u * v, v * v], axis=1)
    target = rgb[ys, xs]
    keep = keep0.copy()
    coef = None
    for _ in range(3):
        if keep.sum() < 20:
            break
        coef, *_ = np.linalg.lstsq(basis[keep], target[keep], rcond=None)
        resid = np.linalg.norm(target - basis @ coef, axis=1)
        keep = keep0 & (resid < max(6.0, 2.0 * float(np.median(resid[keep])) * 1.4826))
    if coef is None:
        fill = np.median(target[keep0], axis=0)
        return np.where(mask[..., None], fill, rgb).astype(np.float32)
    yy, xx = np.mgrid[0:h, 0:w]
    uu, vv = xx / w, yy / h
    field = np.stack([np.ones_like(uu), uu, vv, uu * uu, uu * vv, vv * vv], axis=2) @ coef
    return np.where(mask[..., None], np.clip(field, 0, 255), rgb).astype(np.float32)


def _lens_is_sunglass(rgb: np.ndarray, interior: np.ndarray) -> bool:
    if interior.sum() < 20:
        return False
    med = np.median(rgb[interior], axis=0)
    return float(np.mean(med)) < 72 and float(np.max(med)) < 110


def _apply_lenses(px: np.ndarray) -> tuple[np.ndarray, list[dict], list[np.ndarray], int]:
    h, w = px.shape[:2]
    out = px.astype(np.float32)
    blobs, split = _lens_blobs(px[..., 3])
    draft: list[tuple[dict, np.ndarray, np.ndarray, bool]] = []
    for blob in blobs:
        interior, clear = _lens_interior(blob, px, w)
        interior = _cut_lens_leaks(interior)
        if interior.sum() < 0.01 * h * w:
            continue
        draft.append(({}, interior, blob, clear))

    # Left/right must agree: one clear + one tinted (common with uneven rembg) → both tinted.
    if len(draft) == 2 and draft[0][3] != draft[1][3]:
        draft = [(meta, interior, blob, False) for meta, interior, blob, _clear in draft]

    items: list[tuple[dict, np.ndarray]] = []
    tint_rgbs: list[np.ndarray] = []
    for _meta, interior, blob, clear in draft:
        sunglass = False
        weight = cv2.GaussianBlur(interior.astype(np.float32), (0, 0), max(1.0, w * 0.0025)) * interior
        weight = weight[..., None]
        rgb = out[..., :3]
        alpha = out[..., 3:4]
        if clear:
            target_rgb = np.array([236, 240, 246], np.float32)
            target_a = np.full_like(alpha, CLEAR_SHEEN_ALPHA)
            tint = "#f0f4f8"
            opacity = CLEAR_SHEEN_ALPHA / 255
        else:
            # A tinted lens filters light (face × transmission); capping opacity keeps eyes
            # subtly visible even on dark sunglasses so they look like glass, not solid paint.
            rgb = _smooth_tint(rgb, interior)
            sunglass = _lens_is_sunglass(rgb, interior)
            transmission = np.power(rgb / 255, LENS_GAMMA)
            alpha_cap = LENS_ALPHA_SUNGLASS_MAX if sunglass else LENS_ALPHA_MAX
            lens_a = np.clip(1 - transmission.mean(axis=2, keepdims=True), LENS_ALPHA_MIN, alpha_cap)
            target_rgb = rgb * LENS_COLOR_KEEP
            if sunglass:
                # Near-black lens RGB + any alpha still reads as a solid sticker; lift the tint
                # so the face/eyes remain readable behind the shade.
                target_rgb = np.maximum(target_rgb, LENS_SUNGLASS_RGB_FLOOR)
            target_a = lens_a * 255
            tint = _hex(np.median(rgb[interior], axis=0))
            opacity = round(float(np.median(target_a[interior])) / 255, 3)
            tint_rgbs.append(np.median(rgb[interior], axis=0))
        out[..., :3] = rgb * (1 - weight) + target_rgb * weight
        out[..., 3:4] = alpha * (1 - weight) + target_a * weight
        ys, xs = np.nonzero(interior)
        outer_x = np.nonzero(blob.any(axis=0))[0]
        items.append(
            (
                {
                    "outerWidth": round(float(outer_x.max() - outer_x.min() + 1) / w, 4),
                    "center": [round(float(xs.mean()) / w, 4), round(float(ys.mean()) / h, 4)],
                    "box": [
                        round(float(xs.min()) / w, 4),
                        round(float(ys.min()) / h, 4),
                        round(float(xs.max() - xs.min() + 1) / w, 4),
                        round(float(ys.max() - ys.min() + 1) / h, 4),
                    ],
                    "polygon": _polygon(interior, w, h),
                    "clear": clear,
                    "sunglass": sunglass if not clear else False,
                    "tint": tint,
                    "opacity": opacity,
                },
                interior,
            )
        )

    # Harmonise tint hex when both sides are coloured but sampled differently.
    if len(items) == 2 and tint_rgbs and not items[0][0]["clear"] and not items[1][0]["clear"]:
        shared = _hex(np.mean(np.stack(tint_rgbs, axis=0), axis=0))
        for lens, _ in items:
            lens["tint"] = shared

    items.sort(key=lambda pair: pair[0]["center"][0])
    lenses = [pair[0] for pair in items]
    interiors = [pair[1] for pair in items]
    return np.clip(out, 0, 255).astype(np.uint8), lenses, interiors, split


def _hinge(alpha: np.ndarray) -> tuple[float, float]:
    h, w = alpha.shape
    band = max(3, int(w * 0.03))
    ys_all, hs = [], []
    for cols in (alpha[:, :band], alpha[:, w - band :]):
        ys = np.nonzero((cols > 100).any(axis=1))[0]
        if len(ys):
            ys_all.append((ys.min() + ys.max()) / 2)
            hs.append(ys.max() - ys.min() + 1)
    if not ys_all:
        return 0.32, 0.08
    return float(np.mean(ys_all)) / h, float(np.mean(hs)) / h


def _frame_rim_mm(px: np.ndarray, width_mm: float, finish: str) -> tuple[float, float]:
    """Rim height and extrusion depth (mm) from front alpha — thin vs thick frames."""
    h, w = px.shape[:2]
    mm = width_mm / w
    opaque = (px[..., 3] > 200).astype(np.uint8)
    dt = cv2.distanceTransform(opaque, cv2.DIST_L2, 5)
    band = max(5, int(w * 0.07))
    samples: list[float] = []
    for x in list(range(band)) + list(range(w - band, w)):
        col = dt[:, x]
        vals = col[(col > 0.8) & (col < dt.max() * 0.55)]
        if vals.size:
            samples.append(float(np.percentile(vals, 72)))
    rim_px = float(np.median(samples)) if samples else h * 0.042
    rim_mm = float(np.clip(rim_px * mm * 1.08, 1.6, 11.0))
    metal = finish == "metal"
    thick_mm = float(np.clip(rim_mm * (0.4 if metal else 0.58), 0.75, 4.0))
    return rim_mm, thick_mm


def _refine_alpha_edges(px: np.ndarray) -> np.ndarray:
    """Drop fuzzy halos; keep a soft anti-aliased frame edge (hard thresholds look jagged in VTO)."""
    out = px.copy()
    a = out[..., 3].astype(np.float32)
    a = cv2.GaussianBlur(a, (0, 0), 0.45)
    # Soft ramp instead of binary cut — preserves sub-pixel rim coverage under mipmaps.
    a = np.clip((a - 28.0) * (255.0 / 200.0), 0, 255)
    mask = (a > 160).astype(np.uint8)
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
    a = np.where(mask > 0, np.maximum(a, 8.0), 0)
    out[..., 3] = np.clip(a, 0, 255).astype(np.uint8)
    return out


def _median_color(px: np.ndarray, mask: np.ndarray, fallback: str) -> str:
    sel = mask & (px[..., 3] > 200)
    if sel.sum() < 30:
        return fallback
    return _hex(np.median(px[..., :3][sel], axis=0))


def _finish(px: np.ndarray, mask: np.ndarray) -> str:
    sel = mask & (px[..., 3] > 200)
    if sel.sum() < 30:
        return "acetate"
    rgb = px[..., :3][sel].astype(np.float32)
    r, g, b = np.median(rgb, axis=0) / 255
    _, sat, val = colorsys.rgb_to_hsv(r, g, b)
    spread = float(rgb.mean(axis=1).std())
    return "metal" if sat < 0.18 and val > 0.35 and spread > 28 else "acetate"


def _temple_region(px: np.ndarray) -> np.ndarray:
    """Far end of a side/3-4 shot is the temple tip (the front is heavier)."""
    ys, xs = np.nonzero(px[..., 3] > 120)
    mask = np.zeros(px.shape[:2], bool)
    if len(xs) < 50:
        return mask
    cx, span = xs.mean(), xs.max() - xs.min()
    right = (xs.max() - cx) > (cx - xs.min())
    sel = xs > xs.max() - span * 0.16 if right else xs < xs.min() + span * 0.16
    mask[ys[sel], xs[sel]] = True
    return mask


def _trace_arm(alpha: np.ndarray) -> tuple[list[tuple[int, int, int]], bool] | None:
    """Follow the temple from its tip towards the frame, one column at a time.

    Each column keeps the opaque run closest to the arm's centre line, so the far temple
    showing above it in a 3/4 shot is ignored. The trace stops where the run suddenly gets
    much taller than the arm: that is the end piece / rim, i.e. the hinge.
    """
    h, _ = alpha.shape
    ys, xs = np.nonzero(alpha)
    if len(xs) < 200:
        return None
    x_min, x_max = int(xs.min()), int(xs.max())
    span = x_max - x_min + 1
    cx = float(xs.mean())
    tip_right = (x_max - cx) > (cx - x_min)
    start, step = (x_max, -1) if tip_right else (x_min, 1)
    runs: list[tuple[int, int, int]] = []
    heights: list[int] = []
    center = None
    x = start
    while x_min <= x <= x_max:
        idx = np.flatnonzero(alpha[:, x])
        if not len(idx):
            if runs:
                break
            x += step
            continue
        cut = np.flatnonzero(np.diff(idx) > 1)
        starts = np.r_[idx[0], idx[cut + 1]]
        ends = np.r_[idx[cut], idx[-1]]
        if center is None:
            k = int(np.argmax(ends - starts))
        else:
            k = int(np.argmin(np.abs((starts + ends) / 2 - center)))
        top, bot = int(starts[k]), int(ends[k])
        height = bot - top + 1
        if len(heights) >= 8 and abs(x - start) > 0.2 * span:
            med = float(np.median(heights))
            if height > max(1.7 * med, med + 0.03 * h):
                break
        runs.append((x, top, bot))
        heights.append(height)
        mid = (top + bot) / 2
        center = mid if center is None else 0.6 * center + 0.4 * mid
        x += step
    if len(runs) < 0.25 * span:
        return None
    return runs[::-1], tip_right


def _smooth(values: np.ndarray, k: int = 5) -> np.ndarray:
    if len(values) < k:
        return values.astype(np.float32)
    pad = k // 2
    padded = np.pad(values.astype(np.float32), pad, mode="edge")
    return np.convolve(padded, np.ones(k) / k, "valid")


def _temple_profile(px: np.ndarray, frame_h_mm: float, temple_mm: float) -> dict | None:
    """Measure real temple dimensions (mm) and optional straight-section texture from a side/3-4 photo.

    Vertical height is immune to horizontal foreshortening in 3/4 shots, so scaling by the
    frame height seen in the same photo gives accurate thin-vs-thick temple proportions.
    We build smooth 3D geometry on the client from these measurements instead of extruding
    raw foreshortened pixel silhouettes (which distort the hinge and ear hook).
    """
    raw = px[..., 3] > 120
    alpha = raw | _fill_holes(raw)
    h, w = alpha.shape
    traced = _trace_arm(alpha)
    if not traced:
        return None
    runs, tip_right = traced
    hinge_x = runs[0][0]
    arm_len = len(runs)
    heights = np.array([b - t + 1 for _, t, b in runs], np.float32)

    cols = alpha.any(axis=0)
    first = np.where(cols, alpha.argmax(axis=0), 0)
    last = np.where(cols, h - 1 - alpha[::-1].argmax(axis=0), 0)
    extent = np.where(cols, last - first + 1, 0)
    front = extent[:hinge_x] if tip_right else extent[hinge_x + 1 :]
    front = front[front > 0]
    if len(front) < 5:
        return None
    frame_px = float(np.median(front))
    if frame_px < 2.0 * float(np.median(heights)):
        return None

    sy = frame_h_mm / frame_px
    i0 = arm_len * 12 // 100
    i1 = max(i0 + 3, arm_len * 36 // 100)
    i2 = arm_len * 45 // 100
    i3 = max(i2 + 3, arm_len * 72 // 100)
    hinge_mm = float(np.median(heights[i0:i1])) * sy
    mid_mm = float(np.median(heights[i2:i3])) * sy
    if not 0.8 <= hinge_mm <= 20:
        return None
    hinge_mm = float(np.clip(hinge_mm, 1.4, 18.0))
    mid_mm = float(np.clip(mid_mm, 1.2, hinge_mm * 1.05))

    # Core mask along the straight run avoids anti-aliased border halos when sampling colour.
    core_mask = np.zeros((h, w), bool)
    for x, top, bot in runs[i0:i3]:
        pad = max(1, (bot - top) // 4)
        t_in, b_in = min(top + pad, bot), max(bot - pad, top)
        core_mask[t_in : b_in + 1, x] = True

    # Only attach a straight-section texture when the temple is wide enough to show a visible
    # logo or pattern (e.g. thick acetate / tortoise); solid thin temples render cleaner in 3D.
    texture = None
    core_rgb = px[..., :3][core_mask & (px[..., 3] > 200)]
    if hinge_mm >= 5.5 and len(core_rgb) >= 60:
        luma = core_rgb.mean(axis=1)
        contrast = float(np.percentile(luma, 98) - np.percentile(luma, 8))
        if contrast > 55:
            seg = runs[i0:i3]
            seg_len = len(seg)
            seg_idx = np.arange(seg_len)
            centers = np.array([(t + b) / 2 for _, t, b in seg], np.float32)
            slope = float(np.polyfit(seg_idx, centers, 1)[0])
            shift = np.round(slope * seg_idx).astype(int)
            tops = np.array([t for _, t, _ in seg]) - shift
            bots = np.array([b for _, _, b in seg]) - shift
            r0 = int(np.percentile(tops, 15))
            r1 = int(np.percentile(bots, 85))
            if r1 - r0 >= 8:
                rows = np.arange(r0, r1 + 1)
                tex = np.zeros((r1 - r0 + 1, seg_len, 4), np.uint8)
                for i, (x, top, bot) in enumerate(seg):
                    inner_t, inner_b = min(top + 1, bot), max(bot - 1, top)
                    tex[:, i] = px[np.clip(rows + shift[i], inner_t, inner_b), x]
                tex[..., 3] = 255
                texture = Image.fromarray(tex, "RGBA")

    return {
        "side": "left" if tip_right else "right",
        "texture": texture,
        "cut": _temple_cut(px, runs, tip_right, sy, temple_mm),
        "mask": core_mask,
        "hingeMm": hinge_mm,
        "midMm": mid_mm,
    }


CUT_PX_PER_MM = 8.0
CUT_MAX_W = 1400


def _temple_cut(
    px: np.ndarray, runs: list[tuple[int, int, int]], tip_right: bool, sy: float, temple_mm: float
) -> tuple[Image.Image, dict] | None:
    """Rectified cut-out of the near temple: its real outline, ear hook and surface.

    Heights in a 3/4 shot are true and only the length is foreshortened, so the camera slope of
    the straight run is sheared away (heights kept) and the length is stretched until the arc
    matches the temple size on the frame.

    Critical: in a 3/4 product photo the temple's head-wrap (left/right around the skull) often
    looks like a downward sag in the silhouette. That residual must NOT become vertical drop in
    the extruded arm — only the real ear-hook at the tip stays in Y; wrap is reported as wrapMm
    for the client to bend in X.
    """
    n = len(runs)
    if n < 40:
        return None
    xs = np.array([r[0] for r in runs], np.float32)
    tops = np.array([r[1] for r in runs], np.float32)
    bots = np.array([r[2] for r in runs], np.float32)
    mids = (tops + bots) / 2
    d = np.abs(xs - xs[0])
    k = max(8, int(n * 0.6))
    slope, base = np.polyfit(d[:k], mids[:k], 1)
    line = base + slope * d

    half_mm = _smooth(((bots - tops) / 2) * sy, 7)
    mid_mm = _smooth((line - mids) * sy, 7)
    h_med = float(np.median(half_mm * 2))
    drop_thr = -max(2.8, 0.5 * h_med)
    i_hook = int(n * 0.78)
    for i in range(int(n * 0.58), n):
        if mid_mm[i] < drop_thr:
            i_hook = i
            break

    # Shaft wrap residual (photo "sag") → lateral; keep only tip ear-hook in vertical.
    wrap_mm = float(np.clip(-float(mid_mm[: max(i_hook, 1)].min()), 0.0, 14.0))
    mid_flat = np.zeros(n, np.float32)
    if i_hook < n:
        mid_flat[i_hook:] = mid_mm[i_hook:] - mid_mm[i_hook]
        mid_flat[i_hook:] = np.maximum(mid_flat[i_hook:], -18.0)
    vt = mid_flat + half_mm + 0.15
    vb = mid_flat - half_mm - 0.15

    du, dv = np.diff(d), np.diff(mid_flat)

    def arc(sx: float) -> float:
        return float(np.hypot(du * sx, dv).sum())

    lo, hi = sy, sy * 5
    if arc(hi) < temple_mm:
        return None
    if arc(lo) < temple_mm:
        for _ in range(40):
            mid = (lo + hi) / 2
            lo, hi = (mid, hi) if arc(mid) < temple_mm else (lo, mid)
    sx = lo

    u = d * sx
    u_max = float(u[-1])
    v_min, v_max = float(vb.min()) - 0.6, float(vt.max()) + 0.6
    r = min(CUT_PX_PER_MM, CUT_MAX_W / max(u_max, 1.0))
    tw, th = int(np.ceil(u_max * r)) + 1, int(np.ceil((v_max - v_min) * r)) + 1

    arm = np.zeros(px.shape[:2], np.uint8)
    for x, top, bot in runs:
        arm[top : bot + 1, x] = 255
    # The traced runs (holes filled) are the temple: white logos that background removal made
    # transparent stay in. Premultiplied, so sampling never drags the backdrop into the edges.
    src = px.astype(np.float32)
    src[..., 3] = arm
    src[..., :3] *= src[..., 3:4] / 255.0

    uu, vv = np.meshgrid(np.arange(tw, dtype=np.float32) / r, v_max - np.arange(th, dtype=np.float32) / r)
    dd = uu / sx
    # Recentre each column on its real photo mid, but place it on the flattened V axis so wrap
    # does not leave empty bands after shaft straightening.
    mid_at = np.interp(dd.ravel(), d, mids).reshape(dd.shape)
    flat_at = np.interp(dd.ravel(), d, mid_flat).reshape(dd.shape)
    map_x = (xs[0] + (dd if tip_right else -dd)).astype(np.float32)
    map_y = (mid_at - (vv - flat_at) / sy).astype(np.float32)
    tex = cv2.remap(src, map_x, map_y, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=0)

    # The outline is the silhouette; the texture must be solid all the way to it so the
    # extruded walls never sample transparent anti-aliased edge pixels.
    # Dense enough for ExtrudeGeometry curveSegments without faceting the ear hook.
    idx = np.linspace(0, n - 1, min(n, 120)).round().astype(int)
    outline = [[round(float(u[i]), 2), round(float(vt[i]), 2), round(float(vb[i]), 2)] for i in idx]
    poly = [(p[0] * r, (v_max - p[1]) * r) for p in outline] + [(p[0] * r, (v_max - p[2]) * r) for p in outline[::-1]]
    inside = np.zeros((th, tw), np.uint8)
    cv2.fillPoly(inside, [np.round(np.array(poly)).astype(np.int32)], 255)
    inside = cv2.dilate(inside, np.ones((5, 5), np.uint8))
    a = tex[..., 3:4]
    rgb = np.clip(tex[..., :3] * 255.0 / np.maximum(a, 1.0), 0, 255).astype(np.uint8)
    edge = max(3, int(round(r * 0.7))) | 1
    solid = cv2.erode((tex[..., 3] > 200).astype(np.uint8), np.ones((edge, edge), np.uint8)) > 0
    if solid.sum() < 50:
        return None
    rgb = cv2.inpaint(np.ascontiguousarray(rgb), (~solid).astype(np.uint8) * 255, 4, cv2.INPAINT_TELEA)
    out = np.dstack([rgb, inside])
    info = {
        "outline": outline,
        "box": [round(u_max, 2), round(v_min, 2), round(v_max, 2)],
        "wrapMm": round(wrap_mm, 2),
        "straightMm": round(float(u[min(i_hook, n - 1)]), 2),
    }
    return Image.fromarray(out, "RGBA"), info


def _temple_thick(hinge_mm: float, finish: str) -> float:
    if finish == "metal":
        return float(np.clip(hinge_mm * 0.55, 0.9, 1.8))
    return float(np.clip(hinge_mm * 0.42, 1.2, 4.2))


def analyze_side(img: Image.Image, frame_h_mm: float, temple_mm: float) -> tuple[Image.Image, dict]:
    px, _ = remove_background(img)
    px = _crop_alpha(_drop_specks(px))
    found = _temple_profile(px, frame_h_mm, temple_mm)
    region = found["mask"] if found else _temple_region(px)
    finish = _finish(px, region)
    info = {"color": _median_color(px, region, ""), "finish": finish, "lengthMm": float(temple_mm)}
    if found:
        info.update(
            side=found["side"],
            rimMm=round(found["hingeMm"], 2),
            tipMm=round(found["midMm"], 2),
            thickMm=round(_temple_thick(found["hingeMm"], finish), 2),
            source="photo",
        )
        if found["texture"] is not None:
            info["texture"] = found["texture"]
        if found["cut"] is not None:
            info["cutImage"], info["cut"] = found["cut"]
    else:
        info["source"] = "photo-color"
    return Image.fromarray(px, "RGBA"), info


def _width_from_lens(lenses: list[dict], lens_mm: float | None) -> float | None:
    if not lens_mm or not lenses:
        return None
    lens_frac = float(np.mean([lens["box"][2] for lens in lenses])) * LENS_WIDTH_FACTOR
    if lens_frac <= 0:
        return None
    width = lens_mm / lens_frac
    return width if MIN_WIDTH_MM <= width <= MAX_WIDTH_MM else None


def resolve_width(lenses: list[dict], sizes: Sizes) -> tuple[float, str]:
    if sizes.width_mm and MIN_WIDTH_MM <= sizes.width_mm <= MAX_WIDTH_MM:
        return float(sizes.width_mm), "given"
    measured = _width_from_lens(lenses, sizes.lens_mm)
    if measured:
        return measured, "lens"
    if sizes.lens_mm and sizes.bridge_mm:
        return float(np.clip(2 * sizes.lens_mm + sizes.bridge_mm + 12, MIN_WIDTH_MM, MAX_WIDTH_MM)), "sizes"
    return DEFAULT_WIDTH_MM, "default"


def build_asset(front: Image.Image, sides: dict[str, Image.Image], sizes: Sizes) -> Asset:
    px, bg_method = remove_background(front)
    # Near-frame temple strip (v29) made thick acetate fronts worse — keep classic tip/stub crop only.
    px = _crop_temple_stubs(_crop_temple_tips(_crop_alpha(_drop_specks(px))))
    h, w = px.shape[:2]
    if w < 120 or w / max(h, 1) < 1.2:
        raise PipelineError("Ön şəkil düz öndən olmalıdır: eynək tam görünsün, yan bucaqdan yox.")
    px = _refine_alpha_edges(px)
    px, lenses, lens_interiors, split = _apply_lenses(px)
    if len(lenses) == 2:
        (wa, wb) = (lenses[0]["box"][2], lenses[1]["box"][2])
        mid = (lenses[0]["center"][0] + lenses[1]["center"][0]) / 2
        if min(wa, wb) / max(wa, wb) < 0.78 or abs(mid - 0.5) > 0.08:
            raise PipelineError("Ön şəkil bucaq altında çəkilib. Eynəyi düz öndən çəkin: iki linza eyni ölçüdə görünməlidir.")
    warnings = [] if len(lenses) == 2 else ["lenses"]
    width_mm, width_source = resolve_width(lenses, sizes)
    mm_per_px = width_mm / w
    hinge_y, _ = _hinge(px[..., 3])

    lens_mask = np.zeros((h, w), np.uint8)
    for lens in lenses:
        poly = np.array([[x * w, y * h] for x, y in lens["polygon"]], np.int32)
        if len(poly) >= 3:
            cv2.fillPoly(lens_mask, [poly], 1)
    frame_mask = (px[..., 3] > 200) & (lens_mask == 0)
    frame_color = _median_color(px, frame_mask, "#222222")
    temple_mm = sizes.temple_mm if sizes.temple_mm and 110 <= sizes.temple_mm <= 170 else DEFAULT_TEMPLE_MM

    side_images, analysed = {}, []
    for name, img in sides.items():
        cut, info = analyze_side(img, h * mm_per_px, temple_mm)
        side_images[name] = cut
        analysed.append((name, info))
    # The photo's orientation tells which temple it shows; the upload label only breaks ties.
    side_info, temple_strips, temple_cuts = {}, {}, {}
    for name, info in sorted(analysed, key=lambda item: item[1].get("side") != item[0]):
        side = info.pop("side", None) or name
        texture = info.pop("texture", None)
        cut_image = info.pop("cutImage", None)
        if side in side_info:
            continue
        side_info[side] = info
        if texture is not None:
            temple_strips[side] = texture
            info["texture"] = f"temple-{side}.png"
        if cut_image is not None:
            temple_cuts[side] = cut_image
    temple_colors = [i["color"] for i in side_info.values() if i["color"]]
    edge = np.zeros((h, w), bool)
    band = max(3, int(w * 0.04))
    edge[:, :band] = True
    edge[:, w - band :] = True
    temple_color = temple_colors[0] if temple_colors else _median_color(px, edge, frame_color)
    finishes = [i["finish"] for i in side_info.values()]
    temple_finish = max(set(finishes), key=finishes.count) if finishes else _finish(px, edge)
    rim_mm, _ = _frame_rim_mm(px, width_mm, temple_finish)
    temple_h = float(np.clip(rim_mm * 0.85, 1.4, 9.0))
    thick_mm = _temple_thick(temple_h, temple_finish)

    if len(lenses) == 2:
        bridge = [
            round((lenses[0]["center"][0] + lenses[1]["center"][0]) / 2, 4),
            round((lenses[0]["center"][1] + lenses[1]["center"][1]) / 2, 4),
        ]
    else:
        bridge = [round(split / w, 4), 0.42]

    temple_sides = {}
    for name, info in side_info.items():
        keys = ("color", "finish", "rimMm", "tipMm", "thickMm", "lengthMm", "source", "texture", "cut")
        temple_sides[name] = {k: info[k] for k in keys if k in info}
    # One bad side photo (frame mixed into the arm) must not make L/R arms different thicknesses.
    if len(temple_sides) >= 2:
        for key in ("thickMm", "rimMm", "tipMm"):
            vals = [s[key] for s in temple_sides.values() if isinstance(s.get(key), (int, float))]
            if len(vals) < 2:
                continue
            lo, hi = min(vals), max(vals)
            if hi <= 0 or lo / hi >= 0.72:
                continue
            shared = float(np.median(vals))
            # Prefer the frame-derived thickness when a side is wildly off.
            if key == "thickMm" and abs(hi - thick_mm) > abs(lo - thick_mm) + 0.4:
                shared = float(np.clip(lo if abs(lo - thick_mm) <= abs(shared - thick_mm) else shared, 0.9, 4.2))
            for s in temple_sides.values():
                if key in s:
                    s[key] = round(shared, 2)
    if len(temple_sides) == 1:
        warnings.append("temple_one_side")
    if not temple_sides:
        warnings.append("temple_no_side_photos")
    manifest = {
        "type": "2.5d",
        "pipeline": PIPELINE_VERSION,
        "widthMm": round(width_mm, 2),
        "heightMm": round(h * mm_per_px, 2),
        "aspect": round(w / h, 4),
        "widthSource": width_source,
        "bridgeAnchor": bridge,
        "lenses": lenses,
        "hinge": {"y": round(hinge_y, 4), "heightMm": round(rim_mm, 2)},
        "frameColor": frame_color,
        "temple": {
            "lengthMm": float(temple_mm),
            "color": temple_color,
            "finish": temple_finish,
            "rimMm": round(temple_h, 2),
            "thickMm": round(thick_mm, 2),
        },
        "templeSides": temple_sides,
        "sizes": {"lens": sizes.lens_mm, "bridge": sizes.bridge_mm, "temple": sizes.temple_mm},
        "background": bg_method,
        "warnings": warnings,
    }
    glb_bytes: bytes | None = None
    try:
        from app.glb_gen import generate_eyewear_glb

        glb_bytes = generate_eyewear_glb(px, lens_interiors, manifest, temple_strips, temple_cuts)
        if glb_bytes:
            manifest["autoGlb"] = True
            manifest["renderMode"] = "2.5d"
    except Exception as exc:  # noqa: BLE001
        log.warning("Auto 3D GLB generation skipped: %s", exc)
    return Asset(
        front=Image.fromarray(px, "RGBA"),
        manifest=manifest,
        sides=side_images,
        temple_strips=temple_strips,
        temple_cuts=temple_cuts,
        glb=glb_bytes,
    )


def parse_sizes(text: str | None) -> Sizes:
    """Accepts '49-18-142', '49□18 142', '49 18 142'."""
    if not text:
        return Sizes()
    nums = [float(n) for n in "".join(ch if ch.isdigit() or ch == "." else " " for ch in text).split()]
    nums = [n for n in nums if 8 <= n <= 180]
    sizes = Sizes()
    if len(nums) >= 1 and 30 <= nums[0] <= 70:
        sizes.lens_mm = nums[0]
    if len(nums) >= 2 and 10 <= nums[1] <= 30:
        sizes.bridge_mm = nums[1]
    if len(nums) >= 3 and 110 <= nums[2] <= 170:
        sizes.temple_mm = nums[2]
    return sizes
