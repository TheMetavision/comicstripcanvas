/**
 * cover-furniture.js
 * ---------------------------------------------------------------------------
 * The Classic cover's two automatic decisions, as pure arithmetic so they can
 * be tested without a browser. The builder (studio and customer) calls them;
 * compose reaches them through the studio's window.__cscStudio hook. Neither
 * lays anything out: they return numbers the builder's own layout() and box
 * code then apply, so the proof and the print stay one SVG.
 *
 * 1. placeArt -- how big the cut-out is and where it goes.
 *
 *    - At least full width and centred: the drawn image is never narrower
 *      than the cover (art width >= COVER_CANVAS.width) and its centre is the
 *      cover's, so a side the photo cuts the subject at runs past both trims.
 *    - Never smaller than the earlier Classic fit for the same cut-out: the
 *      main face as tall as subject-fit.js's head-at-target zoom made it
 *      (COVER_FACE_FIT.faceH), so a subject is as close-up as it was before
 *      the new layout.
 *    - Scaled up past that when the subject is small in its photo, until its
 *      face(s) span FACE_SPAN of the cover's width -- 62% for one face, 70%
 *      for two or more (a couple's heads sit either side of the burst's
 *      centre seam, and at 62% the seam shows as a gap between them). Those
 *      two numbers are the approved mock-up's: Del Boy (one face, 63% of his
 *      photo's width) stays at full width; the wedding couple (two, 50%) and
 *      the puppy (one, 43%) go to 1.4x. That target only ever makes the
 *      subject bigger, up to MAX_ART_SCALE.
 *    - Faces under FACE_MIN_SIZE of the largest are background people: they
 *      count for none of this, and may be cropped or covered.
 *    - Grown further, up to MAX_GROW_SCALE, when that is the only way the
 *      bottom bleeds -- centred, spilling off both sides -- as long as the
 *      main face stays on the printed page.
 *    - The top of the head tucks just under the title (TUCK above the title's
 *      lowest edge, outline included -- where the mock-up's three subjects
 *      sit, their heads' tops at y 772..1042), and
 *      the face -- eyes to chin -- is entirely below the title's bottom edge,
 *      FACE_GAP clear. Where the two disagree, the face wins and the head
 *      moves down.
 *    - The bottom bleeds wherever the photo cuts the subject there, and a top
 *      the photo cuts is hidden: behind the title where the title spans the
 *      cut, behind the masthead bar elsewhere.
 *
 * 2. placeFurniture -- where the LAUNCH badge, the caption box and the
 *    barcode go. Each is tried at every position on a grid inside the safe
 *    margin and scored by what it covers: empty burst nothing, body or
 *    clothes their alpha, hair or headwear HEAD_WEIGHT times that (on a
 *    full picture, background BACKGROUND_WEIGHT times). It may never come
 *    within FACE_MARGIN (3% of the cover's width) of the protected face --
 *    the ellipse in the face box from the eye line round the chin -- leave
 *    the safe margin, or overlap the masthead, the title or
 *    the others. Caption first (along the bottom, leaning left), then the
 *    barcode (right side, low), then the badge (left side, between the
 *    title and the caption, shrunk from 1.0 to 0.75 to fit). An override
 *    wins outright.
 *
 * 3. placePicture / planPicture -- the full-bleed cover: the picture covers
 *    its panel (the canvas and the wrap) with the face below the title, and
 *    the furniture is scored over the whole picture.
 */
import {
  COVER_CANVAS, SAFE, TRIM, BADGE, BARCODE, CAPTION, FURNITURE_DEFAULT, mastheadObstacles, clampBadge,
} from './cover-layout.js';
import { COVER_FACE_FIT } from './subject-fit.js';

/* ------------------------------------------------------------- art */

export const FACE_SPAN = Object.freeze({ one: 0.62, many: 0.70 });
export const MAX_ART_SCALE = 1.6;      // times full width: as far as the face-span target goes
export const MAX_GROW_SCALE = 2.5;     // times full width: as far as the art grows to bleed, or for the old fit
export const SCALE_STEP = 0.05;
export const TUCK = 380;               // head top this far above the title's lowest edge
export const FACE_GAP = 60;            // eyes this far below the title's bottom
/* YuNet's eye landmarks are eye CENTRES; the eye's top is this fraction of the face's height above. */
export const EYE_HALF = 0.04;
/* A second face counts only if it is a real one beside the first: at least this
   share of the largest face's size (the square root of its area, so a face
   60% as tall and as wide) and not mostly inside it. A smaller one is a
   background person: it counts for neither the size nor the face clearance. */
export const FACE_MIN_SIZE = 0.6;

