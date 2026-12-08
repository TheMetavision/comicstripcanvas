/**
 * Images are typed by what they ARE, not what they are called.
 *
 *   node tools/builder/image-type-tests.mjs
 *
 * style.mjs wrote JPEG bytes into styled-2k.png. studio-upload stored that as
 * art.png, and every renderer typed the data: URI from the extension, so resvg
 * was handed image/png holding a JPEG -- which it cannot decode, and draws
 * nothing, without an error. The print file came out with a white panel.
 *
 *   1  sniffImage and dataUri (_shared/scene.mjs)
 *   2  studio-upload stores by contents and refuses non-images (stubbed Blobs)
 *   3  a JPEG uploaded as .png renders FILLED through the server's rasteriser,
 *      and the old typing is shown to render it blank (the negative control)
 *   4  style.mjs's names: styled-2k.jpg written for JPEG, both names read
 *
 * Nothing touches the network, Sanity or Netlify.
 */
import { register } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

register('./_stubs/hooks.mjs', import.meta.url);
const blobStub = await import('./_stubs/netlify-blobs.mjs');
const ROOT = new URL('../../', import.meta.url).href;
const { sniffImage, dataUri } = await import(`${ROOT}netlify/functions/_shared/scene.mjs`);
const { rasterise } = await import(`${ROOT}netlify/functions/_shared/render.mjs`);
const upload = (await import(`${ROOT}netlify/functions/studio-upload.mjs`)).default;
const { STUDIO_STORE } = await import(`${ROOT}netlify/functions/_shared/studio-uploads.mjs`);
const cli = await import('./_cli.mjs');
const { styledFor } = await import('./compose-strips.mjs');
const require = createRequire(new URL('../../package.json', import.meta.url));
const sharp = require('sharp');

let pass = 0, fail = 0;
const ok = (c, l, e = '') => {
  if (c) { pass++; console.log(`  PASS  ${l}${e !== '' ? ' — ' + e : ''}`); }
  else { fail++; console.log(`  FAIL  ${l}${e !== '' ? ' — ' + e : ''}`); }
};
const say = console.log.bind(console);

const red = (fmt) => sharp({ create: { width: 64, height: 48, channels: 3, background: '#d01818' } })[fmt]().toBuffer();
const JPG = await red('jpeg');
const PNG = await red('png');
const WEBP = await red('webp');
const TEXT = Buffer.from('this is a text file, not a picture at all');

/* ───────────────────────────── 1 */
say('\n1. sniffImage and dataUri');
ok(sniffImage(JPG).ext === '.jpg' && sniffImage(PNG).ext === '.png' && sniffImage(WEBP).ext === '.webp' && sniffImage(TEXT) === null,
  'JPEG, PNG and WebP are told apart by their first bytes; text is none of them');
ok(sniffImage(JPG.buffer.slice(JPG.byteOffset, JPG.byteOffset + JPG.length)).ext === '.jpg', 'from an ArrayBuffer too (what Blobs hands back)');
ok(dataUri(JPG, 'styled-2k.png').startsWith('data:image/jpeg;base64,'), 'JPEG bytes named .png are typed image/jpeg');
ok(dataUri(PNG, 'panel-01.jpg').startsWith('data:image/png;base64,'), 'PNG bytes named .jpg are typed image/png');
ok(dataUri(TEXT, 'mask.png').startsWith('data:image/png;') && dataUri(TEXT, 'x.webp').startsWith('data:image/webp;'),
  'bytes it does not recognise keep the old typing by extension, unchanged');

