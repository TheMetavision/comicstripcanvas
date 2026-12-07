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
