/**
 * subject-fit.js
 * ---------------------------------------------------------------------------
 * Where a cut-out subject goes on the Classic cover when nobody has placed it
 * by hand. Used only by the studio's batch hook (window.__cscStudio, see the
 * end of product-builder.js) and by tools/builder/compose.mjs through it; the
 * customer and customise builders never call it.
 *
 * Pure arithmetic on numbers and a pixel array, so it can be tested without a
 * browser. It decides a zoom and an offset -- the same three numbers the zoom
 * slider and a drag set -- and nothing else. The builder's own layout() still
 * positions the image from them, clamps the pan exactly as it always does, and
 * exports the scene. No layout is recalculated here.
 *
 * THE TARGETS ARE MEASURED, NOT CHOSEN. They come from the three covers that
 * were laid out by hand in the studio, read from their retained scenes
 * (studio/<id>/classic/scene.json) and their artwork, with the subject's box
 * taken by the same alphaBounds() below:
 *
 *                 subject top  subject bottom  head centre x
 *   Bobby Moore        292          5873           2174
 *   Walter White       174          6398           2133
 *   Bruce Lee          378          5378           1943
 *
 * Bobby Moore is the reference for height: it is the only one where both
 * ends were free. His hair runs up behind the masthead bar -- the bar's lower
 * edge is at about y 550 where his head is -- so the top of the head is tucked
 * under it and the face is clear of it, which is what the hand-made covers
 * all do. His feet run 73 units off the bottom of the 5800 page.
 *
 * Walter White is a deliberate close-up (zoomed until the head fills the
 * width), so his height is a style rather than a rule; his head position is
 * used. Bruce Lee is not used for either: his source is cut off at the top of
 * the head, which pins him to the art window's top edge (378) at any zoom,
 * and his artwork stops at the window's bottom edge (5378) instead of bleeding
 * off the page. His head-band centre is also pulled left by the calligraphy
 * in the cut-out.
 *
 * So: top = 292 and bottom = 5873 from Bobby Moore, head centre = the mean of
 * Bobby Moore and Walter White (2154). All three are canvas units on the
 * 4200 x 5800 cover canvas.
 */

export const COVER_SUBJECT_FIT = Object.freeze({
  top: 292,
  bottom: 5873,
  headCx: 2154,
});

/*
 * FIT BY FACE -- the default since the pilot review. Stretching every cut-out
 * from the top target to the bottom one only suits a long figure like Bobby
 * Moore's; on a head-and-shoulders cut-out it put the KA-POW! title across the
 * face. So the face decides the zoom.
 *
 * The face boxes come from OpenCV YuNet (tools/builder/face.py) on each hand-
 * made cover's own artwork, mapped through that cover's retained transform:
 *
 *                 face top  face height  chin    centre x  centre y
 *   Bobby Moore     514        1026      1540     2165      1027
 *   Walter White    875        3503      4379     2089      2627
 *   Bruce Lee       648        1619      2266     1833      1457   (left out, as before)
 *
 * faceH, faceCx and faceCy are the means of Bobby Moore and Walter White.
 * What the title may cover is a constraint applied after the target, not a
 * number averaged into it -- see THE PROTECTED ZONE below. (The first cut kept
 * the chin 80 units above the title; that rule is gone.)
 *
 * faceTopMin is the highest a face sits on any of the hand-made covers (Bobby
 * Moore's, 514): lifting a face clear of the title may not push it above
 * that and up under the masthead -- the zoom comes down instead.
 */
export const COVER_FACE_FIT = Object.freeze({
  faceH: 2265,
  faceCx: 2127,
  faceCy: 1827,
  faceTopMin: 514,
});

/** The polygon's upper boundary at x: the smallest y where a vertical line meets an edge. */
export function polygonTopAt(poly, x) {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const lo = Math.min(a.x, b.x), hi = Math.max(a.x, b.x);
    if (x < lo || x > hi) continue;
    const y = a.x === b.x ? Math.min(a.y, b.y) : a.y + (x - a.x) * (b.y - a.y) / (b.x - a.x);
    if (y < best) best = y;
  }
  return best;
}