/** The faces worth placing against, largest (the main face) first: big enough, and not nested inside a bigger one. */
export function realFaces(faces) {
  const list = (faces || []).filter((f) => f && f.w > 0 && f.h > 0)
    .sort((a, b) => b.w * b.h - a.w * a.h);
  if (!list.length) return [];
  const big = list[0].w * list[0].h;
  const out = [];
  for (const f of list) {
    if (f.w * f.h < big * FACE_MIN_SIZE * FACE_MIN_SIZE) continue;
    const nested = out.some((o) => {
      const ix = Math.max(0, Math.min(o.x + o.w, f.x + f.w) - Math.max(o.x, f.x));
      const iy = Math.max(0, Math.min(o.y + o.h, f.y + f.h) - Math.max(o.y, f.y));
      return ix * iy > 0.5 * f.w * f.h;
    });
    if (!nested) out.push(f);
  }
  return out;
}

/**
 * The protected parts of a face, in the image's own pixels: the core (eyes to
 * chin, across the face box) and the ears (wider, but only from the eyes to
 * the mouth -- below the ear, beside the jaw, is where the mock-up puts the
 * badge, and the jawline itself is inside the core).
 */
export function faceZone(f) {
  const L = f.landmarks;
  const eyes = L && L.rightEye && L.leftEye ? Math.min(L.rightEye[1], L.leftEye[1]) : f.y + 0.40 * f.h;
  const mouth = L && L.mouthRight && L.mouthLeft ? Math.max(L.mouthRight[1], L.mouthLeft[1]) : f.y + 0.78 * f.h;
  const y0 = eyes - EYE_HALF * f.h;
  return {
    x0: f.x, x1: f.x + f.w, y0, y1: f.y + f.h,
    ears: { x0: f.x - EAR_REACH * f.w, x1: f.x + (1 + EAR_REACH) * f.w, y0, y1: mouth },
  };
}
/* How far past the face box an ear reaches, as a share of the face's width. */
export const EAR_REACH = 0.15;

/**
 * The subject's head as a face box, from its alpha alone: for the customer
 * builder, which has no face detector. The head is the top of the subject;
 * its width is the widest run of opaque cells through the head's centre in
 * the top fifth, and the face is the lower part of a head that size.
 *
 * @param {object} g  {data: alpha 0..255 per cell, cols, rows, cell} -- see occupancy()
 * @param {{x,y,w,h}} img  the drawn image, canvas units (grid cells are image-relative)
 * @returns {{x,y,w,h}|null} in the grid's own units (cells), or null with no subject
 */
export function estimateFace(g) {
  const { data, cols, rows } = g;
  const on = (x, y) => data[y * cols + x] >= 128;
  const rowCount = new Uint32Array(rows);
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) if (on(x, y)) rowCount[y]++;
  const max = Math.max(...rowCount);
  if (!max) return null;
  let y0 = 0; while (y0 < rows && rowCount[y0] < max * 0.05) y0++;
  let y1 = rows - 1; while (y1 > y0 && rowCount[y1] < max * 0.05) y1--;
  const band = Math.max(1, Math.round((y1 - y0 + 1) * 0.08));
  let sx = 0, n = 0;
  for (let y = y0; y < y0 + band; y++) for (let x = 0; x < cols; x++) if (on(x, y)) { sx += x; n++; }
  const cx = n ? sx / n : cols / 2;
  let headW = 0;
  for (let y = y0; y <= Math.min(y1, y0 + Math.round((y1 - y0 + 1) * 0.2)); y++) {
    let a = Math.round(cx), b = Math.round(cx);
    if (!on(Math.max(0, Math.min(cols - 1, a)), y)) continue;
    while (a > 0 && on(a - 1, y)) a--;
    while (b < cols - 1 && on(b + 1, y)) b++;
    headW = Math.max(headW, b - a + 1);
  }
  headW = Math.min(headW || cols * 0.4, cols * 0.7);
  return { x: cx - 0.42 * headW, y: y0 + 0.28 * headW, w: 0.84 * headW, h: 1.05 * headW, estimated: true };
}

/**
 * Size and position for the cut-out.
 *
 * @param {object} a
 * @param {number} a.natW, a.natH
 * @param {object} a.bounds       alphaBounds() of the cut-out, image pixels
 * @param {Array}  a.faces        face boxes in image pixels (YuNet's, or one estimateFace)
 * @param {number} a.titleBottom  the title's lowest edge over the face's columns, canvas units
 * @param {function} [a.titleBottomOver]  (x0, x1) => lowest title edge over that span; defaults to titleBottom
 * @param {{bottom,left,right,top}} [a.cut]  which edges the photo cuts the subject at (cutEdges);
 *        cut.topSpan [x0, x1] is where along the top, in image pixels
 * @param {function} [a.hiddenBelow]  (x0, x1) => the lowest y at which a straight edge across that
 *        span is still hidden (behind the title or the bar), canvas units
 * @returns {{ok, reason?, x, y, w, h, scale}} the drawn image rect, canvas units
 */
