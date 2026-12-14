"""
The poster shot's sheet: a rectangle of the artwork's true shape, lying on the
table in the plate's own perspective.

── Why ───────────────────────────────────────────────────────────────────────

The poster plates were generated with a sheet already on the table, and the
artwork was warped onto that sheet. The sheet is the wrong shape. Its true
width:height -- the image quad rectified to the table plane -- is not 2:3 or
3:2, so every poster render squashed the artwork towards square (the landscape
one by about a fifth). scenes.json recorded the image-space ratio as
"acceptedAspect"; it is no longer accepted.

── How the true shape is measured ───────────────────────────────────────────

A rectangle's two pairs of opposite edges meet at two vanishing points v1, v2.
Their directions are perpendicular on the table, so for a camera of focal
length f with the principal point at the image centre,

    (K^-1 v1) . (K^-1 v2) = 0,

and with K known the homography from a unit square to the quad, H, gives the
rectangle's sides as the first two columns of K^-1 H: their length ratio is the
true aspect (aspect_at).

f can be solved from the same equation (rect_aspect.py does), but on these
plates it is ill-conditioned: two or three pixels of corner error, which is
what a dark sheet on a dark table allows, moves the portrait estimate between
52 and 72 mm full-frame equivalent and the aspect by +-6%. The landscape
sheet's far edge is curled off the table, so its vanishing points say nothing
about the table plane at all. So f is ASSUMED: a 50 mm full-frame-equivalent
lens, f = 1536 * 50 / 36 px for these 1536-wide plates (FOCAL_MM_35).

── How the new sheet is built ───────────────────────────────────────────────

The plate's near edge and its two side lines are kept (fitted from the image
gradients, the curled part of the landscape sides left out). They fix the
side vanishing point v2. The far edge's vanishing point v1 is the point on the
near-edge line that is perpendicular to v2 at f, and the far edge runs through
v1 at whatever depth makes the rectangle exactly the artwork's shape. Built
this way the sheet's own vanishing points imply f, so the shape it shows is
the shape it is -- by the scene's own perspective, not by a number on the side.

Where the old sheet shows outside the new one it is cleaned away from the
plate (clean_plate): the broad light filled in from the surrounding table, the
table's own grain borrowed from the nearest clean stretch of table. Nothing
else in the plate changes. Run once with --build; the cleaned plates are
written beside the originals as poster-<orientation>-sheet.png and the sheet
goes into scenes.json, where render.py checks it on every render.
"""
import argparse
import json
import os
import sys

import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

FOCAL_MM_35 = 50.0
FRAME_MM_35 = 36.0
TARGET = {"portrait": 2.0 / 3.0, "landscape": 3.0 / 2.0}
# The artwork's shape must hold to this, or the scene is refused.
ASPECT_TOLERANCE = 0.02
# The corners' own vanishing points must imply the recorded focal to this, or
# the corners and the focal are not one camera and the aspect check means nothing.
FOCAL_TOLERANCE = 0.05
PLATE_SUFFIX = "-sheet"
LIGHT_SUFFIX = "-light.png"

# What was fitted, and from where, per plate: the near edge (from, to) and the
# stretch of each side line that lies flat on the table, as fractions along it
# from the near corner. Starting points are the September corners; every line
# is then re-fitted to the gradient (fit_edge) -- these only say where to look.
FIT = {
    "poster-portrait": {
        "near": ((1106.7, 914.8), (240.4, 997.0)),      # BR -> BL
        "left": ((240.4, 997.0), (235.1, 107.9)),       # BL -> TL
        "right": ((1106.7, 914.8), (897.1, 73.0)),      # BR -> TR
        "side_span": (0.05, 0.95),
    },
    "poster-landscape": {
        "near": ((1246.1, 808.3), (139.7, 866.1)),      # BR -> BL
        "left": ((139.7, 866.1), (216.5, 164.4)),       # BL -> TL
        "right": ((1246.1, 808.3), (1094.4, 141.0)),    # BR -> TR
        # The top third curls up off the table: only the flat part says where
        # the side runs on the table plane.
        "side_span": (0.05, 0.55),
    },
}


