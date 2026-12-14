"""
canvas.py: the room / studio compositor and its checks.

    python tools/mockup/test_canvas.py

Pure parts on synthetic arrays; then, if the scene photographs and their
measurements are on this machine (they are gitignored), one full room and one
studio composite from synthetic print files whose wrap bands are coloured per
side, to prove the right band lands on the right side and every check passes.
"""
import json
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import cv2  # noqa: E402
import numpy as np  # noqa: E402
import canvas as C  # noqa: E402

passed = failed = 0


def check(name, ok, extra=""):
    global passed, failed
    if ok:
        passed += 1
    else:
        failed += 1
    print(f"  {'PASS' if ok else 'FAIL'}  {name}{(' - ' + str(extra)) if extra != '' else ''}")


print("\n1. band_of: which strip of the wrap, which way round")
W, H, WR = 100, 80, 20
p = np.zeros((H, W, 3), np.uint8)
yy, xx = np.mgrid[0:H, 0:W]
p[..., 0] = xx          # channel 0 = column, channel 1 = row: each pixel says where it came from
p[..., 1] = yy
L, R, T, B = WR, W - WR, WR, H - WR
top, right, bottom, left = (C.band_of(p, WR, 5, s) for s in range(4))
check("top: row 0 is the row above the fold, columns run left to right",
      top[0, 0, 1] == T - 1 and top[4, 0, 1] == T - 5 and top[0, 0, 0] == L and top[0, -1, 0] == R - 1)
check("right: row 0 is the column past the fold, columns run top to bottom",
      right[0, 0, 0] == R and right[4, 0, 0] == R + 4 and right[0, 0, 1] == T and right[0, -1, 1] == B - 1)
check("bottom: row 0 is the row below the fold, columns run right to left",
      bottom[0, 0, 1] == B and bottom[0, 0, 0] == R - 1 and bottom[0, -1, 0] == L)
check("left: row 0 is the column before the fold, columns run bottom to top",
      left[0, 0, 0] == L - 1 and left[4, 0, 0] == L - 5 and left[0, 0, 1] == B - 1 and left[0, -1, 1] == T)
check("shapes: depth rows by the side's length", top.shape[:2] == (5, R - L) and right.shape[:2] == (5, B - T))
try:
    C.band_of(p, WR, WR + 1, 0)
    check("a side deeper than the wrap is refused", False)
except ValueError:
    check("a side deeper than the wrap is refused", True)
check("face_of is the print less its wrap", C.face_of(p, WR).shape[:2] == (H - 2 * WR, W - 2 * WR))

print("\n2. coverage: antialiased, not binary")
a = C.coverage([[10, 10], [30.5, 10], [30.5, 20], [10, 20]], (40, 40))
check("inside 1, outside 0", a[15, 20] > 0.99 and a[15, 35] < 0.01 and a[5, 20] < 0.01)
check("a half-covered pixel is about half", 0.35 < a[15, 30] < 0.65, round(float(a[15, 30]), 3))

print("\n3. the checks")
quad = [[0, 0], [10, 0], [10, 10], [0, 10]]
good = [{"name": "q", "quad": quad, "panels": {1: [[10, 0], [10, 10], [12, 11], [12, -1]]}}]
bad = [{"name": "q", "quad": quad, "panels": {1: [[11, 0], [10, 10], [12, 11], [12, -1]]}}]
check("junctions: a side whose inner corners are the face's passes", C.check_junctions(good)["ok"])
check("junctions: one a pixel off fails", not C.check_junctions(bad)["ok"], C.check_junctions(bad)["bad"])
drawn = np.zeros((50, 50), np.float32)
drawn[10:40, 10:40] = 1
sliver = np.zeros((50, 50), bool)
sliver[10:40, 40] = True
far = np.zeros((50, 50), bool)
far[10:20, 46] = True
check("covered: a 1 px keyed rim against the drawn edge is a sliver", C.check_covered(sliver, drawn)["ok"])
check("covered: keyed pink 6 px from anything drawn fails", not C.check_covered(far, drawn)["ok"])
check("covered: nothing left is fine", C.check_covered(np.zeros((5, 5), bool), np.ones((5, 5), np.float32))["ok"])

print("\n4. full composites (needs the local scene files)")
have = all(os.path.exists(x) for x in (C.CORNERS, C.SHADING, C.EDGES)) and os.path.exists(os.path.join(C.DEFAULT_SCENES, "room-portrait.png"))
if not have:
    print("  SKIP  scene photographs / measurements not on this machine")
else:
    COL = {"top": (0, 0, 220), "right": (0, 200, 0), "bottom": (220, 0, 0), "left": (0, 220, 220)}   # BGR

    def synthetic(path, fw, fh, wrap):
        img = np.full((fh + 2 * wrap, fw + 2 * wrap, 3), 128, np.uint8)
        img[:wrap] = COL["top"]
        img[-wrap:] = COL["bottom"]
        img[:, :wrap] = COL["left"]
        img[:, -wrap:] = COL["right"]
        f = img[wrap:-wrap, wrap:-wrap]
        f[(np.indices(f.shape[:2]).sum(0) // 60) % 2 == 0] = 40
        cv2.imwrite(path, img)
        return path

    tmp = tempfile.mkdtemp(prefix="canvas-test-")
    for scene, faces in (("room-portrait", {"room": "standard"}),
                         ("studio-landscape", {"standard-18mm": "standard", "premium-gallery-38mm": "gallery"})):
        land = "landscape" in scene
        jobs = {}
        for quad, fin in faces.items():
            wrap, depth = (450, 18 / 25.4 * 300) if fin == "standard" else (750, 38 / 25.4 * 300)
            fw, fh = (3600, 2400) if land else (2400, 3600)
            jobs[quad] = {"print": synthetic(os.path.join(tmp, f"{scene}-{fin}.png"), fw, fh, wrap), "wrapPx": wrap, "depthPx": depth}
        out = os.path.join(tmp, f"{scene}.jpg")
        rep = C.run({"scene": scene, "out": out, "faces": jobs})
        check(f"{scene}: every check passes", rep["ok"], [(c["name"], c.get("bad")) for c in rep["checks"] if not c["ok"]])
        info = json.load(open(C.CORNERS))[scene]
        sc = cv2.imread(os.path.join(C.DEFAULT_SCENES, f"{scene}.png"))
        geom = C.geometry(sc, cv2.imread(os.path.join(C.EDGES, f"{scene}.png"), 0), info)
        img = cv2.imread(out)
        k = img.shape[1] / sc.shape[1]
        for g in geom:
            for i, poly in g["panels"].items():
                side = C.SIDES[i]
                cx, cy = np.mean(C.up(poly, k), axis=0)
                px = img[int(cy), int(cx)].astype(int)
                want = np.array(COL[side])
                dom = int(np.argmax(want)) if side in ("top", "right", "bottom") else None
                if dom is not None:
                    hit = px[dom] > 2 * max(px[j] for j in range(3) if j != dom)
                else:   # left is yellow: green and red both well over blue
                    hit = min(px[1], px[2]) > 2 * px[0]
                check(f"{scene} {g['name']}: its {side} side shows the {side} band of the print", hit, px.tolist())

print(f"\n{passed} passed, {failed} failed.")
sys.exit(1 if failed else 0)
