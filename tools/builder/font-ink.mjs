/**
 * font-ink.mjs -- each glyph's ink box, from the font file, into metrics.json.
 *
 *   node tools/builder/font-ink.mjs           write src/data/builder/metrics.json
 *   node tools/builder/font-ink.mjs --check   exit 1 if the file is out of date
 *
 * The builder already lays text out from each glyph's ADVANCE (metrics.json
 * `adv`), which is exact for these faces: none of them has a kern table or
 * GPOS kerning, so a line is as wide as its advances say. What the advance
 * does not say is where the ink is -- how far a "g" or a "y" reaches below
 * the baseline, how far a "W" overhangs its advance. The Classic cover fits
 * the caption, the date boxes and the masthead words to the actual glyph
 * outlines (src/scripts/cover-text.js), so it needs that: `ink[codepoint]`
 * is [xMin, yMin, xMax, yMax] in em, y up from the baseline, from the glyph's
 * control box.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { create } from 'fontkitten';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const METRICS = path.join(REPO, 'src/data/builder/metrics.json');
const FONTS = { Chewy: 'Chewy-Regular.ttf' };

const round = (v) => Math.round(v * 10000) / 10000;

export function inkFor(family, adv) {
  const font = create(fs.readFileSync(path.join(REPO, 'public/builder/fonts', FONTS[family])));
  const em = font.unitsPerEm, out = {};
  for (const cp of Object.keys(adv)) {
    const g = font.glyphForCodePoint(Number(cp));
    const b = g && g.cbox;
    if (!b || !Number.isFinite(b.minX) || b.maxX <= b.minX) continue;   // a space has no ink
    out[cp] = [round(b.minX / em), round(b.minY / em), round(b.maxX / em), round(b.maxY / em)];
  }
  return out;
}

const metrics = JSON.parse(fs.readFileSync(METRICS, 'utf8'));
const next = JSON.parse(JSON.stringify(metrics));
for (const family of Object.keys(FONTS)) next[family].ink = inkFor(family, next[family].adv);
const text = JSON.stringify(next);
if (process.argv.includes('--check')) {
  const same = JSON.stringify(metrics) === text;
  console.log(same ? 'metrics.json ink is up to date' : 'metrics.json ink is OUT OF DATE: run node tools/builder/font-ink.mjs');
  process.exit(same ? 0 : 1);
}
fs.writeFileSync(METRICS, text);
console.log(`wrote ink boxes for ${Object.keys(FONTS).join(', ')} to ${path.relative(REPO, METRICS)}`);
