"""
Warp a product's artwork into every mockup scene.

    python tools/mockup/render.py --slug walter-white-icon
    python tools/mockup/render.py --category comic-book-icons --dry-run

For each product: take the image the shop already shows, pick the portrait or
landscape scene set to match its shape, warp it into each canvas face, multiply
the scene's light back over it, and write out/<slug>/{room,studio,poster}.jpg.

── Which image ────────────────────────────────────────────────────────────

images[_key == "listing"] when there is one, else images[0]. That is the file
the product page leads with, so a mockup made from it shows the customer the
thing they were just looking at. Taken from Sanity at FULL resolution -- no
width parameter -- because the whole job is resampling it down into a quad and
starting from a thumbnail throws away the detail that makes the warp look real.

── Which scenes ───────────────────────────────────────────────────────────

By the image's own aspect, not by the product's category. A landscape icon and
a landscape cover both want the landscape canvases; the category says what the
thing IS, and the shape says what it will LOOK like on a wall. All six scenes
are landscape photographs either way -- only the canvas inside them differs --
so every output is landscape.

The studio scene holds two canvases, Standard 18mm and Premium Gallery 38mm.
Both are filled from the same artwork in one pass, which is why studio.jpg is
one file and not two.

── Resume ─────────────────────────────────────────────────────────────────

On by default: a slug whose three JPEGs already exist is skipped. A batch of
several hundred will be interrupted -- by a rate limit, a flat battery, a
thought -- and starting again should cost nothing for the ones already done.
--force overrides it.
"""
import argparse
import json
import os
import re
import shutil
import sys
import time
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

try:
    import cv2
    import numpy as np
except ImportError:
    sys.exit("This needs opencv-python and numpy:\n    python -m pip install opencv-python numpy")

# Beside this file, hence the sys.path line above: the edge colour is wanted by
# the batch and by anyone checking a single product's answer, so it lives in its
# own module rather than halfway down this one.
from edge_colour import prominent_colour, hex_to_bgr  # noqa: E402
import rect_aspect  # noqa: E402
import scene_guard  # noqa: E402

HERE = os.path.dirname(__file__)
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
DEFAULT_SCENES = r"C:\Users\chris\Documents\Comic Strip Canvas\Mockup Scenes"
DEFAULT_CORNERS = os.path.join(HERE, "scenes.json")
DEFAULT_SHADING = os.path.join(HERE, "shading")
DEFAULT_EDGES = os.path.join(HERE, "edges")
DEFAULT_OUT = os.path.join(HERE, "out")

PROJECT = "lwbwahym"
DATASET = "production"
OUT_LONG_SIDE = 2000
JPEG_QUALITY = 92
# How far an edge pixel may stray from the strip's average brightness. Wide
# enough for a real highlight, tight enough that a blown one does not turn the
# edge white.
EDGE_SHADE_CLIP = (0.45, 1.65)
# How far the recoloured edge fades out over the artwork beside it, and how
# far it stays solid first so the warp's feathered row is covered.
EDGE_CROSSFADE_PX = 2.0
EDGE_CORE_PX = 1

# How far a face's shape may differ from the artwork's before it is worth
# saying. Three percent is about where a stretch stops being deniable on a
# rectangular subject; the catalogue's real mismatches are 11-32%, so this is
# not a hair trigger, it is a floor well under anything that matters.
ASPECT_TOLERANCE = 0.03
# How far a face's proportions may drift from the value recorded in
# scenes.json before it is worth saying so. Tighter than ASPECT_TOLERANCE
# because this one is not a judgement about shape, it is a tripwire: the
# number it watches is exact, so anything outside a couple of percent means
# the corners or the scene have actually moved.
ACCEPTED_ASPECT_DRIFT = 0.02

# ── seating the artwork in the scene ───────────────────────────────────────
# How far inside its own boundary the artwork stops.
#
# Zero, now that the corners are refined onto the real boundary. It was 1px to
# cover a click being a pixel or two out, and a pixel of deliberate shortfall
# plus a pixel of edge-mask allowance plus a feather is three pixels of nobody's
# artwork -- which is exactly the thin line of original scene that survived
# between the print and the canvas edge. The two layers now meet, and overlap.
FACE_INSET = 0
# How far the artwork is allowed to overhang a quad side that has no edge
# mask on it -- the far side of a canvas, where the wrap is hidden and
# there is nothing to recolour over the join.
#
# On a side WITH an edge mask the seam is covered: the artwork stops at the
# mask and the mask is repainted in the product's own colour, so the two
# meet inside a repainted strip. The far side has no such strip. The
# artwork simply stops on the clicked line, and a clicked line is good to
# about a pixel -- so wherever it falls a pixel inside the real boundary, a
# hairline of the ORIGINAL scene shows between artwork and wall. On the
# studio-portrait 38mm right edge that hairline is the placeholder canvas,
# pale against a pale wall, and it reads as a badly cut-out photograph.
#
# Two pixels of outward overlap covers it. The cost is that the artwork may
# overhang the true edge by up to two pixels onto the wall behind; the
# benefit is that it can never leave a gap. Against an out-of-focus wall an
# overhang is invisible and a gap is not, so the asymmetry is worth taking.
FAR_SIDE_OVERLAP_PX = 2
# The band of shade just inside the face boundary, and how dark it goes.
INNER_SHADOW_PX = 6
INNER_SHADOW_STRENGTH = 0.18
# Extra weight on the scene's own lighting for the rigid canvases. Their broad
# gradient is real light on a flat surface, not the placeholder's picture, so
# it can be trusted harder than the shared default allows.
SCENE_SHADING_GAIN = {"room": 1.6, "studio": 1.6, "poster": 1.0}
# The poster carries a specular highlight along its curl. That is real
# light on a real surface and the most convincing thing in the frame, so
# it is let through harder still.
POSTER_SHADING_GAIN = 2.1

