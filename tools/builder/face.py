"""
Face boxes on cut-out artwork, for tools/builder/compose.mjs.

    python tools/builder/face.py <image> [<image> ...]

Prints one JSON line per image:

    {"file": ..., "width": W, "height": H,
     "faces": [{"x","y","w","h","score","landmarks": {"rightEye","leftEye","nose","mouthRight","mouthLeft"}}, ...]}

largest face first, in the image's own pixels. OpenCV's YuNet
(cv2.FaceDetectorYN) with the model in tools/builder/models/
(face_detection_yunet_2023mar.onnx, MIT, from opencv_zoo).

A cut-out is mostly transparent, and a transparent pixel is black underneath,
so it is flattened onto mid grey first: a black surround reads as hair to a
face detector. The image is tried at two scales because YuNet has a preferred
face size, and a head-and-shoulders cut-out and a full-length one put the
face at very different sizes; boxes from both are merged.
"""
import json
import os
import sys

os.environ.setdefault('OPENCV_LOG_LEVEL', 'ERROR')   # before cv2 loads: its dnn warnings are noise here
import cv2  # noqa: E402
import numpy as np

MODEL = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'models', 'face_detection_yunet_2023mar.onnx')
SCALES = (640, 1280)          # long side, in pixels
SCORE = 0.6
NMS = 0.3


def load(path):
    img = cv2.imdecode(np.fromfile(path, dtype=np.uint8), cv2.IMREAD_UNCHANGED)
    if img is None:
        raise ValueError(f'could not read {path}')
    if img.ndim == 2:
        img = cv2.cvtColor(img, cv2.COLOR_GRAY2BGR)
    if img.shape[2] == 4:
        a = img[:, :, 3:4].astype(np.float32) / 255.0
        img = (img[:, :, :3].astype(np.float32) * a + 128.0 * (1.0 - a)).astype(np.uint8)
    return img


def iou(a, b):
    x0, y0 = max(a['x'], b['x']), max(a['y'], b['y'])
    x1, y1 = min(a['x'] + a['w'], b['x'] + b['w']), min(a['y'] + a['h'], b['y'] + b['h'])
    inter = max(0.0, x1 - x0) * max(0.0, y1 - y0)
    return inter / (a['w'] * a['h'] + b['w'] * b['h'] - inter + 1e-9)


def faces(path):
    img = load(path)
    h, w = img.shape[:2]
    found = []
    for long_side in SCALES:
        k = long_side / max(w, h)
        sw, sh = max(1, round(w * k)), max(1, round(h * k))
        small = cv2.resize(img, (sw, sh), interpolation=cv2.INTER_AREA if k < 1 else cv2.INTER_CUBIC)
        det = cv2.FaceDetectorYN.create(MODEL, '', (sw, sh), SCORE, NMS, 5000)
        _, out = det.detect(small)
        for row in (out if out is not None else []):
            pt = lambda i: [round(float(row[i] / k), 1), round(float(row[i + 1] / k), 1)]  # noqa: E731
            found.append({'x': float(row[0] / k), 'y': float(row[1] / k), 'w': float(row[2] / k),
                          'h': float(row[3] / k), 'score': round(float(row[14]), 3),
                          # YuNet's five landmarks, in the image's own pixels
                          'landmarks': {'rightEye': pt(4), 'leftEye': pt(6), 'nose': pt(8),
                                        'mouthRight': pt(10), 'mouthLeft': pt(12)}})
    found.sort(key=lambda f: (-f['score']))
    kept = []
    for f in found:                       # one box per face across the two scales
        if all(iou(f, g) < 0.4 for g in kept):
            kept.append(f)
    kept.sort(key=lambda f: -(f['w'] * f['h']))
    return {'file': path, 'width': w, 'height': h,
            'faces': [{k2: round(v, 1) if k2 not in ('score', 'landmarks') else v for k2, v in f.items()} for f in kept]}


if __name__ == '__main__':
    for p in sys.argv[1:]:
        try:
            print(json.dumps(faces(p)), flush=True)
        except Exception as e:            # one bad file must not hide the rest
            print(json.dumps({'file': p, 'error': str(e), 'faces': []}), flush=True)