/** The highest point of the polygon's top edge anywhere over [x0, x1]. Infinity: no overlap. */
export function topOver(poly, x0, x1, samples = 32) {
  let best = Infinity;
  for (let i = 0; i <= samples; i++) best = Math.min(best, polygonTopAt(poly, x0 + (x1 - x0) * i / samples));
  for (const p of poly) if (p.x >= x0 && p.x <= x1) best = Math.min(best, p.y);
  return best;
}

/* The image placed at a zoom, with layout()'s clamp. Positions are what the
   image's own pixel (sx, sy) should land on, in canvas units. */
function placeAt({ natW, natH, panel: p, zoom, sx, sy, tx, ty }) {
  const z = +zoom.toFixed(4);
  const base = Math.max(p.width / natW, p.height / natH), k = base * z;
  const dw = natW * k, dh = natH * k;
  const cx = p.x + (p.width - dw) / 2, cy = p.y + (p.height - dh) / 2;
  const mx = Math.floor(Math.max(0, (dw - p.width) / 2)), my = Math.floor(Math.max(0, (dh - p.height) / 2));
  const wantX = tx - sx * k - cx, wantY = ty - sy * k - cy;
  const ox = Math.round(Math.max(-mx, Math.min(mx, wantX)));
  const oy = Math.round(Math.max(-my, Math.min(my, wantY)));
  return {
    zoom: z, ox, oy, k, base,
    at: (u, v) => ({ x: cx + ox + u * k, y: cy + oy + v * k }),
    clamped: { x: Math.abs(ox - wantX) > 1, y: Math.abs(oy - wantY) > 1 },
  };
}

/*
 * THE PROTECTED ZONE -- since the third review. The title may sit over the
 * mouth and chin; it may never cross the eyes or the nose. The zone is read
 * off YuNet's five landmarks (tools/builder/face.py): from the top of the
 * eyes to the nose tip, plus ZONE_MARGIN x face height below the nose. The
 * landmarks are eye CENTRES, so "the top of the eyes" is the higher centre
 * less EYE_HALF x face height. Across, the zone spans the eyes and nose plus
 * the same margin either side. The mouth line, used only to prefer a cover
 * where the mouth is clear too, is the lower mouth corner plus the margin.
 *
 * A face with no landmarks (a test stub, say) gets them from YuNet's usual
 * proportions within its box.
 */
export const ZONE_MARGIN = 0.08;
export const EYE_HALF = 0.04;
/* At least this far between the title's lowest edge and the caption box's
   top when the title is nudged down. */
export const CAPTION_GAP = 60;
/* How finely the nudge is tried, in canvas units. */
export const NUDGE_STEP = 10;

export function landmarksOf(face) {
  if (face.landmarks && face.landmarks.nose) return face.landmarks;
  const { x, y, w, h } = face;
  return {
    rightEye: [x + 0.33 * w, y + 0.40 * h], leftEye: [x + 0.67 * w, y + 0.40 * h],
    nose: [x + 0.5 * w, y + 0.60 * h],
    mouthRight: [x + 0.37 * w, y + 0.78 * h], mouthLeft: [x + 0.63 * w, y + 0.78 * h],
  };
}

/** The protected zone and the mouth line, in the image's own pixels. */
export function protectedZone(face) {
  const L = landmarksOf(face), m = ZONE_MARGIN * face.h;
  const xs = [L.rightEye[0], L.leftEye[0], L.nose[0]];
  return {
    top: Math.min(L.rightEye[1], L.leftEye[1]) - EYE_HALF * face.h,
    bottom: L.nose[1] + m,
    x0: Math.min(...xs) - m,
    x1: Math.max(...xs) + m,
    mouth: Math.max(L.mouthRight[1], L.mouthLeft[1]) + m,
  };
}

/** The polygon's lower boundary at x: the largest y where a vertical line meets an edge. */
export function polygonBottomAt(poly, x) {
  let best = -Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const lo = Math.min(a.x, b.x), hi = Math.max(a.x, b.x);
    if (x < lo || x > hi) continue;
    const y = a.x === b.x ? Math.max(a.y, b.y) : a.y + (x - a.x) * (b.y - a.y) / (b.x - a.x);
    if (y > best) best = y;
  }
  return best;
}

/**
 * How far the title may move down: until its lowest edge is CAPTION_GAP
 * above the caption box's top, wherever the two overlap across. Never
 * negative; 0 if there is no box to keep clear of... and nothing to measure.
 */