export function placeArt({ natW, natH, bounds, faces = [], titleBottom, titleBottomOver = null,
  cut = { bottom: false, left: false, right: false, top: false }, hiddenBelow = () => 0, canvas = COVER_CANVAS,
  scale: forcedScale = null, lift = 0, trim = TRIM }) {
  const W0 = canvas.width;
  const list = realFaces(faces);
  const main = list[0] || null;
  /* Width: the larger of the earlier Classic fit (the main face at the old
     head-at-target height) and the face-span target; never below full width. */
  let scale = 1, base = 1;
  if (forcedScale != null) scale = forcedScale;
  else if (list.length) {
    const fx0 = Math.min(...list.map((f) => f.x)), fx1 = Math.max(...list.map((f) => f.x + f.w));
    const share = (fx1 - fx0) / natW;
    const want = list.length > 1 ? FACE_SPAN.many : FACE_SPAN.one;
    const span = Math.min(MAX_ART_SCALE, want / share);
    const old = Math.min(MAX_GROW_SCALE, (natW * COVER_FACE_FIT.faceH / main.h) / W0);
    base = Math.max(1, span);
    scale = +Math.max(base, old).toFixed(2);
  }
  const tb = (x0, x1) => (titleBottomOver ? titleBottomOver(x0, x1) : titleBottom);
  const attempt = (s) => {
    const w = W0 * s, k = w / natW, h = natH * k;
    /* Across: centred, as in the approved mock-up (all three are centred
       on the cover, whatever their scale). */
    const x = (canvas.width - w) / 2;
    /* The main face on the printed page: not cut by the trim at either side. */
    if (main && (x + main.x * k < trim.left - 0.5 || x + (main.x + main.w) * k > trim.right + 0.5)) {
      return { ok: false, x, y: 0, w, h, scale: s, why: 'side',
        reason: `at ${s.toFixed(2)}x width the face would run off the printed page at the side` };
    }
    /* Down: head top TUCK above the title's bottom ... */
    const topImg = bounds ? bounds.y0 : 0;
    const headX0 = x + (bounds ? bounds.x0 : 0) * k, headX1 = x + (bounds ? bounds.x1 + 1 : natW) * k;
    let y = tb(Math.max(0, headX0), Math.min(canvas.width, headX1)) - TUCK - topImg * k - lift;
    /* ... unless that puts any face's eyes above the title's bottom. */
    for (const f of list) {
      const z = faceZone(f);
      const zx0 = x + z.ears.x0 * k, zx1 = x + z.ears.x1 * k;
      const need = tb(Math.max(0, zx0), Math.min(canvas.width, zx1)) + FACE_GAP - z.y0 * k;
      if (y < need) y = need;
    }
    /* A top the photo cuts must be hidden, not loose in the burst: lift the
       image until its top edge is behind the title or the bar, then check the
       face still clears the title. */
    if (cut.top) {
      const span = cut.topSpan || [0, natW];
      const limit = hiddenBelow(Math.max(0, x + span[0] * k), Math.min(canvas.width, x + (span[1] + 1) * k));
      if (y > limit) {
        y = limit;
        const clash = list.find((f) => {
          const z = faceZone(f);
          return y + z.y0 * k < tb(Math.max(0, x + z.x0 * k), Math.min(canvas.width, x + z.x1 * k)) + FACE_GAP - 0.5;
        });
        if (clash) {
          return { ok: false, x, y, w, h, scale: s, why: 'top',
            reason: 'the photo cuts the subject at the top, and hiding that edge behind the title puts the eyes behind it too' };
        }
      }
    }
    if (cut.bottom && y + h < canvas.height) {
      return { ok: false, x, y, w, h, scale: s, why: 'bottom',
        reason: `the cut-out bottom would end at y ${Math.round(y + h)}, above the trim (${canvas.height})` };
    }
    return { ok: true, x, y, w, h, scale: s };
  };
  let r = attempt(scale);
  if (forcedScale == null) {
    /* The old fit put the face off the page at the side: back towards the
       face-span size until it does not. */
    for (let s = +(scale - SCALE_STEP).toFixed(2); !r.ok && r.why === 'side' && s >= base - 1e-9; s = +(s - SCALE_STEP).toFixed(2)) {
      r = attempt(s);
    }
    /* Too short to bleed at the bottom: bigger until it does, up to
       MAX_GROW_SCALE, as long as the face stays on the page. */
    const from = r.scale;
    let last = r;
    for (let s = +(from + SCALE_STEP).toFixed(2); last.why === 'bottom' && s <= MAX_GROW_SCALE + 1e-9; s = +(s + SCALE_STEP).toFixed(2)) {
      last = attempt(s);
      if (last.ok) { r = { ...last, grownFrom: from }; break; }
      if (last.why !== 'bottom') {
        r = { ...r, reason: `${r.reason}; growing it to bleed (${s.toFixed(2)}x) ${last.why === 'side' ? 'would put the face off the printed page at the side'
          : 'would put the eyes behind the title'}` };
        break;
      }
    }
    if (!r.ok && r.why === 'bottom' && last.why === 'bottom') {
      r = { ...r, reason: `${r.reason}, even grown to ${MAX_GROW_SCALE}x width` };
    }
  }
  return { ...r, lift, faces: list.length };
}

