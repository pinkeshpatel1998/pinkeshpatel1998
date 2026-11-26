#!/usr/bin/env python3
"""Turn a portrait photo into the card's ASCII art (ascii/dark.txt + ascii/light.txt).

Optional, run locally only when you change your photo. Unlike update_card.py
this one needs two packages:  pip install opencv-python numpy

    python tools/portrait_to_ascii.py path/to/photo.jpg

Steps: estimate the wall colour from the photo's border, cut the person out
with GrabCut, strip wall that leaked in at the outline and small specks
(confetti, dust), then map brightness to glyphs by their ink coverage.
Dark mode draws bright areas dense (light text on a dark card); light mode
draws dark areas dense. The photo itself is never written to the repo.
"""
from __future__ import annotations

import argparse
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
CHAR_ASPECT = 0.6  # glyph advance / line height, must match ART_CW / ART_LH in update_card.py

# Ink coverage of each glyph (Consolas, "@" = 1). Glyphs are picked by nearest
# coverage, so tone steps stay even instead of following an arbitrary ramp.
COVERAGE = {".": .13, "-": .18, ":": .24, "=": .34, "+": .36, "c": .44, "o": .56, "a": .60,
            "O": .71, "%": .74, "#": .76, "8": .78, "&": .80, "B": .82, "W": .85, "M": .86,
            "@": 1.0}
_GLYPHS = sorted(COVERAGE, key=COVERAGE.get)
_INK = np.array([COVERAGE[g] for g in _GLYPHS])


def glyph(t: float, lo: float = .13, hi: float = .9) -> str:
    return _GLYPHS[int(np.argmin(np.abs(_INK - (lo + t * (hi - lo)))))]


def largest_blob(mask: np.ndarray) -> np.ndarray:
    n, labels, stats, _ = cv2.connectedComponentsWithStats(mask, 8)
    if n <= 1:
        return mask
    keep = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
    return np.where(labels == keep, 255, 0).astype(np.uint8)


def edge_ring(fg: np.ndarray, size: int) -> np.ndarray:
    """Foreground pixels within `size` px of the background."""
    return cv2.dilate(cv2.bitwise_not(fg), np.ones((size, size), np.uint8)) & fg