# scene file -> output name. Two scenes per output name, one per orientation.
OUTPUTS = ["room", "studio", "poster"]
# Only the poster ships. The room and studio scenes are archived at the tag
# archive/mockup-room-studio-attempt and will be replaced by generated imagery.
DEFAULT_KINDS = ["poster"]
# The shape each poster scene was signed off carrying -- the catalogue's own
# 2:3 and 3:2, not the face's measured proportions. See aspect_fits.
SHIP_REFERENCE_ASPECT = {"portrait": 2.0 / 3.0, "landscape": 3.0 / 2.0}
SHIP_ASPECT_TOLERANCE = 0.15


def read_token():
    """A read token, for --from-draft only: drafts are not anonymously
    readable. SANITY_READ_TOKEN from the environment, else from .env, else the
    write token -- which this script still only ever uses to read."""
    for name in ("SANITY_READ_TOKEN", "SANITY_WRITE_TOKEN"):
        if os.environ.get(name):
            return os.environ[name].strip()
    env_path = os.path.join(ROOT, ".env")
    if os.path.exists(env_path):
        with open(env_path, encoding="utf-8") as f:
            env = f.read()
        for name in ("SANITY_READ_TOKEN", "SANITY_WRITE_TOKEN"):
            m = re.search(rf"^{name}\s*=\s*(.+)$", env, re.M)
            if m:
                return m.group(1).strip().strip("'\"")
    return None


def groq(query, params=None, token=None):
    url = f"https://{PROJECT}.api.sanity.io/v2021-10-21/data/query/{DATASET}?query={urllib.parse.quote(query)}"
    for k, v in (params or {}).items():
        url += f"&${k}=" + urllib.parse.quote(json.dumps(v))
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}"} if token else {})
    with urllib.request.urlopen(req, timeout=60) as r:
        body = json.load(r)
    if "error" in body:
        raise RuntimeError(json.dumps(body["error"]))
    return body.get("result")


def asset_url(ref):
    """image-<hash>-<w>x<h>-<ext> is the whole address; no width parameter, on
    purpose -- see the note above about starting from a thumbnail."""
    m = re.match(r"^image-([a-f0-9]+)-(\d+x\d+)-(\w+)$", ref or "")
    if not m:
        return None
    return f"https://cdn.sanity.io/images/{PROJECT}/{DATASET}/{m.group(1)}-{m.group(2)}.{m.group(3)}"


def fetch_image(url):
    with urllib.request.urlopen(url, timeout=120) as r:
        buf = np.frombuffer(r.read(), np.uint8)
    return cv2.imdecode(buf, cv2.IMREAD_COLOR)


def quad_aspect(corners):
    """
    The aspect of the canvas face, as if it were facing the camera.

    Opposite edges of a quad in perspective are different lengths -- the near
    one is longer -- so each pair is averaged. That is not a true rectification,
    which would need the vanishing points, but the error is second-order at
    these angles and the answer only has to be good enough to notice a third.
    """
    c = np.array(corners, dtype=np.float64)
    w = (np.linalg.norm(c[1] - c[0]) + np.linalg.norm(c[2] - c[3])) / 2
    h = (np.linalg.norm(c[3] - c[0]) + np.linalg.norm(c[2] - c[1])) / 2
    return w / h if h else 0.0


def aspect_warning(scene_name, quad_name, corners, art_w, art_h, image_size,
                   accepted=None, tolerance=ASPECT_TOLERANCE,
                   drift=ACCEPTED_ASPECT_DRIFT):
    """
    Say so when the artwork will not fit the face without distorting.

    Room and studio faces only. The poster faces carry a `sheet` built by
    poster_sheet.py to the artwork's true shape and are held to it within 2%
    by poster_sheet.check_sheet -- a refusal, not a warning -- so their old
    acceptedAspect (a squashed shape, accepted in September) is gone.

    -- unless the mismatch has already been accepted ------------------------

    These scenes do not match the catalogue's shapes and are not going to. The
    originals were chosen over regenerated ones that would have fitted, which
    makes every mismatch here a decision rather than a defect, and a decision
    does not need announcing again on each of three hundred products.

    So a face may carry `acceptedAspect` in scenes.json, and a face that has one
    is judged against THAT instead of against the artwork: quiet while it stays
    put, loud the moment it moves. The check keeps its whole point -- a scene
    swapped underneath it, or a corner re-clicked badly, still shouts -- while
    the settled mismatch stops being news.

    The recorded number is the quad's IMAGE-space aspect, not the estimated true
    one, and that is deliberate. The true estimate is the right number for "will
    this artwork fit", but it is recovered from four points and carries up to
    +/-4% of jitter spread on these very faces; gating at +/-2% on a number that
    moves +/-4% by itself would fire on noise and teach everyone to ignore it.
    The image aspect is arithmetic on the corners -- exact, repeatable, and it
    changes when and only when the corners or the scene do, which is precisely
    what this gate is watching for.

    Judged on the rectangle's TRUE proportions, not the quad's proportions in
    the image. Those are the same thing only for a canvas square to the camera,
    and none of these are: a quad's image shape is mostly its angle, so an
    earlier version flagged faces for perspective and called it shape.

    Both numbers are reported, with the focal length the estimate implies, so
    the estimate can be sanity-checked rather than taken on trust -- it rests on
    assuming square pixels and a centred principal point, and it is worth being
    able to see when it has produced something silly.

    Where the estimate cannot be trusted -- a nearly fronto-parallel face
    carries too little perspective to invert, and one pixel of corner jitter
    then moves the answer by tens of percent -- nothing is flagged and the
    reason is printed instead. A warning that fires on noise trains people to
    ignore warnings.
    """
    want = art_w / art_h if art_h else 0.0
    est = rect_aspect.estimate(corners, image_size)
    img = est["image"]
    if not want or not img:
        return None

    if accepted:
        moved = abs(img / accepted - 1.0)
        if moved <= drift:
            return None
        return (f"  ASPECT MOVED  {scene_name} / {quad_name}: this face was accepted at "
                f"{accepted:.4f}:1 and now measures {img:.4f}:1 -- {moved * 100:.1f}% off, "
                f"outside the {drift * 100:.0f}% it is allowed.\n"
                f"                The scene or its corners have changed since the shape was "
                f"signed off. Re-check the corners before rendering a batch, then re-record "
                f"with --accept-aspects.")

    head = (f"  ASPECT  {scene_name} / {quad_name}: image {img:.3f}:1")
    if est["aspect"] is None:
        return (f"{head}, true aspect NOT ESTIMATED -- {est['note']}."
                f"  Artwork is {want:.3f}:1; cannot say whether that fits.")

    true = est["aspect"]
    off = abs(true / want - 1.0)
    detail = (f"{head}, true {true:.3f}:1 (f~{est['focal']:.0f}px"
              f", +/-{est['spread'] * 100:.0f}% under 1px jitter), artwork {want:.3f}:1")
    if off <= tolerance:
        return None
    verb = "squashed" if true < want else "stretched"
    return f"{detail} -- {verb} {off * 100:.0f}%"