/* --------------------------------------------------------- furniture */

export const FACE_MARGIN = 0.03 * COVER_CANVAS.width;   // round the protected face
export const HEAD_WEIGHT = 20;     // hair or headwear: a pixel costs this many body pixels
export const BACKGROUND_WEIGHT = 3; // a full picture's background, away from the face (no cut-out to tell)
export const GAP = 30;                                   // between any two pieces
export const STEP = 25;                                  // the search grid, canvas units
/* Where each piece would rather be, in the same units as the cost of covering
   cut-out (canvas units squared) per unit of distance from its preferred edge.
   At these weights a badge would rather sit low beside the body than up in
   empty burst under the title, as the mock-up's do; covering hair or a hat
   costs far more than any distance. */
export const PREFER = Object.freeze({
  caption: { bottom: 300, left: 120 },
  barcode: { right: 300, bottom: 200 },
  badge: { left: 400, low: 400, small: 400000 },
});
/* The protected face as a polygon: this many points round the ellipse. */
const FACE_POINTS = 48;

/* Grid positions from a to b, b itself included so a piece can sit flush on the margin. */
const steps = (a, b) => {
  const out = [];
  for (let v = a; v < b - 1e-6; v += STEP) out.push(v);
  if (b >= a - 1e-6) out.push(b);
  return out;
};
const overlaps = (a, b, gap = 0) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap
  && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
const inside = (r, s) => r.x >= s.left - 0.5 && r.y >= s.top - 0.5 && r.x + r.w <= s.right + 0.5 && r.y + r.h <= s.bottom + 0.5;

function pointInPoly(x, y, poly) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
}
function segHitsRect(a, b, r) {
  /* Liang-Barsky clip of segment ab against the rect. */
  let t0 = 0, t1 = 1;
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const clip = (p, q) => {
    if (p === 0) return q >= 0;
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; }
    return true;
  };
  return clip(-dx, a[0] - r.x) && clip(dx, r.x + r.w - a[0]) && clip(-dy, a[1] - r.y) && clip(dy, r.y + r.h - a[1]) && t0 <= t1;
}
const ptRect = ([x, y], r) => Math.hypot(Math.max(r.x - x, 0, x - r.x - r.w), Math.max(r.y - y, 0, y - r.y - r.h));
const ptSeg = ([x, y], a, b) => {
  const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy;
  const t = L ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / L)) : 0;
  return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
};
/** Does the rect come within `m` of the polygon (inside it, crossing it, or nearer than m)? */
export function rectHitsPoly(r, poly, m = 0) {
  const cs = [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]];
  if (cs.some(([x, y]) => pointInPoly(x, y, poly))) return true;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j], b = poly[i];
    if (segHitsRect(a, b, r)) return true;
    if (m > 0 && (ptRect(a, r) < m || cs.some((c) => ptSeg(c, a, b) < m))) return true;
  }
  return false;
}
/** The shortest distance from the rect to the polygon (0 when they touch). */
export function rectPolyDistance(r, poly) {
  const cs = [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]];
  if (cs.some(([x, y]) => pointInPoly(x, y, poly))) return 0;
  let d = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j], b = poly[i];
    if (segHitsRect(a, b, r)) return 0;
    d = Math.min(d, ptRect(a, r), ...cs.map((c) => ptSeg(c, a, b)));
  }
  return d;
}

/**
 * The cut-out as an occupancy grid over the canvas: alpha 0..255 per cell of
 * `cell` units, row-major, cols x rows covering the canvas from (0,0). The
 * builder fills `data` by drawing the placed image into a small canvas; a
 * full picture is every cell 255.
 */
export function gridOf(data, cell, canvas = COVER_CANVAS) {
  const cols = Math.ceil(canvas.width / cell), rows = Math.ceil(canvas.height / cell);
  if (data.length !== cols * rows) throw new Error(`grid has ${data.length} cells, expected ${cols} x ${rows}`);
  return { data, cell, cols, rows };
}
/** A grid with every cell covered: the full-bleed cover's picture. */
export function fullGrid(cell = STEP, canvas = COVER_CANVAS) {
  const cols = Math.ceil(canvas.width / cell), rows = Math.ceil(canvas.height / cell);
  return gridOf(new Uint8Array(cols * rows).fill(255), cell, canvas);
}

function sat(values, cols, rows) {
  const s = new Float64Array((cols + 1) * (rows + 1));
  for (let y = 0; y < rows; y++) {
    let row = 0;
    for (let x = 0; x < cols; x++) {
      row += values[y * cols + x];
      s[(y + 1) * (cols + 1) + x + 1] = s[y * (cols + 1) + x + 1] + row;
    }
  }
  return s;
}