export function maxTitleNudge(titlePoly, boxPoly, gap = CAPTION_GAP, samples = 48) {
  if (!titlePoly || !boxPoly) return 0;
  const lo = Math.max(Math.min(...titlePoly.map((p) => p.x)), Math.min(...boxPoly.map((p) => p.x)));
  const hi = Math.min(Math.max(...titlePoly.map((p) => p.x)), Math.max(...boxPoly.map((p) => p.x)));
  if (hi < lo) return 0;
  let room = Infinity;
  for (let i = 0; i <= samples; i++) {
    const x = lo + (hi - lo) * i / samples;
    const r = polygonTopAt(boxPoly, x) - polygonBottomAt(titlePoly, x);
    if (Number.isFinite(r)) room = Math.min(room, r);
  }
  return Number.isFinite(room) ? Math.max(0, Math.floor(room - gap)) : 0;
}

const shifted = (poly, dy) => poly && poly.map((p) => ({ x: p.x, y: p.y + dy }));

/** Where the face, its zone and its mouth line land under a placement, against the title. */
export function faceUnder(pl, face, titlePoly) {
  const z = protectedZone(face);
  const tl = pl.at(face.x, face.y), br = pl.at(face.x + face.w, face.y + face.h);
  const zt = pl.at(z.x0, z.top), zb = pl.at(z.x1, z.bottom), mo = pl.at(z.x0, z.mouth);
  const titleTop = titlePoly ? topOver(titlePoly, zt.x, zb.x) : Infinity;
  return {
    top: tl.y, chin: br.y, height: br.y - tl.y, cx: (tl.x + br.x) / 2, x0: tl.x, x1: br.x,
    zone: { top: zt.y, bottom: zb.y, x0: zt.x, x1: zb.x }, mouthLine: mo.y,
    titleTop, clear: zb.y <= titleTop + 0.5, mouthClear: mo.y <= titleTop + 0.5,
  };
}

/**
 * The face fit, in the order the rule gives:
 *
 *   a) the target face height, centred on the target x, at the target
 *      centre y -- lifted if that puts the title into the zone;
 *   b) if the title still clips the zone, nudge the title down, in
 *      NUDGE_STEP steps up to maxTitleNudge (the caption box keeps its gap);
 *   c) if that is not enough either, bring the zoom down, towards 1;
 *   d) a placement that also clears the mouth is preferred wherever in that
 *      order one exists; otherwise the first that clears the zone is used.
 *
 * Every candidate must keep the face no higher than faceTopMin and the
 * cut-out bleeding past the page.
 *
 * @returns {{ok, reason?, zoom, ox, oy, nudge, mouthClear, face, bottom, maxNudge}}
 */
