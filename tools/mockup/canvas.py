"""
A stretched canvas in a photographed scene: the front AND the wrapped sides,
both taken from the product's own print file.

    python tools/mockup/canvas.py --spec job.json

job.json:
    {
      "scene": "studio-portrait",              # a key of scenes.json
      "out": "C:/.../studio.jpg",
      "faces": {                               # one per quad in the scene
        "standard-18mm":        {"print": "C:/.../standard.png", "wrapPx": 450, "depthPx": 212.6},
        "premium-gallery-38mm": {"print": "C:/.../gallery.png",  "wrapPx": 750, "depthPx": 448.8}
      },
      "crops": "C:/.../"                       # optional: corner + side close-ups
    }

Prints the report as JSON on stdout and exits 1 when any check fails. A failed
render is still written (so it can be looked at) but the report says FAIL and
the caller must not ship it.

-- where this came from, and what it does NOT bring back ---------------------

The September attempt (tag archive/mockup-room-studio-attempt, commit 996e848)
found and fixed four faults; its geometry is sound and is reused here:

  1. ALIASED EDGES      everything is composited at output size, and every
                        alpha is coverage() -- the polygon rasterised 8x finer
                        and averaged down. No binary mask reaches the composite.
  2. ARTWORK ALIASING   prepare_art reduces with INTER_AREA before the warp.
  3. SHARED CORNERS     sides.py: a side panel's inner edge IS the face's two
                        corners (taken, not measured); only the outer edge is
                        measured from the scene.
  4. HALO               a side's alpha is its polygon's coverage, zero outside
                        it, so nothing past the shape is touched.

What it does NOT bring back is the thing that made a side a guess: the side
was the keyed pink, recoloured to one flat "prominent" colour picked out of the
artwork (edge_colour.py) or typed into edgeColour. Here the side is the real
band of the print file next to the fold -- what the canvas shows when it is
stretched -- warped onto the panel and lit by the scene's own light on the pink.
No colour is chosen anywhere.

The attempt also left an OUTSTANDING fault: 23 single keyed-pink pixels at
canvas corners, past where the mitre stopped. Those are now found exactly (the
keyed mask minus everything drawn) and filled from the painted panel beside
them; the count is in the report and capped (COVER_MAX), so a scene whose
geometry has drifted fails instead of being patched over.
"""
import argparse
import json
import os
import sys

import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import render as R  # noqa: E402  (quad_of, load_shading, fit_long_side, _intersect)
import scene_guard  # noqa: E402
import sides as SD  # noqa: E402

DEFAULT_SCENES = R.DEFAULT_SCENES
CORNERS = os.path.join(HERE, "scenes.json")
SHADING = os.path.join(HERE, "shading")
EDGES = os.path.join(HERE, "edges")
OUT_LONG_SIDE = R.OUT_LONG_SIDE
JPEG_QUALITY = R.JPEG_QUALITY

COVERAGE_SS = 8
ART_HEADROOM = 1.5
FAR_SIDE_OVERLAP_PX = 2
INNER_SHADOW_PX = 6
INNER_SHADOW_STRENGTH = 0.18
FACE_SHADING_GAIN = 1.6
# The side's light is read off the placeholder's pink. That pink is a saturated
# hot pink whose brightest channel is full-scale under full light, so HSV value
# over 255 is the light falling on the side. Clipped, because a specular rim
# reads as more than full light and a deep shadow as almost none.
SIDE_LIGHT_CLIP = (0.30, 1.10)
SIDE_LIGHT_BLUR = 5
# Keyed pixels left over once everything is drawn are only acceptable as a
# sliver along what was drawn: the keyed rim a pixel past the measured outer
# line. One further from the geometry than this means the geometry no longer
# matches the photograph, and the render fails rather than being patched.
COVER_MAX_DIST = 4.0   # room-landscape's top-left corner wedge is 3.6
# The scene's shading maps were measured off the placeholder picture's own
# luminance, so at full resolution they carry that picture: Cats On Crack art
# ghosting through every product. Only the broad light is kept -- a blur of this
# fraction of the face's short side.
SHADING_LOWPASS = 0.10

# verify thresholds (from the archived verifiers; see verify_canvas.py)
JUNCTION_TOLERANCE = 0.5
OUTSIDE_BAND = 4
OUTSIDE_TOLERANCE = 3
AA_MAX_RESIDUAL = 0.20

