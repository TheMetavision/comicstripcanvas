"""
Rebuild a product's ROOM mockup (images[_key == "mockup-room"]) around new
artwork, keeping everything else in the picture exactly as it was.

    python tools/mockup/room.py --plate old-room.jpg --art listing.jpg --out new-room.jpg

── Where the room mockups came from ───────────────────────────────────────

Not from this folder. The 308 room mockups were uploaded in one batch on
2026-10-27 (23:33-23:46 UTC) as <slug>-room.jpg, every one 2528x1696, by a
generator that is not in this repo or any other on this machine (render.py's
own room scene is retired; see README). What they are is measurable, though:

  * one living-room photograph, identical in every file outside the canvas
    (two products differ by ~0.15 of a level there -- JPEG noise);
  * the artwork laid flat, front on, into a FIXED axis-aligned rectangle per
    orientation, with a soft one-to-two pixel edge;
  * a drop shadow on the wall, right and below, which depends only on the
    rectangle, so it is the same for every product of an orientation.

The rectangles below were measured from three mockups per orientation as the
half-way point of the transition between "same in all three" (the wall) and
"different in all three" (the art), in continuous coordinates (pixel i spans
i..i+1).

── How it is rebuilt ──────────────────────────────────────────────────────

The product's OWN current room mockup is the plate: its wall, sofa, plant and
shadow are already right for its orientation, so they are kept byte for byte
outside a few pixels of the canvas. The ring of pixels where the old artwork
blended into the wall is repainted from the wall around it (the new artwork's
edge then blends into wall, not into the old artwork), and the new artwork is
resampled into the rectangle with area filtering and an antialiased edge.

The new artwork must have the same orientation as the plate: the shadow on a
portrait plate is a portrait canvas's shadow. Pass the other orientation and it
refuses rather than drawing a landscape canvas over a portrait shadow.
"""
import argparse
import os
import sys
import urllib.request

try:
    import cv2
    import numpy as np
except ImportError:
    sys.exit("This needs opencv-python and numpy:\n    python -m pip install opencv-python numpy")

PLATE_SIZE = (2528, 1696)  # w, h of every room mockup
# (left, top, right, bottom) of the canvas face, continuous pixel coordinates.
FRAMES = {
    "portrait": (1061.94, 289.58, 1502.99, 952.97),   # 441.0 x 663.4, 2:3
    "landscape": (892.05, 372.24, 1674.98, 895.17),   # 782.9 x 522.9, 3:2
}
# The old edge blended over this many pixels; the repaint covers a little more.
RING_PX = 3
# Softness of the new edge, to match the old one (sigma, pixels).
EDGE_SIGMA = 0.6
JPEG_QUALITY = 92
# Same tolerance as render.py's shape gate: a cover more than 15% off the
# canvas's shape is refused, not cropped hard.
ASPECT_TOLERANCE = 0.15