export function fitFace({ natW, natH, panel, face, bounds, titlePoly, boxPoly = null, pageBottom,
  target = COVER_FACE_FIT, zoom = null, minZoom = 1, maxZoom = 4, maxNudge = null }) {
  const base = Math.max(panel.width / natW, panel.height / natH);
  const wanted = target.faceH / face.h / base;
  /* The bottom must always bleed. With the image's top as high as the pan
     clamp allows (the art window's top), the cut-out's bottom only passes
     the page at this zoom or more -- so when the target zoom is below it,
     the target cannot be had, and the nearest zoom that can is where the
     search starts. Nothing below it is tried either. */
  const bleedMin = pageBottom ? (pageBottom - panel.y) / ((bounds.y1 + 1) * base) : minZoom;
  const floor = Math.max(minZoom, Math.ceil(bleedMin * 10000) / 10000);
  const start = zoom ?? Math.min(maxZoom, Math.max(floor, wanted));
  const limit = maxNudge ?? maxTitleNudge(titlePoly, boxPoly);
  const nudges = [];
  for (let n = 0; n < limit; n += NUDGE_STEP) nudges.push(n);
  nudges.push(limit);
  const z = protectedZone(face);
  const fcx = face.x + face.w / 2, fcy = face.y + face.h / 2;

  /* One placement at a zoom and nudge, lifted until `line` (an image y) is
     at or above the title's top; null if it then breaks a rule. */
  const attempt = (zz, nudge, line) => {
    const poly = shifted(titlePoly, nudge);
    let pl = placeAt({ natW, natH, panel, zoom: zz, sx: fcx, sy: fcy, tx: target.faceCx, ty: target.faceCy });
    let f = faceUnder(pl, face, poly);
    const at = (pl0) => pl0.at(0, line).y;
    /* Where the face's top should go: the target centre, kept between two
       bounds. Low enough: never above faceTopMin, and far enough down that
       the cut-out's bottom passes the page. High enough: the line (zone or
       mouth) at or above the title's top. When the two cross, the low bound
       wins and the checks below say why it failed. */
    const hk = face.h * pl.k, lineOff = (line - face.y) * pl.k;
    const lower = Math.max(target.faceTopMin, pageBottom - (bounds.y1 + 1 - face.y) * pl.k);
    const upper = Number.isFinite(f.titleTop) ? f.titleTop - lineOff : Infinity;
    let top = Math.min(upper, Math.max(lower, target.faceCy - hk / 2));
    if (top < lower) top = lower;
    if (Math.abs(top - f.top) > 0.5) {
      pl = placeAt({ natW, natH, panel, zoom: zz, sx: fcx, sy: fcy, tx: target.faceCx, ty: top + hk / 2 });
      f = faceUnder(pl, face, poly);
    }
    if (at(pl) > f.titleTop + 0.5) return { pl, f, why: 'title' };
    if (f.top < target.faceTopMin - 0.5) return { pl, f, why: 'masthead' };
    const bottom = pl.at(0, bounds.y1 + 1).y;
    if (bottom < pageBottom) return { pl, f, why: 'bleed', bottom };
    return { pl, f, bottom, nudge, why: null };
  };

  let firstZone = null, firstMouth = null, lastWhy = null, lastBottom = null;
  const seen = new Set();
  for (let zz = start; zz >= (zoom != null ? minZoom : floor) - 1e-9; zz = zoom != null ? -1 : +(zz - 0.005).toFixed(4)) {
    for (const n of nudges) {
      if (!firstMouth) {
        const m = attempt(zz, n, z.mouth);
        if (!m.why) { firstMouth = m; break; }
      }
      if (!firstZone) {
        const r = attempt(zz, n, z.bottom);
        if (!r.why) firstZone = r; else { lastWhy = r.why; seen.add(r.why); if (r.bottom != null) lastBottom = r.bottom; }
      }
    }
    if (firstMouth) break;
    if (zoom != null) break;
  }
  const pick = firstMouth || firstZone;
  if (!pick) {
    const reason = seen.has('bleed') && seen.has('title')
      ? `the title clips the eyes or nose (moved down the full ${limit} units the caption box allows) at every zoom where the cut-out still bleeds off the page`
      : lastWhy === 'bleed'
        ? `the cut-out would end at y ${Math.round(lastBottom)}, above the page bottom (${pageBottom})`
        : `the title clips the eyes or nose at every zoom down to ${zoom ?? floor}${zoom == null && floor > minZoom ? ' (the least at which the cut-out still bleeds)' : ''} even moved down the full ${limit} units the caption box allows`;
    return { ok: false, reason, maxNudge: limit };
  }
  const f = faceUnder(pick.pl, face, shifted(titlePoly, pick.nudge));
  return {
    ok: true, zoom: pick.pl.zoom, ox: pick.pl.ox, oy: pick.pl.oy, nudge: pick.nudge, maxNudge: limit,
    mouthClear: f.mouthClear, face: f, bottom: pick.bottom,
    clamped: { zoom: pick.pl.zoom !== +start.toFixed(4), ...pick.pl.clamped },
  };
}

/**
 * Transparent padding, top and sides only, for a cut-out the face fit cannot
 * place. Planned for the zone rule with the title nudged its full allowance:
 * the zone's bottom sits on the title's top there, the face may not then be
 * above faceTopMin, and the cut-out -- never padded at the bottom -- must
 * still bleed. Those decide whether any padding can work; if they hold, each
 * side gets the least that makes the image cover the art window around that
 * placement. compose.mjs only USES the padded copy if the fit then succeeds.
 *
 * @returns {{ok, reason?, pad: {top, right, bottom: 0, left}, k}}
 */