/**
 * Each face's zones on the canvas, from face boxes in image pixels and the
 * drawn image rect:
 *
 *   face  the protected face, as a polygon: the ellipse inscribed in the
 *         face box, from the eyes down to the chin. Nothing may come within
 *         FACE_MARGIN (3% of the cover's width) of it. An ellipse rather than
 *         the box because a face narrows to the jaw: the box's lower corners
 *         are beside the jaw, which is where the mock-up puts Del Boy's
 *         badge, and the box would forbid it.
 *   box   the face box, eyes to chin, plus FACE_MARGIN: the rect the face
 *         polygon (grown by the margin) lies within.
 *   head  hair and headwear: above the eyes, over the head's width (the face
 *         box and half again either side).
 *   body  below the mouth, over the shoulders' width (a face box either
 *         side): the clothes. Only the full picture needs it -- on a cut-out
 *         every opaque pixel outside the head is body.
 */
export function faceZonesOnCanvas(faces, image, natW) {
  const k = image.w / natW, m = FACE_MARGIN;
  return realFaces(faces).map((f) => {
    const z = faceZone(f);
    const cx = image.x + (f.x + f.w / 2) * k, cy = image.y + (f.y + f.h / 2) * k;
    const a = f.w / 2 * k, b = f.h / 2 * k;
    const eyeY = image.y + z.y0 * k, chinY = image.y + z.y1 * k;
    /* The ellipse below the eye line: its arc, closed along the eye line. */
    const poly = [];
    const t0 = Math.asin(Math.max(-1, Math.min(1, (eyeY - cy) / b)));
    for (let i = 0; i <= FACE_POINTS; i++) {
      const t = t0 + (Math.PI - 2 * t0) * i / FACE_POINTS;   // from the right end of the eye line round the chin
      poly.push([cx + a * Math.cos(t), cy + b * Math.sin(t)]);
    }
    const mouthY = image.y + ((z.ears && z.ears.y1) || (f.y + 0.78 * f.h)) * k;
    return {
      face: poly,
      box: { x: cx - a - m, y: eyeY - m, w: 2 * a + 2 * m, h: chinY - eyeY + 2 * m },
      head: { x: image.x + (f.x - f.w / 2) * k, y: -Infinity, w: 2 * f.w * k, h: Infinity, y1: eyeY },
      body: { x: image.x + (f.x - f.w) * k, y0: mouthY, x1: image.x + (f.x + 2 * f.w) * k },
    };
  });
}

/**
 * Where the badge, caption and barcode go.
 *
 * @param {object} a
 * @param {object} a.grid         gridOf(): the placed cut-out's alpha
 * @param {Array}  a.zones        faceZonesOnCanvas()
 * @param {Array}  a.titlePoly    the title's outline [{x,y}], canvas units
 * @param {object} [a.overrides]  {badge: {x, y, scale}, caption: {x, y}, barcode: {x, y}} -- each key optional
 * @param {object} [a.keep]       pieces the customer has dragged: placed where they are, as obstacles
 * @returns {{badge, caption, barcode, needsPlacement: string[], reasons: object}}
 */
