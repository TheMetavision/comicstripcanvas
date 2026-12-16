"""
Pick each icon's canvas edge colour from its own design, and record it.

    python tools/mockup/pick-edge-colours.py                     preview, every icon with no colour yet
    python tools/mockup/pick-edge-colours.py --ids ID,ID         just these
    python tools/mockup/pick-edge-colours.py --force             re-pick ones that already have a colour
    python tools/mockup/pick-edge-colours.py --apply             write edgeColour to the DRAFTS

An icon's canvas wrap is one flat colour (netlify/functions/_shared/print-file.mjs
solidWrapFor), so the whole picture stays on the front face. The colour is the
product's `edgeColour`, and the mockups and an order's print file both read it
from there -- which is the point: the side in the mockup is the side printed.

The colour comes from edge_colour.prominent_colour on the listing image (the
face exactly as the shop shows it): the most colour-carrying thing big enough
to notice, never near-black or near-white unless the design has nothing else.
Its runners-up are shown beside it on the contact sheet; when the pick is
wrong (a caption box can win), set the right hex in the Studio's
"Canvas edge colour" field, or re-run with --set ID=#rrggbb.

PREVIEW by default: writes report.csv and contact sheets to
    Documents\\Comic Strip Canvas\\Comic Icons\\_edge-colours\\<stamp>\\
and sends nothing. --apply writes edgeColour to drafts.<id> (a draft is created
from the published document when there is none); nothing is published.
"""
import argparse
import csv
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
try:
    import cv2
    import numpy as np
except ImportError:
    sys.exit("This needs opencv-python and numpy:\n    python -m pip install opencv-python numpy")
from edge_colour import prominent_colour, hex_to_bgr  # noqa: E402

PROJECT, DATASET = "lwbwahym", "production"
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DOCS = os.environ.get("CSC_DOCS") or r"C:\Users\chris\Documents\Comic Strip Canvas"
HEX = re.compile(r"^#[0-9a-fA-F]{6}$")
SAMPLE_W = 800          # the listing is fetched at this width; the answer is a broad colour


def env_token(names):
    for n in names:
        if os.environ.get(n):
            return os.environ[n].strip()
    p = os.path.join(ROOT, ".env")
    if os.path.exists(p):
        env = open(p, encoding="utf-8").read()
        for n in names:
            m = re.search(rf"^{n}\s*=\s*(.+)$", env, re.M)
            if m:
                return m.group(1).strip().strip("'\"")
    return None


def api(path, token, body=None):
    url = f"https://{PROJECT}.api.sanity.io/v2021-10-21/{path}"
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, headers={
        "Authorization": f"Bearer {token}", **({"Content-Type": "application/json"} if data else {})})
    for n in range(3):
        try:
            with urllib.request.urlopen(req, timeout=90) as r:
                out = json.load(r)
            break
        except urllib.error.HTTPError:
            raise
        except OSError:
            if n == 2:
                raise
            time.sleep(2 * (n + 1))
    if "error" in out:
        raise RuntimeError(json.dumps(out["error"]))
    return out


def groq(q, token, params=None):
    url = f"data/query/{DATASET}?query={urllib.parse.quote(q)}"
    for k, v in (params or {}).items():
        url += f"&${k}=" + urllib.parse.quote(json.dumps(v))
    return api(url, token)["result"]


def cdn(ref, w=None):
    m = re.match(r"^image-([a-f0-9]+)-(\d+x\d+)-(\w+)$", ref or "")
    if not m:
        return None
    u = f"https://cdn.sanity.io/images/{PROJECT}/{DATASET}/{m.group(1)}-{m.group(2)}.{m.group(3)}"
    return f"{u}?w={w}" if w else u


def fetch(url, tries=3):
    for n in range(tries):
        try:
            with urllib.request.urlopen(url, timeout=120) as r:
                return cv2.imdecode(np.frombuffer(r.read(), np.uint8), cv2.IMREAD_COLOR)
        except OSError:
            if n == tries - 1:
                raise
            time.sleep(2 * (n + 1))


def products(token, category, ids):
    q = ('*[_type=="product" && category==$cat'
         + (' && (_id in $ids || _id in $dids)' if ids else '')
         + ']{_id, title, "slug": slug.current, edgeColour, '
         + '"listing": coalesce(images[_key=="listing"][0].asset._ref, images[0].asset._ref)}')
    params = {"cat": category}
    if ids:
        params.update({"ids": ids, "dids": [f"drafts.{i}" for i in ids]})
    rows = groq(q, token, params)
    by = {}
    for r in rows:                       # a draft wins over its published document
        base = r["_id"].replace("drafts.", "")
        if base not in by or r["_id"].startswith("drafts."):
            by[base] = {**r, "base": base, "hasDraft": r["_id"].startswith("drafts.") or by.get(base, {}).get("hasDraft", False)}
        elif r["_id"].startswith("drafts."):
            by[base]["hasDraft"] = True
    for base, r in by.items():
        r["hasDraft"] = any(x["_id"] == f"drafts.{base}" for x in rows)
    return sorted(by.values(), key=lambda r: (r.get("title") or "").lower())