def record_accepted_aspects(scenes_dir, corners_path, corners):
    """
    Write every face's current shape into scenes.json as the accepted one.

    Signing off the set as it stands. Run it when the scenes are the ones that
    are going to be used and their mismatch with the catalogue has been looked
    at and allowed -- after which those faces go quiet, and only a face that
    MOVES says anything.

    The previous file is kept, because this silences a warning and anything that
    silences a warning should be reversible without a re-click.
    """
    backup = corners_path.replace(".json", f".preAccept-{time.strftime('%Y%m%dT%H%M%S')}.json")
    shutil.copy2(corners_path, backup)
    n = 0
    for name, info in corners.items():
        scene = cv2.imread(os.path.join(scenes_dir, name + ".png"))
        if scene is None:
            print(f"  {name}: cannot read the scene, skipped")
            continue
        for q in info["quads"]:
            if q.get("sheet"):
                # A poster sheet is checked against the artwork's true shape on
                # every render (poster_sheet.check_sheet); there is nothing to accept.
                print(f"  {name:20s} {q['name']:22s} has a built sheet; not accepted, checked")
                continue
            before = q.get("acceptedAspect")
            a = quad_aspect(quad_of(q, nudged=False))
            q["acceptedAspect"] = round(a, 4)
            n += 1
            was = f"  (was {before:.4f})" if before else ""
            print(f"  {name:20s} {q['name']:22s} accepted at {a:.4f}:1{was}")
    with open(corners_path, "w", encoding="utf-8") as f:
        json.dump(corners, f, indent=2)
    print(f"\n  {n} face(s) recorded; a face that moves more than "
          f"{ACCEPTED_ASPECT_DRIFT * 100:.0f}% from these will still warn.")
    print(f"  previous scenes.json kept as {os.path.basename(backup)}")
    return 0


def warp_into(art, scene, corners, shading=None, silhouette=None, shade_gain=1.0):
    """The artwork, in the scene, wearing the scene's light."""
    h, w = scene.shape[:2]
    src = np.array([[0, 0], [art.shape[1] - 1, 0],
                    [art.shape[1] - 1, art.shape[0] - 1], [0, art.shape[0] - 1]], dtype=np.float32)
    dst = np.array(corners, dtype=np.float32)
    m = cv2.getPerspectiveTransform(src, dst)

    # REPLICATE, not a constant. Two things land outside the quad and both of
    # them get composited: the 1px feather on the mask below, and the
    # FAR_SIDE_OVERLAP_PX growth in face_silhouette. Against a constant black
    # border those became a black rim drawn round every side of every canvas --
    # the overlap meant to close a pale hairline painted a darker one instead.
    # Replicating the artwork's own edge pixel outward makes both harmless: the
    # overlap carries the colour the artwork ends on, which is what a print
    # wrapping over an edge looks like anyway.
    warped = cv2.warpPerspective(art, m, (w, h), flags=cv2.INTER_LANCZOS4,
                                 borderMode=cv2.BORDER_REPLICATE)

    if shading is not None:
        # The shading was measured in the face's own rectangle, so it goes
        # through the same transform as the artwork and lands in register.
        sh = cv2.resize(shading, (art.shape[1], art.shape[0]), interpolation=cv2.INTER_LINEAR)
        sh = cv2.warpPerspective(sh, m, (w, h), flags=cv2.INTER_LINEAR,
                                 borderMode=cv2.BORDER_REPLICATE)
        # A rigid canvas can take the scene's lighting harder than a sheet of
        # paper can: its broad gradient is light falling on a flat surface, not
        # the placeholder's own picture leaking through the blur.
        if shade_gain != 1.0:
            sh = 1.0 + (sh - 1.0) * shade_gain
        warped = np.clip(warped.astype(np.float32) * sh[..., None], 0, 255).astype(np.uint8)

    # Where the artwork may land. The quad is the fallback; the silhouette is
    # the quad after the scene has been asked what is actually there.
    if silhouette is not None:
        mask = silhouette.copy()
        shadow = inner_shadow(mask)
        if shadow is not None:
            warped = np.clip(warped.astype(np.float32) * shadow[..., None], 0, 255).astype(np.uint8)
    else:
        mask = np.zeros((h, w), np.uint8)
        cv2.fillConvexPoly(mask, dst.astype(np.int32), 255, cv2.LINE_AA)
    # A 1px feather on the mask only. The canvas edge in the scene is a hard
    # edge and should stay one; this is to stop the warp's own jaggies showing
    # against it, not to soften the canvas.
    mask = cv2.GaussianBlur(mask, (3, 3), 0).astype(np.float32) / 255.0
    return (scene.astype(np.float32) * (1 - mask[..., None])
            + warped.astype(np.float32) * mask[..., None]).astype(np.uint8)