/* ───────────────────────────── 2 */
say('\n2. studio-upload stores by contents, refuses non-images');
process.env.CSC_INTERNAL_SECRET = 'image-type-test-secret';
const send = async (chunks, name) => {
  let id = '', last = null;
  const total = chunks.length, bytes = chunks.reduce((s, c) => s + c.length, 0);
  for (let i = 0; i < total; i++) {
    const headers = {
      'x-csc-internal-secret': process.env.CSC_INTERNAL_SECRET, 'x-upload-index': String(i), 'x-upload-total': String(total),
      'x-upload-bytes': String(bytes), 'x-upload-name': name, ...(id ? { 'x-upload-id': id } : {}),
    };
    const res = await upload(new Request('https://csc.test/api/studio-upload', { method: 'POST', headers, body: chunks[i] }));
    last = { status: res.status, body: await res.json() };
    if (last.status !== 200) return last;
    id = last.body.uploadId;
  }
  return last;
};
blobStub.reset();
const one = await send([JPG], 'styled-2k.png');
ok(one.status === 200 && one.body.key.endsWith('/art.jpg'), 'a .png upload holding JPEG is stored as art.jpg', one.body.key);
const stored = Buffer.from(await (await import('./_stubs/netlify-blobs.mjs')).getStore(STUDIO_STORE).get(one.body.key, { type: 'arrayBuffer' }));
ok(stored.equals(JPG), 'byte for byte as sent');
const meta = (await blobStub.getStore(STUDIO_STORE).getMetadata(one.body.key)).metadata;
ok(meta.type === 'image/jpeg' && meta.name === 'styled-2k.png', 'its metadata records the real type and the name it came with');
const half = Math.ceil(JPG.length / 2);
const two = await send([JPG.subarray(0, half), JPG.subarray(half)], 'IMG_0001.PNG');
ok(two.status === 200 && two.body.key.endsWith('/art.jpg'), 'and in chunks, the same', two.body.key);
const asPng = await send([PNG], 'cutout.jpg');
ok(asPng.status === 200 && asPng.body.key.endsWith('/art.png'), 'a PNG named .jpg is stored as art.png', asPng.body.key);
const asWebp = await send([WEBP], 'thing.png');
ok(asWebp.status === 200 && asWebp.body.key.endsWith('/art.webp'), 'a WebP as art.webp', asWebp.body.key);
blobStub.reset();
const bad = await send([TEXT], 'notes.png');
ok(bad.status === 415 && /not a JPEG, PNG or WebP image/.test(bad.body.error) && /notes\.png/.test(bad.body.error),
  'a file that is not a supported image is refused, saying why', bad.body.error);
ok(Object.keys(blobStub.dump(STUDIO_STORE)).length === 0, 'and nothing of it is stored');
blobStub.reset();
const gif = Buffer.from('GIF89a' + '\0'.repeat(20), 'latin1');
ok((await send([gif], 'anim.gif')).status === 415, 'a GIF is not studio artwork either');

/* ───────────────────────────── 3 */
say('\n3. it renders filled');
const scene = (uri) => `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="150" viewBox="0 0 200 150">`
  + `<image href="${uri}" x="0" y="0" width="200" height="150" preserveAspectRatio="none"/></svg>`;
const centre = async (png) => {
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  const i = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * info.channels;
  return [data[i], data[i + 1], data[i + 2]];
};
blobStub.reset();
const up = await send([JPG], 'styled-2k.png');
const bytes = Buffer.from(await blobStub.getStore(STUDIO_STORE).get(up.body.key, { type: 'arrayBuffer' }));
const filled = await centre(rasterise(scene(dataUri(bytes, up.body.key)), [], 200).asPng());
ok(filled[0] > 150 && filled[1] < 80 && filled[2] < 80, 'the JPEG uploaded as styled-2k.png renders red, as drawn', filled.join(','));
const old = await centre(rasterise(scene(`data:image/png;base64,${JPG.toString('base64')}`), [], 200).asPng());
ok(old.every((v) => v > 245), 'negative control: typed image/png by its old name, the same bytes render WHITE', old.join(','));
const byName = await centre(rasterise(scene(dataUri(JPG, 'panel-01.png')), [], 200).asPng());
ok(byName[0] > 150 && byName[1] < 80, 'order-print-file\'s "<panel>.png" naming no longer matters either', byName.join(','));

/* ───────────────────────────── 4 */
say('\n4. style.mjs names');
ok(cli.styledName('2k') === 'styled-2k.jpg' && cli.styledName('4K') === 'styled-4k.jpg', 'style.mjs writes styled-2k.jpg / styled-4k.jpg');
ok(['styled-2k.jpg', 'styled-2k.png', 'styled-4k.jpg', 'styled-4k.png'].every((n) => cli.STYLED_NAMES.includes(n)), 'both names are styled artwork',
  cli.STYLED_NAMES.join(' '));
ok(cli.isStyledArtwork('C:/b/tupac/styled-2k.png') && cli.isStyledArtwork('C:/b/tupac/styled-2k.jpg'), 'cutout.mjs and slugs recognise either');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'image-type-'));
fs.mkdirSync(path.join(tmp, 'old'), { recursive: true }); fs.writeFileSync(path.join(tmp, 'old', 'styled-2k.png'), JPG);
fs.mkdirSync(path.join(tmp, 'new'), { recursive: true }); fs.writeFileSync(path.join(tmp, 'new', 'styled-2k.jpg'), JPG);
fs.mkdirSync(path.join(tmp, 'both'), { recursive: true }); fs.writeFileSync(path.join(tmp, 'both', 'styled-4k.png'), JPG); fs.writeFileSync(path.join(tmp, 'both', 'styled-2k.jpg'), JPG);
ok(path.basename(cli.existingStyled(path.join(tmp, 'old'), '2k')) === 'styled-2k.png' && path.basename(cli.existingStyled(path.join(tmp, 'new'), '2k')) === 'styled-2k.jpg',
  'resume finds a picture under either name, so an old batch is not styled again');
