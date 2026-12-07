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
 * Walter White's own cover would not pass the chin rule -- the title crosses
 * his mouth -- which is why the chin rule is a constraint applied after the
 * target rather than a number averaged into it.
 *
 * margin is chosen, not measured: 80 canvas units, about 0.3 in at the 16 x 24
 * face, between the chin and the top of the title's ink.
 *
 * faceTopMin is the highest a face sits on any of the hand-made covers (Bobby
 * Moore's, 514): lifting a face clear of the title may not push it above
 * that and up under the masthead -- the zoom comes down instead.
 */
export const COVER_FACE_FIT = Object.freeze({
  faceH: 2265,
  faceCx: 2127,
  faceCy: 1827,
  margin: 80,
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

/** Where the face lands under a placement, and how far its chin is from the title. */
export function faceUnder(pl, face, titlePoly, margin) {
  const tl = pl.at(face.x, face.y), br = pl.at(face.x + face.w, face.y + face.h);
  const titleTop = titlePoly ? topOver(titlePoly, tl.x, br.x) : Infinity;
  return { top: tl.y, chin: br.y, height: br.y - tl.y, cx: (tl.x + br.x) / 2, x0: tl.x, x1: br.x,
    titleTop, clear: br.y <= titleTop - margin + 0.5 };
}

/**
 * Zoom so the face is the target height and its centre on the target x, at
 * the target centre y unless that would put the chin within `margin` of the
 * title's top edge, in which case it goes up. If the pan clamp will not let
 * it go up far enough, the zoom comes down (never below minZoom) until it
 * does. Then the cut-out's bottom must still bleed past the page.
 *
 * @returns {{ok, reason?, zoom, ox, oy, face, bottom, clamped}}
 */
export function fitFace({ natW, natH, panel, face, bounds, titlePoly, pageBottom,
  target = COVER_FACE_FIT, zoom = null, minZoom = 1, maxZoom = 4 }) {
  const base = Math.max(panel.width / natW, panel.height / natH);
  const wanted = target.faceH / face.h / base;
  const start = zoom ?? Math.min(maxZoom, Math.max(minZoom, wanted));
  const fcx = face.x + face.w / 2, fcy = face.y + face.h / 2;
  let found = null;
  for (let z = start; z >= minZoom - 1e-9; z = zoom != null ? -1 : +(z - 0.005).toFixed(4)) {
    let pl = placeAt({ natW, natH, panel, zoom: z, sx: fcx, sy: fcy, tx: target.faceCx, ty: target.faceCy });
    let f = faceUnder(pl, face, titlePoly, target.margin);
    if (!f.clear && Number.isFinite(f.titleTop)) {
      /* From where the face actually landed, which is not the target when the
         pan clamp has already moved it. */
      const lift = f.chin - (f.titleTop - target.margin);
      pl = placeAt({ natW, natH, panel, zoom: z, sx: fcx, sy: fcy, tx: target.faceCx, ty: (f.top + f.chin) / 2 - lift });
      f = faceUnder(pl, face, titlePoly, target.margin);
    }
    if (f.clear && f.top >= target.faceTopMin - 0.5) { found = { pl, f }; break; }
    if (zoom != null) break;
  }
  if (!found) {
    return { ok: false, reason: zoom != null
      ? `at zoom ${zoom} the face cannot clear the title without going up under the masthead`
      : 'the title is over the face at every zoom down to 1 (the cut-out is too tight to the face)' };
  }
  const { pl, f } = found;
  const bottom = pl.at(0, bounds.y1 + 1).y;
  const out = { zoom: pl.zoom, ox: pl.ox, oy: pl.oy, face: f, bottom, clamped: { zoom: pl.zoom !== +start.toFixed(4), ...pl.clamped } };
  if (bottom < pageBottom) {
    return { ...out, ok: false, reason: `the cut-out ends at y ${Math.round(bottom)}, above the page bottom (${pageBottom})` };
  }
  return { ...out, ok: true };
}

/**
 * Transparent padding, top and sides only, that lets fitFace reach the target.
 *
 * At the target face height the scale is fixed (k = faceH / face.h). The chin
 * goes as high as the title allows; the face may not then sit above
 * faceTopMin, and the cut-out's bottom -- never padded -- must still bleed
 * past the page. Those three decide whether ANY padding can work, and they
 * depend only on how much of the subject there is below the chin. If they
 * hold, the padding is just what makes the image cover the art window around
 * that placement: enough above for the image top to reach the window's top,
 * and enough each side for the face to be centred on target. Each side is
 * the least that does it, so nothing is padded that need not be.
 *
 * @returns {{ok, reason?, pad: {top, right, bottom: 0, left}, k, chin, bottom}}
 */
export function padForFace({ natW, natH, panel: p, face, bounds, titlePoly, pageBottom,
  target = COVER_FACE_FIT }) {
  const k = target.faceH / face.h;
  const fcx = face.x + face.w / 2, chinY = face.y + face.h;
  const x0 = target.faceCx - (face.w * k) / 2, x1 = target.faceCx + (face.w * k) / 2;
  const titleTop = titlePoly ? topOver(titlePoly, x0, x1) : Infinity;
  const chin = Math.min(titleTop - target.margin, target.faceCy + target.faceH / 2);
  const none = { top: 0, right: 0, bottom: 0, left: 0 };
  if (chin - target.faceH < target.faceTopMin - 0.5) {
    return { ok: false, pad: none, k, reason: `the title leaves ${Math.round(chin - target.faceTopMin)} units for a ${target.faceH} face` };
  }
  const bottom = chin + (bounds.y1 + 1 - chinY) * k;
  if (bottom < pageBottom) {
    return { ok: false, pad: none, k, chin, bottom,
      reason: `not enough of the subject below the chin — with the chin clear of the title it would end at y ${Math.round(bottom)}, above the page bottom (${pageBottom}); padding the top and sides cannot add any` };
  }
  const up = (v) => Math.max(0, Math.ceil(v - 1e-9));
  /* +1 px each way: placeAt floors its pan clamp, and a placement that needs
     every last fraction of it would round itself off the target. */
  const pad = {
    top: up((chin - p.y) / k - chinY + 1),
    right: up((p.x + p.width - target.faceCx) / k - (natW - fcx) + 1),
    bottom: 0,
    left: up((target.faceCx - p.x) / k - fcx + 1),
  };
  return { ok: true, pad, k, chin, bottom };
}

/**
 * The whole decision, for the studio hook.
 *
 *   face       the face fit worked
 *   fallback   it did not (no bleed), and the old top-to-bottom rule keeps
 *              the title off the face, so that is used
 *   needs-placement   neither: a person has to place it. The placement
 *              returned is the face fit's attempt where there is one, else
 *              the old rule's, so the preview still shows something.
 *
 * With no face there is nothing to check the old rule against, so that is
 * always needs-placement.
 */
export function placeCover({ natW, natH, panel, bounds, face, titlePoly, pageBottom,
  target = COVER_FACE_FIT, maxZoom = 4 }) {
  const old = fitCutout({ natW, natH, panel, bounds, maxZoom });
  const asOld = { zoom: old.zoom, ox: old.ox, oy: old.oy };
  if (!face) {
    return { status: 'needs-placement', reason: 'no face found, so the old rule cannot be checked against the title', ...asOld, old };
  }
  const ff = fitFace({ natW, natH, panel, face, bounds, titlePoly, pageBottom, target, maxZoom });
  if (ff.ok) return { status: 'face', ...ff };
  const oldPl = placeAt({ natW, natH, panel, zoom: old.zoom, sx: 0, sy: 0, tx: 0, ty: 0 });
  /* placeAt above only builds the mapping; pin it to the old rule's offsets. */
  const k = oldPl.k, dw = natW * k, dh = natH * k;
  const cx = panel.x + (panel.width - dw) / 2 + old.ox, cy = panel.y + (panel.height - dh) / 2 + old.oy;
  const oldFace = faceUnder({ at: (u, v) => ({ x: cx + u * k, y: cy + v * k }) }, face, titlePoly, target.margin);
  if (oldFace.clear) return { status: 'fallback', reason: ff.reason, ...asOld, face: oldFace, old };
  return {
    status: 'needs-placement',
    reason: `${ff.reason}; the old rule puts the title over the face (chin ${Math.round(oldFace.chin)}, title top ${Math.round(oldFace.titleTop)})`,
    ...(ff.zoom ? { zoom: ff.zoom, ox: ff.ox, oy: ff.oy, face: ff.face } : { ...asOld, face: oldFace }),
    old, faceFit: ff,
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