def tile(img, hexes, title, w=300):
    """The design with a band of its edge colour round it, as a canvas side would read, plus runners-up."""
    h = round(img.shape[0] * w / img.shape[1])
    face = cv2.resize(img, (w, h), interpolation=cv2.INTER_AREA)
    band = 22
    t = cv2.copyMakeBorder(face, band, band, band, band, cv2.BORDER_CONSTANT, value=hex_to_bgr(hexes[0]))
    swatches = np.full((34, t.shape[1], 3), 255, np.uint8)
    for i, hx in enumerate(hexes[1:4]):
        cv2.rectangle(swatches, (4 + i * 40, 4), (36 + i * 40, 30), hex_to_bgr(hx), -1)
    cv2.putText(swatches, hexes[0], (130, 23), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (0, 0, 0), 1, cv2.LINE_AA)
    label = np.full((26, t.shape[1], 3), 255, np.uint8)
    cv2.putText(label, title[:34], (4, 18), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 0, 0), 1, cv2.LINE_AA)
    return np.vstack([label, t, swatches])


def sheets(tiles, out_dir, per=24, cols=6):
    files = []
    for n in range(0, len(tiles), per):
        chunk = tiles[n:n + per]
        H = max(t.shape[0] for t in chunk); W = max(t.shape[1] for t in chunk)
        cells = [cv2.copyMakeBorder(t, 0, H - t.shape[0] + 10, 0, W - t.shape[1] + 10, cv2.BORDER_CONSTANT, value=(235, 235, 235)) for t in chunk]
        while len(cells) % cols:
            cells.append(np.full_like(cells[0], 235))
        rows = [np.hstack(cells[i:i + cols]) for i in range(0, len(cells), cols)]
        f = os.path.join(out_dir, f"edge-colours-{n // per + 1:02d}.jpg")
        cv2.imwrite(f, np.vstack(rows), [cv2.IMWRITE_JPEG_QUALITY, 85])
        files.append(f)
    return files


def write_draft(token, r, hx):
    """edgeColour on drafts.<id>: created from the published document when there is no draft."""
    did = f"drafts.{r['base']}"
    muts = []
    if not r["hasDraft"]:
        pub = groq("*[_id==$id][0]", token, {"id": r["base"]})
        if not pub:
            raise RuntimeError(f"{r['base']}: no published document to start a draft from")
        doc = {k: v for k, v in pub.items() if k not in ("_rev", "_updatedAt", "_createdAt")}
        doc["_id"] = did
        muts.append({"createIfNotExists": doc})
    muts.append({"patch": {"id": did, "set": {"edgeColour": hx}}})
    api(f"data/mutate/{DATASET}?returnIds=true", token, {"mutations": muts})


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[1])
    ap.add_argument("--category", default="comic-book-icons")
    ap.add_argument("--ids", default="")
    ap.add_argument("--force", action="store_true", help="re-pick products that already have a colour")
    ap.add_argument("--set", action="append", default=[], help="ID=#rrggbb, a colour chosen by eye (wins over the pick)")
    ap.add_argument("--apply", action="store_true", help="write edgeColour to the drafts")
    ap.add_argument("--out", default=None)
    a = ap.parse_args(argv)

    chosen = {}
    for s in a.set:
        i, _, hx = s.partition("=")
        if not HEX.match(hx):
            sys.exit(f"--set {s}: not a six-digit hex colour")
        chosen[i.replace("drafts.", "")] = hx.lower()
    ids = [i.strip().replace("drafts.", "") for i in a.ids.split(",") if i.strip()]
    if ids:
        ids += list(chosen)          # --set alongside --ids: those too; on its own it does not narrow the run
    token = env_token(["SANITY_WRITE_TOKEN"] if a.apply else ["SANITY_READ_TOKEN", "SANITY_WRITE_TOKEN"])
    if not token:
        sys.exit("needs SANITY_READ_TOKEN (or SANITY_WRITE_TOKEN for --apply), environment or .env")

    rows = products(token, a.category, sorted(set(ids)))
    out = a.out or os.path.join(DOCS, "Comic Icons", "_edge-colours", time.strftime("%Y-%m-%d_%H%M%S"))
    os.makedirs(out, exist_ok=True)
    report, tiles = [], []
    for r in rows:
        if r.get("edgeColour") and not a.force and r["base"] not in chosen:
            report.append({**r, "pick": r["edgeColour"], "runnersUp": "", "action": "kept (already set)"})
            continue
        img = fetch(cdn(r["listing"], SAMPLE_W)) if r.get("listing") else None
        if img is None:
            report.append({**r, "pick": "", "runnersUp": "", "action": "NO LISTING IMAGE"})
            print(f"  {r['title']}: no listing image")
            continue
        pick, detail = prominent_colour(img, detail=True)
        runners = [d["hex"] for d in detail[1:4]]
        if r["base"] in chosen:
            pick = chosen[r["base"]]
        tiles.append(tile(img, [pick] + runners, r.get("title") or r["base"]))
        action = "preview"
        if a.apply:
            write_draft(token, r, pick)
            action = "written to draft"
        report.append({**r, "pick": pick, "runnersUp": " ".join(runners), "action": action})
        print(f"  {r.get('title')}: {pick}  ({action})")

    with open(os.path.join(out, "report.csv"), "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["Product ID", "Title", "Slug", "Edge colour", "Runners-up", "Action"])
        for r in report:
            w.writerow([r["base"], r.get("title"), r.get("slug"), r["pick"], r["runnersUp"], r["action"]])
    files = sheets(tiles, out) if tiles else []
    print(f"\n  {len(report)} product(s); {sum(1 for r in report if r['action'] in ('preview', 'written to draft'))} picked"
          f"{'' if a.apply else ' — PREVIEW, nothing written'}")
    print(f"  report: {os.path.join(out, 'report.csv')}")
    for f in files:
        print(f"  sheet:  {f}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