const batch = cli.listStyledBatch(tmp);
ok(batch.length === 3 && path.basename(batch.find((b) => b.slug === 'both').file) === 'styled-4k.png', 'a batch lists every slug, 4K first whatever its extension',
  batch.map((b) => `${b.slug}:${path.basename(b.file)}`).join(' '));
const strip = path.join(tmp, 'Strip');
fs.mkdirSync(path.join(strip, 'styled', 'photo-1'), { recursive: true }); fs.mkdirSync(path.join(strip, 'styled', 'photo-2'), { recursive: true });
fs.writeFileSync(path.join(strip, 'styled', 'photo-1', 'styled-2k.jpg'), JPG); fs.writeFileSync(path.join(strip, 'styled', 'photo-2', 'styled-2k.png'), JPG);
ok(path.basename(styledFor(strip, 'Photo 1.jpg')) === 'styled-2k.jpg' && path.basename(styledFor(strip, 'Photo 2.jpg')) === 'styled-2k.png',
  'compose finds the new .jpg and the old .png');

/* ───────────────────────────── 5 */
say('\n5. style.mjs end to end, model stubbed');
process.env.GOOGLE_AI_API_KEY = process.env.GOOGLE_AI_API_KEY || 'stub-never-sent';
const { run: styleRun } = await import('./style.mjs');
const photos = path.join(tmp, 'photos'), out = path.join(tmp, 'styled');
fs.mkdirSync(photos, { recursive: true });
for (const n of ['alpha', 'beta']) await sharp({ create: { width: 300, height: 200, channels: 3, background: '#3355aa' } }).jpeg().toFile(path.join(photos, `${n}.jpg`));
let calls = 0;
const jpegModel = async () => { calls++; return { buffer: JPG, mimeType: 'image/jpeg', width: 64, height: 48, model: 'stub', ms: 1 }; };
const quiet = { log: () => {}, error: () => {}, sleep: async () => {} };
fs.mkdirSync(path.join(out, 'beta'), { recursive: true });
fs.writeFileSync(path.join(out, 'beta', 'styled-2k.png'), JPG);   // styled before the rename
await styleRun(['--in', photos, '--out', out, '--concurrency', '1'], { styleImage: jpegModel, ...quiet });
ok(fs.existsSync(path.join(out, 'alpha', 'styled-2k.jpg')) && !fs.existsSync(path.join(out, 'alpha', 'styled-2k.png')), 'a JPEG reply is written as styled-2k.jpg');
ok(JSON.parse(fs.readFileSync(path.join(out, 'alpha', 'meta.json'), 'utf8')).file === 'styled-2k.jpg', 'and meta.json says which file it is');
ok(calls === 1, 'beta, already styled as styled-2k.png, is not styled (or paid for) again', `${calls} call(s)`);
await styleRun(['--in', photos, '--out', out, '--concurrency', '1', '--only', 'beta', '--force'], { styleImage: jpegModel, ...quiet });
ok(fs.existsSync(path.join(out, 'beta', 'styled-2k.jpg')) && !fs.existsSync(path.join(out, 'beta', 'styled-2k.png')),
  '--force replaces the old .png with one .jpg, not two pictures');
const pngModel = async () => ({ buffer: PNG, mimeType: 'image/png', width: 64, height: 48, model: 'stub', ms: 1 });
await styleRun(['--in', photos, '--out', path.join(tmp, 'styled-png'), '--concurrency', '1', '--only', 'alpha'], { styleImage: pngModel, ...quiet });
ok(fs.existsSync(path.join(tmp, 'styled-png', 'alpha', 'styled-2k.png')), 'a PNG reply would be styled-2k.png: the name always matches the bytes');
const sheetHtml = fs.readFileSync(path.join(out, '_contact-sheet.html'), 'utf8');
ok(sheetHtml.includes('src="alpha/styled-2k.jpg"') && sheetHtml.includes('src="beta/styled-2k.jpg"'), 'the contact sheet links the .jpg files');

fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\n${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