export function placeFurniture({ grid = null, zones = [], titlePoly = null, overrides = {}, keep = {},
  safe = SAFE, canvas = COVER_CANVAS, picture = false }) {
  const cell = grid ? grid.cell : STEP;
  const cols = grid ? grid.cols : 1, rows = grid ? grid.rows : 1;
  /* Cost per cell: what it covers. Empty burst costs nothing; a cut-out's
     body or clothes its alpha; hair or headwear HEAD_WEIGHT times that. On a
     full picture (no cut-out to say what is background) a cell is body below
     the mouth over the shoulders, background elsewhere away from the face
     (BACKGROUND_WEIGHT), and hair above the eyes over the head. */
  let opaque = null, heavy = null;
  if (grid) {
    const w = new Float64Array(cols * rows), f = new Float64Array(cols * rows);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const a = grid.data[y * cols + x] / 255;
        if (!a) continue;
        const cx = (x + 0.5) * cell, cy = (y + 0.5) * cell;
        const inHead = zones.some((z) => z.head && cx >= z.head.x && cx <= z.head.x + z.head.w && cy < z.head.y1);
        const unit = a * cell * cell;
        if (inHead) { f[y * cols + x] = unit * HEAD_WEIGHT; continue; }
        if (picture) {
          const inBody = zones.some((z) => z.body && cy >= z.body.y0 && cx >= z.body.x && cx <= z.body.x1);
          w[y * cols + x] = inBody ? unit : unit * BACKGROUND_WEIGHT;
        } else w[y * cols + x] = unit;
      }
    }
    opaque = sat(w, cols, rows); heavy = sat(f, cols, rows);
  }
  const sumRect = (S, r) => {
    if (!S) return 0;
    const x0 = Math.max(0, Math.floor(r.x / cell)), y0 = Math.max(0, Math.floor(r.y / cell));
    const x1 = Math.min(cols, Math.ceil((r.x + r.w) / cell)), y1 = Math.min(rows, Math.ceil((r.y + r.h) / cell));
    if (x1 <= x0 || y1 <= y0) return 0;
    const W = cols + 1;
    return S[y1 * W + x1] - S[y0 * W + x1] - S[y1 * W + x0] + S[y0 * W + x0];
  };
  const cover = (r) => sumRect(opaque, r) + sumRect(heavy, r);

  /* The title's lowest edge across a span: nothing goes above it there. */
  const titleRect = titlePoly && titlePoly.length ? (() => {
    const xs = titlePoly.map((p) => p.x), ys = titlePoly.map((p) => p.y);
    return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  })() : null;
  const fixed = [...mastheadObstacles(), ...(titleRect ? [{ id: 'title', ...titleRect }] : [])];

  /* The face itself, grown by the margin; a zone given as plain rects (a test's) is taken as rects. */
  const onFace = (r, z) => (z.face ? overlaps(r, z.box) && rectHitsPoly(r, z.face, FACE_MARGIN)
    : (z.hard || []).some((h) => overlaps(r, h)));
  const legal = (r, placed) => inside(r, safe)
    && !fixed.some((o) => overlaps(r, o, GAP))
    && !placed.some((o) => overlaps(r, o, GAP))
    && !zones.some((z) => onFace(r, z));
  const why = (r, placed) => {
    if (!inside(r, safe)) return 'outside the safe margin';
    const f = fixed.find((o) => overlaps(r, o, GAP)); if (f) return `over the ${f.id}`;
    const p = placed.find((o) => overlaps(r, o, GAP)); if (p) return `over the ${p.id}`;
    if (zones.some((z) => onFace(r, z))) return 'over the face';
    return null;
  };

  const out = { needsPlacement: [], reasons: {}, warnings: [] };
  const placed = [];
  const search = (id, { w, h, scales = [1], pref, region }) => {
    let best = null;
    for (const s of scales) {
      const rw = w * s, rh = h * s;
      const xs0 = Math.max(safe.left, region.x0), xs1 = Math.min(safe.right - rw, region.x1 - rw);
      const ys0 = Math.max(safe.top, region.y0), ys1 = Math.min(safe.bottom - rh, region.y1 - rh);
      for (const y of steps(ys0, ys1)) {
        for (const x of steps(xs0, xs1)) {
          const r = { id, x, y, w: rw, h: rh };
          if (!legal(r, placed)) continue;
          const cost = cover(r) + pref(r, s);
          if (!best || cost < best.cost) best = { ...r, scale: s, cost };
        }
      }
    }
    return best;
  };

  const take = (id, rect) => { placed.push({ id, ...rect }); };
  const useOverride = (id, o, w, h, scale = 1) => {
    const r = { id, x: o.x, y: o.y, w: w * scale, h: h * scale };
    const problem = why(r, placed);
    if (problem) out.warnings.push(`${id} override is ${problem}`);
    take(id, r);
    return { x: o.x, y: o.y, scale, cover: Math.round(cover(r)), override: true, ...(problem ? { problem } : {}) };
  };
  const has = (o, ...ks) => o && ks.every((k) => Number.isFinite(o[k]));

  /* Pieces the customer has dragged stay put and are obstacles. */
  for (let [id, k] of Object.entries(keep)) {
    if (!k) continue;
    if (id === 'badge') k = { ...k, ...clampBadge(k, safe) };
    const dims = id === 'badge' ? BADGE : id === 'barcode' ? BARCODE : CAPTION;
    take(id, { x: k.x, y: k.y, w: dims.w * (k.scale || 1), h: dims.h * (k.scale || 1) });
    out[id] = { ...k, kept: true };
  }

  const titleBottom = titleRect ? titleRect.y + titleRect.h : canvas.height * 0.2;

  /* 1. Caption: along the bottom, leaning left. */
  if (!out.caption) {
    if (has(overrides.caption, 'x', 'y')) out.caption = useOverride('caption', overrides.caption, CAPTION.w, CAPTION.h);
    else {
      const best = search('caption', {
        w: CAPTION.w, h: CAPTION.h,
        region: { x0: safe.left, x1: safe.right, y0: canvas.height * 0.62, y1: safe.bottom },
        pref: (r) => PREFER.caption.bottom * (safe.bottom - (r.y + r.h)) + PREFER.caption.left * (r.x - safe.left),
      });
      if (best) { take('caption', best); out.caption = { x: best.x, y: best.y, scale: 1, cover: Math.round(best.cost) }; }
      else { out.needsPlacement.push('caption'); out.reasons.caption = 'no spot along the bottom clears the face'; }
    }
  }
  /* 2. Barcode: the right side, low by preference. */
  if (!out.barcode) {
    if (has(overrides.barcode, 'x', 'y')) out.barcode = useOverride('barcode', overrides.barcode, BARCODE.w, BARCODE.h);
    else {
      const best = search('barcode', {
        w: BARCODE.w, h: BARCODE.h,
        region: { x0: canvas.width * 0.55, x1: safe.right, y0: titleBottom, y1: safe.bottom },
        pref: (r) => PREFER.barcode.right * (safe.right - (r.x + r.w)) + PREFER.barcode.bottom * (safe.bottom - (r.y + r.h)),
      });
      if (best) { take('barcode', best); out.barcode = { x: best.x, y: best.y, scale: 1, cover: Math.round(best.cost) }; }
      else { out.needsPlacement.push('barcode'); out.reasons.barcode = 'no spot on the right clears the face'; }
    }
  }
  /* 3. Badge: the left side, between the title and the caption, 1.0 down to 0.75. */
  if (!out.badge) {
    if (has(overrides.badge, 'x', 'y')) {
      /* Set by hand (the sheet, the studio): any size in handMin..handMax, but
         never past the safe margin -- pulled back in, and said so. */
      const c = clampBadge(overrides.badge, safe);
      if (c.x !== Math.round(overrides.badge.x) || c.y !== Math.round(overrides.badge.y)
        || (Number.isFinite(overrides.badge.scale) && c.scale !== +overrides.badge.scale.toFixed(3))) {
        out.warnings.push(`badge override moved inside the safe margin (${c.x}, ${c.y} at ${c.scale})`);
      }
      out.badge = useOverride('badge', c, BADGE.w, BADGE.h, c.scale);
    } else {
      const capTop = out.caption ? out.caption.y : safe.bottom;
      const scales = [];
      for (let s = BADGE.maxScale; s >= BADGE.minScale - 1e-9; s -= 0.05) scales.push(+s.toFixed(2));
      const best = search('badge', {
        w: BADGE.w, h: BADGE.h, scales,
        region: { x0: safe.left, x1: canvas.width * 0.45, y0: titleBottom, y1: capTop },
        pref: (r, s) => PREFER.badge.left * (r.x - safe.left) + PREFER.badge.low * (capTop - (r.y + r.h))
          + PREFER.badge.small * (1 - s),
      });
      if (best) { take('badge', best); out.badge = { x: best.x, y: best.y, scale: best.scale, cover: Math.round(best.cost) }; }
      else { out.needsPlacement.push('badge'); out.reasons.badge = 'no spot on the left between the title and the caption clears the face, even at 0.75'; }
    }
  }
  /* Anything that found nowhere still has to be drawn somewhere: its default. */
  for (const id of out.needsPlacement) {
    const d = FURNITURE_DEFAULT[id];
    out[id] = { x: d.x, y: d.y, scale: d.scale || 1, fallback: true };
  }
  return out;
}