def _tps_fit(src, dst):
    """
    Thin-plate spline through a handful of control points.

    Written out rather than called: OpenCV's createThinPlateSplineShapeTransformer
    lives in the shape module, which the 5.x main package no longer ships, and a
    second opencv wheel is a poor trade for twenty lines of linear algebra.

    Standard formulation. f(p) = a0 + a1.x + a2.y + sum_i w_i U(|p - c_i|) with
    U(r) = r^2 log r, solved so that f interpolates the control points exactly
    and bends as little as possible between them -- which is what a sheet of
    paper does.
    """
    src = np.asarray(src, np.float64)
    dst = np.asarray(dst, np.float64)
    n = len(src)

    d = np.linalg.norm(src[:, None, :] - src[None, :, :], axis=2)
    k = np.where(d > 0, d * d * np.log(np.maximum(d, 1e-12)), 0.0)
    pmat = np.hstack([np.ones((n, 1)), src])
    a = np.zeros((n + 3, n + 3))
    a[:n, :n] = k
    a[:n, n:] = pmat
    a[n:, :n] = pmat.T
    b = np.zeros((n + 3, 2))
    b[:n] = dst
    # lstsq rather than solve: three collinear control points would make this
    # singular, and a poster edge clicked carelessly can supply them.
    sol = np.linalg.lstsq(a, b, rcond=None)[0]
    return src, sol[:n], sol[n:]


def _tps_apply(pts, centres, weights, affine):
    """Evaluate the spline at many points at once."""
    pts = np.asarray(pts, np.float64)
    d = np.linalg.norm(pts[:, None, :] - centres[None, :, :], axis=2)
    u = np.where(d > 0, d * d * np.log(np.maximum(d, 1e-12)), 0.0)
    lin = affine[0] + pts @ affine[1:]
    return lin + u @ weights


def mesh_source_points(w, h):
    """
    The 12 points on the flat artwork that the 12 clicked points correspond to.

    Same walk as pick-corners uses: each corner, then two points at a third and
    two thirds along the edge leaving it. The order is the contract between the
    two files -- get it wrong and the poster is warped into a bow tie.
    """
    tl, tr, br, bl = (0, 0), (w - 1, 0), (w - 1, h - 1), (0, h - 1)
    out = []
    for a, b in ((tl, tr), (tr, br), (br, bl), (bl, tl)):
        out.append(a)
        for t in (1 / 3, 2 / 3):
            out.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
    return np.array(out, np.float32)


def warp_mesh(art, scene, mesh, shading=None, shade_gain=1.0, inset=FACE_INSET):
    """
    A poster is not flat, so a perspective transform cannot place it.

    Four corners define a plane. A sheet of paper lying on a table lifts at the
    corners and bows along the edges, and forcing that through
    getPerspectiveTransform straightens it -- the artwork runs off the curl on
    one side and leaves bare paper showing on the other, which is exactly what
    the Cats on Crack placeholder was doing along the top of the landscape
    poster.

    A thin-plate spline through twelve points bends instead. It is fitted from
    the SCENE to the ARTWORK, because what a remap needs is, for each scene
    pixel, where to read from -- the inverse of the direction the points were
    clicked in.
    """
    h, w = scene.shape[:2]
    scene_pts = np.array(mesh, np.float64)
    art_pts = mesh_source_points(art.shape[1], art.shape[0]).astype(np.float64)
    # Fitted scene -> artwork: a remap asks, for each destination pixel, where
    # to READ from, which is the opposite direction to the one clicked.
    centres, weights, affine = _tps_fit(scene_pts, art_pts)

    hull = cv2.convexHull(np.array(mesh, np.int32))
    region = np.zeros((h, w), np.uint8)
    cv2.fillConvexPoly(region, hull, 255)
    if inset > 0:
        region = cv2.erode(region, np.ones((2 * inset + 1,) * 2, np.uint8))

    ys, xs = np.where(region > 0)
    if not len(xs):
        return scene
    pts = np.stack([xs, ys], 1).astype(np.float64)
    mapped = _tps_apply(pts, centres, weights, affine)

    map_x = np.full((h, w), -1, np.float32)
    map_y = np.full((h, w), -1, np.float32)
    map_x[ys, xs] = mapped[:, 0].astype(np.float32)
    map_y[ys, xs] = mapped[:, 1].astype(np.float32)
    warped = cv2.remap(art, map_x, map_y, cv2.INTER_LANCZOS4,
                       borderMode=cv2.BORDER_REPLICATE)

    if shading is not None:
        sh = cv2.resize(shading, (art.shape[1], art.shape[0]), interpolation=cv2.INTER_LINEAR)
        shw = cv2.remap(sh, map_x, map_y, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        if shade_gain != 1.0:
            shw = 1.0 + (shw - 1.0) * shade_gain
        warped = np.clip(warped.astype(np.float32) * shw[..., None], 0, 255).astype(np.uint8)

    mask = cv2.GaussianBlur(region, (3, 3), 0).astype(np.float32) / 255.0
    return (scene.astype(np.float32) * (1 - mask[..., None])
            + warped.astype(np.float32) * mask[..., None]).astype(np.uint8)


SIDE_NAMES = ("top", "right", "bottom", "left")


def nudge_of(q):
    """Per-side outward offsets in pixels, as (top, right, bottom, left)."""
    n = q.get("nudge") or {}
    return tuple(float(n.get(k) or 0.0) for k in SIDE_NAMES)


def _shift_side(a, b, off):
    """Move the line a->b sideways by `off`, outward for TL TR BR BL order."""
    a, b = np.array(a, float), np.array(b, float)
    d = b - a
    t = d / (np.linalg.norm(d) or 1.0)
    n = np.array([t[1], -t[0]])
    return a + n * off, b + n * off


def _intersect(p1, p2, p3, p4):
    """Where line p1p2 meets line p3p4, or None if they are parallel."""
    x1, y1 = p1; x2, y2 = p2; x3, y3 = p3; x4, y4 = p4
    den = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4)
    if abs(den) < 1e-9:
        return None
    a = x1 * y2 - y1 * x2
    b = x3 * y4 - y3 * x4
    return ((a * (x3 - x4) - (x1 - x2) * b) / den,
            (a * (y3 - y4) - (y1 - y2) * b) / den)