def focal_px(width, mm=FOCAL_MM_35):
    return width * mm / FRAME_MM_35


def K_of(size, f):
    w, h = size
    return np.array([[f, 0, w / 2.0], [0, f, h / 2.0], [0, 0, 1.0]])


def aspect_at(corners, size, f):
    """True width:height of the rectangle whose image is `corners` (TL TR BR BL), at focal f."""
    src = np.float32([[0, 0], [1, 0], [1, 1], [0, 1]])
    H = cv2.getPerspectiveTransform(src, np.float32(corners)).astype(float)
    M = np.linalg.inv(K_of(size, f)) @ H
    return float(np.linalg.norm(M[:, 0]) / np.linalg.norm(M[:, 1]))


def implied_focal(corners, size):
    """The focal length the corners' own vanishing points imply (None if they imply none)."""
    c = [np.array([p[0], p[1], 1.0]) for p in corners]
    v1 = np.cross(np.cross(c[0], c[1]), np.cross(c[3], c[2]))
    v2 = np.cross(np.cross(c[0], c[3]), np.cross(c[1], c[2]))
    if abs(v1[2]) < 1e-12 or abs(v2[2]) < 1e-12:
        return None
    p = np.array([size[0] / 2.0, size[1] / 2.0])
    f2 = -float(np.dot(v1[:2] / v1[2] - p, v2[:2] / v2[2] - p))
    return float(np.sqrt(f2)) if f2 > 0 else None


def check_sheet(sheet, size, orientation):
    """
    The render-time gate: (ok, why). The sheet must be the artwork's shape to
    ASPECT_TOLERANCE at its recorded focal, and its corners must imply that focal.
    """
    f = float(sheet["focalPx"])
    got = aspect_at(sheet["corners"], size, f)
    want = TARGET[orientation]
    off = got / want - 1.0
    fi = implied_focal(sheet["corners"], size)
    if fi is None or abs(fi / f - 1.0) > FOCAL_TOLERANCE:
        return False, (f"its corners imply a focal of {fi and round(fi)} px, not the recorded "
                       f"{round(f)}: they are not the sheet that was built")
    if abs(off) > ASPECT_TOLERANCE:
        return False, (f"the sheet is {got:.4f}:1, {off * 100:+.1f}% off the artwork's {want:.4f}:1 "
                       f"(limit {ASPECT_TOLERANCE * 100:.0f}%)")
    return True, f"{got:.4f}:1, {off * 100:+.2f}% off {want:.4f}:1"


# ------------------------------------------------------------------ fitting

def fit_edge(gray, p0, p1, reach=10.0, span=(0.08, 0.92), stations=48):
    """
    The straight edge near p0->p1: at each station, the strongest gradient along
    the normal within `reach` px, then a Huber line through those points.
    Returns (point, unit direction, median residual px).
    """
    p0, p1 = np.asarray(p0, float), np.asarray(p1, float)
    d = (p1 - p0) / np.linalg.norm(p1 - p0)
    n = np.array([-d[1], d[0]])
    s = np.arange(-reach, reach + 0.25, 0.25)
    pts = []
    for t in np.linspace(span[0], span[1], stations):
        b = p0 + (p1 - p0) * t
        xy = b[None, :] + s[:, None] * n[None, :]
        v = cv2.remap(gray, xy[:, 0].astype(np.float32)[None], xy[:, 1].astype(np.float32)[None],
                      cv2.INTER_LINEAR)[0]
        k = int(np.argmax(np.abs(np.gradient(v))))
        pts.append(b + s[k] * n)
    pts = np.array(pts, np.float32)
    vx, vy, x0, y0 = cv2.fitLine(pts, cv2.DIST_HUBER, 0, 0.01, 0.01).ravel()
    res = np.abs((pts[:, 0] - x0) * vy - (pts[:, 1] - y0) * vx)
    dirn = np.array([vx, vy], float)
    if np.dot(dirn, d) < 0:
        dirn = -dirn
    return np.array([x0, y0], float), dirn, float(np.median(res))