/* ------------------------------------------------------- both together */

/* How far the art may be lifted, and its scale eased back towards full width,
   to make room for the furniture when the first placement leaves none. A
   0.05 step in scale is weighed as about 100 units of lift. */
export const LIFT_MAX = 1000;
export const LIFT_STEP = 50;

/**
 * The art and the furniture decided together. The art's own placement comes
 * first; only when that leaves one of the three with no legal spot is the art
 * lifted (the head tucks further behind the title, the eyes still below it)
 * or eased back towards full width -- never below it -- and the nearest
 * arrangement where all three fit, the cut-out still bleeding, is taken. If none does, the art's own placement stands and the furniture
 * reports NEEDS PLACEMENT for the pieces with nowhere to go.
 *
 * @param {object} a
 * @param {object} a.art          placeArt()'s arguments
 * @param {function} a.gridFor    (artRect) => gridOf(...) of the cut-out drawn there, or null
 * @param {Array} a.titlePoly
 * @param {object} [a.overrides]  placeFurniture overrides
 * @param {object} [a.keep]       placeFurniture keep
 * @param {object} [a.artFixed]   the drawn image rect when the art is not to move (an override, a drag)
 * @returns {{art, furniture, adjusted: {lift, scaleFrom, scaleTo}|null}}
 */