def cut_out(img: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Return (cleaned BGR image, alpha mask) with the background removed."""
    h, w = img.shape[:2]
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV).astype(int)
    lab = cv2.cvtColor(img, cv2.COLOR_BGR2LAB).astype(float)

    # Wall colour = median of the left, right and top borders.
    border = np.concatenate([lab[:, : w // 12].reshape(-1, 3), lab[:, -w // 12:].reshape(-1, 3),
                             lab[: h // 20].reshape(-1, 3)])
    ref = np.median(border, axis=0)
    # Same hue/chroma as the wall and not far off in lightness. Neutral dark
    # hair or a grey jacket differ in chroma, so they never count as wall.
    wall = ((np.linalg.norm(lab[..., 1:] - ref[1:], axis=2) < 12)
            & (np.abs(lab[..., 0] - ref[0]) < 75))

    mask = np.full((h, w), cv2.GC_PR_BGD, np.uint8)
    mask[int(h * .06):, int(w * .12):int(w * .92)] = cv2.GC_PR_FGD
    mask[wall] = cv2.GC_PR_BGD
    mask[:, : int(w * .08)] = cv2.GC_BGD
    mask[:, int(w * .95):] = cv2.GC_BGD
    mask[: int(h * .04)] = cv2.GC_BGD
    cx = w // 2
    mask[int(h * .20):int(h * .48), cx - w // 12:cx + w // 12] = cv2.GC_FGD  # face
    mask[int(h * .62):, cx - w // 9:cx + w // 9] = cv2.GC_FGD                # chest
    mask[int(h * .62):, int(w * .18):int(w * .30)] = cv2.GC_FGD              # shoulders
    mask[int(h * .62):, int(w * .68):int(w * .82)] = cv2.GC_FGD
    bgd, fgd = np.zeros((1, 65)), np.zeros((1, 65))
    cv2.grabCut(img, mask, None, bgd, fgd, 8, cv2.GC_INIT_WITH_MASK)
    fg = np.where((mask == cv2.GC_FGD) | (mask == cv2.GC_PR_FGD), 255, 0).astype(np.uint8)
    fg = largest_blob(fg)

    # Fill enclosed holes.
    n, labels, stats, _ = cv2.connectedComponentsWithStats(cv2.bitwise_not(fg), 4)
    for i in range(1, n):
        x, y, bw, bh, _ = stats[i]
        if x > 0 and y > 0 and x + bw < w and y + bh < h:
            fg[labels == i] = 255

    # Wall-coloured patches touching the outline are background that leaked in.
    # (Wall-coloured areas fully inside the person, such as lips, are kept.)
    leak = cv2.morphologyEx((wall & (fg > 0)).astype(np.uint8) * 255, cv2.MORPH_OPEN,
                            np.ones((3, 3), np.uint8))
    for _ in range(2):
        ring = edge_ring(fg, 3)
        n, labels, stats, _ = cv2.connectedComponentsWithStats(leak, 8)
        for i in range(1, n):
            comp = labels == i
            if (ring[comp] > 0).any() or stats[i, 1] + stats[i, 3] >= h - 2:
                fg[comp] = 0
    fg = largest_blob(cv2.morphologyEx(
        fg, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (17, 17))))

    # Small, vivid or very bright specks: drop them at the outline, paint them out inside.
    H, S, V = hsv[..., 0], hsv[..., 1], hsv[..., 2]
    lower_half = np.arange(h)[:, None] > h * .5
    speck = (((H >= 9) & (H <= 32) & (S > 180) & (V > 110))
             | ((S < 70) & (V > 220) & lower_half)).astype(np.uint8) * 255
    speck = cv2.morphologyEx(speck, cv2.MORPH_OPEN, np.ones((2, 2), np.uint8))
    ring = edge_ring(fg, 7)
    paint = np.zeros_like(speck)
    n, labels, stats, _ = cv2.connectedComponentsWithStats(speck, 8)
    for i in range(1, n):
        if 6 < stats[i, cv2.CC_STAT_AREA] < 450:
            comp = labels == i
            if (ring[comp] > 0).any():
                fg[cv2.dilate(comp.astype(np.uint8), np.ones((9, 9), np.uint8)) > 0] = 0
            else:
                paint[comp] = 255
    img = cv2.inpaint(img, cv2.dilate(paint, np.ones((5, 5), np.uint8)), 6, cv2.INPAINT_TELEA)
    return img, cv2.GaussianBlur(fg, (3, 3), 0)


def to_ascii(img, alpha, rows, crop, face, gamma_dark=1.25, gamma_light=0.85):
    h, w = img.shape[:2]
    x0, y0, x1, y1 = (int(round(v * s)) for v, s in zip(crop, (w, h, w, h)))
    img, alpha = img[y0:y1, x0:x1], alpha[y0:y1, x0:x1]
    lum = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    lum = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(4, 4)).apply(lum)
    lum = cv2.addWeighted(lum, 1.7, cv2.GaussianBlur(lum, (0, 0), 2.5), -0.7, 0)  # sharpen
    ch, cw = lum.shape
    cols = int(round(rows * (cw / ch) / CHAR_ASPECT))
    small = cv2.resize(lum, (cols, rows), interpolation=cv2.INTER_AREA).astype(float)
    inside = cv2.resize(alpha, (cols, rows), interpolation=cv2.INTER_AREA) > 115

    # Normalise on the face so its features use the full glyph range.
    fx0, fy0, fx1, fy1 = face
    fc = [int((fx0 * w - x0) / cw * cols), int((fx1 * w - x0) / cw * cols)]
    fr = [int((fy0 * h - y0) / ch * rows), int((fy1 * h - y0) / ch * rows)]
    region = small[fr[0]:fr[1], fc[0]:fc[1]][inside[fr[0]:fr[1], fc[0]:fc[1]]]
    lo = min(np.percentile(region, 4), np.percentile(small[inside], 3))
    hi = np.percentile(region, 99)
    norm = np.clip((small - lo) / max(hi - lo, 1), 0, 1)

    art = {}
    for mode, level, gamma in (("dark", norm, gamma_dark), ("light", 1 - norm, gamma_light)):
        level = level ** gamma
        art[mode] = ["".join(glyph(level[r, c]) if inside[r, c] else " "
                             for c in range(cols)).rstrip() for r in range(rows)]
    return art


def fractions(text: str) -> tuple[float, ...]:
    values = tuple(float(v) for v in text.split(","))
    if len(values) != 4:
        raise argparse.ArgumentTypeError("expected four comma-separated fractions")
    return values


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("photo", type=Path)
    ap.add_argument("--rows", type=int, default=52, help="lines of art (default 52)")
    ap.add_argument("--crop", type=fractions, default=(.1875, .044, .828, .734),
                    help="x0,y0,x1,y1 of the drawn area as fractions of the photo")
    ap.add_argument("--face", type=fractions, default=(.39, .148, .633, .469),
                    help="x0,y0,x1,y1 of the face, used to set contrast")
    ap.add_argument("--debug", type=Path, help="also save the cut-out PNG here")
    args = ap.parse_args()

    img = cv2.imread(str(args.photo))
    if img is None:
        raise SystemExit(f"cannot read {args.photo}")
    clean, alpha = cut_out(img)
    if args.debug:
        cv2.imwrite(str(args.debug), np.dstack([clean, alpha]))
    art = to_ascii(clean, alpha, args.rows, args.crop, args.face)
    out = ROOT / "ascii"
    out.mkdir(exist_ok=True)
    for mode, lines in art.items():
        (out / f"{mode}.txt").write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
    print(f"wrote ascii/dark.txt and ascii/light.txt ({max(map(len, art['dark']))} x {args.rows})")


if __name__ == "__main__":
    main()