def _line(p, d):
    return np.cross([p[0], p[1], 1.0], [p[0] + d[0], p[1] + d[1], 1.0])


def _meet(l1, l2):
    x = np.cross(l1, l2)
    return x[:2] / x[2]


def fitted_lines(plate, scene_name):
    gray = cv2.GaussianBlur(cv2.cvtColor(plate, cv2.COLOR_BGR2GRAY).astype(np.float32), (0, 0), 1.0)
    spec = FIT[scene_name]
    near = fit_edge(gray, *spec["near"], reach=10)
    left = fit_edge(gray, *spec["left"], reach=8, span=spec["side_span"])
    right = fit_edge(gray, *spec["right"], reach=8, span=spec["side_span"])
    return near, left, right


def build_sheet(near, left, right, size, f, target):
    """
    Corners TL TR BR BL of the rectangle of shape `target` with the given near
    edge and side lines, square on the table at focal f.
    """
    Ln, Ll, Lr = _line(*near[:2]), _line(*left[:2]), _line(*right[:2])
    BL, BR = _meet(Ln, Ll), _meet(Ln, Lr)
    v2 = np.cross(Ll, Lr)                                   # where the sides meet
    Ki = np.linalg.inv(K_of(size, f))
    A, B = np.array([*BL, 1.0]), np.array([*BR, 1.0])
    w = Ki @ v2
    v1 = ((Ki @ B) @ w) * A - ((Ki @ A) @ w) * B             # on the near line, perpendicular to v2 at f
    up = -left[1] if np.dot(left[1], BL - np.array(left[0])) > 0 else left[1]

    def quad(t):
        TL = BL + up * t
        TR = _meet(np.cross([*TL, 1.0], v1), Lr)
        return [TL.tolist(), TR.tolist(), BR.tolist(), BL.tolist()]

    # Aspect falls as the far edge moves away: bisect on the distance up the left side.
    lo, hi = 10.0, 5000.0
    for _ in range(200):
        mid = (lo + hi) / 2
        if aspect_at(quad(mid), size, f) > target:
            lo = mid
        else:
            hi = mid
    return [[round(x, 3) for x in p] for p in quad((lo + hi) / 2)], v1, v2


# ------------------------------------------------------------------ the plate

def poly_mask(shape, poly, scale=1.0):
    m = np.zeros(shape[:2], np.uint8)
    cv2.fillPoly(m, [np.round(np.array(poly) * scale * 8).astype(np.int32)], 255, lineType=cv2.LINE_AA, shift=3)
    return m


def old_sheet_mask(plate, info):
    """The plate's own sheet: the hull of its fitted mesh, grown to take its contact shadow and rim."""
    q = info["quads"][0]
    pts = np.array(q["mesh"], np.float32).reshape(-1, 2)
    m = np.zeros(plate.shape[:2], np.uint8)
    cv2.fillConvexPoly(m, cv2.convexHull(np.round(pts).astype(np.int32)), 255)
    return cv2.dilate(m, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * SHEET_GROW + 1,) * 2))


SHEET_GROW = 30          # px of the old sheet's rim and shadow taken with it: its shadow reaches ~25 px
TUBE_CLEARANCE = 6       # px the new sheet must stay clear of the tube
GRAIN_BLOCK = 48         # px square: each block of the cleaned area borrows grain from its own nearest clean table


def tube_mask(plate):
    """
    The poster tube, generously: the kraft body found by colour, then the
    rectangle along its axis grown past both ends (the dark caps are not kraft)
    and to either side. An over-estimate is the safe side: this mask is what the
    new sheet must stay clear of and what grain must never be borrowed from.
    """
    hsv = cv2.cvtColor(plate, cv2.COLOR_BGR2HSV)
    kraft = ((hsv[..., 0] > 5) & (hsv[..., 0] < 25) & (hsv[..., 1] > 70) & (hsv[..., 2] > 70)).astype(np.uint8)
    n, lab, st, _ = cv2.connectedComponentsWithStats(kraft)
    out = np.zeros(plate.shape[:2], np.uint8)
    if n < 2:
        return out
    i = 1 + int(np.argmax(st[1:, 4]))
    ys, xs = np.where(lab == i)
    (cx, cy), (w, h), ang = cv2.minAreaRect(np.stack([xs, ys], 1).astype(np.float32))
    if w >= h:
        w, h = w * 1.25 + 40, h + 50
    else:
        w, h = w + 50, h * 1.25 + 40
    cv2.fillConvexPoly(out, np.round(cv2.boxPoints(((cx, cy), (w, h), ang))).astype(np.int32), 255)
    return out