SIDES = SD.SIDES  # top right bottom left


# -------------------------------------------------------------- coverage etc.

def coverage(poly, shape, ss=COVERAGE_SS):
    """Fraction of each pixel the polygon covers (996e848, unchanged)."""
    h, w = shape[:2]
    out = np.zeros((h, w), np.float32)
    p = np.asarray(poly, np.float64)
    x0 = max(0, int(np.floor(p[:, 0].min())) - 1)
    y0 = max(0, int(np.floor(p[:, 1].min())) - 1)
    x1 = min(w, int(np.ceil(p[:, 0].max())) + 2)
    y1 = min(h, int(np.ceil(p[:, 1].max())) + 2)
    if x1 <= x0 or y1 <= y0:
        return out
    bw, bh = x1 - x0, y1 - y0
    big = np.zeros((bh * ss, bw * ss), np.uint8)
    pts = np.round((p - [x0, y0]) * ss * 4).astype(np.int32)
    cv2.fillPoly(big, [pts], 255, lineType=cv2.LINE_8, shift=2)
    out[y0:y1, x0:x1] = cv2.resize(big, (bw, bh), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0
    return out


def prepare_art(art, corners):
    """INTER_AREA down to ART_HEADROOM x the longest projected side (996e848)."""
    c = [np.asarray(p, float) for p in corners]
    longest = max(float(np.linalg.norm(c[(i + 1) % 4] - c[i])) for i in range(4))
    want, have = longest * ART_HEADROOM, max(art.shape[0], art.shape[1])
    if want <= 0 or have <= want:
        return art
    k = want / have
    return cv2.resize(art, (max(1, round(art.shape[1] * k)), max(1, round(art.shape[0] * k))),
                      interpolation=cv2.INTER_AREA)


def inner_shadow_soft(alpha, depth=INNER_SHADOW_PX, strength=INNER_SHADOW_STRENGTH):
    if depth <= 0 or not alpha.any():
        return None
    k = 2 * int(depth) + 1
    ramp = np.clip((cv2.blur(alpha, (k, k)) - 0.5) * 2.0, 0.0, 1.0)
    return 1.0 - strength * (1.0 - ramp)


def warp_quad(img, corners, shape, interp=cv2.INTER_LANCZOS4):
    """img's four corners onto `corners` (TL TR BR BL, or a side's a b b' a')."""
    h, w = shape[:2]
    src = np.array([[0, 0], [img.shape[1], 0], [img.shape[1], img.shape[0]], [0, img.shape[0]]], np.float32)
    m = cv2.getPerspectiveTransform(src, np.array(corners, np.float32))
    # REPLICATE: the coverage feather and the far-side overlap sample just
    # outside the image, and a constant border there drew a black rim (8b97c75).
    return cv2.warpPerspective(img, m, (w, h), flags=interp, borderMode=cv2.BORDER_REPLICATE), m


def face_poly(quad, panels):
    """The quad, grown FAR_SIDE_OVERLAP_PX only on sides with no panel (996e848)."""
    quad = [np.asarray(p, float) for p in quad]
    lines = []
    for i in range(4):
        a, b = quad[i], quad[(i + 1) % 4]
        grow = 0.0 if i in panels else float(FAR_SIDE_OVERLAP_PX)
        n = SD.outward_normal(a, b)
        lines.append((a + n * grow, b + n * grow))
    out = []
    for i in range(4):
        prev, cur = lines[(i - 1) % 4], lines[i]
        p = R._intersect(prev[0], prev[1], cur[0], cur[1])
        out.append(list(p) if p else list(quad[i]))
    return out


def drawn_panel(poly, g, i):
    """
    The panel as painted: its ends carried out to where the face is painted.

    face_poly grows the face FAR_SIDE_OVERLAP_PX past every edge with no panel,
    so the painted face's corner sits that far along this side's own line past
    the quad corner the panel is built from. Painting the panel from the quad
    corner left a step of that size where the side's end meets the face's
    bottom (or top) edge -- the notch at the room canvas's bottom-left. Both
    ends of the panel move by the same vector as its inner corner, so the cap
    keeps its measured angle and the shared edge stays on the same line. The
    geometry the checks read (g["panels"]) is not changed.
    """
    q, f = g["quad"], g["face"]
    da = np.asarray(f[i], float) - np.asarray(q[i], float)
    db = np.asarray(f[(i + 1) % 4], float) - np.asarray(q[(i + 1) % 4], float)
    a, b, b2, a2 = (np.asarray(p, float) for p in poly)
    return [list(a + da), list(b + db), list(b2 + db), list(a2 + da)]


# -------------------------------------------------------------- the print file

def face_of(print_img, wrap):
    """The front face of a print file: the file less its wrap on every side."""
    h, w = print_img.shape[:2]
    return print_img[wrap:h - wrap, wrap:w - wrap]


def band_of(print_img, wrap, depth, side):
    """
    What the canvas shows on one side: the `depth` pixels of wrap next to the fold.

    Returned as a texture whose ROW 0 is the fold and whose columns run from the
    side's corner a to corner b, the same order sides.py builds its panel in
    ([a, b, b', a'] with a->b along the face in TL TR BR BL order). Row k is k
    pixels out from the fold, so the texture maps onto the panel as a plain
    four-corner warp.
    """
    h, w = print_img.shape[:2]
    d = int(round(depth))
    if d < 1 or d > wrap:
        raise ValueError(f"depth {depth} px is not within the {wrap} px wrap")
    L, Rt, T, B = wrap, w - wrap, wrap, h - wrap
    if side == 0:      # top: a=TL b=TR, outward is up
        tex = print_img[T - d:T, L:Rt][::-1]
    elif side == 1:    # right: a=TR b=BR, along = down, outward = right
        tex = np.transpose(print_img[T:B, Rt:Rt + d], (1, 0, 2))
    elif side == 2:    # bottom: a=BR b=BL, along = leftward, outward = down
        tex = print_img[B:B + d, L:Rt][:, ::-1]
    elif side == 3:    # left: a=BL b=TL, along = upward, outward = left
        tex = np.transpose(print_img[T:B, L - d:L][::-1, ::-1], (1, 0, 2))
    else:
        raise ValueError(side)
    return np.ascontiguousarray(tex)


# -------------------------------------------------------------- composite

def side_light(plate, alpha):
    """The scene's light on a side: the pink's HSV value / 255, read only inside the panel."""
    v = cv2.cvtColor(plate, cv2.COLOR_BGR2HSV)[..., 2].astype(np.float32) / 255.0
    m = (alpha > 0.5).astype(np.float32)
    k = (SIDE_LIGHT_BLUR, SIDE_LIGHT_BLUR)
    num, den = cv2.blur(v * m, k), cv2.blur(m, k)
    light = np.where(den > 1e-3, num / np.maximum(den, 1e-3), 1.0)
    return np.clip(light, *SIDE_LIGHT_CLIP)


def paint_side(base, plate, poly, tex, lit=True):
    """The print band, warped onto the panel, lit by the scene, inside its own coverage."""
    alpha = coverage(poly, base.shape)
    if not (alpha > 0).any():
        return base, alpha
    warped, _ = warp_quad(tex, poly, base.shape)
    light = side_light(plate, alpha) if lit else np.ones(alpha.shape, np.float32)
    hsv = cv2.cvtColor(warped, cv2.COLOR_BGR2HSV).astype(np.float32)
    # Value only, so the print's hue survives being lit (996e848's cyan lesson).
    hsv[..., 2] = np.clip(hsv[..., 2] * light, 0, 255)
    lit = cv2.cvtColor(hsv.astype(np.uint8), cv2.COLOR_HSV2BGR).astype(np.float32)
    out = base.astype(np.float32) * (1 - alpha[..., None]) + lit * alpha[..., None]
    return out.astype(np.uint8), alpha


def geometry(scene, edge, info):
    """Per quad: the face quad, the panels sides.py builds against it, and the face polygon."""
    out = []
    for q in info["quads"]:
        quad = R.quad_of(q)
        panels = SD.polys(scene, edge, quad, as_built=False)
        out.append({"name": q["name"], "quad": quad, "panels": panels, "face": face_poly(quad, panels)})
    return out


def up(points, k):
    return [[p[0] * k, p[1] * k] for p in points]


def compose(scene_name, info, scene, edge, prints, shading_dir=SHADING, fill=True, lit=True):
    """
    One finished canvas scene at output resolution.

    prints: {quad name: {"img": BGR print file, "wrapPx": int, "depthPx": float}}
    Returns (composite, plate, geom, drawn alpha, residual keyed mask) -- the
    mask is the keyed pink nothing reached, already filled in the composite.
    """
    plate = R.fit_long_side(scene, OUT_LONG_SIDE)
    k = plate.shape[1] / float(scene.shape[1])
    geom = geometry(scene, edge, info)
    composed = plate.copy()
    drawn = np.zeros(plate.shape[:2], np.float32)

    for g in geom:
        p = prints[g["name"]]
        art = face_of(p["img"], p["wrapPx"])
        quad = up(g["quad"], k)
        alpha = coverage(up(g["face"], k), plate.shape)
        art = prepare_art(art, quad)
        warped, m = warp_quad(art, quad, plate.shape)
        sh = R.load_shading(shading_dir, f"{scene_name}__{g['name']}") if lit else None
        if sh is not None:
            sigma = SHADING_LOWPASS * min(sh.shape[:2])
            sh = cv2.GaussianBlur(sh, (0, 0), sigmaX=sigma, sigmaY=sigma, borderType=cv2.BORDER_REFLECT)
            sh = cv2.resize(sh, (art.shape[1], art.shape[0]), interpolation=cv2.INTER_LINEAR)
            sh = cv2.warpPerspective(sh, m, (plate.shape[1], plate.shape[0]), flags=cv2.INTER_LINEAR,
                                     borderMode=cv2.BORDER_REPLICATE)
            sh = 1.0 + (sh - 1.0) * FACE_SHADING_GAIN
            warped = np.clip(warped.astype(np.float32) * sh[..., None], 0, 255).astype(np.uint8)
        shadow = inner_shadow_soft(alpha)
        if shadow is not None:
            warped = np.clip(warped.astype(np.float32) * shadow[..., None], 0, 255).astype(np.uint8)
        composed = (composed.astype(np.float32) * (1 - alpha[..., None])
                    + warped.astype(np.float32) * alpha[..., None]).astype(np.uint8)
        drawn = np.maximum(drawn, alpha)

    # Sides after faces: the panel's coverage decides the shared edge.
    for g in geom:
        p = prints[g["name"]]
        for i, poly in g["panels"].items():
            tex = band_of(p["img"], p["wrapPx"], p["depthPx"], i)
            composed, a = paint_side(composed, plate, up(drawn_panel(poly, g, i), k), tex, lit=lit)
            drawn = np.maximum(drawn, a)

    # The keyed pink the geometry did not reach (the attempt's 23 corner pixels).
    left = np.zeros(plate.shape[:2], bool)
    if edge is not None and edge.any():
        ek = cv2.resize(edge, (plate.shape[1], plate.shape[0]), interpolation=cv2.INTER_LINEAR) > 127
        left = ek & (drawn < 0.5)
        if left.any() and fill:
            composed = cv2.inpaint(composed, left.astype(np.uint8) * 255, 3, cv2.INPAINT_TELEA)
            drawn = np.maximum(drawn, left.astype(np.float32))
    return composed, plate, geom, drawn, left


# -------------------------------------------------------------- checks

def check_junctions(geom):
    """verify-junctions: every panel's inner corners ARE the face's corners (<= 0.5 px)."""
    worst, bad, n = 0.0, [], 0
    for g in geom:
        for i, poly in g["panels"].items():
            for kk, corner in ((0, i), (1, (i + 1) % 4)):
                d = float(np.linalg.norm(np.array(poly[kk], float) - np.array(g["quad"][corner], float)))
                n += 1
                worst = max(worst, d)
                if d > JUNCTION_TOLERANCE:
                    bad.append(f"{g['name']} {SIDES[i]} panel / {SIDES[corner]} corner {d:.2f}px")
    return {"name": "junctions", "ok": not bad, "checked": n, "worst": round(worst, 3), "bad": bad}


def check_outside(composed, plate, drawn):
    """verify-outside: in a band just outside everything drawn, the photograph is untouched."""
    d8 = (drawn > 0).astype(np.uint8) * 255
    band = cv2.bitwise_and(cv2.dilate(d8, np.ones((2 * OUTSIDE_BAND + 1,) * 2, np.uint8)), cv2.bitwise_not(d8))
    diff = np.max(np.abs(composed.astype(np.int16) - plate.astype(np.int16)), axis=2)
    hit = (band > 0) & (diff > OUTSIDE_TOLERANCE)
    worst = int(diff[band > 0].max()) if (band > 0).any() else 0
    return {"name": "outside", "ok": int(hit.sum()) == 0, "touched": int(hit.sum()),
            "band": int((band > 0).sum()), "worst": worst}


def _crossing(profile, level):
    for i in range(len(profile) - 1):
        a, b = profile[i], profile[i + 1]
        if (a - level) * (b - level) <= 0 and a != b:
            return i + (level - a) / (b - a)
    return None


def _edge_residual(alpha, a, b, stations=90, reach=6):
    """Residual of the 50% crossing about a straight fit, walked along an image axis (verify-aa)."""
    a, b = np.asarray(a, float), np.asarray(b, float)
    d = b - a
    horizontal = abs(d[0]) >= abs(d[1])
    us, pos = [], []
    for t in np.linspace(0.12, 0.88, stations):
        base = a + d * t
        fixed = int(round(base[0] if horizontal else base[1]))
        start = int(round(base[1] if horizontal else base[0])) - reach
        prof = []
        for j in range(2 * reach + 1):
            v = start + j
            xi, yi = (fixed, v) if horizontal else (v, fixed)
            ok = 0 <= xi < alpha.shape[1] and 0 <= yi < alpha.shape[0]
            prof.append(float(alpha[yi, xi]) if ok else 0.0)
        prof = np.array(prof)
        flipped = float(np.median(prof[:3])) > float(np.median(prof[-3:]))
        if flipped:
            prof = prof[::-1]
        inside = float(np.median(prof[-3:]))
        if inside < 20:
            continue
        c = _crossing(list(prof), inside * 0.5)
        if c is None:
            continue
        if flipped:
            c = (2 * reach) - c
        us.append(float(fixed))
        pos.append(float(start) + c)
    if len(us) < stations // 3:
        return None, 0.0
    us, pos = np.array(us), np.array(pos)
    m, c0 = np.polyfit(us, pos, 1)
    return float(np.std(pos - (m * us + c0))), float(pos.max() - pos.min())


def flat_prints(prints, value):
    return {k: {**p, "img": np.full_like(p["img"], value)} for k, p in prints.items()}


def check_aa(scene_name, info, scene, edge, prints, shading_dir=SHADING):
    """
    verify-aa: composite twice with flat prints (40 and 210); the difference is the
    coverage times a smooth light term, the scene cancels, and every sloping edge's
    50% crossing must walk smoothly (residual < 0.20 px; a staircase reads 0.289).
    Faces AND side panels' outer edges are tested.
    """
    # Unfilled and unlit: the sliver fill is not coverage, and the scene's light on
    # a side can fall from full to half within the rim's last few pixels -- a real
    # shadow, which moves a 50% crossing as surely as a staircase does. The probe
    # measures coverage, so it is given the same geometry and alphas without it.
    lo, *_ = compose(scene_name, info, scene, edge, flat_prints(prints, 40), shading_dir, fill=False, lit=False)
    hi, plate, geom, _, _ = compose(scene_name, info, scene, edge, flat_prints(prints, 210), shading_dir,
                                    fill=False, lit=False)
    alpha = cv2.cvtColor(hi, cv2.COLOR_BGR2GRAY).astype(np.float32) - cv2.cvtColor(lo, cv2.COLOR_BGR2GRAY).astype(np.float32)
    k = plate.shape[1] / float(scene.shape[1])
    edges = []
    for g in geom:
        q = up(g["quad"], k)
        for i in range(4):
            if i not in g["panels"]:
                edges.append((f"{g['name']} face {SIDES[i]}", q[i], q[(i + 1) % 4]))
        for i, poly in g["panels"].items():
            p = up(drawn_panel(poly, g, i), k)
            edges.append((f"{g['name']} {SIDES[i]} side outer", p[2], p[3]))
    tested, bad, worst, untestable = 0, [], 0.0, 0
    for label, a, b in edges:
        std, trav = _edge_residual(alpha, a, b)
        if std is None or trav < 1.5:
            untestable += 1
            continue
        tested += 1
        worst = max(worst, std)
        if std > AA_MAX_RESIDUAL:
            bad.append(f"{label} residual {std:.3f}")
    return {"name": "aa", "ok": not bad, "tested": tested, "untestable": untestable,
            "worst": round(worst, 3), "bad": bad}


def check_covered(left, drawn_before_fill):
    """
    verify-covered: no keyed pink is left showing, and what had to be filled was a
    sliver against the drawn geometry, not a region the geometry missed.
    """
    n = int(left.sum())
    if not n:
        return {"name": "covered", "ok": True, "filledPx": 0, "furthest": 0.0}
    dist = cv2.distanceTransform((drawn_before_fill < 0.5).astype(np.uint8), cv2.DIST_L2, 5)
    far = float(dist[left].max())
    return {"name": "covered", "ok": far <= COVER_MAX_DIST, "filledPx": n, "furthest": round(far, 2),
            "maxDist": COVER_MAX_DIST}


# -------------------------------------------------------------- crops

def close_ups(composed, plate_k, geom, out_dir, prefix):
    """A corner and a side, 4x nearest-neighbour so the pixels are the pixels."""
    best = None
    for g in geom:
        for i, poly in g["panels"].items():
            p = np.array(up(poly, plate_k))
            area = cv2.contourArea(p.astype(np.float32))
            if best is None or area > best[0]:
                best = (area, p)
    if best is None:
        return {}
    p = best[1]
    h, w = composed.shape[:2]

    def crop(cx, cy, rw, rh):
        x0, y0 = int(max(0, min(w - rw, cx - rw / 2))), int(max(0, min(h - rh, cy - rh / 2)))
        c = composed[y0:y0 + rh, x0:x0 + rw]
        return cv2.resize(c, (c.shape[1] * 4, c.shape[0] * 4), interpolation=cv2.INTER_NEAREST)

    corner = crop(p[0][0], p[0][1], 140, 140)
    mid = (p[0] + p[1] + p[2] + p[3]) / 4.0
    side = crop(mid[0], mid[1], 160, 160)
    files = {}
    for name, img in (("corner", corner), ("side", side)):
        f = os.path.join(out_dir, f"{prefix}-{name}.png")
        cv2.imwrite(f, img)
        files[name] = f
    return files


# -------------------------------------------------------------- main

def run(spec, scenes_dir=DEFAULT_SCENES, corners=CORNERS, edges_dir=EDGES, shading_dir=SHADING):
    data = json.load(open(corners, encoding="utf-8"))
    scene_guard.require(scenes_dir, data)
    name = spec["scene"]
    info = data[name]
    scene = cv2.imread(os.path.join(scenes_dir, name + ".png"))
    edge = cv2.imread(os.path.join(edges_dir, name + ".png"), cv2.IMREAD_GRAYSCALE)
    if scene is None or edge is None:
        raise SystemExit(f"cannot read the scene or its edge mask for {name}")
    names = [q["name"] for q in info["quads"]]
    missing = [n for n in names if n not in spec["faces"]]
    if missing:
        raise SystemExit(f"{name} has quads {names}; no print given for {missing}")
    prints = {}
    for qn in names:
        f = spec["faces"][qn]
        img = cv2.imread(f["print"], cv2.IMREAD_COLOR)
        if img is None:
            raise SystemExit(f"cannot read print file {f['print']}")
        prints[qn] = {"img": img, "wrapPx": int(f["wrapPx"]), "depthPx": float(f["depthPx"])}

    composed, plate, geom, drawn, left = compose(name, info, scene, edge, prints, shading_dir)
    before = np.where(left, 0.0, drawn).astype(np.float32)
    checks = [check_junctions(geom), check_outside(composed, plate, drawn),
              check_aa(name, info, scene, edge, prints, shading_dir), check_covered(left, before)]
    os.makedirs(os.path.dirname(os.path.abspath(spec["out"])), exist_ok=True)
    cv2.imwrite(spec["out"], composed, [cv2.IMWRITE_JPEG_QUALITY, JPEG_QUALITY])
    k = plate.shape[1] / float(scene.shape[1])
    crops = close_ups(composed, k, geom, spec["crops"], os.path.splitext(os.path.basename(spec["out"]))[0]) \
        if spec.get("crops") else {}
    return {
        "scene": name, "out": spec["out"], "size": [composed.shape[1], composed.shape[0]],
        "ok": all(c["ok"] for c in checks), "checks": checks, "crops": crops,
        "sides": {g["name"]: [SIDES[i] for i in sorted(g["panels"])] for g in geom},
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[1])
    ap.add_argument("--spec", required=True)
    ap.add_argument("--scenes-dir", default=DEFAULT_SCENES)
    a = ap.parse_args()
    spec = json.load(open(a.spec, encoding="utf-8"))
    rep = run(spec, scenes_dir=a.scenes_dir)
    print(json.dumps(rep))
    return 0 if rep["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
