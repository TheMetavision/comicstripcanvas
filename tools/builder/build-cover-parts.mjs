/**
 * Cut the Classic cover's furniture out of overlay-print.png into separate
 * parts, so each piece can be placed on its own (see src/scripts/cover-layout.js).
 *
 *   node tools/builder/build-cover-parts.mjs [--check]
 *
 * The old overlay was one 4200 x 5800 raster holding the masthead block, the
 * LAUNCH badge and the barcode, all scaled together about one centre. The new
 * layout moves them independently -- the masthead up and wider, the badge
 * and barcode into whatever space a photo leaves -- so they have to be
 * separate pictures:
 *
 *   panel          the red 92 / page-count panel with the issue and date boxes
 *   stamp          the red publisher stamp (with its drop shadow)
 *   badge          the LAUNCH star with its "1" and white price plate
 *   barcode-label  the rotated "DIRECT EDITION" wording, nothing else
 *
 * The blue bar is NOT cut out: it is redrawn as vector from its measured edges
 * (cover-layout.js, BAR_RAW) so it can run edge to edge past both trims. The
 * barcode itself is gone too -- it is drawn per cover as a real Code 128
 * (src/scripts/barcode128.js).
 *
 * Bar pixels showing through the stamp's perforations and beside the panel are
 * removed, because the vector bar sits behind both and need not line up with
 * the old one to the pixel.
 *
 * Writes, beside the old files (which stay, because saved scenes still name
 * {{OVERLAY}}):
 *
 *   public/builder/templates/comic-cover/parts/<name>.png        screen, 30%
 *   public/builder/templates/comic-cover/parts/<name>-print.png  full size
 *   public/builder/csc-logo-stamp.png                            the stamp logo
 *   tools/builder/templates/comic-cover/parts/<name>.png          print copies
 *   tools/builder/templates/csc-logo-stamp.png
 *
 * --check rebuilds in memory and fails if any committed file differs in size,
 * so a hand edit to a part cannot drift from this script unnoticed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { PART_SOURCE, LOGO_ASPECT } from '../../src/scripts/cover-layout.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SRC = path.join(REPO, 'public/builder/templates/comic-cover/overlay-print.png');
const LOGO_SRC = path.join(REPO, 'public/logo.png');
const OUT_PUBLIC = path.join(REPO, 'public/builder/templates/comic-cover/parts');
const OUT_TOOLS = path.join(REPO, 'tools/builder/templates/comic-cover/parts');
export const SCREEN_SCALE = 0.3;

const isBlue = (r, g, b) => b > 140 && r < 90;
const isRed = (r, g, b) => r > 170 && g < 90 && b < 90;
const isWhite = (r, g, b) => r > 225 && g > 225 && b > 225;

/** A raw RGBA crop of the overlay. */
async function crop(img, { x, y, w, h }) {
  const { data } = await img.clone().extract({ left: x, top: y, width: w, height: h })
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return new Uint8ClampedArray(data);
}

/** Dilate a mask by r pixels (square). */
function dilate(m, w, h, r) {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!m[y * w + x]) continue;
      for (let dy = -r; dy <= r; dy++) {
        const yy = y + dy; if (yy < 0 || yy >= h) continue;
        for (let dx = -r; dx <= r; dx++) {
          const xx = x + dx; if (xx >= 0 && xx < w) out[yy * w + xx] = 1;
        }
      }
    }
  }
  return out;
}

/** Fill the holes of a mask: everything not reachable from the border. */
function fillHoles(m, w, h) {
  const seen = new Uint8Array(w * h), stack = [];
  const push = (x, y) => { const i = y * w + x; if (!m[i] && !seen[i]) { seen[i] = 1; stack.push(i); } };
  for (let x = 0; x < w; x++) { push(x, 0); push(x, h - 1); }
  for (let y = 0; y < h; y++) { push(0, y); push(w - 1, y); }
  while (stack.length) {
    const i = stack.pop(), x = i % w, y = (i / w) | 0;
    if (x > 0) push(x - 1, y); if (x < w - 1) push(x + 1, y);
    if (y > 0) push(x, y - 1); if (y < h - 1) push(x, y + 1);
  }
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = seen[i] ? 0 : 1;
  return out;
}

/** The panel: opaque in its own rectangle, so only stray bar pixels on its outer columns go. */
function cleanPanel(px, w, h) {
  for (let y = 0; y < h; y++) {
    for (const x of [0, 1, 2, w - 4, w - 3, w - 2, w - 1]) {
      const i = (y * w + x) * 4;
      if (isBlue(px[i], px[i + 1], px[i + 2])) px[i + 3] = 0;
    }
  }
  return px;
}

/**
 * The stamp: its silhouette (red and white, holes filled) and the drop shadow
 * that falls down and to the right of it, kept; anything else -- the bar's blue
 * and the bar's edge line -- dropped.
 */