export function planCover({ art: artArgs, gridFor, titlePoly, overrides = {}, keep = {}, artFixed = null }) {
  const faces = artArgs.faces || [];
  const furnish = (rect) => placeFurniture({
    grid: gridFor ? gridFor(rect) : null,
    zones: faceZonesOnCanvas(faces, rect, artArgs.natW),
    titlePoly, overrides, keep,
  });
  if (artFixed) return { art: { ok: true, ...artFixed }, furniture: furnish(artFixed), adjusted: null };
  const first = placeArt(artArgs);
  const f0 = furnish(first);
  if (!f0.needsPlacement.length || !first.ok) return { art: first, furniture: f0, adjusted: null };
  const tries = [];
  for (let s = first.scale; s >= 1 - 1e-9; s = +(s - SCALE_STEP).toFixed(2)) {
    for (let lift = 0; lift <= LIFT_MAX; lift += LIFT_STEP) {
      if (s === first.scale && lift === 0) continue;
      tries.push({ s, lift, cost: (first.scale - s) / SCALE_STEP * 100 + lift });
    }
  }
  tries.sort((a, b) => a.cost - b.cost);
  const seen = new Set();
  for (const t of tries) {
    const a = placeArt({ ...artArgs, scale: t.s, lift: t.lift });
    if (!a.ok) continue;
    /* A lift the eyes undo lands where a smaller one did: furnished once. */
    const key = `${a.scale}:${Math.round(a.y)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const f = furnish(a);
    if (!f.needsPlacement.length) {
      return { art: a, furniture: f, adjusted: { lift: Math.round(first.y - a.y), scaleFrom: first.scale, scaleTo: t.s } };
    }
  }
  return { art: first, furniture: f0, adjusted: null };
}

/* ---------------------------------------------------------- the full picture */

/**
 * The full-bleed cover's picture: it covers the whole panel (the canvas and,
 * when the finish has one, its wrap -- the builder hands over the panel as
 * drawn), sized and moved like the Classic cut-out: at the smallest size
 * that covers, the top of the head tucks TUCK under the title's lowest edge
 * and every face's eyes are at least FACE_GAP below it; across, it is centred
 * on the faces as far as covering allows. Only when the picture is too short
 * to put the eyes that low is it enlarged.
 *
 * @param {object} a
 * @param {number} a.natW, a.natH
 * @param {Array}  a.faces      face boxes in image pixels
 * @param {{x,y,width,height}} a.panel   what the picture must cover, canvas units
 * @param {function} a.titleBottomOver  (x0, x1) => the title's lowest edge over that span
 * @returns {{ok, x, y, w, h, scale, faces}} scale is relative to just covering the panel
 */
/* How far a head's top is above its face box, as a share of the face's height (the hair). */
export const HAIR_ABOVE = 0.2;
export function placePicture({ natW, natH, faces = [], panel, titleBottomOver, maxScale = MAX_ART_SCALE }) {
  const list = realFaces(faces);
  const base = Math.max(panel.width / natW, panel.height / natH);
  const at = (scale) => {
    const k = base * scale, w = natW * k, h = natH * k;
    const xMin = panel.x + panel.width - w, xMax = panel.x;
    const yMin = panel.y + panel.height - h, yMax = panel.y;
    let x = panel.x + (panel.width - w) / 2;
    if (list.length) {
      const fx = (Math.min(...list.map((f) => f.x)) + Math.max(...list.map((f) => f.x + f.w))) / 2;
      x = Math.max(xMin, Math.min(xMax, panel.x + panel.width / 2 - fx * k));
    }
    /* The top of the head TUCK above the title's bottom, as on the Classic
       cover -- the head's top being the face box's top plus HAIR_ABOVE of the
       face's height, there being no cut-out to read it from ... */
    let y = panel.y + (panel.height - h) / 2, need = -Infinity;   // no face: centred
    if (list.length) {
      const top = Math.min(...list.map((f) => f.y - HAIR_ABOVE * f.h));
      const hx0 = x + Math.min(...list.map((f) => f.x)) * k, hx1 = x + Math.max(...list.map((f) => f.x + f.w)) * k;
      y = Math.max(yMin, titleBottomOver(Math.max(0, hx0), Math.min(COVER_CANVAS.width, hx1)) - TUCK - top * k);
    }
    /* ... but every face's eyes below the title. */
    for (const f of list) {
      const z = faceZone(f);
      const zx0 = x + z.ears.x0 * k, zx1 = x + z.ears.x1 * k;
      need = Math.max(need, titleBottomOver(Math.max(0, zx0), Math.min(COVER_CANVAS.width, zx1)) + FACE_GAP - z.y0 * k);
    }
    if (need > y) y = need;
    return { ok: y <= yMax + 0.5, x, y: Math.min(y, yMax), w, h, scale, need };
  };
  let r = at(1);
  for (let s = 1.05; !r.ok && s <= maxScale + 1e-9; s += 0.05) r = at(+s.toFixed(2));
  return { ...r, faces: list.length,
    ...(r.ok ? {} : { reason: 'the picture is too short to put the face below the title, even enlarged' }) };
}

/**
 * The full-bleed cover decided: the picture, then the furniture scored over
 * it (no cut-out, so every cell is picture; see placeFurniture's `picture`).
 */
export function planPicture({ art, titlePoly, overrides = {}, keep = {}, artFixed = null, cell = STEP }) {
  const placed = artFixed ? { ok: true, ...artFixed } : placePicture(art);
  const furniture = placeFurniture({
    grid: fullGrid(cell), zones: faceZonesOnCanvas(art.faces || [], placed, art.natW),
    titlePoly, overrides, keep, picture: true,
  });
  return { art: placed, furniture, adjusted: null };
}