def quad_of(q, nudged=True):
    """
    Where this face actually is: refined corners, moved by any per-side nudge.

    Three records, in order of authority, and each exists because the one before
    it must not be edited to get what the next one gives:

        corners          what Alan clicked. Never written by a tool.
        cornersRefined   refine-corners.py, snapping a side onto the gradient
                         that is really there. Never overwrites corners.
        nudge            a per-side offset in pixels, positive outward, for the
                         residual a gradient cannot find -- a boundary where the
                         canvas edge and the wall are the same brightness, and
                         the strongest edge in the window is not the one that
                         matters.

    A nudge moves whole SIDES, not corners, and the corners come back as the
    intersections of the moved sides. Moving corners individually would let a
    quad stop being a quad: four points pulled outward by different amounts no
    longer meet at straight edges, and a canvas has straight edges. This way a
    side can be pushed two pixels out without bending anything.

    Applied here rather than at each call site because "where is this face" has
    to have ONE answer -- render.py, verify-faces and verify-edges each asking
    a slightly different question about the same face is how the mesh and the
    corners came to describe different posters. Pass nudged=False only to ask
    about the geometry as clicked.
    """
    corners = q.get("cornersRefined") or q["corners"]
    if not nudged:
        return corners
    offs = nudge_of(q)
    if not any(offs):
        return corners

    lines = [_shift_side(corners[i], corners[(i + 1) % 4], offs[i]) for i in range(4)]
    out = []
    for i in range(4):
        # Corner i is where the side arriving at it meets the side leaving it.
        prev, cur = lines[(i - 1) % 4], lines[i]
        p = _intersect(prev[0], prev[1], cur[0], cur[1])
        out.append(list(p) if p else list(corners[i]))
    return out


def face_silhouette(scene, corners, edge_mask, inset=FACE_INSET,
                    overlap=FAR_SIDE_OVERLAP_PX):
    """
    Where the artwork is allowed to land: the clicked quad, minus the edge.

    Nothing here looks at what colour the scene is, and an earlier version that
    did was worse than useless. It sampled a ring outside the quad for "what the
    surroundings look like" and removed anything near the boundary that matched,
    on the reasoning that a quad is never exactly right and background intrudes.

    The reasoning was wrong in one specific way that made it harmful: the thing
    inside the face is not a neutral print, it is the Cats on Crack placeholder,
    and parts of it near the boundary match a dark room closely enough to be
    classified as room. Those pixels were cut OUT of the face mask, so the warped
    artwork never covered them -- and what showed through the gap was the
    placeholder itself, in strips down the edge of every room and studio canvas.
    A test meant to stop the scene showing through was the reason it did.

    The corners were put on the face boundary by hand, at zoom, by someone
    looking at it. That is better evidence than any per-pixel classification of
    a picture whose contents are unknown, so it is now the only evidence used:

        the quad polygon
        grown outward by FAR_SIDE_OVERLAP_PX
        minus the edge mask, so nothing lands on the wrapped edge

    The growth happens BEFORE the edge mask is subtracted, which is what makes
    it selective without needing to know which side is which: on a side with an
    edge mask the mask takes the grown strip straight back off again, so the
    artwork still stops exactly where the wrap begins. Only the sides with
    nothing to stop them -- the far ones -- actually keep their two pixels.

    The edge mask keeps its colour keying, and should: that one separates a
    solid edge from a picture by FLATNESS, which is a property of the edge
    rather than a guess about what the picture contains.
    """
    h, w = scene.shape[:2]
    face = np.zeros((h, w), np.uint8)
    cv2.fillConvexPoly(face, np.array(corners, np.int32), 255)

    if overlap > 0:
        face = cv2.dilate(face, np.ones((2 * overlap + 1,) * 2, np.uint8))

    if edge_mask is not None and edge_mask.any():
        face = cv2.bitwise_and(face, cv2.bitwise_not(edge_mask))

    if inset > 0:
        face = cv2.erode(face, np.ones((2 * inset + 1,) * 2, np.uint8))
    return face


def inner_shadow(mask, depth=INNER_SHADOW_PX, strength=INNER_SHADOW_STRENGTH):
    """
    A few pixels of shade just inside the face boundary.

    A print in a frame is not uniformly lit to its very edge: the edge of the
    canvas catches slightly less light than the middle, and the eye reads that
    band as evidence of a surface. Without it a warped image sits ON the
    photograph rather than IN it, however good the perspective is.

    Returns a multiplier, 1.0 everywhere except a soft ramp at the boundary.
    """
    if not mask.any() or depth <= 0:
        return None
    dist = cv2.distanceTransform((mask > 0).astype(np.uint8), cv2.DIST_L2, 5)
    ramp = np.clip(dist / float(depth), 0.0, 1.0)
    return 1.0 - strength * (1.0 - ramp)