def membrane_fill(img, bad, factor=4, iterations=4000):
    """
    The broad light across a hole: Laplace's equation solved over the hole with
    the surrounding clean table as its boundary (a membrane stretched over it),
    on a grid `factor` times coarser, then brought back up. It meets the table
    at every edge of the hole with the table's own value, so no outline of the
    hole survives, and it carries the plate's light gradient across instead of
    flattening it to a mean. One channel or three.
    """
    if img.ndim == 3:
        return np.dstack([membrane_fill(img[..., i], bad, factor, iterations) for i in range(img.shape[2])])
    h, w = bad.shape
    sw, sh = (w + factor - 1) // factor, (h + factor - 1) // factor
    base = cv2.resize(cv2.GaussianBlur(img.astype(np.float32), (0, 0), factor / 2.0), (sw, sh),
                      interpolation=cv2.INTER_AREA)
    hole = cv2.resize(bad.astype(np.uint8), (sw, sh), interpolation=cv2.INTER_NEAREST) > 0
    hole = cv2.dilate(hole.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
    good = (~hole).astype(np.float32)
    # Start from a broad normalised blur, then relax.
    num = cv2.GaussianBlur(base * good, (0, 0), 30)
    den = cv2.GaussianBlur(good, (0, 0), 30)
    u = np.where(hole, num / np.maximum(den, 1e-9), base).astype(np.float32)
    k = np.array([[0, .25, 0], [.25, 0, .25], [0, .25, 0]], np.float32)
    for _ in range(iterations):
        nb = cv2.filter2D(u, -1, k, borderType=cv2.BORDER_REPLICATE)
        u[hole] = nb[hole]
    return cv2.resize(u, (w, h), interpolation=cv2.INTER_CUBIC)


def clean_plate(plate, region, protect):
    """
    The table where `region` was, and the plate unchanged everywhere else.

    Broad light: membrane_fill, from the table all round the region. Grain: the
    table's own fine texture, borrowed block by block from the nearest clean
    table, scaled to the light it lands in and blended across the overlaps. Feathered by a pixel or two INSIDE the region, so nothing outside it
    moves at all.
    """
    reg = region > 127
    bad = reg | (protect > 127)
    img = plate.astype(np.float32)
    good = (~bad).astype(np.float32)
    low = np.zeros_like(img)
    low = membrane_fill(img, bad)
    hp_sigma = 3.0
    high = img - cv2.GaussianBlur(img, (0, 0), hp_sigma)

    h, w = reg.shape
    # Grain relative to the local light, so borrowed texture keeps the contrast
    # it would have had at the brightness it lands in.
    rel = high / (cv2.GaussianBlur(img, (0, 0), hp_sigma) + 8.0)
    acc = np.zeros_like(img)
    wsum = np.zeros((h, w), np.float32)
    donors = []
    # In overlapping blocks, each from the nearest offset that lands the whole
    # block on clean table (no one stretch of table is as big as the landscape
    # band), blended across the overlaps so no block edge shows.
    B, step = GRAIN_BLOCK, GRAIN_BLOCK // 2
    tent = np.minimum(np.arange(B) + 1, B - np.arange(B)).astype(np.float32)
    win = np.outer(tent, tent)
    ry, rx = np.where(reg)
    for y0 in range(int(ry.min()) - step, int(ry.max()) + 1, step):
        for x0 in range(int(rx.min()) - step, int(rx.max()) + 1, step):
            ya, xa = max(y0, 0), max(x0, 0)
            yb, xb = min(y0 + B, h), min(x0 + B, w)
            if yb <= ya or xb <= xa or not reg[ya:yb, xa:xb].any():
                continue
            ys, xs = np.mgrid[ya:yb, xa:xb]
            ys, xs = ys.ravel(), xs.ravel()
            best = None
            for dist in range(B, 1200, 4):
                for ang in np.linspace(0, 2 * np.pi, 72, endpoint=False):
                    dx, dy = int(round(dist * np.cos(ang))), int(round(dist * np.sin(ang)))
                    sx, sy = xs + dx, ys + dy
                    if sx.min() < 0 or sy.min() < 0 or sx.max() >= w or sy.max() >= h:
                        continue
                    if bad[sy, sx].any():
                        continue
                    best = (dx, dy)
                    break
                if best:
                    break
            if best is None:
                raise RuntimeError(f"no clean table to borrow grain from for the block at {x0},{y0}")
            wt = win[ya - y0:yb - y0, xa - x0:xb - x0]
            acc[ya:yb, xa:xb] += rel[ya + best[1]:yb + best[1], xa + best[0]:xb + best[0]] * wt[..., None]
            wsum[ya:yb, xa:xb] += wt
            donors.append(best)
    grain = acc / np.maximum(wsum, 1e-6)[..., None] * (low + 8.0)
    best = donors
    fill = low + grain

    a = cv2.GaussianBlur(cv2.erode(region, np.ones((3, 3), np.uint8)).astype(np.float32) / 255.0, (0, 0), 1.0)
    a = np.where(reg, a, 0.0)[..., None]
    out = img * (1 - a) + fill * a
    return np.clip(out, 0, 255).astype(np.uint8), best


# ------------------------------------------------------------------ build / measure

def measure(scene_name, plate, info):
    size = (plate.shape[1], plate.shape[0])
    q = info["quads"][0]
    import rect_aspect as RA
    rows = []
    for label, c in (("September corners", q["corners"]), ("refined", q.get("cornersRefined") or q["corners"])):
        est = RA.estimate(c, size)
        rows.append((label, est["aspect"], est["focal"], est["spread"], aspect_at(c, size, focal_px(size[0]))))
    near, left, right = fitted_lines(plate, scene_name)
    Ln, Ll, Lr = _line(*near[:2]), _line(*left[:2]), _line(*right[:2])
    return rows, {"near": near, "left": left, "right": right}


def table_light(plate, exclude, sigma=60.0):
    """
    The plate's light on the table, as a gain about 1: the table's value channel,
    blurred broadly with the sheets and the tube left out (normalised
    convolution), divided by its mean over the region the caller cares about.
    """
    v = cv2.cvtColor(plate, cv2.COLOR_BGR2HSV)[..., 2].astype(np.float32)
    good = (exclude <= 127).astype(np.float32)
    num = cv2.GaussianBlur(v * good, (0, 0), sigma)
    den = cv2.GaussianBlur(good, (0, 0), sigma)
    return num / np.maximum(den, 1e-6)


def sheet_light(plate, exclude, sheet):
    """
    The plate's light where the sheet lies, as a gain of at most 1: the table's
    brightness (HSV value) with every sheet and the tube left out, carried
    across them by the same membrane as the cleaning, then divided by its
    brightest (99th percentile) over the new sheet. The artwork is shown as it
    is where the light is strongest and falls off with the table everywhere
    else; it is never brightened, so its whites cannot burn out.
    """
    v = cv2.cvtColor(plate, cv2.COLOR_BGR2HSV)[..., 2].astype(np.float32)
    bad = cv2.dilate(exclude, np.ones((9, 9), np.uint8)) > 127
    lit = membrane_fill(v, bad)
    lit = cv2.GaussianBlur(lit, (0, 0), 25)
    inside = sheet > 127
    top = float(np.percentile(lit[inside], 99))
    return np.clip(lit / max(top, 1e-6), LIGHT_CLIP[0], LIGHT_CLIP[1]).astype(np.float32)


# ------------------------------------------------------------------ the render

LIGHT_CLIP = (0.3, 1.0)
LIGHT_GAIN = 0.7           # how much of the table's fall-off reaches the artwork: about 0.6x in the darkest corner
SHADOW = (                 # (blur sigma px, offset (x, y) px, strength), at plate scale
    (1.2, (0.0, 0.6), 0.35),   # where paper meets table
    (5.0, (0.0, 2.5), 0.30),   # the soft fall-off under its edge
)


def scaled(corners, k):
    return [[x * k for x in p] for p in corners]


def compose_sheet(art, plate, light, corners, out_long, coverage, prepare_art, warp_quad):
    """
    The artwork on the sheet, at the output size.

    The cleaned plate is brought up to out_long; the sheet's coverage is drawn
    at that size, supersampled (no jagged edge, no binary mask); the contact
    shadow darkens only table, outside the sheet; the artwork is warped by its
    own homography and lit by the table's light. Returns (image, alpha).
    """
    h0, w0 = plate.shape[:2]
    k = out_long / max(h0, w0)
    W, H = round(w0 * k), round(h0 * k)
    base = cv2.resize(plate, (W, H), interpolation=cv2.INTER_LANCZOS4).astype(np.float32)
    c = scaled(corners, k)
    a = coverage(c, (H, W))
    dark = np.zeros((H, W), np.float32)
    for sigma, (ox, oy), strength in SHADOW:
        m = np.float32([[1, 0, ox * k], [0, 1, oy * k]])
        sh = cv2.warpAffine(a, m, (W, H))
        dark = np.maximum(dark, strength * cv2.GaussianBlur(sh, (0, 0), sigma * k))
    base *= (1.0 - dark * (1.0 - a))[..., None]
    art = prepare_art(art, c)
    warped, _ = warp_quad(art, c, (H, W))
    lt = cv2.resize(light, (W, H), interpolation=cv2.INTER_LINEAR)
    if LIGHT_GAIN != 1.0:
        lt = 1.0 + (lt - 1.0) * LIGHT_GAIN
    lit = warped.astype(np.float32) * lt[..., None]
    out = base * (1 - a[..., None]) + lit * a[..., None]
    return np.clip(out, 0, 255).astype(np.uint8), a


def fit_to_sheet(art, aspect, tolerance=ASPECT_TOLERANCE):
    """
    The artwork, at the sheet's shape. Within tolerance it is used as it is (a
    stretch of under 2% is not visible); beyond that the centre is cropped to
    the sheet's shape, so the picture is never squashed. Returns (art, cropped?).
    """
    h, w = art.shape[:2]
    have = w / float(h)
    if abs(have / aspect - 1.0) <= tolerance:
        return art, False
    if have > aspect:
        nw = round(h * aspect)
        x0 = (w - nw) // 2
        return art[:, x0:x0 + nw], True
    nh = round(w / aspect)
    y0 = (h - nh) // 2
    return art[y0:y0 + nh], True


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--scenes-dir", default=None)
    ap.add_argument("--corners", default=os.path.join(HERE, "scenes.json"))
    ap.add_argument("--build", action="store_true", help="write the cleaned plates and the sheets into scenes.json")
    ap.add_argument("--debug-dir", default=None, help="write overlays of the fit and the new sheet here")
    args = ap.parse_args()
    import render as R
    scenes_dir = args.scenes_dir or R.DEFAULT_SCENES
    data = json.load(open(args.corners, encoding="utf-8"))
    report = {}
    for scene_name, orientation in (("poster-portrait", "portrait"), ("poster-landscape", "landscape")):
        info = data[scene_name]
        plate = cv2.imread(os.path.join(scenes_dir, scene_name + ".png"))
        size = (plate.shape[1], plate.shape[0])
        f = focal_px(size[0])
        rows, lines = measure(scene_name, plate, info)
        corners, v1, v2 = build_sheet(lines["near"], lines["left"], lines["right"], size, f, TARGET[orientation])
        new = poly_mask(plate.shape, corners)
        old = old_sheet_mask(plate, info)
        tube = tube_mask(plate)
        clear = cv2.dilate(tube, np.ones((2 * TUBE_CLEARANCE + 1,) * 2, np.uint8))
        overlap = int(((new > 0) & (clear > 0)).sum())
        in_frame = all(0 <= p[0] <= size[0] and 0 <= p[1] <= size[1] for p in corners)
        # Everything of the old sheet that the new one does not cover OUTRIGHT:
        # a pixel the new sheet only partly covers shows the plate through its
        # antialiased edge, and that must be table, not the old artwork.
        region = ((old > 0) & (new < 250)).astype(np.uint8) * 255
        r = {
            "orientation": orientation,
            "artwork": round(TARGET[orientation], 4),
            "focalAssumedPx": round(f, 1), "focalAssumedMm35": FOCAL_MM_35,
            "before": [{"corners": lab, "vpAspect": a and round(a, 4), "vpFocalPx": fo and round(fo, 1),
                        "vpFocalMm35": fo and round(fo * FRAME_MM_35 / size[0], 1), "jitterSpread": s and round(s, 4),
                        "aspectAt50mm": round(a50, 4)} for lab, a, fo, s, a50 in rows],
            "fitResidualPx": {k: round(v[2], 2) for k, v in lines.items()},
            "sheet": corners,
            "after": {"aspectAtFocal": round(aspect_at(corners, size, f), 4),
                      "vpFocalPx": round(implied_focal(corners, size) or 0, 1)},
            "tubeOverlapPx": overlap, "inFrame": bool(in_frame),
            "cleanedPx": int((region > 0).sum()),
        }
        report[scene_name] = r
        if args.debug_dir:
            os.makedirs(args.debug_dir, exist_ok=True)
            o = plate.copy()
            for nm, (p, d, _) in lines.items():
                cv2.line(o, tuple(int(x) for x in p - d * 2000), tuple(int(x) for x in p + d * 2000), (0, 255, 255), 1)
            cv2.polylines(o, [np.round(np.array(corners)).astype(np.int32)], True, (0, 255, 0), 2)
            cv2.drawContours(o, cv2.findContours(clear, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)[0], -1, (255, 0, 255), 1)
            cv2.imwrite(os.path.join(args.debug_dir, scene_name + "-fit.png"), o)
        if args.build:
            if overlap:
                raise SystemExit(f"{scene_name}: the new sheet overlaps the tube by {overlap} px")
            full = ((new >= 250).astype(np.uint8) * 255)
            cleaned, donor = clean_plate(plate, region, cv2.bitwise_or(tube, full))
            changed = np.any(cleaned != plate, axis=2)
            r["changedOutsideRegionPx"] = int((changed & (region == 0)).sum())
            if r["changedOutsideRegionPx"]:
                raise SystemExit(f"{scene_name}: cleaning changed pixels outside the cleaned area")
            light = sheet_light(plate, cv2.bitwise_or(cv2.bitwise_or(old, new), tube), new)
            cv2.imwrite(os.path.join(scenes_dir, scene_name + PLATE_SUFFIX + LIGHT_SUFFIX),
                        np.clip(light * 32768.0, 0, 65535).astype(np.uint16))
            r["lightRange"] = [round(float(light[new > 127].min()), 3), round(float(light[new > 127].max()), 3)]
            out = os.path.join(scenes_dir, scene_name + PLATE_SUFFIX + ".png")
            cv2.imwrite(out, cleaned)
            r["plate"] = os.path.basename(out)
            r["grainFrom"] = donor
            q = info["quads"][0]
            q.pop("acceptedAspect", None)
            q["sheet"] = {
                "corners": corners,
                "focalPx": round(f, 3),
                "focalMm35": FOCAL_MM_35,
                "aspect": round(TARGET[orientation], 6),
                "plate": scene_name + PLATE_SUFFIX + ".png",
                "light": scene_name + PLATE_SUFFIX + LIGHT_SUFFIX,
                "builtBy": "tools/mockup/poster_sheet.py --build",
            }
    if args.build:
        with open(args.corners, "w", encoding="utf-8", newline="\n") as fh:
            json.dump(data, fh, indent=2)
            fh.write("\n")
    print(json.dumps(report, indent=1, default=lambda o: o.tolist() if hasattr(o, "tolist") else str(o)))


if __name__ == "__main__":
    main()
