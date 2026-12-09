/**
 * Batch background removal, for catalogue production.
 *
 * Posts each picture to the same cutout service the site uses -- our own, on
 * Fly, not a third party -- with the same request shape
 * style-photo-background.mjs sends: POST <CUTOUT_SERVICE_URL>/cutout, a bearer
 * token, JPEG bytes, and the answer read back out of the X-Cutout-Px,
 * X-Alpha-Coverage and X-BBox headers. The contract is matched rather than
 * reinvented, so a cutout made here is the cutout the site would have made.
 *
 * The JPEG re-encode is part of that contract: the serverless path always
 * hands the service a JPEG at quality 90, whatever the styled image was, and
 * the service is documented to take JPEG or PNG. Sending what the site sends
 * keeps the input to the matting model the same.
 *
 * Nothing here touches Sanity, Netlify, Stripe or the live site.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync as realSpawnSync } from 'node:child_process';
import 'dotenv/config';
import sharp from 'sharp';
import {
  parseArgs, listImages, listStyledBatch, filterOnly, pool, withRetry, classifyFailure, alreadyDone,
  concurrencyFrom, MAX_CONCURRENCY, DEFAULT_CONCURRENCY, humanMs, writeRunLog,
  readRunTotals, printSummary, requireEnv, sleep as realSleep,
} from './_cli.mjs';
import {
  locateUpscaler as findUpscalerAt, UPSCALER_BINARIES as UPSCALER_NAMES,
  DEFAULT_MODEL as UPSCALE_MODEL, MODEL_SCALE,
} from './upscale.mjs';

const SPEC = {
  in: 'string', out: 'string', upscale: 'boolean', only: 'string',
  concurrency: 'number', 'dry-run': 'boolean', force: 'boolean', help: 'boolean',
};

/** What the serverless path uses, kept the same on purpose. */
export const CUTOUT_TIMEOUT_MS = 90000;
export const JPEG_QUALITY = 90;
/** The gates the site applies to a result before it will use it. */
export const CUTOUT_MIN_COVERAGE = 0.05;
export const CUTOUT_MAX_COVERAGE = 0.90;

/* ------------------------------------------------- the working resolution */

/**
 * The longest side the SERVICE is asked to look at.
 *
 * ── What this is NOT for ───────────────────────────────────────────────────
 *
 * This was originally justified by the service being expensive per pixel: a
 * 5400px cover "measured 193-247 seconds". That reading was wrong, and it is
 * worth writing down why, because it very nearly bought the wrong fix.
 *
 * Those numbers were a THROTTLED shared-CPU machine, not a pixel cost. Same
 * app, same image, identical bytes, server-side ms (2026-09-22):
 *
 *   1237x1536 (1.9 MP)     7.3 s   on the first calls
 *   1237x1536 (1.9 MP)   135.6 s   a few minutes into the same run
 *
 * Eighteen times slower for the same request. Fly's shared CPUs run on a burst
 * balance: the early calls go at burst speed, and once it drains the machine
 * is pinned to its baseline share for as long as it keeps working. A batch is
 * precisely the load that drains it, which is why every measurement taken
 * during a batch looked like a pixel cost -- and why it "scaled" so oddly that
 * 3.4 MP came back in 83 s while 1.9 MP took 136 s.
 *
 * The fix for that was the machine, not the resolution: services/cutout is now
 * performance-2x, and the same series runs 7.4-8.2 s flat across fifteen
 * consecutive calls with no drift.
 *
 * ── What this IS for ───────────────────────────────────────────────────────
 *
 * With the throttling gone the pixel cost is real but modest, and measured:
 * 17.1 MP takes 17.4 s against 1.9 MP at 7.6 s. So working small is still
 * worth roughly 2.3x on a large cover -- a genuine saving, just not the four
 * minutes it was once credited with.
 *
 * It is safe to take because an alpha matte is a low-frequency thing next to
 * the picture it belongs to. The edge it draws is already soft -- a band of
 * partial alpha a few pixels wide -- so computing it small and scaling it back
 * up lands in the same place, because there was never any high-frequency
 * detail in the mask to lose. What is lost is only the service's ability to
 * resolve detail FINER than the working grid: one flyaway hair, the gap
 * between two strands. At 1536 those are sub-pixel on a 5400px source.
 *
 * Checked rather than assumed, on a 3712x4608 cover: median edge-midpoint
 * shift 0.95 px, 9 of 12 profiles within 1.13 px, and no consistent direction
 * to the shift -- which is what rules out misregistration rather than merely
 * hoping. Alpha differs on 9.9% of pixels by a mean of 7/255.
 *
 * So: mask at 1536, apply at full size. The picture keeps every one of its
 * pixels -- only the MASK is computed small, and only the mask is scaled.
 *
 * Note this is the BATCH tool only. The serverless path in
 * style-photo-background.mjs still sends the full styled image, and a live 4K
 * cover through it measured 17.4 s. Porting this there is a separate change.
 */