def recolour_edge(scene, mask, hex_colour):
    """
    Paint the canvas edge in the product's own colour, keeping the light on it.

    The scene's edge is a flat pink lit by the room -- brighter where it faces a
    softbox, darker in shadow, with a soft falloff down its length. Flooding the
    mask with a new colour throws all of that away and the edge stops being a
    surface: it reads as a sticker laid over the photograph.

    So only the COLOUR is replaced and the LUMINANCE is kept. Each pixel's
    brightness relative to the strip's own average becomes a multiplier on the
    target colour, so a spot that was 12% brighter than the rest of the edge is
    still 12% brighter afterwards. The lighting is the scene's; the hue is the
    product's.

    Measured relative to the strip's mean rather than to absolute brightness,
    because the two studio depths are lit differently -- the 38mm edge catches
    more light than the 18mm -- and an absolute mapping would make one of them
    wrong in every scene.
    """
    if mask is None or not mask.any():
        return scene
    target = np.array(hex_to_bgr(hex_colour), dtype=np.float32)

    grey = cv2.cvtColor(scene, cv2.COLOR_BGR2GRAY).astype(np.float32)
    sel = mask > 0
    mean = float(grey[sel].mean()) or 1.0
    ratio = np.clip(grey / mean, EDGE_SHADE_CLIP[0], EDGE_SHADE_CLIP[1])

    painted = np.clip(target[None, None, :] * ratio[..., None], 0, 255).astype(np.uint8)

    # Crossed over the artwork rather than stopped against it.
    #
    # Two layers that each stop at the same line do not meet: the artwork's own
    # antialiasing and the mask's ragged colour-keyed border leave a pixel or
    # two where neither is fully opaque, and what shows through is the scene.
    # So the recolour stays solid across the whole strip and fades out over a
    # couple of pixels INTO the face, where there is artwork underneath to fade
    # into. The overlap is what removes the seam; stopping short is what made it.
    # Solid for a pixel past the mask, THEN the fade.
    #
    # The warp's own mask is feathered 3x3, so the outermost row of the face is
    # about half artwork and half scene. A ramp that starts at full only on the
    # mask itself reaches that row at alpha 0.5, which leaves a quarter of the
    # original pink showing -- 99 pixels of it down the studio landscape
    # canvases, all of them exactly 1.0px inside the boundary. Carrying the
    # solid colour one pixel over covers the feather; the fade then happens
    # beyond it, where the artwork underneath is fully opaque.
    core = cv2.dilate(mask, np.ones((3, 3), np.uint8), iterations=EDGE_CORE_PX)
    d = cv2.distanceTransform((core == 0).astype(np.uint8), cv2.DIST_L2, 3)
    a = np.clip(1.0 - d / float(EDGE_CROSSFADE_PX), 0.0, 1.0).astype(np.float32)
    return (scene.astype(np.float32) * (1 - a[..., None])
            + painted.astype(np.float32) * a[..., None]).astype(np.uint8)


def load_shading(shading_dir, key):
    path = os.path.join(shading_dir, key + ".png")
    if not os.path.exists(path):
        return None
    raw = cv2.imread(path, cv2.IMREAD_UNCHANGED)
    if raw is None:
        return None
    if raw.ndim == 3:
        raw = raw[..., 0]
    return raw.astype(np.float32) / 32768.0


def fit_long_side(img, long_side):
    h, w = img.shape[:2]
    k = long_side / max(w, h)
    if abs(k - 1.0) < 1e-6:
        return img
    interp = cv2.INTER_AREA if k < 1 else cv2.INTER_LANCZOS4
    return cv2.resize(img, (max(1, round(w * k)), max(1, round(h * k))), interpolation=interp)


def aspect_fits(aw, ah, orientation, tolerance=SHIP_ASPECT_TOLERANCE):
    """
    Whether this artwork is the shape the poster scenes were signed off carrying.

    The poster faces do not match the catalogue exactly and never will -- the
    portrait one is about nine percent off and the landscape one twenty -- and
    that difference has been looked at and accepted, so it is not re-argued
    here. What IS worth stopping for is an icon that is not the catalogue shape
    at all: a square badge, or something cropped to a panel. Stretched into a
    poster scene built for 2:3 it comes out visibly wrong, and one wrong mockup
    on a product page costs more than one missing mockup does.

    So the comparison is against the shape the scene was accepted carrying --
    2:3 and 3:2 -- rather than against the face's own proportions, which would
    reject the very renders Alan signed off. A square icon is fifty percent off
    portrait and thirty-three off landscape, so it fails this without needing a
    rule of its own.
    """
    if not ah or not aw:
        return False, "artwork has no size"
    art = aw / float(ah)
    ref = SHIP_REFERENCE_ASPECT[orientation]
    off = abs(art / ref - 1.0)
    if off <= tolerance:
        return True, ""
    return False, (f"artwork is {art:.3f}:1, which is {off * 100:.0f}% off the "
                   f"{ref:.3f}:1 the {orientation} poster scene is built for "
                   f"(limit {tolerance * 100:.0f}%)")


