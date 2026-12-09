/**
 * cutout.mjs --upscale keeps the transparency, whatever kind of PNG the
 * cutout service answered with.
 *
 *   node tools/builder/cutout-upscale-tests.mjs
 *
 * The cutout service returned palette PNGs (mode P, transparency in a tRNS
 * chunk) for four covers, and cutout-4k.png came out RGB with no alpha, so
 * compose refused it. The upscaler here is a stand-in that behaves the way
 * Real-ESRGAN did: it writes a 4x RGB file and drops any transparency.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import sharp from 'sharp';
import { upscaleTo4K } from './cutout.mjs';

let pass = 0, fail = 0;
const ok = (c, l, e = '') => {
  if (c) { pass++; console.log(`  PASS  ${l}${e ? ' — ' + e : ''}`); }
  else { fail++; console.log(`  FAIL  ${l}${e ? ' — ' + e : ''}`); }
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csc-upscale-'));
const W = 1000, H = 1500;   // 4x overshoots 3840, so the result is brought back to exactly 4K

/* Real-ESRGAN as it behaved: 4x, RGB only, transparency gone. Run as its own
   process because upscaleTo4K calls the upscaler through spawnSync. */
const stub = path.join(dir, 'upscaler-stub.mjs');
fs.writeFileSync(stub, `
import sharp from ${JSON.stringify(import.meta.resolve('sharp'))};
const [inp, out] = process.argv.slice(2);
const m = await sharp(inp).metadata();
await sharp(inp).removeAlpha().resize(m.width * 4, m.height * 4, { kernel: 'nearest' }).png().toFile(out);
`);
const calls = [];
const spawn = (bin, args) => {
  const inp = args[args.indexOf('-i') + 1], out = args[args.indexOf('-o') + 1];
  calls.push(inp);
  return spawnSync(process.execPath, [stub, inp, out], { encoding: 'utf8' });
};
const upscaler = { bin: 'realesrgan-stub', models: dir };

/* A subject: opaque from y 375 to the bottom, x 200..799; clear elsewhere. */
const rgba = Buffer.alloc(W * H * 4);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const i = (y * W + x) * 4, on = y >= 375 && x >= 200 && x < 800;
  rgba[i] = 200; rgba[i + 1] = 40; rgba[i + 2] = 40; rgba[i + 3] = on ? 255 : 0;
}

console.log('\nTHE 4K CUT-OUT KEEPS ITS ALPHA\n');

const palettePath = path.join(dir, 'cutout-palette.png');
await sharp(rgba, { raw: { width: W, height: H, channels: 4 } }).png({ palette: true }).toFile(palettePath);
const pm = await sharp(palettePath).metadata();
ok(pm.isPalette === true || pm.paletteBitDepth != null, 'the fixture is a palette PNG, as the service sent',
  JSON.stringify({ isPalette: pm.isPalette, paletteBitDepth: pm.paletteBitDepth, hasAlpha: pm.hasAlpha }));

{
  const out = path.join(dir, 'palette-4k.png');
  calls.length = 0;
  const r = await upscaleTo4K(palettePath, out, { upscaler, spawnSync: spawn });
  ok(!r.error, 'a palette PNG upscales without error', r.error || '');
  ok(calls.length === 1 && calls[0] !== palettePath, 'the upscaler is not handed the palette file itself', calls[0]);
  const m = await sharp(out).metadata();
  ok(m.hasAlpha && m.channels === 4, 'cutout-4k.png has an alpha channel', `${m.channels} channels`);
  ok(m.width === 2560 && m.height === 3840, 'at 4K on the long side', `${m.width}x${m.height}`);
  const { data, info } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
  const at = (x, y) => data[(y * info.width + x) * 4 + 3];
  ok(at(10, 10) === 0 && at(1280, 3000) === 255, 'transparent where the cut-out was clear, opaque on the subject',
    `corner ${at(10, 10)}, subject ${at(1280, 3000)}`);
  ok(r.alpha === 'source' && /palette/.test(r.input || ''), 'the report says the alpha was put back from the source',
    JSON.stringify({ alpha: r.alpha, input: r.input }));
  ok(!fs.readdirSync(dir).some((f) => f.startsWith('palette-4k.png.')), 'and no temporary files are left beside it');
}

{
  const rgbaPath = path.join(dir, 'cutout-rgba.png');
  await sharp(rgba, { raw: { width: W, height: H, channels: 4 } }).png().toFile(rgbaPath);
  const out = path.join(dir, 'rgba-4k.png');
  const r = await upscaleTo4K(rgbaPath, out, { upscaler, spawnSync: spawn });
  const m = await sharp(out).metadata();
  ok(!r.error && m.hasAlpha, 'an ordinary RGBA cut-out keeps its alpha too', r.error || `${m.channels} channels`);
}

{
  /* Already 4K: copied, but as RGBA, not as the palette file. */
  const big = path.join(dir, 'big-palette.png');
  await sharp(rgba, { raw: { width: W, height: H, channels: 4 } }).resize(2600, 3900, { fit: "fill", kernel: 'nearest' })
    .png({ palette: true }).toFile(big);
  const out = path.join(dir, 'big-4k.png');
  const r = await upscaleTo4K(big, out, { upscaler, spawnSync: spawn });
  const m = await sharp(out).metadata();
  ok(!r.error && m.hasAlpha && m.channels === 4 && m.paletteBitDepth == null, 'a palette cut-out already at 4K is written as RGBA',
    r.error || `${m.channels} channels`);
}

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
