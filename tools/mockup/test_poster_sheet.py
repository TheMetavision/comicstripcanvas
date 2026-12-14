"""
The poster shot's sheet (poster_sheet.py) and its place in render.py.

    python tools/mockup/test_poster_sheet.py

Pure parts on synthetic geometry; then, if the poster plates are on this
machine (they live in Documents, not the repo), the built sheets themselves:
their true shape, the cleaning, the render's edges, and what it leaves alone.
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import cv2  # noqa: E402
import numpy as np  # noqa: E402
import poster_sheet as PS  # noqa: E402

passed = failed = 0


def check(name, ok, extra=""):
    global passed, failed
    if ok:
        passed += 1
    else:
        failed += 1
    print(f"  {'PASS' if ok else 'FAIL'}  {name}{(' - ' + str(extra)) if extra != '' else ''}")


def project(rect_w, rect_h, f, size, tilt_deg=55.0, yaw_deg=12.0, dist=6.0):
    """A world rectangle on a tilted plane, through a pinhole camera: its image corners TL TR BR BL."""
    t, y = np.radians(tilt_deg), np.radians(yaw_deg)
    Rx = np.array([[1, 0, 0], [0, np.cos(t), -np.sin(t)], [0, np.sin(t), np.cos(t)]])
    Ry = np.array([[np.cos(y), 0, np.sin(y)], [0, 1, 0], [-np.sin(y), 0, np.cos(y)]])
    R = Ry @ Rx
    K = PS.K_of(size, f)
    pts = []
    for (x, z) in ((-rect_w / 2, rect_h / 2), (rect_w / 2, rect_h / 2), (rect_w / 2, -rect_h / 2), (-rect_w / 2, -rect_h / 2)):
        X = R @ np.array([x, z, 0.0]) + np.array([0, 0, dist])
        p = K @ X
        pts.append([p[0] / p[2], p[1] / p[2]])
    return pts


SIZE = (1536, 1024)
F = PS.focal_px(SIZE[0])

print("\n1. the true shape of a rectangle seen in perspective")
for w, h in ((2.0, 3.0), (3.0, 2.0), (1.0, 1.0)):
    c = project(w, h, F, SIZE)
    got = PS.aspect_at(c, SIZE, F)
    check(f"a {w:g}x{h:g} rectangle measures {w / h:.4f}:1 at the focal it was shot with", abs(got - w / h) < 1e-6, round(got, 6))
    fi = PS.implied_focal(c, SIZE)
    check("  and its own vanishing points give back that focal", fi is not None and abs(fi / F - 1) < 1e-6, fi and round(fi, 2))
c = project(2.0, 3.0, F, SIZE)
img = np.linalg.norm(np.subtract(c[1], c[0])) / np.linalg.norm(np.subtract(c[3], c[0]))
check("the image quad's own ratio is NOT the shape (what acceptedAspect recorded)", abs(img - 2 / 3) > 0.05, round(float(img), 4))
check("50 mm full-frame equivalent on a 1536-wide plate is 2133.3 px", abs(F - 2133.333) < 0.01)

print("\n2. building a sheet of the right shape on a plate's own lines")
c = project(3.0, 2.0, F, SIZE)   # the plate's sheet, here a true 3:2 ...
near = (np.array(c[2]), (np.array(c[3]) - np.array(c[2])) / np.linalg.norm(np.subtract(c[3], c[2])), 0)
left = (np.array(c[3]), (np.array(c[0]) - np.array(c[3])) / np.linalg.norm(np.subtract(c[0], c[3])), 0)
right = (np.array(c[2]), (np.array(c[1]) - np.array(c[2])) / np.linalg.norm(np.subtract(c[1], c[2])), 0)
for target in (3 / 2, 2 / 3, 1.2):
    built, v1, v2 = PS.build_sheet(near, left, right, SIZE, F, target)
    got = PS.aspect_at(built, SIZE, F)
    check(f"target {target:.4f}: built {got:.4f}", abs(got / target - 1) < 1e-4)
    check("  keeps the near edge where it was", np.allclose(built[2], c[2], atol=1e-6) and np.allclose(built[3], c[3], atol=1e-6))
    check("  and its corners imply the same focal", abs(PS.implied_focal(built, SIZE) / F - 1) < 1e-3)
built, _, _ = PS.build_sheet(near, left, right, SIZE, F, 3 / 2)
check("a plate sheet already 3:2 is rebuilt as itself", np.allclose(built, c, atol=0.05), np.round(np.subtract(built, c), 3).tolist())

print("\n3. the render-time gate")
good = {"corners": project(2.0, 3.0, F, SIZE), "focalPx": F}
ok, why = PS.check_sheet(good, SIZE, "portrait")
check("a true 2:3 sheet passes for portrait art", ok, why)
check("and is refused for landscape art", not PS.check_sheet(good, SIZE, "landscape")[0])
for pct in (1.5, 2.5):
    bad = {"corners": project(2.0 * (1 + pct / 100), 3.0, F, SIZE), "focalPx": F}
    ok = PS.check_sheet(bad, SIZE, "portrait")[0]
    want = pct <= 2.0
    check(f"a sheet {pct}% off is {'accepted' if want else 'refused'} (limit 2%)", ok == want)
lie = {"corners": project(2.0, 3.0, F * 0.8, SIZE), "focalPx": F}
check("corners from a different camera than the recorded focal are refused", not PS.check_sheet(lie, SIZE, "portrait")[0],
      PS.check_sheet(lie, SIZE, "portrait")[1])

print("\n4. fitting the artwork to the sheet: never squashed")
a = np.zeros((2000, 1333, 3), np.uint8)
out, cropped = PS.fit_to_sheet(a, 2 / 3)
check("2:3 artwork is used as it is", out.shape[:2] == (2000, 1333) and not cropped)
out, cropped = PS.fit_to_sheet(np.zeros((2000, 1500, 3), np.uint8), 2 / 3)
check("0.75:1 artwork is centre-cropped to 2:3, not squashed", cropped and abs(out.shape[1] / out.shape[0] - 2 / 3) < 0.001, out.shape[:2])
out, cropped = PS.fit_to_sheet(np.zeros((1200, 2000, 3), np.uint8), 3 / 2)
check("1.67:1 artwork is centre-cropped to 3:2", cropped and abs(out.shape[1] / out.shape[0] - 1.5) < 0.002, out.shape[:2])

print("\n5. the built poster scenes (needs the plates)")
import render as R  # noqa: E402
import canvas as CV  # noqa: E402
data = json.load(open(os.path.join(HERE, "scenes.json"), encoding="utf-8"))
for scene_name, orientation in (("poster-portrait", "portrait"), ("poster-landscape", "landscape")):
    q = data[scene_name]["quads"][0]
    sheet = q.get("sheet")
    check(f"{scene_name}: has a built sheet and no acceptedAspect", bool(sheet) and "acceptedAspect" not in q)
    if not sheet:
        continue
    plate_path = os.path.join(R.DEFAULT_SCENES, scene_name + ".png")
    clean_path = os.path.join(R.DEFAULT_SCENES, sheet["plate"])
    light_path = os.path.join(R.DEFAULT_SCENES, sheet["light"])
    if not all(os.path.exists(p) for p in (plate_path, clean_path, light_path)):
        print(f"  SKIP  {scene_name}: plates not on this machine")
        continue
    plate, clean = cv2.imread(plate_path), cv2.imread(clean_path)
    size = (plate.shape[1], plate.shape[0])
    ok, why = PS.check_sheet(sheet, size, orientation)
    got = PS.aspect_at(sheet["corners"], size, sheet["focalPx"])
    check(f"{scene_name}: the sheet is the artwork's shape within 2% ({why})", ok)
    check(f"{scene_name}: September's corners fail the same gate (the fault)",
          abs(PS.aspect_at(q["cornersRefined"], size, sheet["focalPx"]) / PS.TARGET[orientation] - 1) > PS.ASPECT_TOLERANCE,
          round(PS.aspect_at(q["cornersRefined"], size, sheet["focalPx"]), 4))
    check(f"{scene_name}: the sheet is inside the frame", all(0 <= p[0] <= size[0] and 0 <= p[1] <= size[1] for p in sheet["corners"]))
    new = PS.poly_mask(plate.shape, sheet["corners"])
    tube = PS.tube_mask(plate)
    check(f"{scene_name}: the sheet does not touch the tube", not ((new > 0) & (tube > 0)).any())
    old = PS.old_sheet_mask(plate, data[scene_name])
    changed = np.any(plate != clean, axis=2)
    allowed = (old > 0) & (new < 250)
    check(f"{scene_name}: cleaning changed nothing outside the old sheet's uncovered area",
          not (changed & ~allowed).any(), int((changed & ~allowed).sum()))
    visible = allowed & ~(tube > 0)
    still_art = cv2.cvtColor(clean, cv2.COLOR_BGR2HSV)[..., 1][visible] > 110
    check(f"{scene_name}: no saturated old artwork left where the old sheet showed",
          float(still_art.mean()) < 0.002, round(float(still_art.mean()), 5))

    light = cv2.imread(light_path, cv2.IMREAD_UNCHANGED).astype(np.float32) / 32768.0
    flat = lambda v: np.full((1000, 1000), v, np.uint8)[..., None].repeat(3, 2)  # noqa: E731
    W = R.OUT_LONG_SIDE
    lo, a = PS.compose_sheet(flat(40), clean, light, sheet["corners"], W, CV.coverage, CV.prepare_art, CV.warp_quad)
    hi, _ = PS.compose_sheet(flat(210), clean, light, sheet["corners"], W, CV.coverage, CV.prepare_art, CV.warp_quad)
    al = cv2.cvtColor(hi, cv2.COLOR_BGR2GRAY).astype(np.float32) - cv2.cvtColor(lo, cv2.COLOR_BGR2GRAY).astype(np.float32)
    k = W / max(size)
    c = [[x * k for x in p] for p in sheet["corners"]]
    worst = 0.0
    tested = 0
    for i in range(4):
        std, _ = CV._edge_residual(al, c[i], c[(i + 1) % 4])
        if std is not None:
            tested += 1
            worst = max(worst, std)
    check(f"{scene_name}: every sheet edge is antialiased on its line (worst {worst:.3f}, limit {CV.AA_MAX_RESIDUAL})",
          tested == 4 and worst <= CV.AA_MAX_RESIDUAL, f"{tested} edges")
    partial = ((a > 0.02) & (a < 0.98)).sum()
    check(f"{scene_name}: the edge is a soft ramp, not a binary mask", partial > 2000, int(partial))
    base = cv2.resize(clean, (lo.shape[1], lo.shape[0]), interpolation=cv2.INTER_LANCZOS4)
    reach = cv2.dilate((a > 0).astype(np.uint8), np.ones((61, 61), np.uint8)) > 0
    moved = np.abs(lo.astype(int) - base.astype(int)).max(2) > 1
    check(f"{scene_name}: the render changes nothing beyond the sheet and its shadow", not (moved & ~reach).any(),
          int((moved & ~reach).sum()))
    # Flat artwork, with the table's light divided back out, must read flat
    # everywhere the sheet fully covers -- including the pixels right at its
    # edge, where a halo (old artwork, a bright rim, a dark fringe) would show.
    lt = 1.0 + (cv2.resize(light, (hi.shape[1], hi.shape[0]), interpolation=cv2.INTER_LINEAR) - 1.0) * PS.LIGHT_GAIN
    ratio = cv2.cvtColor(hi, cv2.COLOR_BGR2GRAY).astype(np.float32) / (210.0 * lt)
    inside = a > 0.999
    rim = inside & ~(cv2.erode(inside.astype(np.uint8), np.ones((7, 7), np.uint8)) > 0)
    dev = float(np.percentile(np.abs(ratio[rim] - 1.0), 99.5))
    check(f"{scene_name}: no halo -- flat artwork reads flat right up to the edge (99.5th pct {dev:.3f})", dev < 0.03)

    check(f"{scene_name}: the light only ever darkens the artwork (max gain {float(light.max()):.3f})", float(light.max()) <= 1.0 + 1e-4)

print("\n6. render.py refuses a poster scene outside 2%, and renders one inside")
import copy  # noqa: E402
import tempfile  # noqa: E402
if all(os.path.exists(os.path.join(R.DEFAULT_SCENES, data[n]["quads"][0]["sheet"]["plate"]))
       for n in ("poster-portrait", "poster-landscape") if data[n]["quads"][0].get("sheet")):
    R.fetch_image = lambda url: np.full((2000, 1333, 3), 128, np.uint8)
    product = {"slug": "t", "listing": "image-abc-1333x2000-jpg"}
    tmp = tempfile.mkdtemp(prefix="poster-sheet-test-")
    logs = []
    res = R.render_product(product, R.DEFAULT_SCENES, data, R.DEFAULT_SHADING, R.DEFAULT_EDGES, tmp, True,
                           logs.append, kinds=["poster"])
    check("a good sheet renders", res and res["written"] and res["written"][0][1:3] == (2000, 1333), res and res["written"])
    tampered = copy.deepcopy(data)
    c = tampered["poster-portrait"]["quads"][0]["sheet"]["corners"]
    c[0][1] += 40   # the far edge 40 px nearer: a squatter sheet
    c[1][1] += 40
    logs = []
    res = R.render_product(product, R.DEFAULT_SCENES, tampered, R.DEFAULT_SHADING, R.DEFAULT_EDGES, tmp, True,
                           logs.append, kinds=["poster"])
    check("a sheet moved off its shape is REFUSED, nothing written", res and not res["written"]
          and any("REFUSED" in l for l in logs), [l for l in logs if "REFUSED" in l][:1])
else:
    print("  SKIP  plates not on this machine")

print(f"\n{passed} passed, {failed} failed.")
sys.exit(1 if failed else 0)
