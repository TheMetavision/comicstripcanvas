/**
 * edge-colour.js: an icon's canvas edge takes a prominent colour, not the dominant one.
 *
 *   node tools/builder/edge-colour-tests.mjs
 */
import { prominentColours, edgeScore } from '../../src/scripts/edge-colour.js';

let pass = 0, fail = 0;
const ok = (c, l, e = '') => { if (c) { pass++; console.log(`  PASS  ${l}`); } else { fail++; console.log(`  FAIL  ${l}${e ? ` — ${e}` : ''}`); } };
const pixels = (parts) => parts.flatMap(([n, rgba]) => Array.from({ length: n }, () => rgba)).flat();
const near = (hex, rgb, tol = 24) => [1, 3, 5].every((i, k) => Math.abs(parseInt(hex.slice(i, i + 2), 16) - rgb[k]) <= tol);

{
  const got = prominentColours(pixels([[800, [12, 10, 14, 255]], [150, [240, 200, 30, 255]], [50, [250, 20, 140, 255]]]));
  ok(near(got[0], [240, 200, 30]), 'a figure on a dark background: the yellow wins, not the near-black that is 80% of it', got.join(' '));
  ok(got.length === 3 && near(got[1], [250, 20, 140]), 'runners-up follow, best first', got.join(' '));
}
{
  const got = prominentColours(pixels([[600, [255, 255, 255, 255]], [400, [128, 128, 128, 255]]]));
  ok(got.length === 2, 'a design with no colour still gets an answer (white or grey) rather than nothing', got.join(' '));
}
{
  const got = prominentColours(pixels([[900, [0, 0, 0, 0]], [100, [30, 90, 220, 255]]]));
  ok(got.length === 1 && near(got[0], [30, 90, 220]), 'transparent pixels are ignored (a cut-out is not black)', got.join(' '));
}
{
  const got = prominentColours(pixels([[300, [200, 40, 40, 255]], [300, [206, 44, 44, 255]], [300, [196, 36, 52, 255]], [100, [40, 160, 60, 255]]]));
  ok(got.length === 2 && near(got[1], [40, 160, 60]), 'three bins of one red are one choice; the green is the next', got.join(' '));
}
ok(edgeScore(0.5, 0.05, 0.98) < edgeScore(0.05, 0.8, 0.9), 'a small vivid area beats a big washed-out one');
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