export function padForFace({ natW, natH, panel: p, face, bounds, titlePoly, boxPoly = null, pageBottom,
  target = COVER_FACE_FIT }) {
  const k = target.faceH / face.h;
  const z = protectedZone(face);
  const fcx = face.x + face.w / 2;
  const zx0 = target.faceCx + (z.x0 - fcx) * k, zx1 = target.faceCx + (z.x1 - fcx) * k;
  const nudge = maxTitleNudge(titlePoly, boxPoly);
  const titleTop = titlePoly ? topOver(shifted(titlePoly, nudge), zx0, zx1) : Infinity;
  const line = Math.min(titleTop, target.faceCy + (z.bottom - (face.y + face.h / 2)) * k);
  const none = { top: 0, right: 0, bottom: 0, left: 0 };
  const faceTop = line - (z.bottom - face.y) * k;
  if (faceTop < target.faceTopMin - 0.5) {
    return { ok: false, pad: none, k, reason: 'at the target face height the eyes and nose cannot clear the title below the masthead' };
  }
  const bottom = line + (bounds.y1 + 1 - z.bottom) * k;
  if (bottom < pageBottom) {
    return { ok: false, pad: none, k, bottom,
      reason: `not enough of the subject below the nose — at the target face height it would end at y ${Math.round(bottom)}, above the page bottom (${pageBottom})` };
  }
  const up = (v) => Math.max(0, Math.ceil(v - 1e-9));
  const pad = {
    top: up((line - p.y) / k - z.bottom + 1),
    right: up((p.x + p.width - target.faceCx) / k - (natW - fcx) + 1),
    bottom: 0,
    left: up((target.faceCx - p.x) / k - fcx + 1),
  };
  return { ok: true, pad, k, bottom };
}

/**
 * The whole decision, for the studio hook.
 *
 *   face       the face fit worked (a to d above); nudge and mouthClear say how
 *   fallback   it did not, and the old top-to-bottom rule keeps the title off
 *              the eyes and nose (no nudge), so that is used
 *   needs-placement   neither. The placement returned is the old rule's, so
 *              the preview still shows something.
 *
 * With no face there is nothing to check against: always needs-placement.
 */
export function placeCover({ natW, natH, panel, bounds, face, titlePoly, boxPoly = null, pageBottom,
  target = COVER_FACE_FIT, maxZoom = 4 }) {
  const old = fitCutout({ natW, natH, panel, bounds, maxZoom });
  const asOld = { zoom: old.zoom, ox: old.ox, oy: old.oy, nudge: 0 };
  if (!face) {
    return { status: 'needs-placement', reason: 'no face found, so the old rule cannot be checked against the title', ...asOld, old };
  }
  const ff = fitFace({ natW, natH, panel, face, bounds, titlePoly, boxPoly, pageBottom, target, maxZoom });
  if (ff.ok) return { status: 'face', ...ff };
  const k = Math.max(panel.width / natW, panel.height / natH) * old.zoom;
  const cx = panel.x + (panel.width - natW * k) / 2 + old.ox, cy = panel.y + (panel.height - natH * k) / 2 + old.oy;
  const oldFace = faceUnder({ at: (u, v) => ({ x: cx + u * k, y: cy + v * k }) }, face, titlePoly);
  if (oldFace.clear) return { status: 'fallback', reason: ff.reason, ...asOld, face: oldFace, mouthClear: oldFace.mouthClear, old };
  return {
    status: 'needs-placement',
    reason: `${ff.reason}; the old rule puts the title across the eyes or nose too`,
    ...asOld, face: oldFace, old, faceFit: ff,
  };
}

/* A pixel counts as subject at half opacity -- the line the colour sampler
   uses. A row or column counts once it holds 5% of the busiest one's opaque
   pixels, which ignores specks and faint halo without clipping hair. The head
   is the top 8% of the subject's height. */
export const ALPHA_MIN = 128;
export const COVERAGE = 0.05;
export const HEAD_BAND = 0.08;

/**
 * The subject's box in an RGBA pixel array, ignoring stray pixels.
 *
 * @param {Uint8ClampedArray|Uint8Array} data  RGBA, row-major
 * @param {number} w
 * @param {number} h
 * @returns {{x0,y0,x1,y1,headCx}|null}  inclusive pixel bounds; null if empty
 */
