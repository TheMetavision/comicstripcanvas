"""
Measure every candidate still for a comic strip, for tools/builder/compose.mjs.

    python tools/builder/strip-stills.py <image> [<image> ...]

Prints one JSON line per image:

    {"file", "width", "height",
     "phash": 64-bit perceptual hash as 16 hex digits (DCT of a 32x32 grey copy),
     "sharpness": variance of the Laplacian on a copy 512 px on its short side,
     "brightness": mean luma 0..1, "clipped": share of pixels at either end,
     "saliency": {"x", "y"} the centre of what stands out, in the image's pixels,
     "faces": [...] as tools/builder/face.py gives them, largest first}

Saliency is the image's own contrast against a heavily blurred copy of itself
in Lab, weighted towards the middle a little -- what the eye goes to when
there is no face to go to. (The contrib saliency module is not in this
OpenCV build.)
"""
import json
import os
import sys

os.environ.setdefault('OPENCV_LOG_LEVEL', 'ERROR')
import cv2  # noqa: E402
import numpy as np  # noqa: E402

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import face  # noqa: E402


def phash(grey):
    small = cv2.resize(grey, (32, 32), interpolation=cv2.INTER_AREA).astype(np.float32)
    d = cv2.dct(small)[:8, :8]
    med = np.median(d.flatten()[1:])
    bits = (d.flatten() > med).astype(np.uint8)
    return ''.join('%x' % int(''.join(str(b) for b in bits[i:i + 4]), 2) for i in range(0, 64, 4))


def measure(path):
    img = face.load(path)
    h, w = img.shape[:2]
    grey = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    k = 512 / min(w, h)
    g512 = cv2.resize(grey, (max(1, round(w * k)), max(1, round(h * k))), interpolation=cv2.INTER_AREA)
    sharp = float(cv2.Laplacian(g512, cv2.CV_64F).var())
    bright = float(g512.mean() / 255)
    clipped = float(((g512 <= 4) | (g512 >= 251)).mean())

    s = 256 / max(w, h)
    small = cv2.resize(img, (max(1, round(w * s)), max(1, round(h * s))), interpolation=cv2.INTER_AREA)
    lab = cv2.cvtColor(small, cv2.COLOR_BGR2LAB).astype(np.float32)
    blur = cv2.GaussianBlur(lab, (0, 0), max(small.shape[:2]) / 6)
    sal = np.sqrt(((lab - blur) ** 2).sum(axis=2))
    sal = cv2.GaussianBlur(sal, (0, 0), 3)
    yy, xx = np.mgrid[0:sal.shape[0], 0:sal.shape[1]]
    cy, cx = (sal.shape[0] - 1) / 2, (sal.shape[1] - 1) / 2
    centre = np.exp(-(((xx - cx) / sal.shape[1]) ** 2 + ((yy - cy) / sal.shape[0]) ** 2) / 0.18)
    wgt = sal * centre
    tot = float(wgt.sum()) or 1.0
    sx, sy = float((wgt * xx).sum() / tot) / s, float((wgt * yy).sum() / tot) / s

    f = face.faces(path)
    return {'file': path, 'width': w, 'height': h, 'phash': phash(grey),
            'sharpness': round(sharp, 1), 'brightness': round(bright, 3), 'clipped': round(clipped, 4),
            'saliency': {'x': round(sx, 1), 'y': round(sy, 1)}, 'faces': f['faces']}


if __name__ == '__main__':
    for p in sys.argv[1:]:
        try:
            print(json.dumps(measure(p)), flush=True)
        except Exception as e:  # one bad file must not hide the rest
            print(json.dumps({'file': p, 'error': str(e)}), flush=True)