def render_product(product, scenes, corners, shading_dir, edges_dir, out_dir, force, log,
                   seen_aspects=None, kinds=None):
    slug = product["slug"]
    ref = product.get("listing") or product.get("first")
    url = asset_url(ref)
    if not url:
        log(f"  {slug}: no usable image on the product")
        return None

    kinds = list(kinds or OUTPUTS)
    dest = os.path.join(out_dir, slug)
    done = [os.path.join(dest, n + ".jpg") for n in kinds]
    if not force and all(os.path.exists(p) for p in done):
        log(f"  {slug}: already done, skipping")
        return {"slug": slug, "skipped": True}

    art = fetch_image(url)
    if art is None:
        log(f"  {slug}: could not decode {url}")
        return None
    ah, aw = art.shape[:2]
    orientation = "landscape" if aw >= ah else "portrait"

    fits, why_not = aspect_fits(aw, ah, orientation)
    if not fits:
        log(f"  {slug}: SKIPPED -- {why_not}")
        return {"slug": slug, "skippedAspect": why_not, "artwork": [aw, ah]}

    # The override wins whenever it is set. "Prominent" is a judgement, and the
    # scorer will sometimes land on a caption box rather than the thing the
    # design is about; one Studio edit beats arguing with the algorithm.
    override = (product.get("edgeColour") or "").strip()
    if override:
        edge_hex, why = override, "edgeColour on the product"
    else:
        edge_hex, why = prominent_colour(art), "extracted from the artwork"
    log(f"  {slug}: artwork {aw}x{ah} -> {orientation} scenes, edge {edge_hex} ({why})")

    os.makedirs(dest, exist_ok=True)
    written = []
    warned = []
    for name in kinds:
        scene_name = f"{name}-{orientation}"
        info = corners.get(scene_name)
        if not info:
            log(f"     {scene_name}: no corners, skipped")
            continue
        scene = cv2.imread(os.path.join(scenes, scene_name + ".png"))
        if scene is None:
            log(f"     {scene_name}: cannot read the scene")
            continue
        edge = cv2.imread(os.path.join(edges_dir, scene_name + ".png"), cv2.IMREAD_GRAYSCALE)
        gain = SCENE_SHADING_GAIN.get(name, 1.0)
        sheet = next((q["sheet"] for q in info["quads"] if q.get("sheet")), None)
        if sheet:
            # The poster: a sheet of the artwork's true shape built on the table
            # (poster_sheet.py). Refused, not rendered, if it is not that shape.
            import poster_sheet as PS
            ok, why = PS.check_sheet(sheet, (scene.shape[1], scene.shape[0]), orientation)
            if not ok:
                log(f"     {scene_name}: REFUSED -- {why}")
                continue
            res = render_sheet(art, scenes, sheet, log)
            if res is None:
                log(f"     {scene_name}: cannot read the sheet's plate or light")
                continue
            out, cropped = res
            if cropped:
                log(f"     {scene_name}: artwork {aw}x{ah} is not the sheet's {sheet['aspect']:.4f}:1; "
                    f"centre cropped to it rather than squashed")
            path = os.path.join(dest, name + ".jpg")
            cv2.imwrite(path, out, [cv2.IMWRITE_JPEG_QUALITY, JPEG_QUALITY])
            written.append((name, out.shape[1], out.shape[0], 1))
            log(f"     {name+'.jpg':12s} {out.shape[1]}x{out.shape[0]}  from {scene_name}  (sheet {why})")
            continue
        for q in info["quads"]:
            # The clicked geometry, not the nudged face. A nudge is a
            # two-pixel correction to where the artwork stops, not a claim
            # about the canvas's shape, and letting it move this number would
            # make the tripwire fire on its own remedy.
            msg = aspect_warning(scene_name, q["name"], quad_of(q, nudged=False), aw, ah,
                                 (scene.shape[1], scene.shape[0]),
                                 accepted=q.get("acceptedAspect"))
            if not msg:
                continue
            warned.append(msg)
            # Once per scene and orientation, not once per product. The mismatch
            # is a property of the face and the shape of the artwork going into
            # it, so a 250-product batch would otherwise print the same seven
            # lines 250 times and bury everything that is actually per-product.
            key = (scene_name, q["name"], orientation, msg.startswith("  ASPECT MOVED"))
            if seen_aspects is None or key not in seen_aspects:
                log(msg)
                if seen_aspects is not None:
                    seen_aspects.add(key)
        composed = scene
        for q in info["quads"]:
            sh = load_shading(shading_dir, f"{scene_name}__{q['name']}")
            if q.get("mesh"):
                # A poster curls; a canvas does not. The scene's own light is
                # let through harder here on purpose -- the highlight running
                # along the curl is the thing that says "paper", and at the
                # canvas weighting it flattens out to nothing.
                composed = warp_mesh(art, composed, q["mesh"], sh,
                                     shade_gain=POSTER_SHADING_GAIN)
            else:
                sil = face_silhouette(scene, quad_of(q), edge)
                composed = warp_into(art, composed, quad_of(q), sh,
                                     silhouette=sil, shade_gain=gain)
        # After the faces, not before: the warp writes over the face and would
        # otherwise take a freshly painted edge with it wherever the quad and
        # the strip overlap by a pixel.
        if edge is not None and edge.any():
            composed = recolour_edge(composed, edge, edge_hex)
        out = fit_long_side(composed, OUT_LONG_SIDE)
        path = os.path.join(dest, name + ".jpg")
        cv2.imwrite(path, out, [cv2.IMWRITE_JPEG_QUALITY, JPEG_QUALITY])
        written.append((name, out.shape[1], out.shape[0], len(info["quads"])))
        log(f"     {name+'.jpg':12s} {out.shape[1]}x{out.shape[0]}  from {scene_name}  ({len(info['quads'])} face(s))")
    return {"slug": slug, "orientation": orientation, "artwork": [aw, ah],
            "written": written, "aspectWarnings": warned}