export const CUTOUT_WORKING_SIDE = 1536;
/** What "4K" means here: the longest side, matching the print pipeline. */
export const UPSCALE_TARGET = 3840;

/* Finding and running Real-ESRGAN lives in upscale.mjs, which is the tool
   built around it; this one only borrows it for the last step of a cutout. One
   copy of "where is it, which model, which scale" is the point -- the -m and
   -n defects fixed there were present here too. */
export { locateUpscaler, UPSCALER_BINARIES } from './upscale.mjs';

export const HELP = `
  node tools/builder/cutout.mjs --in <folder-or-file> [options]

  Cuts the background out of every picture given, through the shop's own cutout
  service, and writes one folder per picture.

    --in <folder|file>  a folder of images, a single image, or a batch folder
                        written by style.mjs -- in which case each slug's styled
                        picture is used (the 4K one when there is one). A slug
                        comes from the filename, except for a styled-2k.png or
                        styled-4k.png, whose name is only its size: that takes
                        its slug from the meta.json beside it, or failing that
                        from the folder it sits in. So pointing --in at one
                        picture inside a batch still writes it under its own
                        name
    --out <folder>      where to write <slug>/cutout.png. Defaults to --in when
                        that is a folder, so a styled batch can be cut out in
                        place beside its artwork
    --upscale           after the cutout, upscale to ${UPSCALE_TARGET}px on the longest side
                        with Real-ESRGAN (${UPSCALE_MODEL}). Needs one of ${UPSCALER_NAMES.join(' or ')}
                        on PATH; if it is not there this stops and says so
                        rather than quietly writing an un-upscaled file
    --only <a,b,c>      just these slugs, comma separated
    --concurrency <n>   how many at once. Default ${DEFAULT_CONCURRENCY}, hard cap ${MAX_CONCURRENCY}: the service runs
                        one model on one small machine, and past four in flight
                        the queue simply moves inside it
    --dry-run           list what would be cut out. Makes no network call at all
    --force             redo slugs that already have a cutout.png
    --help              this

  Needs CUTOUT_SERVICE_URL and CUTOUT_TOKEN in the environment or in .env at the
  repo root -- the same variables the deployed function reads. The token is
  never printed.

  A result with no transparent pixels is a warning rather than a failure: it
  usually means the matting kept everything, which is worth looking at but is
  still a file you might want.

  Example — cut out three winners from a styled batch:

    node tools/builder/cutout.mjs --in .\\artwork\\batch-7 \`
      --only bruce-lee,tupac,gizmo --upscale
`;

/**
 * Where the upscaler is, or null.
 *
 * Was a bare -h probe returning the NAME, which was not enough: the binary
 * looks for its models relative to the working directory, so knowing only that
 * "realesrgan-ncnn-vulkan" resolves somewhere told us nothing about where its
 * models were, and a cutout run from the repo root failed to find them. The
 * full path answers both questions.
 */
export function findUpscaler(spawnSync = realSpawnSync) {
  return findUpscalerAt(spawnSync);
}

export const UPSCALER_MISSING = `
  --upscale needs Real-ESRGAN on PATH and it is not there.

  Install the portable build (no Python, works on a plain Windows box):

    1. Download realesrgan-ncnn-vulkan-*-windows.zip from
       https://github.com/xinntao/Real-ESRGAN/releases
    2. Unzip it somewhere permanent, e.g. C:\\Tools\\realesrgan
    3. Add that folder to PATH:
         setx PATH "$env:PATH;C:\\Tools\\realesrgan"
       then open a new PowerShell window
    4. Check it: realesrgan-ncnn-vulkan -h

  Then run the same command again. Nothing was written, so no cutout is lost.
`;