def load(src):
    """A path, or an https URL (the Sanity CDN)."""
    if src.startswith("http://") or src.startswith("https://"):
        with urllib.request.urlopen(src, timeout=120) as r:
            buf = np.frombuffer(r.read(), np.uint8)
        img = cv2.imdecode(buf, cv2.IMREAD_COLOR)
    else:
        img = cv2.imread(src, cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError(f"cannot read an image from {src}")
    return img


def plate_orientation(plate):
    """Which canvas the plate carries, read off the plate itself.

    A band inside the landscape frame but outside the portrait one (left of
    the portrait canvas) is plain wall on a portrait plate and artwork on a
    landscape one. Wall is near-flat; artwork is not."""
    pl = FRAMES["portrait"]
    la = FRAMES["landscape"]
    x0, x1 = int(la[0]) + 8, int(pl[0]) - 10
    y0, y1 = int(la[1]) + 8, int(la[3]) - 8
    band = plate[y0:y1, x0:x1].astype(np.float32)
    # The wall has a gentle gradient; remove it before measuring texture.
    smooth = cv2.GaussianBlur(band, (0, 0), 6)
    texture = float(np.abs(band - smooth).mean())
    return "portrait" if texture < 2.5 else "landscape"


def art_orientation(art):
    h, w = art.shape[:2]
    return "landscape" if w >= h else "portrait"


def cover_crop(art, aspect):
    """Centre-crop to the frame's aspect (cover fit). The catalogue's covers are
    2:3 and 3:2 to within a pixel, so this trims at most a line or two."""
    h, w = art.shape[:2]
    if w / h > aspect:
        nw = int(round(h * aspect))
        x = (w - nw) // 2
        return art[:, x:x + nw]
    nh = int(round(w / aspect))
    y = (h - nh) // 2
    return art[y:y + nh, :]


def check(plate, art):
    """Reasons to refuse, or an empty list."""
    problems = []
    if (plate.shape[1], plate.shape[0]) != PLATE_SIZE:
        problems.append(f"plate is {plate.shape[1]}x{plate.shape[0]}, not the room mockup's "
                        f"{PLATE_SIZE[0]}x{PLATE_SIZE[1]}")
        return problems
    po, ao = plate_orientation(plate), art_orientation(art)
    if po != ao:
        problems.append(f"artwork is {ao} but the room mockup carries a {po} canvas "
                        f"(its shadow is a {po} canvas's shadow)")
        return problems
    l, t, r, b = FRAMES[po]
    frame_aspect = (r - l) / (b - t)
    h, w = art.shape[:2]
    off = abs((w / h) / frame_aspect - 1)
    if off > ASPECT_TOLERANCE:
        problems.append(f"artwork is {w}x{h}, {off * 100:.0f}% off the {po} canvas's shape")
    return problems


def rebuild(plate, art):
    """The plate with its canvas replaced by `art`. Raises on a mismatch."""
    problems = check(plate, art)
    if problems:
        raise ValueError("; ".join(problems))
    orientation = art_orientation(art)
    l, t, r, b = FRAMES[orientation]
    fw, fh = r - l, b - t
    art = cover_crop(art, fw / fh)
    H, W = plate.shape[:2]

    # 1. Repaint the canvas and a ring around it from the wall outside it, so
    #    no old artwork survives in the blended edge pixels.
    hole = np.zeros((H, W), np.uint8)
    cv2.rectangle(hole, (int(np.floor(l)) - RING_PX, int(np.floor(t)) - RING_PX),
                  (int(np.ceil(r)) + RING_PX - 1, int(np.ceil(b)) + RING_PX - 1), 255, -1)
    # Inpaint a cropped window: same answer as the whole plate, a fraction of
    # the time.
    pad = 24
    wy0, wy1 = max(0, int(t) - RING_PX - pad), min(H, int(b) + RING_PX + pad)
    wx0, wx1 = max(0, int(l) - RING_PX - pad), min(W, int(r) + RING_PX + pad)
    base = plate.copy()
    base[wy0:wy1, wx0:wx1] = cv2.inpaint(plate[wy0:wy1, wx0:wx1], hole[wy0:wy1, wx0:wx1],
                                         RING_PX + 2, cv2.INPAINT_TELEA)

    # 2. The artwork at frame size, area-filtered (it is a large reduction),
    #    then placed at sub-pixel precision.
    sw, sh = int(round(fw)), int(round(fh))
    small = cv2.resize(art, (sw, sh), interpolation=cv2.INTER_AREA).astype(np.float32)
    M = np.float32([[fw / sw, 0, l - 0.5 + 0.5 * fw / sw],
                    [0, fh / sh, t - 0.5 + 0.5 * fh / sh]])
    placed = cv2.warpAffine(small, M, (W, H), flags=cv2.INTER_LINEAR,
                            borderMode=cv2.BORDER_REPLICATE)
    cover = cv2.warpAffine(np.ones((sh, sw), np.float32), M, (W, H), flags=cv2.INTER_LINEAR,
                           borderMode=cv2.BORDER_CONSTANT)
    cover = cv2.GaussianBlur(cover, (0, 0), EDGE_SIGMA)
    # Inside the face the cover is exactly 1: the blur only softens the edge.
    inner = np.zeros((H, W), bool)
    inner[int(np.ceil(t)) + 2:int(np.floor(b)) - 2, int(np.ceil(l)) + 2:int(np.floor(r)) - 2] = True
    cover[inner] = 1.0
    c = cover[..., None]
    out = placed * c + base.astype(np.float32) * (1 - c)
    return np.clip(out + 0.5, 0, 255).astype(np.uint8), orientation


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--plate", required=True, help="the product's current room mockup (path or URL)")
    ap.add_argument("--art", required=True, help="the new listing artwork (path or URL)")
    ap.add_argument("--out", required=True, help="where to write the new room mockup (.jpg)")
    args = ap.parse_args()
    plate, art = load(args.plate), load(args.art)
    try:
        img, orientation = rebuild(plate, art)
    except ValueError as e:
        print(f"  REFUSED: {e}")
        return 2
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    cv2.imwrite(args.out, img, [cv2.IMWRITE_JPEG_QUALITY, JPEG_QUALITY])
    print(f"  room: {art.shape[1]}x{art.shape[0]} {orientation} artwork -> {args.out} "
          f"({img.shape[1]}x{img.shape[0]})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