def render_sheet(art, scenes, sheet, log=print):
    """The poster shot on a built sheet, at OUT_LONG_SIDE: (image, cropped?) or None."""
    import poster_sheet as PS
    import canvas as CV
    plate = cv2.imread(os.path.join(scenes, sheet["plate"]))
    light = cv2.imread(os.path.join(scenes, sheet["light"]), cv2.IMREAD_UNCHANGED)
    if plate is None or light is None:
        return None
    art, cropped = PS.fit_to_sheet(art, float(sheet["aspect"]))
    out, _ = PS.compose_sheet(art, plate, light.astype(np.float32) / 32768.0, sheet["corners"],
                              OUT_LONG_SIDE, CV.coverage, CV.prepare_art, CV.warp_quad)
    return out, cropped


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--slug", action="append", help="one product; repeatable")
    ap.add_argument("--category")
    # --scenes names WHICH scenes to render, not where they live. The directory
    # moved to --scenes-dir when the poster became the only shipped output and
    # "--scenes poster" had to mean something. The other tools in this folder
    # still take a directory as --scenes, because none of them choose between
    # scenes; passing a path here fails loudly rather than rendering the wrong
    # set, which is the failure worth designing for.
    ap.add_argument("--scenes", default=",".join(DEFAULT_KINDS),
                    help=f"which scenes to render, comma separated, from {'/'.join(OUTPUTS)} "
                         f"(default {','.join(DEFAULT_KINDS)})")
    ap.add_argument("--scenes-dir", default=DEFAULT_SCENES,
                    help="where the scene photographs live")
    ap.add_argument("--corners", default=DEFAULT_CORNERS)
    ap.add_argument("--shading", default=DEFAULT_SHADING)
    ap.add_argument("--edges", default=DEFAULT_EDGES)
    ap.add_argument("--out", default=DEFAULT_OUT)
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--force", action="store_true", help="redo slugs that already have output")
    ap.add_argument("--accept-aspects", action="store_true",
                    help="record each face's current shape in scenes.json as accepted, "
                         "and stop warning about it")
    ap.add_argument("--from-draft", action="store_true",
                    help="render from each product's DRAFT listing image (drafts.<id>, "
                         "images[_key==\"listing\"] only), e.g. after compose --save. "
                         "Needs --slug and a read token; reads only")
    args = ap.parse_args()

    kinds =[k.strip() for k in args.scenes.split(",") if k.strip()]
    unknown = [k for k in kinds if k not in OUTPUTS]
    if unknown:
        sys.exit(f"--scenes takes scene names from {', '.join(OUTPUTS)}, not {unknown[0]!r}.\n"
                 f"(The scene DIRECTORY is --scenes-dir.)")
    if not kinds:
        sys.exit("--scenes cannot be empty.")

    with open(args.corners, encoding="utf-8") as f:
        corners = json.load(f)
    scene_guard.require(args.scenes_dir, corners)

    if args.accept_aspects:
        return record_accepted_aspects(args.scenes_dir, args.corners, corners)

    if not args.slug and not args.category:
        sys.exit("Give --slug or --category.")

    token = None
    if args.from_draft:
        # A draft is somebody's work in progress, so this is opt-in per slug,
        # never a whole category; and only the listing entry counts -- the
        # images[0] fallback is for published products that predate the key,
        # and on a draft it could be anything a Studio edit put first.
        if not args.slug:
            sys.exit("--from-draft takes --slug (repeatable), not --category.")
        token = read_token()
        if not token:
            sys.exit("--from-draft needs SANITY_READ_TOKEN (environment or .env).")
        q = ('*[_type == "product" && _id in path("drafts.**") && slug.current in $slugs]'
             '{_id, title, "slug": slug.current, category, '
             '"listing": images[_key == "listing"][0].asset._ref, edgeColour} | order(slug asc)')
    else:
        q = ('*[_type == "product" && !(_id in path("drafts.**")) && '
             + ('slug.current in $slugs' if args.slug else 'category == $category')
             + ']{_id, title, "slug": slug.current, category, '
             '"listing": images[_key == "listing"][0].asset._ref, '
             '"first": images[0].asset._ref, edgeColour} | order(slug asc)')
    params = {"slugs": args.slug} if args.slug else {"category": args.category}
    products = groq(q, params, token=token) or []
    if args.from_draft:
        missing = sorted(set(args.slug) - {p["slug"] for p in products})
        for s in missing:
            print(f"  {s}: no draft -- skipped (nothing to render from)")
    print(f"  {len(products)} product(s)")

    if args.dry_run:
        for p in products:
            ref = p.get("listing") or p.get("first")
            which = "listing" if p.get("listing") else ("images[0]" if p.get("first") else "NONE")
            dest = os.path.join(args.out, p["slug"])
            state = "would skip (done)" if all(
                os.path.exists(os.path.join(dest, n + ".jpg")) for n in kinds) and not args.force else "would render"
            ov = (p.get("edgeColour") or "").strip()
            print(f"     {p['slug']:34s} {which:10s} {state}"
                  + (f"  edge {ov} (override)" if ov else ""))
            if not ref:
                print("        no image on this product")
        print("\n  dry run: nothing written")
        return 0

    print(f"  rendering {', '.join(kinds)}")
    results = []
    seen_aspects = set()
    for p in products:
        r = render_product(p, args.scenes_dir, corners, args.shading, args.edges, args.out,
                           args.force, print, seen_aspects=seen_aspects, kinds=kinds)
        if r:
            results.append(r)
    made = sum(len(r.get("written", [])) for r in results)
    rendered = [r for r in results if r.get("written")]
    skipped_shape = [r for r in results if r.get("skippedAspect")]
    skipped_done = [r for r in results if r.get("skipped")]
    failed = len(products) - len(results)

    print(f"\n  {made} file(s) written for {len(rendered)} product(s) into {args.out}")
    by_orientation = {}
    for r in rendered:
        by_orientation[r["orientation"]] = by_orientation.get(r["orientation"], 0) + 1
    if by_orientation:
        print("  " + ", ".join(f"{n} {o}" for o, n in sorted(by_orientation.items())))
    if skipped_done:
        print(f"  {len(skipped_done)} already had output and were left alone (use --force)")
    if failed:
        print(f"  {failed} product(s) produced nothing -- no usable image, or it would not decode")
    if skipped_shape:
        print(f"\n  {len(skipped_shape)} SKIPPED on shape, rather than stretched into a scene "
              f"that does not fit them:")
        for r in skipped_shape:
            print(f"    {r['slug']:38s} {r['skippedAspect']}")

    # Said again at the end, because the per-scene lines are printed once and a
    # long batch will have scrolled them away hours before it finishes.
    if seen_aspects:
        affected = sum(1 for r in results if r.get("aspectWarnings"))
        moved = [k for k in seen_aspects if k[3]]
        if moved:
            print(f"  {len(moved)} face(s) have MOVED since their shape was accepted, "
                  f"across {affected} of {len(results)} product(s).")
            print("  That is a changed scene or a bad re-click, not a shape decision. "
                  "See the ASPECT MOVED lines above.")
        else:
            print(f"  {len(seen_aspects)} face/orientation pair(s) do not match the artwork's shape, "
                  f"across {affected} of {len(results)} product(s).")
            print("  Each one is being stretched to fit -- see the ASPECT lines above.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