/**
 * What to send the service, given what we have.
 *
 * Returns null when the source is already at or under the working side --
 * there is nothing to gain by resizing it and something to lose, so it goes
 * as it is and the mask comes back at its native size.
 *
 * @returns {[number, number] | null}
 */
export function workingSize(width, height, side = CUTOUT_WORKING_SIDE) {
  const w = Number(width) || 0, h = Number(height) || 0;
  const long = Math.max(w, h);
  if (!long || long <= side) return null;
  const k = side / long;
  return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
}

/**
 * Put a mask computed at one size onto a picture at another.
 *
 * The alpha channel is lifted out of the service's answer, stretched to the
 * full picture with Lanczos, and joined to the ORIGINAL pixels. Three things
 * matter here and all three are easy to get wrong:
 *
 *   - fit:'fill' with both dimensions given. The mask must land on exactly the
 *     picture's grid; 'inside' would re-derive the numbers and can miss by a
 *     pixel, which puts the whole mask half a pixel out of register.
 *
 *   - the picture must be REDUCED to three channels before the mask is joined,
 *     or joinChannel appends a fifth band to an already-RGBA source and the
 *     original alpha, not the new mask, is what survives.
 *
 *   - and that reduction has to be MATERIALISED, not merely requested. This is
 *     the one that cost a day. `sharp(x).removeAlpha().joinChannel(a)` reads
 *     correctly and is silently wrong on sharp 0.35.4 / libvips 8.18.6: the
 *     joined band is dropped and a 3-channel, fully opaque PNG comes back, with
 *     no error and no warning. It does it whether or not the source had an
 *     alpha channel to remove. Going out to a raw RGB buffer forces removeAlpha
 *     to resolve before joinChannel is applied, and the mask survives.
 *
 * The failure mode is nasty precisely because it is invisible: the picture
 * looks right, it is just entirely opaque, so a cutout that removed nothing
 * reads downstream as a cutout that removed nothing UNUSUAL. transparencyOf()
 * is what catches it, and the caller should keep checking.
 *
 * @param {Buffer} fullBytes   the picture, at full size
 * @param {Buffer} maskedPng   the service's cutout, at the working size
 * @returns {Promise<Buffer>}  the picture at full size, with that mask
 */
export async function applyMask(fullBytes, maskedPng, { sharpFn = sharp } = {}) {
  const meta = await sharpFn(fullBytes).metadata();
  const width = meta.width, height = meta.height;

  const alpha = await sharpFn(maskedPng)
    .ensureAlpha()
    .extractChannel('alpha')
    .resize(width, height, { kernel: 'lanczos3', fit: 'fill' })
    .raw()
    .toBuffer();

  const rgb = await sharpFn(fullBytes)
    .removeAlpha()
    .toColourspace('srgb')
    .raw()
    .toBuffer();

  return sharpFn(rgb, { raw: { width, height, channels: 3 } })
    .joinChannel(alpha, { raw: { width, height, channels: 1 } })
    .png()
    .toBuffer();
}

/**
 * A cutout of a big picture, without asking the service to look at a big
 * picture.
 *
 * The coverage and bbox that come back describe the WORKING image, which is
 * the same picture at a different scale -- coverage is a fraction and survives
 * as it is; the bbox is in working pixels and is scaled back so callers that
 * gate on it are comparing like with like.
 */
export async function cutoutViaWorkingResolution(fullBytes, {
  base, token, fetchFn = fetch, sharpFn = sharp, timeoutMs = CUTOUT_TIMEOUT_MS,
  side = CUTOUT_WORKING_SIDE, quality = JPEG_QUALITY,
} = {}) {
  const meta = await sharpFn(fullBytes).metadata();
  const small = workingSize(meta.width, meta.height, side);

  /* Small already: the ordinary path, and no mask to scale. */
  if (!small) {
    const jpeg = await sharpFn(fullBytes).jpeg({ quality }).toBuffer();
    const cut = await postCutout(jpeg, { base, token, fetchFn, timeoutMs });
    return { ...cut, workedAt: [meta.width, meta.height], scaled: false };
  }

  const [sw, sh] = small;
  const jpeg = await sharpFn(fullBytes)
    .resize(sw, sh, { kernel: 'lanczos3', fit: 'fill' })
    .jpeg({ quality })
    .toBuffer();

  const cut = await postCutout(jpeg, { base, token, fetchFn, timeoutMs });
  const png = await applyMask(fullBytes, cut.png, { sharpFn });

  /* Back into the full picture's coordinates, so a caller cannot tell the
     difference between this and a full-size cutout except by the clock. */
  const k = meta.width / sw;
  const bbox = cut.bbox ? cut.bbox.map((n) => Math.round(n * k)) : null;

  return {
    png,
    coverage: cut.coverage,
    bbox,
    width: meta.width,
    height: meta.height,
    workedAt: [sw, sh],
    scaled: true,
  };
}

