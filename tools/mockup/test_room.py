"""
room.py on synthetic plates: no network, no real mockups.

    python tools/mockup/test_room.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np  # noqa: E402
import room  # noqa: E402

passed = failed = 0


def check(name, ok, extra=""):
    global passed, failed
    if ok:
        passed += 1
    else:
        failed += 1
    print(f"  {'ok  ' if ok else 'FAIL'} {name}{'  -- ' + extra if not ok and extra else ''}")


W, H = room.PLATE_SIZE
rng = np.random.default_rng(1)


def plate_with(orientation):
    """A wall with a gentle gradient, and noisy 'artwork' in the frame."""
    yy, xx = np.mgrid[0:H, 0:W]
    wall = np.stack([200 + 10 * xx / W, 205 + 5 * yy / H, 210 + 0 * xx], -1)
    p = wall.copy()
    l, t, r, b = room.FRAMES[orientation]
    p[int(t):int(b), int(l):int(r)] = rng.integers(0, 255, (int(b) - int(t), int(r) - int(l), 3))
    return np.clip(p, 0, 255).astype(np.uint8)


portrait, landscape = plate_with("portrait"), plate_with("landscape")
check("reads a portrait plate", room.plate_orientation(portrait) == "portrait")
check("reads a landscape plate", room.plate_orientation(landscape) == "landscape")

art = np.zeros((2000, 1333, 3), np.uint8)
art[:] = (20, 60, 220)
out, o = room.rebuild(portrait, art)
l, t, r, b = room.FRAMES["portrait"]
check("portrait art -> portrait", o == "portrait")
check("same size as the plate", out.shape == portrait.shape)
inside = out[int(t) + 3:int(b) - 3, int(l) + 3:int(r) - 3].astype(int)
check("canvas interior is the new art", np.abs(inside - (20, 60, 220)).max() <= 1)
mask = np.ones((H, W), bool)
mask[int(t) - room.RING_PX - 2:int(b) + room.RING_PX + 2, int(l) - room.RING_PX - 2:int(r) + room.RING_PX + 2] = False
check("plate untouched outside the canvas and ring", (out[mask] == portrait[mask]).all())
ring = out[int(t) - room.RING_PX:int(t) - 1, int(l) + 20:int(r) - 20].astype(int)
check("no old artwork left in the ring above the canvas", np.abs(ring - portrait[int(t) - 10, int(l) + 20:int(r) - 20].astype(int)).max() < 12)

land_art = np.zeros((1333, 2000, 3), np.uint8)
probs = room.check(portrait, land_art)
check("landscape art on a portrait plate is refused", probs and "portrait canvas" in probs[0])
try:
    room.rebuild(portrait, land_art)
    check("rebuild raises on a mismatch", False)
except ValueError:
    check("rebuild raises on a mismatch", True)
check("wrong-size plate refused", room.check(portrait[:1000], art) != [])
check("square art refused on shape", any("off" in p for p in room.check(portrait, np.zeros((1500, 1400, 3), np.uint8))))
check("a 1153x1745 cover is accepted (1% off 2:3)", room.check(portrait, np.zeros((1745, 1153, 3), np.uint8)) == [])
crop = room.cover_crop(np.zeros((2000, 1400, 3), np.uint8), 2 / 3)
check("cover crop centre-trims to the frame shape", crop.shape[:2] == (2000, 1333))

out2, o2 = room.rebuild(landscape, land_art)
check("landscape art on a landscape plate", o2 == "landscape")

print(f"\n  {passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