export function alphaBounds(data, w, h, { alphaMin = ALPHA_MIN, coverage = COVERAGE, headBand = HEAD_BAND } = {}) {
  const rows = new Uint32Array(h), cols = new Uint32Array(w);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] >= alphaMin) { rows[y]++; cols[x]++; }
    }
  }
  let rmax = 0, cmax = 0;
  for (let y = 0; y < h; y++) if (rows[y] > rmax) rmax = rows[y];
  for (let x = 0; x < w; x++) if (cols[x] > cmax) cmax = cols[x];
  if (!rmax) return null;
  const rCut = Math.max(1, rmax * coverage), cCut = Math.max(1, cmax * coverage);
  let y0 = 0, y1 = h - 1, x0 = 0, x1 = w - 1;
  while (y0 < h && rows[y0] < rCut) y0++;
  while (y1 > y0 && rows[y1] < rCut) y1--;
  while (x0 < w && cols[x0] < cCut) x0++;
  while (x1 > x0 && cols[x1] < cCut) x1--;
  const band = Math.max(1, Math.round((y1 - y0 + 1) * headBand));
  let sx = 0, n = 0;
  for (let y = y0; y < Math.min(h, y0 + band); y++) {
    for (let x = x0; x <= x1; x++) {
      if (data[(y * w + x) * 4 + 3] >= alphaMin) { sx += x; n++; }
    }
  }
  return { x0, y0, x1, y1, headCx: n ? sx / n : (x0 + x1) / 2 };
}

/** Scale bounds measured on a downscaled copy back to the image's own pixels. */
export function scaleBounds(b, kx, ky = kx) {
  if (!b) return null;
  return {
    x0: b.x0 * kx, y0: b.y0 * ky, x1: (b.x1 + 1) * kx - 1, y1: (b.y1 + 1) * ky - 1,
    headCx: (b.headCx + 0.5) * kx - 0.5,
  };
}

/**
 * The zoom and offset that put the subject where the targets say.
 *
 * The geometry is layout()'s, rearranged: the image is cover-fitted to the
 * panel (base), scaled by zoom, centred, then shifted by ox/oy, and the pan
 * is clamped so the image always covers the panel. When the clamp bites, the
 * subject lands as close as the builder allows and `clamped` says which way.
 *
 * @param {object} a
 * @param {number} a.natW, a.natH       the image's pixel size
 * @param {object} a.panel              {x, y, width, height} -- the art window
 * @param {object} a.bounds             alphaBounds() in the image's pixels
 * @param {object} [a.target]           COVER_SUBJECT_FIT by default
 * @param {number} [a.zoom]             fixed zoom (an override); else fitted
 * @param {number} [a.minZoom=1]
 * @param {number} [a.maxZoom=4]        the cut-out's ceiling in the builder
 * @returns {{zoom, ox, oy, clamped: {zoom, x, y}, achieved: {top, bottom, headCx}}}
 */
export function fitCutout({ natW, natH, panel: p, bounds: b, target = COVER_SUBJECT_FIT,
  zoom = null, minZoom = 1, maxZoom = 4 }) {
  const base = Math.max(p.width / natW, p.height / natH);
  let z = zoom, zoomClamped = false;
  if (z == null) {
    const wanted = (target.bottom - target.top) / (b.y1 + 1 - b.y0) / base;
    z = Math.min(maxZoom, Math.max(minZoom, wanted));
    zoomClamped = z !== wanted;
  }
  /* Rounded the way recipe() records them, so the scene and the recipe say
     exactly the same thing and a design reopened from its recipe lands on
     the same pixels. */
  z = +z.toFixed(4);
  const k = base * z, dw = natW * k, dh = natH * k;
  const cx = p.x + (p.width - dw) / 2, cy = p.y + (p.height - dh) / 2;
  const wantX = target.headCx - b.headCx * k - cx;
  const wantY = target.top - b.y0 * k - cy;
  /* Floored so a rounded offset can never sit past the clamp and be moved
     again, fractionally, by layout(). */
  const mx = Math.floor(Math.max(0, (dw - p.width) / 2)), my = Math.floor(Math.max(0, (dh - p.height) / 2));
  const ox = Math.round(Math.max(-mx, Math.min(mx, wantX)));
  const oy = Math.round(Math.max(-my, Math.min(my, wantY)));
  return {
    zoom: z, ox, oy,
    clamped: { zoom: zoomClamped, x: Math.abs(ox - wantX) > 1, y: Math.abs(oy - wantY) > 1 },
    achieved: {
      top: cy + oy + b.y0 * k,
      bottom: cy + oy + (b.y1 + 1) * k,
      headCx: cx + ox + b.headCx * k,
    },
  };
}