function cleanStamp(px, w, h) {
  const body = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
    if (px[i * 4 + 3] > 128 && (isRed(r, g, b) || isWhite(r, g, b))) body[i] = 1;
  }
  const solid = fillHoles(body, w, h);
  const keep = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!solid[y * w + x]) continue;
      for (let s = 0; s <= PART_SOURCE.stamp.shadow; s++) {
        const xx = x + s, yy = y + s;
        if (xx < w && yy < h) keep[yy * w + xx] = 1;
      }
    }
  }
  const edge = dilate(keep, w, h, 1);
  for (let i = 0; i < w * h; i++) {
    const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
    if (!edge[i] || isBlue(r, g, b)) px[i * 4 + 3] = 0;
  }
  return px;
}

/** The DIRECT EDITION wording: dark pixels only, made opaque black on transparency with their own coverage. */
function cleanLabel(px, w, h) {
  for (let i = 0; i < w * h; i++) {
    const lum = (px[i * 4] + px[i * 4 + 1] + px[i * 4 + 2]) / 3;
    const a = Math.max(0, Math.min(255, Math.round(255 - lum))) * (px[i * 4 + 3] / 255);
    px[i * 4] = 0; px[i * 4 + 1] = 0; px[i * 4 + 2] = 0; px[i * 4 + 3] = a;
  }
  return px;
}

const CLEAN = { panel: cleanPanel, stamp: cleanStamp, badge: (px) => px, 'barcode-label': cleanLabel };

/** Every part as two PNG buffers: print (full size) and screen. */
export async function buildParts() {
  const img = sharp(SRC);
  const out = {};
  for (const [name, src] of Object.entries(PART_SOURCE)) {
    const { x, y, w, h } = src;
    const px = CLEAN[name](await crop(img, { x, y, w, h }), w, h);
    const raw = { raw: { width: w, height: h, channels: 4 } };
    const print = await sharp(Buffer.from(px.buffer), raw).png({ compressionLevel: 9 }).toBuffer();
    const screen = await sharp(Buffer.from(px.buffer), raw)
      .resize(Math.round(w * SCREEN_SCALE), Math.round(h * SCREEN_SCALE), { kernel: 'lanczos3' })
      .png({ compressionLevel: 9 }).toBuffer();
    out[name] = { print, screen, w, h };
  }
  return out;
}

/**
 * The CSC logo for the stamp: the artwork cropped to its content and padded
 * with black to the stamp box's shape (LOGO_ASPECT, 66:51), black tile kept so
 * the white words show. Taken from public/logo.png, which is the same artwork
 * as csc-logo-print.png at about five times the pixels -- the 440px file's
 * artwork is only ~210px across, too small for a 600px-wide crop without
 * inventing detail.
 */
export async function buildLogo() {
  const { data, info } = await sharp(LOGO_SRC).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      if (data[i] + data[i + 1] + data[i + 2] > 90) {
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
  }
  const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
  /* A small black margin all round, then widen or heighten to 66:51. */
  const m = Math.round(Math.max(cw, ch) * 0.04);
  let tw = cw + 2 * m, th = ch + 2 * m;
  if (tw / th < LOGO_ASPECT) tw = Math.round(th * LOGO_ASPECT); else th = Math.round(tw / LOGO_ASPECT);
  const left = Math.floor((tw - cw) / 2), top = Math.floor((th - ch) / 2);
  const png = await sharp(LOGO_SRC).removeAlpha()
    .extract({ left: x0, top: y0, width: cw, height: ch })
    .extend({ left, top, right: tw - cw - left, bottom: th - ch - top, background: { r: 0, g: 0, b: 0 } })
    .png({ compressionLevel: 9 }).toBuffer();
  return { png, w: tw, h: th, content: { x0, y0, w: cw, h: ch } };
}

async function main() {
  const check = process.argv.includes('--check');
  const parts = await buildParts();
  const logo = await buildLogo();
  const files = [];
  for (const [name, p] of Object.entries(parts)) {
    files.push([path.join(OUT_PUBLIC, `${name}-print.png`), p.print]);
    files.push([path.join(OUT_PUBLIC, `${name}.png`), p.screen]);
    files.push([path.join(OUT_TOOLS, `${name}.png`), p.print]);
  }
  files.push([path.join(REPO, 'public/builder/csc-logo-stamp.png'), logo.png]);
  files.push([path.join(REPO, 'tools/builder/templates/csc-logo-stamp.png'), logo.png]);
  let bad = 0;
  for (const [file, buf] of files) {
    if (check) {
      const ok = fs.existsSync(file) && fs.readFileSync(file).equals(buf);
      if (!ok) { bad++; console.log(`  DIFFERS  ${path.relative(REPO, file)}`); }
      continue;
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, buf);
    console.log(`  wrote ${path.relative(REPO, file)} (${buf.length} bytes)`);
  }
  console.log(`  logo ${logo.w} x ${logo.h} from content ${JSON.stringify(logo.content)}`);
  if (check) { console.log(bad ? `${bad} file(s) differ` : 'all parts match'); process.exit(bad ? 1 : 0); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