/** Send one image to the service, exactly as the serverless path does. */
export async function postCutout(bytes, { base, token, fetchFn = fetch, timeoutMs = CUTOUT_TIMEOUT_MS }) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetchFn(`${base}/cutout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'image/jpeg' },
      body: bytes,
      signal: ac.signal,
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      const err = new Error(`service returned ${res.status}${detail ? `: ${detail.slice(0, 120)}` : ''}`);
      err.status = res.status;
      throw err;
    }
    const png = Buffer.from(await res.arrayBuffer());
    const coverage = Number(res.headers.get('x-alpha-coverage'));
    const bbox = (res.headers.get('x-bbox') || '').split(',').map(Number);
    const [w, h] = (res.headers.get('x-cutout-px') || '').split('x').map(Number);
    return {
      png,
      coverage: Number.isFinite(coverage) ? coverage : null,
      bbox: bbox.length === 4 && bbox.every(Number.isFinite) ? bbox : null,
      width: Number.isFinite(w) ? w : null,
      height: Number.isFinite(h) ? h : null,
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Does this PNG actually have anything cut out of it? */
export async function transparencyOf(png, sharpFn = sharp) {
  try {
    const img = sharpFn(png);
    const meta = await img.metadata();
    if (!meta.hasAlpha) return { hasAlpha: false, clearFraction: 0 };
    const stats = await img.stats();
    const alpha = stats.channels[stats.channels.length - 1];
    /* A fully opaque alpha channel means nothing was removed. The mean is what
       says how much: 255 is "all kept". */
    return { hasAlpha: true, clearFraction: 1 - (alpha.mean / 255), alphaMin: alpha.min };
  } catch (e) {
    return { hasAlpha: null, clearFraction: null, error: e.message };
  }
}

/**
 * @param {string[]} argv
 * @param {object} deps  injectable for the tests
 */
export async function run(argv, deps = {}) {
  const {
    fetchFn = fetch, sleep = realSleep, log = console.log, error = console.error,
    now = Date.now, spawnSync = realSpawnSync, sharpFn = sharp,
  } = deps;

  const { opts, errors } = parseArgs(argv, SPEC);
  if (opts.help || argv.length === 0) { log(HELP); return 0; }
  if (errors.length) { errors.forEach((e) => error(`  ${e}`)); log(HELP); return 1; }
  if (!opts.in) { error('  --in is required.'); log(HELP); return 1; }

  const dryRun = !!opts['dry-run'];
  const concurrency = concurrencyFrom(opts.concurrency);

  let all;
  try { all = listImages(opts.in); } catch (e) { error(`  ${e.message}`); return 1; }
  /* A styled batch keeps its pictures one level down, under a folder per slug,
     so a folder with no images directly in it is very likely one of those
     rather than a mistake. Looked at before giving up, and said out loud when
     it is what gets used. */
  let fromBatch = false;
  if (!all.length) {
    const batch = listStyledBatch(opts.in);
    if (batch.length) { all = batch; fromBatch = true; }
  }
  const { items, missing } = filterOnly(all, opts.only);
  if (missing.length) error(`  --only named nothing in --in: ${missing.join(', ')}`);
  if (!items.length) { error(`  No images to cut out in ${opts.in}`); return 1; }

  /* Default the output beside the input when the input is a folder, so a
     styled batch gains its cutouts in place: <batch>/<slug>/cutout.png next to
     <batch>/<slug>/styled-2k.png. */
  const inStat = fs.statSync(opts.in);
  const outDir = path.resolve(opts.out || (inStat.isDirectory() ? opts.in : path.dirname(opts.in)));

  const planned = items.map((it) => ({
    ...it,
    outFile: path.join(outDir, it.slug, 'cutout.png'),
    skip: alreadyDone(path.join(outDir, it.slug, 'cutout.png'), opts.force),
  }));
  const todo = planned.filter((p) => !p.skip);

  if (dryRun) {
    log(`\n  DRY RUN — nothing is written and no call is made.\n`);
    log(`  ${items.length} image(s)${fromBatch ? ' from a styled batch' : ''}, `
      + `${concurrency} at a time, upscale ${opts.upscale ? 'on' : 'off'}`);
    for (const p of planned) {
      log(`    ${p.skip ? 'skip   ' : 'cut out'}  ${p.slug.padEnd(28)} ${path.basename(p.file)}`);
    }
    log(`\n  ${todo.length} call(s) would be made, ${planned.length - todo.length} skipped `
      + `(cutout.png already there).\n`);
    return 0;
  }

  let base, token;
  try {
    base = requireEnv('CUTOUT_SERVICE_URL', 'Put it in .env at the repo root, or set it for this session.')
      .replace(/\/+$/, '');
    token = requireEnv('CUTOUT_TOKEN', 'Put it in .env at the repo root, or set it for this session.');
  } catch (e) { error(`\n  ${e.message}\n`); return 1; }

  /* Checked BEFORE any call: finding out the upscaler is missing after twenty
     cutouts have been paid for is the wrong moment. */
  let upscaler = null;
  if (opts.upscale) {
    upscaler = findUpscaler(spawnSync);
    if (!upscaler) { error(UPSCALER_MISSING); return 1; }
    /* Same moment, same reason: a models folder that is not there fails every
       upscale, and finding that out after twenty paid cutouts is too late. */
    if (!fs.existsSync(upscaler.models)) {
      error(`\n  Found ${upscaler.bin} but no models folder beside it at:\n    ${upscaler.models}\n`
        + `  The portable build ships models/ in the same folder as the .exe.\n`);
      return 1;
    }
  }

  log(`\n  ${todo.length} to cut out, ${planned.length - todo.length} already done, `
    + `${concurrency} at a time`);
  log(`  service ${base}${upscaler ? `  upscaler ${upscaler.bin} (${UPSCALE_MODEL})` : ''}`);
  if (fromBatch) log('  (reading the styled picture out of each slug folder)');
  log('');

  const started = now();
  let calls = 0;
  const rows = [];

  await pool(todo, concurrency, async (item) => {
    const row = { slug: item.slug, result: 'failed', ms: null, detail: '' };
    const t0 = now();
    try {
      /* The same re-encode the site does before it calls the service. */
      const jpeg = await sharpFn(fs.readFileSync(item.file)).jpeg({ quality: JPEG_QUALITY }).toBuffer();

      const cut = await withRetry(async () => {
        calls++;
        return postCutout(jpeg, { base, token, fetchFn });
      }, {
        sleepFn: sleep,
        onRetry: ({ attempt, wait, reason }) =>
          log(`    ${item.slug}: attempt ${attempt} failed (${reason}), retrying in ${humanMs(wait)}`),
      });

      const dir = path.join(outDir, item.slug);
      fs.mkdirSync(dir, { recursive: true });
      const cutPath = path.join(dir, 'cutout.png');
      fs.writeFileSync(cutPath, cut.png);

      const alpha = await transparencyOf(cut.png, sharpFn);
      const notes = [];
      if (alpha.hasAlpha === false || alpha.clearFraction === 0) {
        notes.push('NO TRANSPARENCY — matting probably failed');
      }
      if (cut.coverage !== null && cut.coverage < CUTOUT_MIN_COVERAGE) notes.push(`kept only ${(cut.coverage * 100).toFixed(1)}%`);
      if (cut.coverage !== null && cut.coverage > CUTOUT_MAX_COVERAGE) notes.push(`removed only ${((1 - cut.coverage) * 100).toFixed(1)}%`);

      let upscaled = null;
      if (upscaler) {
        upscaled = await upscaleTo4K(cutPath, path.join(dir, 'cutout-4k.png'), {
          upscaler, spawnSync, sharpFn,
        });
        if (upscaled.error) notes.push(`upscale failed: ${upscaled.error}`);
      }

      fs.writeFileSync(path.join(dir, 'cutout-meta.json'), JSON.stringify({
        slug: item.slug,
        source: item.file,
        service: base,
        coverage: cut.coverage,
        bbox: cut.bbox,
        outputPx: [cut.width, cut.height],
        bytes: cut.png.length,
        transparency: alpha,
        upscale: upscaled,
        durationMs: now() - t0,
        at: new Date().toISOString(),
        tool: 'tools/builder/cutout.mjs',
      }, null, 1));

      row.result = notes.length ? 'warned' : 'cut';
      row.ms = now() - t0;
      row.detail = [
        `${cut.width ?? '?'}x${cut.height ?? '?'}`,
        cut.coverage !== null ? `coverage ${cut.coverage.toFixed(3)}` : null,
        upscaled && upscaled.px ? `4K ${upscaled.px[0]}x${upscaled.px[1]}` : null,
        ...notes,
      ].filter(Boolean).join(' · ');
      log(`    ${item.slug}: ${humanMs(row.ms)}  ${row.detail}`);
    } catch (err) {
      const { kind, reason } = classifyFailure(err);
      row.result = kind === 'refused' ? 'refused' : 'failed';
      row.ms = now() - t0;
      row.detail = reason;
      log(`    ${item.slug}: ${row.result.toUpperCase()} — ${reason}`);
    }
    rows.push(row);
    return row;
  });

  for (const p of planned.filter((x) => x.skip)) {
    rows.push({ slug: p.slug, result: 'skipped', ms: null, detail: 'cutout.png exists' });
  }
  rows.sort((a, b) => a.slug.localeCompare(b.slug));

  const summary = {
    succeeded: rows.filter((r) => r.result === 'cut' || r.result === 'warned').length,
    warned: rows.filter((r) => r.result === 'warned').length,
    skipped: rows.filter((r) => r.result === 'skipped').length,
    refused: rows.filter((r) => r.result === 'refused').length,
    failed: rows.filter((r) => r.result === 'failed').length,
    calls,
    wallMs: now() - started,
  };

  const runFile = writeRunLog(outDir, {
    tool: 'cutout', at: new Date().toISOString(), concurrency, upscale: !!upscaler,
    in: path.resolve(opts.in), out: outDir, service: base, summary, rows,
  });

  printSummary({
    label: 'Cutout', rows, summary, runFile, outDir,
    totals: readRunTotals(outDir), log,
  });
  if (summary.warned) log(`  ${summary.warned} warned — look at those before using them.\n`);
  return summary.failed ? 1 : 0;
}

/**
 * Upscale a cutout to 4K on the longest side, keeping its alpha.
 *
 * Real-ESRGAN knows one scale that matters -- 4x, its native one -- so it is
 * always asked for that and the result is brought back to exactly the target
 * with sharp. An overshoot then a clean downscale is sharper than asking the
 * binary for a smaller factor, which only makes it downsample the same 4x
 * output itself, with a worse filter.
 *
 * For a folder of finished artwork that needs no cutout, use upscale.mjs.
 *
 * THE ALPHA. The cutout service sometimes answers with a palette PNG (mode P,
 * transparency in a tRNS chunk rather than an alpha channel). Real-ESRGAN read
 * that as plain RGB, so cutout-4k.png came out with no alpha at all and compose
 * refused it. So the binary is only ever given a true 8-bit RGBA copy; if what
 * comes back has still lost its alpha, the source's own alpha is scaled up and
 * put back; and a 4K file that ends up without transparency is an error, never
 * written as if it were fine.
 */
export async function upscaleTo4K(inPath, outPath, { upscaler, spawnSync, sharpFn = sharp }) {
  const rgbaIn = `${outPath}.rgba.png`, tmp = `${outPath}.tmp.png`;
  const tidy = () => { for (const f of [rgbaIn, tmp]) { try { fs.unlinkSync(f); } catch (e) { /* leave it */ } } };
  try {
    const meta = await sharpFn(inPath).metadata();
    const longest = Math.max(meta.width || 0, meta.height || 0);
    if (!longest) return { error: 'could not read the cutout' };
    const palette = meta.isPalette === true || meta.paletteBitDepth != null;
    if (longest >= UPSCALE_TARGET) {
      await sharpFn(inPath).ensureAlpha().png().toFile(outPath);
      return { scale: 1, px: [meta.width, meta.height], note: 'already 4K or larger', ...(await alphaCheck(outPath, sharpFn)) };
    }
    /* Whatever the cutout is -- palette + tRNS, grey + alpha, 16-bit -- the
       binary gets four 8-bit channels, which it carries through. */
    await sharpFn(inPath).ensureAlpha().toColourspace('srgb').png({ palette: false }).toFile(rgbaIn);
    /* Always 4x, never the 2 or 3 that -s also accepts. Every model in the
       portable build is a 4x network; -s 2 runs that same network and then
       downsamples inside the binary, and sharp's Lanczos below does that part
       better. Overshoot, then come down cleanly. */
    const res = spawnSync(upscaler.bin, [
      '-i', rgbaIn, '-o', tmp,
      '-s', String(MODEL_SCALE),
      /* -n and -m are both explicit, and both were bugs by omission. Without
         -n the binary picks realesr-animevideov3, an anime VIDEO model, to
         enlarge painted artwork. Without -m it looks for ./models relative to
         the WORKING DIRECTORY, so this worked only when run from the folder
         the exe happens to live in. */
      '-n', UPSCALE_MODEL,
      '-m', upscaler.models,
    ], { encoding: 'utf8', windowsHide: true });
    if (res.error) { tidy(); return { error: res.error.message }; }
    if (res.status !== 0) { tidy(); return { error: `${path.basename(upscaler.bin)} exited ${res.status}: ${String(res.stderr || '').slice(0, 160)}` }; }
    const up = await sharpFn(tmp).metadata();
    const upLongest = Math.max(up.width || 0, up.height || 0);
    let img = sharpFn(tmp);
    if (upLongest > UPSCALE_TARGET) img = img.resize(UPSCALE_TARGET, UPSCALE_TARGET, { fit: 'inside', withoutEnlargement: true });
    const { data: rgb, info } = await img.removeAlpha().raw().toBuffer({ resolveWithObject: true });
    /* The binary's own alpha when it kept one; otherwise the source's,
       scaled to the same size. */
    let alphaSrc = 'upscaler';
    let alpha;
    if (up.hasAlpha) {
      let a = sharpFn(tmp);
      if (upLongest > UPSCALE_TARGET) a = a.resize(UPSCALE_TARGET, UPSCALE_TARGET, { fit: 'inside', withoutEnlargement: true });
      alpha = await a.extractChannel(3).raw().toBuffer();
    } else {
      alphaSrc = 'source';
      alpha = await sharpFn(rgbaIn).extractChannel(3)
        .resize(info.width, info.height, { fit: 'fill', kernel: 'lanczos3' }).raw().toBuffer();
    }
    await sharpFn(rgb, { raw: { width: info.width, height: info.height, channels: 3 } })
      .joinChannel(alpha, { raw: { width: info.width, height: info.height, channels: 1 } })
      .png()
      .toFile(outPath);
    tidy();
    const check = await alphaCheck(outPath, sharpFn);
    if (check.alphaLost) return { error: `the 4K file has no transparency (input ${palette ? 'palette PNG' : `${meta.channels} channels`})`, ...check };
    return {
      scale: MODEL_SCALE, px: [info.width, info.height],
      model: UPSCALE_MODEL, upscaler: upscaler.bin,
      ...(palette ? { input: 'palette PNG, converted to RGBA first' } : {}), alpha: alphaSrc, ...check,
    };
  } catch (e) {
    tidy();
    return { error: e.message };
  }
}

/** Does a written file still carry transparency? */
async function alphaCheck(file, sharpFn) {
  const m = await sharpFn(file).metadata();
  if (!m.hasAlpha) return { hasAlpha: false, alphaLost: true };
  const st = await sharpFn(file).stats();
  const a = st.channels[st.channels.length - 1];
  return { hasAlpha: true, alphaMin: a.min, alphaLost: a.min === 255 };
}

/* pathToFileURL rather than comparing paths: on Windows the two spellings of
   the same file differ by drive-letter case and slash direction, and the
   canonical comparison is the URL. */
const invokedDirectly = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (invokedDirectly) {
  /* process.exitCode, not process.exit(). The tools hold live handles when they
     finish -- undici's keep-alive sockets from the API call, sharp's worker
     threads -- and killing the loop out from under a handle that is already
     closing is what produced

       Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\win\async.c

     after a perfectly good summary had already printed. Setting the code and
     letting the loop drain says the same thing to the shell without racing
     anything. unref'd handles do not hold it open, so it still exits promptly.

     The catch still exits hard: something has already gone wrong enough to
     reach here, and getting the non-zero code out matters more than a tidy
     shutdown. */
  run(process.argv.slice(2))
    .then((code) => { process.exitCode = code; })
    .catch((err) => { console.error('\n  cutout.mjs failed:', err.message, '\n'); process.exit(1); });
}
