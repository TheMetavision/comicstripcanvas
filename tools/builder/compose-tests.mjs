/**
 * compose.mjs, and the studio hook it drives.
 *
 *   npm run build && node tools/builder/compose-tests.mjs
 *
 *   1-6  the sheet: CSV, apostrophes, the artwork cell, field mapping, burst
 *        colour, overrides, which rows run, resume, the studio-save request,
 *        waiting for the render -- no browser
 *   7    the placement arithmetic (src/scripts/subject-fit.js)
 *   8    the hook exists in studio mode and nowhere else (built bundle, Chromium)
 *   9    one fixture design built through the hook gives the SAME recipe as the
 *        same inputs driven through the ordinary controls: a drop on the panel,
 *        typing in each field, "Take colours from photo", the zoom slider
 *   10   --save refuses unapproved rows, and --save --dry-run sends nothing
 *
 * Nothing here touches the network beyond 127.0.0.1. Fixtures are drawn at
 * run time into a temp folder.
 */
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import path from 'node:path';
import { createRequire } from 'node:module';

import {
  cleanCell, parseCsv, readSheet, parseArtworkCell, resolveArt, FIELD_MAP, textFieldsFor, parseBurst,
  parseOverrides, planRows, previouslyReplaced, readRunLogs, saveFields, postSave, renderLanded,
  renderMarks, waitForRender, reasonFrom, uploadKeys, dryRunReport,
  routeRow, idsFileFor, readIds, appendId, createdIds, duplicateCheck, copyPatch, COVER_TEMPLATES, studioSaveCreates,
  kindOf, readKindSheet, titleOf, iconTemplateFor, parseIconArtCell, iconText, parseBoxColour, iconColours, artworkColours, darkenForWhite, hueChroma,
  ICON_TEMPLATE_BOXES, ICON_TEXT, sniffImage, dropName, resolveSceneImages, planIconPlacement, faceSet, smallText, ICON_DEFAULTS, ICON_TEMPLATES,
} from './compose-lib.mjs';
import {
  REPO, DIST, startServer, launch, openStudio, main, checkBuild, detectFace, blankStripPanels,
} from './compose.mjs';
import {
  STRIP_PANELS, isStill, listStills, naturalCompare, pickStills, hungarian, hamming, picksFileFor, writePicks, readPicks,
  parsePanelsCell, styledFor, styleCommand, stripBackground, parseBackground, planPanelCrop, stripSlugCheck, polygonOf,
  MIN_SHORT_SIDE,
} from './compose-strips.mjs';
import {
  COVER_SUBJECT_FIT, COVER_FACE_FIT, alphaBounds, scaleBounds, fitCutout, polygonTopAt, topOver, fitFace,
  placeCover, padForFace, protectedZone, landmarksOf, maxTitleNudge, polygonBottomAt, ZONE_MARGIN, EYE_HALF, CAPTION_GAP,
} from '../../src/scripts/subject-fit.js';
import {
  COMIC_PALETTE, parseTitleColour, subjectHues, chooseBurst, chooseTitle, standOff, contrastRatio,
  rankPairs, slugHash, strongestHue, keyLineFor,
  coverBleedTarget, cutEdges, bleedShortfall, COVER_BLEED_WRAP_IN, parseFurniture, barcodeFor,
} from './compose-lib.mjs';
import { decodeScanline } from '../../src/scripts/barcode128.js';
import { SAFE, BARCODE as BARCODE_BOX } from '../../src/scripts/cover-layout.js';
import { rectPolyDistance } from '../../src/scripts/cover-furniture.js';
import { renderPreview } from './compose.mjs';
import { coverPaletteList } from '../../src/scripts/cover-border.js';

const require = createRequire(path.join(REPO, 'package.json'));
const sharp = require('sharp');

let pass = 0, fail = 0;
const say = console.log.bind(console);
const ok = (c, l, e = '') => {
  if (c) { pass++; say(`  PASS  ${l}${e !== '' ? ' — ' + e : ''}`); }
  else { fail++; say(`  FAIL  ${l}${e !== '' ? ' — ' + e : ''}`); }
};
const throws = (fn, re) => { try { fn(); return false; } catch (e) { return re ? re.test(e.message) : true; } };
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'compose-tests-'));

/* ───────────────────────────────────────────── 1. CSV */
say('\n1. CSV');
{
  const csv = '﻿Cover,Caption 1,Issue date\r\n'
    + 'Che,"We cannot be sure, unless we are willing.",\'9 OCT 1967\r\n'
    + 'Audrey,"Nothing is impossible, the word itself says \'I\'m possible\'!",\'20 JAN 1993\n'
    + 'Quoted,"She said ""hi"", twice","line one\nline two"\n';
  const rows = parseCsv(csv);
  ok(rows.length === 4, 'four rows, BOM dropped, CRLF and LF both end a row', rows.length);
  ok(rows[0][0] === 'Cover', 'the BOM is not part of the first header', JSON.stringify(rows[0][0]));
  ok(rows[1][1] === 'We cannot be sure, unless we are willing.', 'a comma inside quotes stays in the caption');
  ok(rows[2][1] === "Nothing is impossible, the word itself says 'I'm possible'!", 'apostrophes inside a caption are untouched');
  ok(rows[3][1] === 'She said "hi", twice', 'a doubled quote is one quote', rows[3][1]);
  ok(rows[3][2] === 'line one\nline two', 'a line break inside quotes stays in the cell');
  ok(cleanCell("'9 OCT 1967") === '9 OCT 1967', 'one leading apostrophe goes');
  ok(cleanCell("''31") === "'31", 'only ONE leading apostrophe goes');
  ok(cleanCell("Sexy' doesn't") === "Sexy' doesn't", 'an apostrophe that does not lead is kept');
  ok(throws(() => parseCsv('a,"b\n')), 'a CSV that ends inside quotes is refused');

  const head = 'Cover,Status,Approved,Caption 1,Caption 2,Issue date,Notes / to check,Artwork in folder,Title,'
    + 'Masthead,Issue no.,Page count,Launch,Price,Burst colour,Slug,Product ID';
  const sheet = readSheet(`${head}\nDel Boy,Art ready,FALSE,"This time, next year",— Del Boy,'8 SEP 1981,,`
    + `styled-art (9).jpg + cutout-art (18).png,KA-POW!,EXCLUSIVE,'31,PAGE SPECIAL,LAUNCH,'4.99,auto,del-boy,PJ41\n`);
  ok(sheet.length === 1 && sheet[0]['Issue date'] === '8 SEP 1981' && sheet[0]['Issue no.'] === '31'
    && sheet[0].Price === '4.99', 'readSheet cleans every cell', JSON.stringify([sheet[0]['Issue date'], sheet[0]['Issue no.'], sheet[0].Price]));
  ok(sheet[0]['Caption 1'] === 'This time, next year', 'and keeps the comma in the caption');
  ok(throws(() => readSheet('Cover,Status\nx,y\n'), /no columns?/), 'a sheet missing columns is refused, naming them');
}

/* ───────────────────────────────────────────── 2. the artwork cell */
say('\n2. "Artwork in folder"');
{
  const cases = [
    ['styled-art (7).jpg + cutout-art (14).png', ['styled-art (7).jpg', 'cutout-art (14).png'], 'cutout-art (14).png'],
    ['scarface.png + scarface-cutout.png', ['scarface.png', 'scarface-cutout.png'], 'scarface-cutout.png'],
    ['cutout-art (10).png (cutout only)', ['cutout-art (10).png'], 'cutout-art (10).png'],
    ['audrey-hepburn.png + audrey-hepburn-cutout.png', ['audrey-hepburn.png', 'audrey-hepburn-cutout.png'], 'audrey-hepburn-cutout.png'],
  ];
  for (const [cell, files, cutout] of cases) {
    const p = parseArtworkCell(cell);
    ok(JSON.stringify(p.files) === JSON.stringify(files) && p.cutout === cutout && !p.problem,
      `"${cell}"`, `${p.files.join(' | ')} → ${p.cutout}`);
  }
  const photo = parseArtworkCell('Photo 15-10-2019, 20 37 00.jpg (1200×1200)');
  ok(photo.files[0] === 'Photo 15-10-2019, 20 37 00.jpg' && !photo.cutout && /no cutout/.test(photo.problem),
    'a photo with a size note: the name is read, and the missing cutout is the problem', photo.problem);
  ok(/no artwork file/.test(parseArtworkCell('none in folder').problem), '"none in folder" names no file');
  ok(/no artwork file/.test(parseArtworkCell('already refreshed').problem), '"already refreshed" names no file');
  ok(/more than one cutout/.test(parseArtworkCell('a-cutout.png + b-cutout.png').problem), 'two cutouts is ambiguous, not a pick');
  ok(/no cutout/.test(parseArtworkCell('1065409-mike-tyson-wallpaper-2048x3041-cell-phone.jpg').problem),
    'a single photo with no size note still has no cutout');

  const root = path.join(TMP, 'art');
  fs.mkdirSync(path.join(root, 'Scarface'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Scarface', 'scarface-cutout.png'), 'x');
  fs.writeFileSync(path.join(root, 'Scarface', 'scarface-original.png'), 'x');
  const row = { Cover: 'Scarface', 'Artwork in folder': 'scarface.png + scarface-cutout.png' };
  ok(throws(() => resolveArt(row, root), /not found.*scarface\.png/), 'a named file that is missing fails the row, naming it');
  fs.writeFileSync(path.join(root, 'Scarface', 'scarface.png'), 'x');
  const got = resolveArt(row, root);
  ok(got.cutoutPath === path.join(root, 'Scarface', 'scarface-cutout.png'), 'with both present the cutout is used', path.basename(got.cutoutPath));
  ok(throws(() => resolveArt({ Cover: 'Scarface', 'Artwork in folder': 'scarface-cutout2.png' }, root), /not found/),
    'never guesses a neighbouring file (scarface-original.png is right there)');
}

/* ───────────────────────────────────────────── 3. field mapping */
say('\n3. fields, burst colour, overrides');
{
  const row = {
    'Caption 1': 'Cap one', 'Caption 2': '', 'Issue date': '8 SEP 1981', 'Issue no.': '31', Title: 'KA-POW!',
    Masthead: 'EXCLUSIVE', 'Page count': 'PAGE SPECIAL', Launch: 'LAUNCH', Price: '4.99',
  };
  const f = textFieldsFor(row);
  const want = { 'caption-1': 'Cap one', 'caption-2': '', 'issue-date': '8 SEP 1981', 'issue-number': '31',
    title: 'KA-POW!', masthead: 'EXCLUSIVE', 'page-count': 'PAGE SPECIAL', launch: 'LAUNCH', price: '4.99' };
  ok(JSON.stringify(f) === JSON.stringify(want), 'every column maps to its text id', Object.keys(f).join(','));
  ok(f['caption-2'] === '', 'an empty cell is empty text, not the template default');
  ok(!('publisher' in f) && !FIELD_MAP.some(([, id]) => id === 'publisher'), 'publisher is never touched');
  ok(parseBurst('auto').mode === 'auto' && parseBurst('AUTO').mode === 'auto', '"auto" takes colours from the photo');
  ok(JSON.stringify(parseBurst('#AABBCC').value) === '["#aabbcc","#aabbcc"]', 'one hex sets both burst regions');
  ok(JSON.stringify(parseBurst('aabbcc / #112233').value) === '["#aabbcc","#112233"]', 'two hexes set left and right, in that order, as seen on the cover');
  ok(parseBurst('').mode === 'default', 'empty leaves the template colours');
  ok(throws(() => parseBurst('red')), 'anything else is refused');
  ok(JSON.stringify(parseOverrides({ Zoom: '1.3', OffsetX: '-40', OffsetY: '' })) === '{"zoom":1.3,"offsetX":-40}',
    'Zoom / OffsetX / OffsetY are read where present');
  ok(throws(() => parseOverrides({ Zoom: 'big' })), 'a non-number override is refused');
}

say('\n3b. the Classic layout\'s columns: furniture overrides and the barcode');
{
  ok(JSON.stringify(parseFurniture({})) === '{}', 'no columns, no overrides');
  const all = parseFurniture({ LaunchX: '20', LaunchY: '3900', LaunchScale: '0.8', CaptionX: '300', CaptionY: '5200', BarcodeX: '3500', BarcodeY: '4800' });
  ok(JSON.stringify(all) === '{"badge":{"x":20,"y":3900,"scale":0.8},"caption":{"x":300,"y":5200},"barcode":{"x":3500,"y":4800}}',
    'LaunchX/LaunchY/LaunchScale, CaptionX/CaptionY, BarcodeX/BarcodeY are read per piece', JSON.stringify(all));
  ok(JSON.stringify(parseFurniture({ BarcodeX: '3500', BarcodeY: '4800' })) === '{"barcode":{"x":3500,"y":4800}}', 'each piece on its own');
  ok(throws(() => parseFurniture({ CaptionX: '300' }), /CaptionX and CaptionY go together/), 'an X without its Y is refused');
  ok(throws(() => parseFurniture({ LaunchX: '20', LaunchY: '3900', LaunchScale: '1.4' }), /outside 0.6..1.25/)
    && throws(() => parseFurniture({ LaunchX: '20', LaunchY: '3900', LaunchScale: '0.55' }), /outside 0.6..1.25/), 'a badge scale outside 0.6-1.25 is refused');
  ok(parseFurniture({ LaunchX: '20', LaunchY: '3900', LaunchScale: '0.6' }).badge.scale === 0.6
    && parseFurniture({ LaunchX: '20', LaunchY: '3900', LaunchScale: '1.25' }).badge.scale === 1.25, 'LaunchScale takes the studio\'s range, 0.6 to 1.25');
  ok(throws(() => parseFurniture({ BarcodeX: 'left', BarcodeY: '1' }), /not a number/), 'a non-number is refused');
  ok(barcodeFor({ 'Issue date': '8 SEP 1981' }, 'del-boy') === 'CSC-DELBOY-080981', 'the barcode defaults to CSC-<slug>-<DDMMYY>');
  ok(barcodeFor({ 'Issue date': '8 SEP 1981', Barcode: 'MY-OWN-123' }, 'del-boy') === 'MY-OWN-123', 'a Barcode cell overrides it');
}

say('\nBLEED: THE CUT EDGE RUNS PAST THE TRIM\n');
{
  const t = coverBleedTarget();
  ok(COVER_BLEED_WRAP_IN === 0 && t.bottom === 5800 && Math.round(t.left) === 167 && Math.round(t.right) === 4033,
    'the target is the trim: page bottom 5800, the face edges at x 167 and 4033', JSON.stringify(t));
  const g = coverBleedTarget(2.5);
  ok(Math.round(g.bottom) === 7008 && Math.round(g.left) === -1042 && Math.round(g.right) === 5242,
    'the gallery wrap is measured at the size that needs most (Small): bottom 7008, sides -1042 / 5242', JSON.stringify(g));

  /* A 100 x 100 cut-out: opaque from x 20..79 and y 30 down to the bottom row. */
  const W = 100, H = 100, px = new Uint8Array(W * H * 4);
  const fill = (x0, x1, y0, y1) => { for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) px[(y * W + x) * 4 + 3] = 255; };
  fill(20, 79, 30, 99);
  let c = cutEdges(px, W, H);
  ok(c.bottom && !c.left && !c.right, 'a subject cut off at the bottom is cut at the bottom only', JSON.stringify(c.share));
  fill(0, 19, 60, 99);
  c = cutEdges(px, W, H);
  ok(c.bottom && c.left && !c.right, 'and an arm running off the left edge cuts the left side too');

  const cut = { bottom: true, left: false, right: false };
  /* The two personalised examples: bottoms at 5661 and 5717 on a 5800 page. */
  for (const bottom of [5661, 5717]) {
    const r = bleedShortfall({ image: { x: 0, y: bottom - 5000, w: 4200, h: 5000 }, natW: 1000, cut });
    ok(!r.ok && r.short.bottom === 5800 - bottom && /bottom ends \d+ units inside the trim/.test(r.reason),
      `an override whose bottom stops at ${bottom} is NEEDS PLACEMENT, ${5800 - bottom} short`, r.reason);
  }
  ok(bleedShortfall({ image: { x: 0, y: 900, w: 4200, h: 5000 }, natW: 1000, cut }).ok, 'past the page bottom is ok');
  const side = bleedShortfall({ image: { x: 400, y: 900, w: 3000, h: 5000 }, natW: 1000, cut: { bottom: true, left: true, right: false } });
  ok(!side.ok && Math.round(side.short.left) === 233 && side.short.right === 0,
    'a side the subject is cut at must reach the trim as well (an uncut side never counts)', side.reason);
  const padded = bleedShortfall({ image: { x: -300, y: 900, w: 4800, h: 5000 }, natW: 1200, origW: 1000,
    pad: { left: 100, right: 100 }, cut: { bottom: true, left: true, right: true } });
  ok(padded.lines.left === 100 && padded.lines.right === 4100 && padded.ok,
    'on a padded copy the cut is the original\'s edge (x 100 / 4100), not the padded image\'s (-300 / 4500)', JSON.stringify(padded.lines));
}

/* ───────────────────────────────────────────── 4. which rows run */
say('\n4. which rows run');
{
  const rows = [
    { Slug: 'a', Status: 'Art ready', Approved: 'TRUE' },
    { Slug: 'b', Status: 'Art ready', Approved: 'FALSE' },
    { Slug: 'c', Status: 'Done (studio)', Approved: 'TRUE' },
    { Slug: 'd', Status: 'Art ready', Approved: 'true' },
  ];
  const preview = planRows(rows).plan;
  ok(preview.filter((p) => p.run).map((p) => p.slug).join() === 'a,b,d', 'preview runs unapproved rows too, never Done (studio)');
  const save = planRows(rows, { save: true }).plan;
  ok(save.filter((p) => p.run).map((p) => p.slug).join() === 'a,d', '--save runs only Approved = TRUE');
  ok(/not approved/.test(save.find((p) => p.slug === 'b').skip), 'and says why it skipped the other');
  ok(/Done \(studio\)/.test(save.find((p) => p.slug === 'c').skip), 'Done (studio) is always skipped, approved or not');
  const resumed = planRows(rows, { save: true, replaced: new Set(['a']) }).plan;
  ok(!resumed.find((p) => p.slug === 'a').run && /already replaced/.test(resumed.find((p) => p.slug === 'a').skip),
    'a row an earlier run replaced is skipped');
  ok(planRows(rows, { save: true, force: true, replaced: new Set(['a']) }).plan.find((p) => p.slug === 'a').run, 'unless --force');
  const only = planRows(rows, { only: 'b,zz' });
  ok(only.plan.map((p) => p.slug).join() === 'b' && only.missing.join() === 'zz', '--only keeps named slugs and reports unknown ones');

  const runs = path.join(TMP, 'runs');
  for (const [dir, log] of [
    ['r1', { tool: 'compose', mode: 'save', rows: [{ slug: 'a', result: 'ok', replaced: true }, { slug: 'x', result: 'failed' }] }],
    ['r2', { tool: 'compose', mode: 'preview', rows: [{ slug: 'p', result: 'ok' }] }],
    ['r3', { tool: 'compose', mode: 'save', rows: [{ slug: 'y', result: 'ok' }] }],
  ]) {
    fs.mkdirSync(path.join(runs, dir, '_runs'), { recursive: true });
    fs.writeFileSync(path.join(runs, dir, '_runs', 'x.json'), JSON.stringify(log));
  }
  const done = previouslyReplaced(readRunLogs([runs]));
  ok(done.has('a') && !done.has('x') && !done.has('p') && !done.has('y'),
    'replaced = a save run, ok AND rendered; not a failure, a preview, or a post without its render', [...done].join(','));
}

/* ───────────────────────────────────────────── 5. studio-save */
say('\n5. the studio-save request');
{
  const recipe = { template: 'cover', svg: '<svg/>', panels: [{ id: 'art', rawKey: 'studio/up-' + 'a'.repeat(32) + '/art.png' }], text: [] };
  const fields = saveFields({ productId: 'P1', svg: '<svg x/>', recipe });
  ok(fields.map(([k]) => k).join() === 'productId,style,sceneSvg,recipe,upload:art',
    'the same fields as replaceArtwork(), in its order', fields.map(([k]) => k).join());
  ok(fields[1][1] === 'classic', 'style is classic');
  ok(!('svg' in JSON.parse(fields[3][1])), 'the recipe goes without its svg');
  ok(throws(() => uploadKeys({ panels: [{ id: 'art', rawKey: null }] })), 'a panel with no uploaded key refuses to build a save');

  const reply = (status, body) => ({ status, ok: status < 300, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
  let sent = null;
  const good = await postSave({ site: 'https://s', secret: 'S', productId: 'P1', svg: '<svg/>', recipe,
    fetchImpl: async (url, init) => { sent = { url, init }; return reply(200, { ok: true, id: 'P1', wrote: 'w' }); } });
  ok(good.ok && sent.url === 'https://s/api/studio-save' && sent.init.headers['X-CSC-Internal-Secret'] === 'S'
    && sent.init.body instanceof FormData, 'posts multipart to /api/studio-save with the secret header');
  const err = async (status, body) => { try { await postSave({ site: 'x', secret: 'S', productId: 'P', svg: '', recipe, fetchImpl: async () => reply(status, body) }); return ''; } catch (e) { return e.message; } };
  ok(/secret was not accepted/.test(await err(401, { error: 'Not authorised' })), '401 is the secret');
  ok((await err(404, { error: 'No product with id P' })) === 'No product with id P', "the server's own reason is passed on");
  ok(/HTTP 413/.test(await err(413, '')), 'a bodiless 413 is named');
  ok(/HTTP 502: +oops/.test(await err(502, '<h1>oops</h1>')), 'otherwise the status and the body, tags stripped');
  ok(/Could not replace/.test(await err(200, { ok: false })), 'a 200 without ok is still a failure');
  ok(reasonFrom({ status: 500 }, {}, '', 'F') === 'F (HTTP 500)', 'reasonFrom matches the page’s wording');
}

/* ───────────────────────────────────────────── 5b. create or replace */
say('\n5b. create or replace: routing, ids file, duplicates, the create request, the copy patch');
{
  const recipe = { template: 'cover', svg: '<svg/>', panels: [{ id: 'art', rawKey: 'studio/up-' + 'b'.repeat(32) + '/art.png' }], text: [] };

  /* The create request is the studio's own: the field names saveProduct
     appends, in its order, read out of product-builder.js itself. */
  const src = fs.readFileSync(path.join(REPO, 'src/scripts/product-builder.js'), 'utf8');
  const handler = src.slice(src.indexOf("on('saveProduct', 'click'"), src.indexOf("fetch('/api/studio-save'", src.indexOf("on('saveProduct', 'click'")));
  const studioFields = [...handler.matchAll(/fd\.append\(\s*'([^']+)'/g)].map((m) => m[1].replace(/:$/, ':<panel>'));
  const created = saveFields({ title: '  New Subject ', svg: '<svg c/>', recipe });
  ok(studioFields.join() === 'title,sceneSvg,recipe,upload:<panel>', 'saveProduct sends title, sceneSvg, recipe, upload:<panel>', studioFields.join());
  ok(created.map(([k]) => k).join() === 'title,sceneSvg,recipe,upload:art', 'a create sends exactly those, in that order',
    created.map(([k]) => k).join());
  ok(created[0][1] === 'New Subject' && !created.some(([k]) => k === 'productId' || k === 'style' || k === 'category'),
    'trimmed title; no productId, no style, no category');
  ok(throws(() => saveFields({ title: '  ', svg: '', recipe }), /needs a title/), 'a create with no title refuses to build');
  ok(saveFields({ productId: 'P1', title: 'ignored', svg: '', recipe }).map(([k]) => k).join() === 'productId,style,sceneSvg,recipe,upload:art',
    'with a productId it is still the Replace request');

  const reply = (status, body) => ({ status, ok: status < 300, text: async () => JSON.stringify(body) });
  let form = null;
  const made = await postSave({ site: 'https://s', secret: 'S', title: 'New Subject', svg: '<svg/>', recipe,
    fetchImpl: async (u, init) => { form = init.body; return reply(200, { ok: true, mode: 'create', id: 'studio-1', docId: 'drafts.studio-1' }); } });
  ok(made.id === 'studio-1' && form.get('title') === 'New Subject' && form.get('productId') === null, 'postSave creates with a title and no productId');
  let carried = null;
  try {
    await postSave({ site: 'x', secret: 'S', title: 'T', svg: '', recipe,
      fetchImpl: async () => reply(502, { ok: false, mode: 'create', id: 'studio-2', docId: 'drafts.studio-2', error: 'renderer would not start' }) });
  } catch (e) { carried = e; }
  ok(carried && carried.created && carried.created.id === 'studio-2' && /renderer would not start/.test(carried.message),
    'a create whose render did not start still hands back the id it made (so it is recorded)');
  const generic = await (async () => { try { await postSave({ site: 'x', secret: 'S', title: 'T', svg: '', recipe, fetchImpl: async () => reply(200, { ok: false }) }); } catch (e) { return e.message; } })();
  ok(/Could not save the product/.test(generic), "a failed create says the page's own words");

  /* Routing. */
  const row = (id, slug = 'new-subject') => ({ Slug: slug, 'Product ID': id, Cover: 'New Subject' });
  ok(routeRow(row('PROD1')).mode === 'replace' && routeRow(row('PROD1')).productId === 'PROD1', 'Product ID filled: REPLACE');
  ok(routeRow(row('')).mode === 'create', 'Product ID blank: CREATE');
  ok(routeRow(row('bad id!')).mode === 'refuse', 'a malformed Product ID is refused');
  const ids = new Map([['new-subject', { id: 'studio-abc' }]]);
  const fromIds = routeRow(row(''), { ids, idsFile: 'C:\\x\\Sheet.ids.csv' });
  ok(fromIds.mode === 'replace' && fromIds.productId === 'studio-abc' && fromIds.fromIds && /still blank in the sheet/.test(fromIds.warning)
    && /Sheet\.ids\.csv/.test(fromIds.warning), 'blank but in the ids file: REPLACE that id, warning the sheet is still blank', fromIds.warning);
  ok(routeRow(row(''), { logged: new Map([['new-subject', { id: 'studio-log' }]]) }).productId === 'studio-log', 'blank but in a run log: REPLACE too');
  ok(routeRow(row('studio-abc'), { ids }).mode === 'replace', 'sheet and ids file agree: REPLACE, no warning');
  ok(routeRow(row('OTHER'), { ids }).mode === 'refuse', 'sheet and ids file disagree: refused');

  /* The ids file. */
  const idsDir = fs.mkdtempSync(path.join(TMP, 'ids-'));
  const idsFile = idsFileFor(path.join(idsDir, 'CSC Cover Refresh Sheet.csv'));
  ok(path.basename(idsFile) === 'CSC Cover Refresh Sheet.ids.csv' && path.dirname(idsFile) === idsDir, 'the ids file sits beside the CSV, <name>.ids.csv');
  ok(readIds(idsFile).size === 0, 'no ids file yet: nothing known');
  appendId(idsFile, { slug: 'new-subject', id: 'studio-abc', title: 'New Subject', created: '2026-12-08T10:00:00Z' });
  appendId(idsFile, { slug: 'odd, one', id: 'studio-def', title: 'Odd "One"', created: '2026-12-08T10:01:00Z' });
  const back = readIds(idsFile);
  ok(fs.readFileSync(idsFile, 'utf8').split('\n')[0] === 'Slug,Product ID,Title,Created', 'with a header row, written once');
  ok(back.get('new-subject').id === 'studio-abc' && back.get('odd, one').id === 'studio-def' && back.get('odd, one').title === 'Odd "One"',
    'and read back, quoting intact', JSON.stringify([...back]));
  ok(createdIds([{ log: { tool: 'compose', mode: 'save', rows: [{ slug: 's', created: { id: 'studio-9' } }, { slug: 't' }] } }]).get('s').id === 'studio-9',
    'the run logs are read for created ids as well');

  /* Duplicates. */
  const catalogue = [
    { _id: 'C1', title: 'Bob Marley', slug: 'bob-marley-cover', category: 'comic-book-covers', sortOrder: 6 },
    { _id: 'I1', title: 'Bob Marley', slug: 'bob-marley-icon', category: 'comic-book-icons' },
    { _id: 'I2', title: 'Bruce Lee', slug: 'bruce-lee', category: 'comic-book-icons' },
    { _id: 'I3', title: 'Frida Kahlo', slug: 'frida-kahlo-icon', category: 'comic-book-icons' },
    { _id: 'drafts.D1', title: 'Draft Only', slug: 'draft-only', category: 'comic-book-covers', sortOrder: 72 },
    { _id: 'I4', title: 'Clash', slug: 'taken-cover', category: 'comic-book-icons' },
    { _id: 'I5', title: 'Taken', slug: 'taken', category: 'comic-book-icons' },
  ];
  const chk = (title) => duplicateCheck({ title, category: 'comic-book-covers', products: catalogue });
  const same = chk('bob marley');
  ok(!same.ok && same.conflict.id === 'C1' && /Replace with Product ID C1/.test(same.reason), 'same title, same category (any case): refused, names the id', same.reason);
  const draftDup = chk('DRAFT ONLY');
  ok(!draftDup.ok && draftDup.conflict.id === 'D1' && draftDup.conflict.draft, 'a draft-only product counts, by its base id');
  ok(chk('Frida Kahlo').ok && chk('Frida Kahlo').slug === 'frida-kahlo-cover' && chk('Frida Kahlo').bare === 'frida-kahlo',
    'an icon with the same title: the cover gets -cover (bob-marley-cover convention)', chk('Frida Kahlo').reason);
  ok(chk('Bruce Lee').slug === 'bruce-lee-cover', 'the bare slug taken in another category: -cover too');
  ok(!chk('Taken').ok && /taken-cover is already taken/.test(chk('Taken').reason), 'and the -cover slug taken as well: refused, never a third guess');
  const fresh = chk('Brand New Person');
  ok(fresh.ok && fresh.slug === 'brand-new-person' && !fresh.suffixed, 'a new name: studio-save\'s own slug, no suffix', fresh.reason);
  ok(!duplicateCheck({ title: 'X', category: 'comic-book-covers', products: [{ _id: 'Z', title: 'Y', slug: 'X', category: 'comic-book-covers' }] }).ok,
    'slugs compare case-insensitively');

  /* The copy patch. */
  const blankRow = { Description: '', 'SEO title': '', 'SEO description': '' };
  const tpl = copyPatch({ row: blankRow, title: 'Frida Kahlo', category: 'comic-book-covers', products: catalogue });
  ok(tpl.setIfMissing.description === COVER_TEMPLATES.description('Frida Kahlo') && tpl.sources.description === 'template',
    'no sheet copy: the covers\' description template, setIfMissing');
  ok(tpl.setIfMissing['seo.metaTitle'] === 'Frida Kahlo | Comic Cover Art UK' && /^Frida Kahlo reimagined as a dramatic/.test(tpl.setIfMissing['seo.metaDescription']),
    'and their SEO templates');
  ok(tpl.setIfMissing.sortOrder === 73 && tpl.setIfMissing.accentColor === '#EC008C' && tpl.setIfMissing.featured === false
    && Array.isArray(tpl.setIfMissing.tags), 'category structure: next sortOrder (drafts counted), accent, featured, tags', JSON.stringify(tpl.setIfMissing.sortOrder));
  ok(Object.keys(tpl.set).length === 0, 'nothing is SET when the sheet is blank');
  ok(JSON.stringify(tpl.ops[0]) === '{"setIfMissing":{"seo":{}}}', 'seo exists before seo.* is written (first operation)');
  const filled = copyPatch({ row: { Description: 'Hand written.', 'SEO title': 'Frida | Art', 'SEO description': '' },
    title: 'Frida Kahlo', category: 'comic-book-covers', products: catalogue });
  ok(filled.set.description === 'Hand written.' && filled.set['seo.metaTitle'] === 'Frida | Art'
    && filled.sources.description === 'sheet' && filled.sources['seo.metaDescription'] === 'template',
    'sheet columns, where filled, are SET; the rest stay templates');
  ok(filled.ops.map((o) => Object.keys(o)[0]).join() === 'setIfMissing,setIfMissing,set', 'operations: seo, defaults, then the sheet');
  ok(!Object.keys(copyPatch({ row: blankRow, title: 'T', category: 'personalised', products: [] }).setIfMissing).length,
    'no templates for a category without a convention (nothing invented)');
  const creates = studioSaveCreates({ title: 'Frida Kahlo', category: 'comic-book-covers' });
  ok(creates.slug === 'frida-kahlo' && creates.isPersonalised === false && !('price' in creates) && !('description' in creates),
    'what studio-save sets on a new product, as reported (no price, no description)');

  const drRow = { 'Product ID': '', Cover: 'Frida Kahlo' };
  const dr = dryRunReport({ row: drRow, svg: '<svg/>', recipe, uploads: { art: { name: 'a.png', bytes: 3 } }, route: { mode: 'create' } });
  ok(dr.mode === 'create' && dr.productId === null && dr.fields.join() === 'title,sceneSvg,recipe,upload:art', 'dryRunReport: a create, its fields');
}

/* ───────────────────────────────────────────── 5c. icons, no browser */
say('\n5c. icons: kind routing, the sheet, words, colours, placement order');
{
  ok(kindOf() === 'covers' && kindOf('Icons') === 'icons', 'covers is the default kind; --kind icons is recognised');
  ok(throws(() => kindOf('posters'), /covers, icons, strips/), 'an unknown kind is refused');
  const coverCsv = 'Cover,Status,Approved,Caption 1,Caption 2,Issue date,Artwork in folder,Title,Masthead,Issue no.,Page count,Launch,Price,Burst colour,Slug,Product ID\n'
    + 'Che,Art ready,TRUE,a,b,c,x-cutout.png,T,M,1,P,L,4.99,auto,che,P1\n';
  ok(JSON.stringify(readKindSheet(coverCsv, 'covers')) === JSON.stringify(readSheet(coverCsv)), 'covers read exactly as before (readSheet)');
  ok(throws(() => readKindSheet(coverCsv, 'icons'), /icons CSV has no columns Subject/), 'a cover sheet given as icons is refused by its headers');
  const iconHead = 'Subject,Status,Approved,Orientation,Quote,Attribution,Source / notes,Artwork in folder,Quote box colour,Attribution box colour,Zoom,OffsetX,OffsetY,Slug,Product ID';
  const irows = readKindSheet(`${iconHead}\nBen Stokes,Art ready,TRUE,portrait,I never gave up.,— Ben Stokes,n,ben-stokes.png (2391×3600),auto,auto,,,,ben-stokes,\n`, 'icons');
  ok(irows[0].Subject === 'Ben Stokes' && titleOf(irows[0], 'icons') === 'Ben Stokes' && titleOf({ Cover: 'Che' }) === 'Che', 'the icon sheet reads by header; the title is Subject (Cover for covers)');
  ok(iconTemplateFor('portrait') === 'icon-portrait' && iconTemplateFor(' Landscape ') === 'icon-landscape', 'orientation → icon-portrait / icon-landscape');
  ok(throws(() => iconTemplateFor('square'), /not portrait or landscape/), 'any other orientation is refused');
  ok(parseIconArtCell('ben-stokes.png (2391×3600)').file === 'ben-stokes.png', 'the art cell: the single named file, note dropped');
  ok(/more than one file/.test(parseIconArtCell('a.png + b-cutout.png').problem), 'two files named: refused (one full picture, no cut-out)');
  ok(throws(() => iconText({ Quote: '  ', Attribution: '— X' }), /Quote is blank/), 'a blank Quote is refused');
  ok(throws(() => iconText({ Quote: 'Hi', Attribution: '' }), /Attribution is blank/), 'and a blank Attribution (the other speech box)');
  ok(iconText({ Quote: ' Hi ', Attribution: ' — X ' }).quote === 'Hi', 'words are trimmed');

  /* Colours. */
  ok(parseBoxColour('').mode === 'auto' && parseBoxColour('AUTO').mode === 'auto' && parseBoxColour('template').mode === 'template'
    && parseBoxColour('palette').mode === 'palette' && parseBoxColour('3366CC').value === '#3366cc', 'box colour: blank/auto, template, palette, hex (with or without #)');
  ok(throws(() => parseBoxColour('blue'), /not auto, template, palette/), 'anything else is refused');

  /* Artwork colours: a synthetic picture with grey, near-black and near-white
     (all ignored), a big red field, an orange one only 30 degrees from it, and
     a smaller blue one. Red, then blue -- orange is too close to red. */
  const W = 100, Hh = 100, px = new Uint8Array(W * Hh * 4);
  const paint = (y0, y1, rgb) => { for (let y = y0; y < y1; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4; px.set([...rgb, 255], i); } };
  paint(0, 30, [128, 128, 128]); paint(30, 40, [10, 10, 12]); paint(40, 50, [245, 245, 240]);
  paint(50, 70, [220, 30, 30]); paint(70, 85, [230, 130, 20]); paint(85, 100, [30, 80, 220]);
  const ac = artworkColours(px, W, Hh);
  ok(ac && ac.first === '#dc1e1e' && ac.second === '#1e50dc', 'artwork colours: the strongest vivid hue, then the strongest 40°+ away (orange skipped)', JSON.stringify(ac));
  ok(JSON.stringify(artworkColours(px, W, Hh)) === JSON.stringify(ac), 'deterministic for the same pixels');
  const grey = new Uint8Array(W * Hh * 4); for (let i = 0; i < grey.length; i += 4) grey.set([120, 125, 130, 255], i);
  ok(artworkColours(grey, W, Hh) === null, 'a grey picture has no colours to give');
  const mono = new Uint8Array(W * Hh * 4); for (let i = 0; i < mono.length; i += 4) mono.set([200 + (i % 7), 40, 40, 255], i);
  ok(artworkColours(mono, W, Hh) === null, 'nor does one with a single hue family');
  const fromArt = iconColours({ 'Quote box colour': 'auto', 'Attribution box colour': '' }, 'x', ac);
  ok(fromArt.quote.fill === ac.first && fromArt.attribution.fill === ac.second && fromArt.quote.mode === 'auto', 'auto = the artwork\'s colours, the stronger on the quote');
  const noArt = iconColours({ 'Quote box colour': 'auto', 'Attribution box colour': 'auto' }, 'x', null);
  ok(noArt.quote.fill === ICON_TEMPLATE_BOXES.quote && /fewer than two vivid colours/.test(noArt.quote.note), 'no artwork colours: the template pair, with a note');
  const tpl = iconColours({ 'Quote box colour': 'template', 'Attribution box colour': 'template' }, 'x', ac);
  ok(tpl.quote.fill === '#3941a4' && tpl.attribution.fill === '#71bcdb', '"template" is the old #3941A4 / #71BCDB pair');
  const pal1 = iconColours({ 'Quote box colour': 'palette', 'Attribution box colour': 'palette' }, 'led-zeppelin');
  const pal2 = iconColours({ 'Quote box colour': 'palette', 'Attribution box colour': 'palette' }, 'led-zeppelin');
  ok(JSON.stringify(pal1) === JSON.stringify(pal2) && COMIC_PALETTE.some((c) => c.hex === pal1.quote.fill), 'palette: from the cover palette, stable by slug');
  ok(pal1.quote.fill !== pal1.attribution.fill, 'and the two boxes never share a colour');
  const slugsSeen = new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((s) => iconColours({ 'Quote box colour': 'palette', 'Attribution box colour': 'palette' }, s).quote.fill));
  ok(slugsSeen.size > 1, 'and varies across slugs', [...slugsSeen].join(' '));
  ok(iconColours({ 'Quote box colour': '#112233', 'Attribution box colour': 'auto' }, 'x', ac).quote.fill === '#112233', 'a hex overrides');

  /* White text under 3:1 on an auto fill: the fill darkens, hue kept. */
  const gold = darkenForWhite('#f1c486');
  ok(gold.changed && gold.after >= 3 && contrastRatio('#ffffff', gold.hex) >= 3, 'a light fill is darkened until white reaches 3:1', JSON.stringify(gold));
  ok(Math.abs(hueChroma(...[1, 3, 5].map((i) => parseInt(gold.hex.slice(i, i + 2), 16))).h - hueChroma(241, 196, 134).h) < 2, 'its hue kept');
  const oneLighter = [1, 3, 5].map((i) => Math.min(255, Math.round(parseInt('#f1c486'.slice(i, i + 2), 16) * (gold.factor + 0.01))));
  ok(contrastRatio('#ffffff', '#' + oneLighter.map((v) => v.toString(16).padStart(2, '0')).join('')) < 3, 'and no darker than it needs to be (one step lighter fails)');
  ok(!darkenForWhite('#3a6ea5').changed && darkenForWhite('#3a6ea5').hex === '#3a6ea5', 'a fill that already passes is untouched');
  const lightArt = iconColours({ 'Quote box colour': 'auto', 'Attribution box colour': 'auto' }, 'x', { first: '#e29863', second: '#3a6ea5' });
  ok(lightArt.quote.darkened && lightArt.quote.fill !== '#e29863' && !lightArt.attribution.darkened, 'auto applies it per box, and records the change');
  ok(!iconColours({ 'Quote box colour': '#fff200', 'Attribution box colour': 'template' }, 'x', ac).quote.darkened
    && iconColours({ 'Quote box colour': '#fff200', 'Attribution box colour': 'template' }, 'x', ac).quote.fill === '#fff200', 'a hex (or template, palette) is never changed');
  ok([fromArt, tpl, pal1].every((c) => ['quote', 'attribution'].every((id) => c[id].text.hex === '#ffffff' && c[id].text.keyLine === '#000000')),
    'text is white on a black key line in both boxes, whatever the fill (as all 244 live icons)');

  /* Placement: default → pan → move boxes → needs placement. */
  const canvas = { width: 4800, height: 7200 }, panel = { x: 0, y: 0, width: 4800, height: 7200 };
  const boxes = [{ x: 279, y: 6150, w: 2705, h: 640 }, { x: 604, y: 6560, w: 1640, h: 400 }];
  const P = (o) => planIconPlacement({ natW: 2400, natH: 3600, panel, canvas, boxes, ...o });
  ok(P({ faces: [] }).status === 'no-face', 'no face: the default, flagged for review');
  ok(P({ faces: [{ x: 1200, y: 300, w: 400, h: 500 }] }).status === 'clear', 'a face away from the boxes: the default stands');
  const under = [{ x: 400, y: 3050, w: 400, h: 400 }];   // canvas 800..1600, 6100..6900: under the boxes
  const moved = P({ faces: under });
  ok(moved.status === 'boxes-moved' && (moved.shift.x || moved.shift.y), 'no pan range (art at canvas shape): the boxes move', moved.reason);
  ok(moved.offsetX === 0 && moved.offsetY === 0, 'and the art stays put');
  const after = boxes.map((b) => ({ x: b.x + moved.shift.x, y: b.y + moved.shift.y, w: b.w, h: b.h }));
  ok(after.every((b) => b.x >= 0.02 * 4800 - 0.5 && b.y >= 0.02 * 7200 - 0.5 && b.x + b.w <= 4800 * 0.98 + 0.5 && b.y + b.h <= 7200 * 0.98 + 0.5),
    'inside the 2% safe margin', JSON.stringify(moved.shift));
  ok(after[1].x - after[0].x === boxes[1].x - boxes[0].x && after[1].y - after[0].y === boxes[1].y - boxes[0].y, 'together: their layout is kept');
  /* A wider picture can pan sideways: then panning wins over moving boxes. */
  const wide = planIconPlacement({ natW: 3000, natH: 3600, panel, canvas, boxes, faces: [{ x: 1650, y: 3000, w: 150, h: 150 }] });
  ok(wide.status === 'panned' && wide.shift.x === 0 && wide.shift.y === 0 && wide.offsetX !== 0, 'where the image allows a pan that clears it, it pans and leaves the boxes', wide.reason);
  const everywhere = P({ faces: [{ x: 0, y: 0, w: 2400, h: 3600 }] });
  ok(everywhere.status === 'needs-placement', 'a face that fills the picture: NEEDS PLACEMENT', everywhere.reason);
  const over = P({ faces: under, overrides: { zoom: 1.2, offsetX: 50 } });
  ok(over.status === 'override' && over.zoom === 1.2 && over.offsetX === 50 && over.shift.x === 0, 'Zoom / OffsetX / OffsetY in the sheet override everything');
  ok(faceSet({ faces: [{ h: 500 }, { h: 300 }, { h: 100 }] }).length === 2, 'faces under 40% of the largest are ignored');
  const st = smallText([{ id: 'quote', base: 208.3, resolved: 129, lines: 2 }, { id: 'quote', base: 208.3, resolved: 173, lines: 1 }]);
  ok(st.length === 1 && st[0].share === 0.62, 'a quote fitted under 70% of its base size is reported', JSON.stringify(st));
  ok(ICON_DEFAULTS.zoom === 1 && ICON_DEFAULTS.boxes['icon-portrait'].y === 0.803, 'defaults are the measured ones (zoom 1, boxes to the bottom)');

  /* Duplicates and copy for icons. */
  const cat = [{ _id: 'S1', title: 'Ghostbusters', slug: 'ghostbusters', category: 'comic-book-strips' },
    { _id: 'C9', title: 'Freddy Krueger', slug: 'freddy-krueger', category: 'comic-book-covers' }];
  ok(duplicateCheck({ title: 'Ghostbusters', category: 'comic-book-icons', products: cat }).slug === 'ghostbusters-icon', 'an icon sharing a strip\'s title gets -icon');
  ok(duplicateCheck({ title: 'Freddy Krueger', category: 'comic-book-icons', products: cat }).slug === 'freddy-krueger-icon', 'and a cover\'s');
  ok(duplicateCheck({ title: 'Bob Marley', category: 'comic-book-covers', products: [{ _id: 'I', title: 'Bob Marley', slug: 'bob-marley-icon', category: 'comic-book-icons' }] }).slug === 'bob-marley-cover',
    'covers keep -cover');
  const icopy = copyPatch({ row: {}, title: 'Ben Stokes', category: 'comic-book-icons', products: [{ category: 'comic-book-icons', sortOrder: 333 }] });
  ok(icopy.setIfMissing.description === ICON_TEMPLATES.description('Ben Stokes') && icopy.setIfMissing['seo.metaTitle'] === 'Ben Stokes | Comic Icon Art UK'
    && icopy.setIfMissing.accentColor === '#FFF200' && icopy.setIfMissing.sortOrder === 334, 'a new icon gets the icons\' templates and the next sortOrder');
}

/* ───────────────────────────────────────────── 5d. strips, no browser */
say('\n5d. strips: stills, picking, styled copies, background, crops, slugs');
{
  ok(kindOf('strips') === 'strips' && titleOf({ 'Product title': 'Back To The Future', 'Strip folder': 'BTTF' }, 'strips') === 'Back To The Future',
    '--kind strips; the title is Product title, not the folder');
  ok(STRIP_PANELS.length === 12 && STRIP_PANELS.every((p) => p.aspect > 1.5 && p.poly.length >= 5), 'twelve panels from paths.json, every one wide', STRIP_PANELS.map((p) => p.aspect.toFixed(2)).join(' '));
  ok(!isStill('ComicStrip(Web).jpg') && !isStill('Mug_mockup_Front-view_11oz.jpg') && !isStill('ComicStrip.psd') && isStill('Photo 01-07-2020, 23 35 31.jpg') && isStill('7.JPG'),
    'the finished strip, mug and mockups are not stills');
  const fakeDir = ['10.jpg', '2.jpg', '1.jpg', 'ComicStrip.jpg', 'notes.txt', 'IMG_5522.JPG'].map((name) => ({ name, isFile: () => true }));
  ok(listStills('x', () => fakeDir).join() === '1.jpg,2.jpg,10.jpg,IMG_5522.JPG', 'stills in natural filename order (2 before 10)');

  /* Picking. 16 candidates, all wide unless set: one too small, one a
     near-duplicate of its neighbour (the worse of the two goes), two tall. */
  const hash = (i) => crypto.createHash('md5').update(`still-${i}`).digest('hex').slice(0, 16);
  const still = (i, o = {}) => ({ file: `F:/s/${String(i).padStart(2, '0')}.jpg`, width: 1500, height: 1000, phash: hash(i),
    sharpness: 500 + i * 10, brightness: 0.45, clipped: 0, faces: [], ...o });
  const cands = Array.from({ length: 16 }, (_, i) => still(i + 1));
  cands[2] = still(3, { width: 900, height: 600 });                      // under 700 on the short side
  cands[5] = still(6, { phash: hash(5).replace(/^./, (c) => (parseInt(c, 16) ^ 1).toString(16)), sharpness: 10 }); // twin of 05, softer
  cands[8] = still(9, { width: 1000, height: 1500 });                    // tall
  cands[12] = still(13, { width: 1000, height: 1600 });                  // tall
  ok(hamming(cands[4].phash, cands[5].phash) <= 10, 'fixture: 05 and 06 hash as near-duplicates', hamming(cands[4].phash, cands[5].phash));
  const pk = pickStills(cands);
  const names = pk.picks.map((p) => p.file);
  ok(pk.dropped.some((d) => d.file.endsWith('03.jpg') && /under 700/.test(d.why)), 'a still under 700 px on its short side is dropped');
  ok(pk.dropped.some((d) => d.file.endsWith('06.jpg') && /near-duplicate of 05\.jpg/.test(d.why)), 'a near-duplicate is dropped, keeping the better');
  ok(!names.includes('09.jpg') && !names.includes('13.jpg'), 'tall stills are left out while there are wide ones to use (every panel is wide)');
  ok(names.length === 12 && names.every((n, i) => i === 0 || naturalCompare(names[i - 1], n) < 0) && !pk.swaps.length,
    'story order kept when the shapes do not ask otherwise', names.join(' '));
  /* Two neighbours whose shapes suit each other's panels: panel 11 is the
     widest (3.43), 12 much less (1.84). */
  const shaped = Array.from({ length: 12 }, (_, i) => still(i + 1, { width: 1840, height: 1000 }));
  shaped[10] = still(11, { width: 1840, height: 1000 }); shaped[11] = still(12, { width: 3400, height: 1000 });
  const sw = pickStills(shaped);
  ok(sw.picks[10].file === '12.jpg' && sw.picks[11].file === '11.jpg' && sw.swaps.length === 2, 'order breaks only where the shape asks: 11 and 12 trade panels',
    sw.picks.map((p) => p.file).join(' '));
  ok(pickStills(cands.slice(0, 8)).error && /only \d+ usable/.test(pickStills(cands.slice(0, 8)).error), 'fewer than twelve usable stills: an error, not a padded pick');
  const hg = hungarian([[4, 1, 3], [2, 0, 5], [3, 2, 2]]);
  ok(hg.join() === '1,0,2', 'the assignment is the cheapest one', hg.join());

  /* The picks file and the Panels cell. */
  const pdir = fs.mkdtempSync(path.join(TMP, 'picks-'));
  const pf = picksFileFor(path.join(pdir, 'strips-refresh.csv'));
  ok(path.basename(pf) === 'strips-refresh.picks.csv', 'picks sit beside the sheet as <name>.picks.csv');
  writePicks(pf, 'Ghostbusters', ['a.jpg', 'b, c.jpg']); writePicks(pf, 'Taxi Driver', ['1.jpg']); writePicks(pf, 'Ghostbusters', ['z.jpg']);
  const rp = readPicks(pf);
  ok(rp.get('Ghostbusters').join() === 'z.jpg' && rp.get('Taxi Driver').join() === '1.jpg', 'a strip\'s picks are replaced, others kept');
  ok(parsePanelsCell(Array.from({ length: 12 }, (_, i) => `${i}.jpg`).join('; ')).length === 12 && parsePanelsCell('') === null, 'Panels: twelve ;-separated, or blank');
  ok(throws(() => parsePanelsCell('a.jpg;b.jpg'), /needs 12/), 'anything but twelve is refused');

  /* Styled copies. */
  const has = (set) => (p) => set.has(p.replace(/\\/g, '/'));
  ok(styledFor('F:/s', 'Photo 1.jpg', has(new Set(['F:/s/styled/Photo 1.png']))).replace(/\\/g, '/') === 'F:/s/styled/Photo 1.png', 'styled\\<same stem>.png');
  ok(styledFor('F:/s', 'Photo 1.jpg', has(new Set(['F:/s/styled/photo-1/styled-2k.png']))).replace(/\\/g, '/') === 'F:/s/styled/photo-1/styled-2k.png',
    'or what style.mjs writes: styled\\<slug>\\styled-2k.png');
  ok(styledFor('F:/s', 'Photo 1.jpg', () => false) === null, 'none: null');
  ok(/style\.mjs --in "F:[\\/]s" --out "F:[\\/]s[\\/]styled" --only photo-1,img-5522$/.test(styleCommand('F:/s', ['Photo 1.jpg', 'IMG_5522.JPG'])),
    'the style command styles exactly those files at 2K into styled', styleCommand('F:/s', ['Photo 1.jpg', 'IMG_5522.JPG']));

  /* Background. */
  const red = stripBackground(0, 'ghostbusters');
  const hueOfHex = (hex) => hueChroma(...[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))).h;
  ok(!red.candidates.includes('red') && red.candidates.every((n) => { const c = COMIC_PALETTE.find((x) => x.name === n); return Math.min(Math.abs(hueOfHex(c.hex)), 360 - Math.abs(hueOfHex(c.hex))) >= 30; }),
    'auto: only palette colours 30°+ from the dominant hue', red.candidates.join(' '));
  ok(JSON.stringify(stripBackground(0, 'ghostbusters')) === JSON.stringify(red) && red.candidates.includes(red.name), 'stable by slug, and one of them');
  ok(new Set(['a', 'b', 'c', 'd', 'e', 'f'].map((s2) => stripBackground(0, s2).name)).size > 1, 'and varies across strips');
  ok(stripBackground(null, 'x').candidates.length === COMIC_PALETTE.length, 'a grey strip: the whole palette');
  ok(parseBackground('auto').mode === 'auto' && parseBackground('#123ABC').value === '#123abc' && throws(() => parseBackground('blue')), 'a hex overrides; anything else is refused');

  /* Crops: a plain rectangular panel 2000x1000; a 1200x1200 picture is cover-fit
     to 2000x2000, so it can pan 500 up or down. */
  const rectPanel = { x: 0, y: 0, width: 2000, height: 1000, aspect: 2, poly: polygonOf('M0,0L2000,0L2000,1000L0,1000Z'), centroid: { x: 1000, y: 500 } };
  const low = planPanelCrop({ natW: 1200, natH: 1200, panel: rectPanel, faces: [{ x: 500, y: 850, w: 200, h: 200, score: 0.9 }] });
  ok(low.status === 'faces' && low.offsetY < 0 && !low.flag && low.marginKept, 'a face low in the picture: panned up until it sits inside, with its margin', JSON.stringify(low));
  const big = planPanelCrop({ natW: 1200, natH: 1200, panel: rectPanel, faces: [{ x: 300, y: 100, w: 700, h: 700, score: 0.9 }] });
  ok(big.flag && /cut by the panel edge/.test(big.flag), 'a face taller than the panel is flagged as cut', big.flag);
  const sal = planPanelCrop({ natW: 1200, natH: 1200, panel: rectPanel, faces: [], saliency: { x: 600, y: 200 } });
  ok(sal.status === 'saliency' && sal.offsetY > 0, 'no face: the saliency centre is brought towards the panel\'s centre', JSON.stringify(sal));
  const two = planPanelCrop({ natW: 1200, natH: 1200, panel: rectPanel, faces: [{ x: 100, y: 100, w: 150, h: 150, score: 0.9 }, { x: 900, y: 1000, w: 150, h: 150, score: 0.9 }] });
  ok(two.flag, 'two faces too far apart to share the panel: still flagged, never silently cut', two.flag);
  const slanted = { ...STRIP_PANELS[3] };
  const sp = planPanelCrop({ natW: 1500, natH: 1000, panel: slanted, faces: [{ x: 700, y: 400, w: 120, h: 140, score: 0.9 }] });
  ok(sp.status === 'faces' && !sp.flag, 'on a real slanted panel too', JSON.stringify({ ox: sp.offsetX, oy: sp.offsetY, flag: sp.flag }));

  /* Slugs and titles. */
  const scat = [{ _id: 'I1', title: 'Billie Eilish', slug: 'billie-eilish', category: 'comic-book-icons' }];
  const dupStrip = duplicateCheck({ title: 'Billie Eilish', category: 'comic-book-strips', products: scat });
  ok(dupStrip.slug === 'billie-eilish-strip', 'a strip sharing a name gets -strip (billie-eilish-strip)');
  ok(stripSlugCheck('billie-eilish-strip', dupStrip).ok && !stripSlugCheck('billie-eilish', dupStrip).ok, 'and must match the sheet\'s Slug', stripSlugCheck('billie-eilish', dupStrip).reason);
  ok(stripSlugCheck('', dupStrip).ok, 'a blank Slug cell is not a mismatch');
  const scopy = copyPatch({ row: {}, title: 'Taxi Driver', category: 'comic-book-strips', products: [{ category: 'comic-book-strips', sortOrder: 44 }] });
  ok(scopy.setIfMissing['seo.metaTitle'] === 'Taxi Driver | Comic Strip Art UK' && scopy.setIfMissing.accentColor === '#00AEEF' && scopy.setIfMissing.sortOrder === 45,
    'a new strip gets the strips\' templates and the next sortOrder');
}

/* ───────────────────────────────────────────── 5e. image resolution */
say('\n5e. images: real type from the bytes, names from the source, every token resolved');
{
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
  const WEBP = Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1');
  ok(sniffImage(PNG).ext === '.png' && sniffImage(JPG).ext === '.jpg' && sniffImage(WEBP).ext === '.webp' && sniffImage(Buffer.from('hello world!')) === null,
    'the type is read from the bytes');
  const st = dropName('C:/x/styled/12/styled-2k.png', JPG, 'taxi-driver-p05-12.png');
  ok(st.name === 'taxi-driver-p05-12.jpg' && st.mime === 'image/jpeg' && st.renamed, 'style.mjs\'s JPEG-in-.png is dropped as .jpg, named after its source', st.name);
  ok(dropName('C:/x/cutout-art (18).png', PNG).name === 'cutout-art (18).png' && !dropName('C:/x/a.jpeg', JPG).renamed, 'a file whose name is right is left exactly as it is');
  ok(throws(() => dropName('C:/x/notes.png', Buffer.from('not an image')), /not a PNG, JPEG/), 'a file that is no image is refused');

  const files = { 'C:/f/a.jpg': JPG, 'C:/f/b.jpg': JPG, 'C:/f/c.png': JPG };
  const read = (p) => { const b = files[p.replace(/\\/g, '/')]; if (!b) throw new Error('missing'); return b; };
  const svg2 = '<svg>{{IMAGE:panel-01}}{{IMAGE:panel-02}}</svg>';
  const rec2 = (k1, k2) => ({ panels: [{ id: 'panel-01', rawKey: k1 }, { id: 'panel-02', rawKey: k2 }] });
  const good = resolveSceneImages({ svg: svg2, recipe: rec2('studio/up-1/art.jpg', 'studio/up-2/art.jpg'),
    keyPath: new Map([['studio/up-1/art.jpg', 'C:/f/a.jpg'], ['studio/up-2/art.jpg', 'C:/f/b.jpg']]), read });
  ok(good.get('panel-02').path.replace(/\\/g, '/').endsWith('/f/b.jpg') && good.get('panel-01').mime === 'image/jpeg', 'each token resolves by its upload key to its own file');
  const err = (o) => { try { resolveSceneImages({ svg: svg2, read, ...o }); return ''; } catch (e) { return e.message; } };
  ok(/^refused/.test(err({ recipe: rec2('studio/up-1/art.jpg', null), keyPath: new Map([['studio/up-1/art.jpg', 'C:/f/a.jpg']]) })), 'a token with no upload key refuses the row');
  ok(/panel-02.*resolves to no local file/.test(err({ recipe: rec2('studio/up-1/art.jpg', 'studio/up-9/art.jpg'), keyPath: new Map([['studio/up-1/art.jpg', 'C:/f/a.jpg']]) })),
    'an unresolved token refuses the row');
  ok(/says \.png but c\.png is \.jpg — it would render blank/.test(err({ recipe: rec2('studio/up-1/art.jpg', 'studio/up-2/art.png'),
    keyPath: new Map([['studio/up-1/art.jpg', 'C:/f/a.jpg'], ['studio/up-2/art.png', 'C:/f/c.png']]) })), 'a key whose extension is not the file\'s real type refuses the row');
  const same = { recipe: rec2('studio/up-1/art.jpg', 'studio/up-2/art.jpg'), keyPath: new Map([['studio/up-1/art.jpg', 'C:/f/a.jpg'], ['studio/up-2/art.jpg', 'C:/f/a.jpg']]) };
  ok(/both resolve to/.test(err({ ...same, panelSource: new Map([['panel-01', '1.jpg'], ['panel-02', '2.jpg']]) })), 'two panels with different sources on one file refuse the row');
  ok(err({ ...same, panelSource: new Map([['panel-01', '1.jpg'], ['panel-02', '1.jpg']]) }) === '', 'the same source used twice is allowed');
}

/* ───────────────────────────────────────────── 6. the render */
say('\n6. waiting for the render');
{
  const before = renderMarks({ artworkHistory: [{ _key: 'h1', sceneId: 'P' }], images: [{ _key: 'listing', asset: { _ref: 'L1' } }], printFile: { asset: { _ref: 'F1' } } });
  const half = { artworkHistory: [{ _key: 'h2', sceneId: 'P' }, { _key: 'h1' }], images: [{ _key: 'listing', asset: { _ref: 'L1' } }], printFile: { asset: { _ref: 'F1' } } };
  const full = { ...half, images: [{ _key: 'listing', asset: { _ref: 'L2' } }], printFile: { asset: { _ref: 'F2' } } };
  const h = renderLanded(before, half, 'P');
  ok(h.history && !h.listing && !h.printFile && !h.done, 'a new history entry alone is not a landed render');
  ok(renderLanded(before, full, 'P').done, 'history, listing and printFile all moved: landed');
  ok(!renderLanded(before, { ...full, artworkHistory: [{ _key: 'h2', sceneId: 'OTHER' }] }, 'P').history,
    'a history entry for another scene does not count');
  let t = 0, n = 0;
  const docs = [half, half, full];
  const landed = await waitForRender({ getDraft: async () => docs[Math.min(n++, 2)], before, sceneId: 'P',
    sleep: async (ms) => { t += ms; }, now: () => t, intervalMs: 10000 });
  ok(landed.done && landed.checks === 3 && landed.waitedMs === 20000, 'polls until it lands', `${landed.checks} checks, ${landed.waitedMs} ms`);
  t = 0;
  const never = await waitForRender({ getDraft: async () => half, before, sceneId: 'P',
    sleep: async (ms) => { t += ms; }, now: () => t, intervalMs: 10000, timeoutMs: 360000 });
  ok(!never.done && never.waitedMs === 360000 && never.checks === 37, 'gives up at six minutes (a check at 0 s and every 10 s to 360 s)', `${never.checks} checks`);
}

/* ───────────────────────────────────────────── 7. placement arithmetic */
say('\n7. default placement');
{
  /* A subject 600 wide x 1200 tall in a 1000 x 1500 image, head at the top. */
  const W = 1000, H = 1500, data = new Uint8ClampedArray(W * H * 4);
  for (let y = 200; y < H; y++) for (let x = 200; x < 800; x++) data[(y * W + x) * 4 + 3] = 255;
  data[(10 * W + 10) * 4 + 3] = 255;   // one stray speck far above the subject
  const b = alphaBounds(data, W, H);
  ok(b.y0 === 200 && b.y1 === H - 1 && b.x0 === 200 && b.x1 === 799, 'a stray speck does not move the box', JSON.stringify(b));
  ok(Math.abs(b.headCx - 499.5) < 0.01, 'head centre is the middle of the top band', b.headCx);
  const s = scaleBounds({ x0: 10, y0: 20, x1: 49, y1: 99, headCx: 30 }, 2);
  ok(s.x0 === 20 && s.y0 === 40 && s.x1 === 99 && s.y1 === 199, 'bounds scale back to full size, inclusively', JSON.stringify(s));
  const panel = { x: 397, y: 378, width: 3411, height: 5000 };
  const fit = fitCutout({ natW: W, natH: H, panel, bounds: b });
  ok(Math.abs(fit.achieved.top - COVER_SUBJECT_FIT.top) <= 2 && Math.abs(fit.achieved.headCx - COVER_SUBJECT_FIT.headCx) <= 2,
    'the subject’s top and head land on the targets', `top ${fit.achieved.top.toFixed(1)}, head ${fit.achieved.headCx.toFixed(1)}`);
  ok(Math.abs(fit.achieved.bottom - COVER_SUBJECT_FIT.bottom) <= 3, 'and its bottom bleeds off the page by the measured amount', fit.achieved.bottom.toFixed(1));
  ok(Number.isInteger(fit.ox) && Number.isInteger(fit.oy) && fit.zoom === +fit.zoom.toFixed(4), 'numbers are recipe-shaped (integers, 4 dp)');

  /* Bobby Moore, from his retained scene: his own numbers come back. */
  const bobby = fitCutout({ natW: 3392, natH: 5056, panel, bounds: { y0: 188, y1: 5055, headCx: 1815 } });
  ok(Math.abs(bobby.zoom - 1.14) < 0.01, 'Bobby Moore’s measured box gives back his hand-set zoom (1.14)', bobby.zoom);
  ok(Math.abs(bobby.oy - 97) <= 4, 'and his vertical offset (97)', bobby.oy);
  const fixed = fitCutout({ natW: W, natH: H, panel, bounds: b, zoom: 2 });
  ok(fixed.zoom === 2 && Math.abs(fixed.achieved.top - COVER_SUBJECT_FIT.top) <= 2, 'a fixed zoom still places the top', fixed.achieved.top.toFixed(1));
  /* An image exactly the art window's shape at zoom 1 cannot pan at all, so a
     subject whose head is at the image's top edge stays at the window's top. */
  const tight = fitCutout({ natW: 3411, natH: 5000, panel, bounds: { x0: 0, y0: 0, x1: 3410, y1: 4999, headCx: 1705 }, zoom: 1 });
  ok(tight.clamped.y && tight.oy === 0 && Math.round(tight.achieved.top) === 378, 'when the pan clamp bites it says so, and stops at the edge',
    `${JSON.stringify(tight.clamped)} top ${tight.achieved.top}`);
}

/* ───────────────────────────────────────────── 7b. face fit */
say('\n7b. fit by face: the protected zone');
{
  const panel = { x: 397, y: 378, width: 3411, height: 5000 };
  const band = (top, bottom = top + 800) => [{ x: 0, y: top }, { x: 4200, y: top }, { x: 4200, y: bottom }, { x: 0, y: bottom }];
  const rect = (x0, y0, x1, y1) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
  const tilted = [{ x: 0, y: 3200 }, { x: 4000, y: 2800 }, { x: 4000, y: 3600 }, { x: 0, y: 4000 }];
  ok(Math.abs(polygonTopAt(tilted, 2000) - 3000) < 1e-9, 'the title’s top edge is read where a vertical line meets it', polygonTopAt(tilted, 2000));
  ok(Math.abs(topOver(tilted, 1000, 3000) - 2900) < 1e-9, 'over a span, the highest point of the edge counts', topOver(tilted, 1000, 3000));

  /* The zone, from landmarks. */
  const lm = { x: 100, y: 200, w: 400, h: 500, landmarks: {
    rightEye: [200, 400], leftEye: [400, 410], nose: [300, 500], mouthRight: [230, 600], mouthLeft: [370, 605] } };
  const zn = protectedZone(lm);
  ok(zn.top === 400 - EYE_HALF * 500 && zn.bottom === 500 + ZONE_MARGIN * 500,
    'the zone runs from the top of the eyes to the nose tip + 0.08 × face height', `top ${zn.top}, bottom ${zn.bottom}`);
  ok(zn.x0 === 160 && zn.x1 === 440 && zn.mouth === 645, 'across the eyes and nose plus the margin; the mouth line is the lower corner + the margin',
    `x ${zn.x0}..${zn.x1}, mouth ${zn.mouth}`);
  const fb = landmarksOf({ x: 0, y: 0, w: 100, h: 100 });
  ok(fb.nose[1] === 60 && fb.rightEye[1] === 40, 'a face without landmarks gets YuNet’s usual proportions');

  /* The nudge limit: never into the caption gap. */
  ok(maxTitleNudge(rect(500, 3000, 3500, 3500), rect(1000, 4000, 3000, 4400)) === 500 - CAPTION_GAP,
    'the title may move down until it is 60 above the caption box', maxTitleNudge(rect(500, 3000, 3500, 3500), rect(1000, 4000, 3000, 4400)));
  ok(maxTitleNudge(rect(500, 3000, 3500, 3970), rect(1000, 4000, 3000, 4400)) === 0, 'already inside the gap: it may not move at all');
  ok(maxTitleNudge(rect(500, 3000, 3500, 3500), rect(3600, 4000, 3900, 4400)) === 0, 'no overlap across, nothing measured: no nudge');
  ok(maxTitleNudge(tilted, rect(0, 4300, 4000, 4500)) === 4300 - 4000 - CAPTION_GAP, 'a tilted title is measured at its lowest point over the box');

  /* An image exactly the art window's shape: at zoom 1 it cannot pan, so the
     zone's reach is easy to reason about. The face is 1800 tall. */
  const base = { natW: 3411, natH: 5000, panel, face: { x: 1000, y: 500, w: 1400, h: 1800 },
    bounds: { x0: 0, y0: 0, x1: 3410, y1: 4999, headCx: 1705 }, pageBottom: 5800 };
  const a = fitFace({ ...base, titlePoly: band(3200), maxNudge: 0 });
  ok(a.ok && a.nudge === 0 && a.mouthClear && Math.abs(a.face.height - COVER_FACE_FIT.faceH) < 3,
    'a) at the target height the zone and the mouth are clear: done', `zoom ${a.zoom}, mouth clear ${a.mouthClear}`);
  const zoneOnly = fitFace({ ...base, titlePoly: band(2150), maxNudge: 0 });
  ok(zoneOnly.ok && !zoneOnly.mouthClear && zoneOnly.nudge === 0 && zoneOnly.face.clear,
    'd) when the mouth cannot be cleared within the limits, the title is accepted over it', `zoom ${zoneOnly.zoom}`);
  const nudgeOnly = fitFace({ ...base, titlePoly: band(1900), maxNudge: 300 });
  ok(nudgeOnly.ok && nudgeOnly.zoom === a.zoom && nudgeOnly.nudge > 0 && nudgeOnly.nudge < 300 && nudgeOnly.face.clear,
    'b) a nudge alone, at the target zoom, when that is enough — and no more of it than needed', `zoom ${nudgeOnly.zoom}, nudge ${nudgeOnly.nudge}`);
  const viaZoom = fitFace({ ...base, titlePoly: band(1700), maxNudge: 300 });
  ok(viaZoom.ok && viaZoom.zoom < a.zoom && viaZoom.nudge === 300 && viaZoom.face.clear,
    'c) the zoom comes down only once the full nudge is not enough', `zoom ${viaZoom.zoom}, nudge ${viaZoom.nudge}`);
  const zoneAtTarget = fitFace({ ...base, titlePoly: band(2000), maxNudge: 100 });
  const preferMouth = fitFace({ ...base, titlePoly: band(2000), maxNudge: 400 });
  ok(zoneAtTarget.ok && !zoneAtTarget.mouthClear && zoneAtTarget.zoom === a.zoom
    && preferMouth.ok && preferMouth.mouthClear && preferMouth.zoom < a.zoom,
    'd) a placement that also clears the mouth wins, even over a zone-only one at the target zoom',
    `nudge ≤100: zoom ${zoneAtTarget.zoom}, mouth clear ${zoneAtTarget.mouthClear}; nudge ≤400: zoom ${preferMouth.zoom}, nudge ${preferMouth.nudge}, mouth clear ${preferMouth.mouthClear}`);
  const capped = [a, zoneOnly, viaZoom, nudgeOnly, zoneAtTarget, preferMouth]
    .every((r) => r.face.top >= COVER_FACE_FIT.faceTopMin - 0.5 && r.bottom >= 5800);
  ok(capped, 'every one keeps the face no higher than 514 and the bottom bleeding');

  /* A face whose target needs a zoom under 1: the nearest zoom that still
     bleeds is used, never one that leaves the bottom short. */
  const huge = fitFace({ ...base, face: { x: 900, y: 300, w: 1800, h: 2600 }, titlePoly: band(3600), maxNudge: 0 });
  const bleedMin = (5800 - 378) / 5000;
  ok(huge.ok && huge.zoom >= bleedMin - 1e-4 && huge.zoom < bleedMin + 0.006 && huge.bottom >= 5800,
    'a target out of reach starts at the least zoom that still bleeds', `zoom ${huge.zoom} (floor ${bleedMin.toFixed(4)}), bottom ${huge.bottom && huge.bottom.toFixed(0)}`);

  const cannot = placeCover({ ...base, titlePoly: band(1500) });
  ok(cannot.status === 'needs-placement' && /clips the eyes or nose/.test(cannot.reason),
    'the zone cannot clear at any zoom with the full nudge: NEEDS PLACEMENT, saying why', cannot.reason);
  const none = placeCover({ ...base, face: null, titlePoly: band(3000) });
  ok(none.status === 'needs-placement' && /no face/.test(none.reason) && none.nudge === 0, 'no face: NEEDS PLACEMENT, title left alone');

  say('\n7d. padding');
  /* A face far too big at zoom 1 with a long body under it: padding helps. */
  const big = { natW: 900, natH: 3000, panel, face: { x: 150, y: 0, w: 600, h: 1200 },
    bounds: { x0: 100, y0: 0, x1: 800, y1: 2999, headCx: 450 }, titlePoly: band(2950), pageBottom: 5800 };
  ok(!fitFace({ ...big, maxNudge: 0 }).ok, 'unpadded, the zone cannot clear at any zoom', fitFace({ ...big, maxNudge: 0 }).reason);
  const plan = padForFace(big);
  ok(plan.ok && plan.pad.bottom === 0 && plan.pad.top > 0 && plan.pad.left > 0 && plan.pad.right > 0,
    'padding is planned on the top and sides, never the bottom', JSON.stringify(plan.pad));
  const padded = (pad) => fitFace({ ...big, maxNudge: 0, natW: 900 + pad.left + pad.right, natH: 3000 + pad.top,
    face: { ...big.face, x: 150 + pad.left, y: pad.top }, bounds: { ...big.bounds, x1: 800 + pad.left, y1: 2999 + pad.top } });
  const after = padded(plan.pad);
  ok(after.ok && Math.abs(after.face.height - COVER_FACE_FIT.faceH) < 3 && Math.abs(after.face.cx - COVER_FACE_FIT.faceCx) < 2 && after.face.clear,
    'padded, the face reaches the target height and centre, zone clear', `h ${after.face.height.toFixed(0)} cx ${after.face.cx.toFixed(0)}`);
  ok(after.bottom >= 5800 && after.face.top >= COVER_FACE_FIT.faceTopMin - 0.5, 'the bottom still bleeds and the face is no higher than 514',
    `bottom ${after.bottom.toFixed(0)}, face top ${after.face.top.toFixed(0)}`);
  const tooLittle = (side) => {
    const r = padded({ ...plan.pad, [side]: plan.pad[side] - 3 });
    return !r.ok || Math.abs(r.face.cx - COVER_FACE_FIT.faceCx) > 1 || Math.abs(r.face.height - COVER_FACE_FIT.faceH) > 2
      || Math.abs((r.face.top + r.face.chin) / 2 - COVER_FACE_FIT.faceCy) > 1;
  };
  ok(['top', 'left', 'right'].every(tooLittle), 'and it is the least that works: 3 px less on any side and the target is missed',
    ['top', 'left', 'right'].map((s) => `${s}:${tooLittle(s)}`).join(' '));
  const delBoy = padForFace({ natW: 3392, natH: 5056, panel, face: { x: 682, y: 656, w: 2151, h: 2794 },
    bounds: { x0: 0, y0: 0, x1: 3391, y1: 5055, headCx: 1700 }, titlePoly: band(2985), pageBottom: 5800 });
  ok(!delBoy.ok && /not enough of the subject below the nose/.test(delBoy.reason), 'padding cannot add body below the nose, and says so', delBoy.reason);
}

/* ───────────────────────────────────────────── 7c. palette */
say('\n7c. burst and title colours');
{
  ok(COMIC_PALETTE.slice(0, 3).map((p) => p.hex).join() === '#ec008c,#fff200,#00aeef', 'the palette leads with CSC pink, yellow and cyan');
  ok(COMIC_PALETTE.length === 6 && !COMIC_PALETTE.some((p) => p.hex === '#00b140'), 'red, orange and purple; no green', COMIC_PALETTE.slice(3).map((p) => p.name).join(', '));
  ok(JSON.stringify(parseBurst('#00b140').value) === '["#00b140","#00b140"]', 'green is still there as an explicit hex');
  const px = (cols) => { const d = new Uint8Array(cols.length * 4); cols.forEach(([r, g, b, a = 255], i) => d.set([r, g, b, a], i * 4)); return d; };
  const warm = px([...Array(60).fill([230, 160, 120]), ...Array(30).fill([240, 120, 20]), ...Array(200).fill([10, 10, 10]),
    ...Array(100).fill([0, 200, 255, 0])]);
  const bins = subjectHues(warm, 390, 1);
  ok(bins.reduce((a, b) => a + b, 0) > 0 && bins.slice(18).every((v) => v === 0), 'see-through pixels and black do not count; the warm ones do');
  const top = strongestHue(bins);
  ok(top !== null && top < 60, 'the strongest hue is the warm one', top);
  const tie = new Float64Array(36); tie[3] = 2; tie[20] = 2; tie[30] = 1;
  ok(strongestHue(tie) === 35 && strongestHue(new Float64Array(36)) === null,
    'only the single strongest bin counts (a tie goes to the lower bin); no colour at all gives none');

  /* Skin at 25° plus a weaker red: only the strongest hue is measured, at 30°. */
  const skin = new Float64Array(36); skin[2] = 10; skin[35] = 6;   // 25° strongest, 355° weaker
  const q = chooseBurst(skin, { slug: 'x' });
  const H = (n) => ({ pink: 324, yellow: 57, cyan: 196, red: 0, orange: 30, purple: 271 })[n];
  const dist = (n, h) => { const d = Math.abs(H(n) - h) % 360; return d > 180 ? 360 - d : d; };
  ok(q.qualifying.length > 1 && q.qualifying.every((p) => p.split('/').every((n) => dist(n, 25) >= 30)),
    'only pairs whose colours are both 30° from the strongest hue qualify', q.qualifying.join(', '));
  ok(q.qualifying.some((p) => p.includes('pink') || p.includes('yellow')),
    'a weaker hue does not disqualify anything (pink and yellow are back for warm skin)');
  ok(!q.qualifying.some((p) => p.includes('orange') || p.includes('red')), 'but colours within 30° of the strongest are out');
  const two = skin;
  ok(rankPairs(two).pairs.every((p) => Math.abs(((p.A.hue - p.B.hue + 540) % 360) - 180) >= 40), 'and every pair keeps its halves 40° apart');
  ok(JSON.stringify(chooseBurst(two, { slug: 'del-boy' })) === JSON.stringify(chooseBurst(Float64Array.from(two), { slug: 'del-boy' })),
    'the same cover always gets the same pair');
  ok(slugHash('a') === 0xe40c292c, 'the slug hash is FNV-1a, stable across runs and machines');
  const SLUGS = ['anthony-joshua', 'audrey-hepburn', 'bob-marley-cover', 'che-guevara-cover', 'del-boy', 'ed-sheeran',
    'elvis-presley', 'indiana-jones-cover', 'james-dean', 'jim-morrison', 'paul-weller', 'scarface-cover'];
  const picks = SLUGS.map((s) => chooseBurst(two, { slug: s }).names.slice().sort().join('/'));
  ok(new Set(picks).size > 1, 'different slugs land on different qualifying pairs', [...new Set(picks)].join(', '));
  ok(picks.every((p, i) => p === chooseBurst(two, { slug: SLUGS[i] }).names.slice().sort().join('/')),
    'and the choice depends on the slug only, not on the order the rows come in');

  /* With the real palette some pair always clears 30° of a single hue, so the
     fallback is shown on a narrow palette: three colours all near the
     subject's hue, none 30° from it. */
  const narrow = [{ name: 'a', hex: '#ff2000' }, { name: 'b', hex: '#ff8800' }, { name: 'c', hex: '#c00040' }];
  const warmOnly = new Float64Array(36); warmOnly[2] = 10;
  const fbk = chooseBurst(warmOnly, { slug: 'anything', palette: narrow });
  const best = rankPairs(warmOnly, narrow).pairs[0];
  ok(fbk.fellBack && fbk.qualifying.length === 0 && best && fbk.names.slice().sort().join() === [best.A.name, best.B.name].sort().join(),
    'nothing qualifies: the best-scoring pair is used', fbk.names.join(' + '));
  ok(standOff(0, new Float64Array(36)) === 90, 'nothing to stand off from scores the cap');

  const pick = chooseBurst(bins, { slug: 'del-boy' });
  const t = chooseTitle([pick.left, pick.right]);
  ok(![pick.left, pick.right].includes(t.hex), 'the title is never one of the burst colours', `${t.name} on ${pick.names.join('/')}`);
  const cands = [...COMIC_PALETTE.filter((p) => ![pick.left, pick.right].includes(p.hex)), { hex: '#ffffff' }, { hex: '#000000' }];
  const bestT = Math.max(...cands.map((p) => Math.min(contrastRatio(p.hex, pick.left), contrastRatio(p.hex, pick.right))));
  ok(Math.abs(t.contrast - Math.round(bestT * 100) / 100) < 0.01 && t.contrast >= 3,
    'it is the strongest contrast against both halves, white and black included, and at least 3:1', `${t.name} ${t.contrast}`);

  /* The three pink/yellow covers of the last run, in the orders they came out. */
  const PINK = '#ec008c', YELLOW = '#fff200';
  for (const [slug, pair] of [['anthony-joshua', [YELLOW, PINK]], ['bob-marley-cover', [YELLOW, PINK]], ['ed-sheeran', [PINK, YELLOW]]]) {
    const c = chooseTitle(pair);
    ok(c.hex !== '#ff8000' && Math.min(contrastRatio(c.hex, PINK), contrastRatio(c.hex, YELLOW)) >= 3,
      `${slug} (pink/yellow): no longer orange, and at least 3:1 against both`, `${c.name} ${c.contrast}:1, key line ${c.keyLine}`);
  }
  ok(contrastRatio('#ff8000', YELLOW) < 3, 'orange really was under the floor on yellow', contrastRatio('#ff8000', YELLOW).toFixed(2));
  ok(chooseTitle([PINK, YELLOW]).name === 'black' && chooseTitle([PINK, YELLOW]).keyLine === '#ffffff', 'black on pink/yellow, with a white key line');

  /* The floor: a near-black and a near-white burst leave nothing at 3:1. */
  const flo = chooseTitle(['#202020', '#f0f0f0'], [{ name: 'cyan', hex: '#00aeef' }, { name: 'yellow', hex: '#fff200' }]);
  ok(flo.floor && flo.hex === '#ffffff' && flo.keyLine === '#000000', 'nothing reaches 3:1 against both: white, with a black key line',
    `${flo.name} ${flo.contrast}:1`);
  ok(keyLineFor('#FFFFFF') === '#000000' && keyLineFor('#000000') === '#ffffff' && keyLineFor('#fff200') === '#000000',
    'key lines: black for white (and the palette), white for black');
  const every = ['cyan/purple', 'cyan/pink', 'pink/yellow', 'cyan/yellow', 'purple/red', 'purple/orange', 'purple/pink',
    'cyan/orange', 'purple/yellow', 'cyan/red'].map((p) => p.split('/').map((n) => COMIC_PALETTE.find((q) => q.name === n).hex));
  ok(every.every((pr) => { const c = chooseTitle(pr); return c.floor || c.contrast >= 3; }),
    'every pair the 18 covers used gets a title at 3:1 or the white fallback',
    every.map((pr) => chooseTitle(pr).name).join(', '));
  ok(parseBurst('sample').mode === 'sample', '"sample" keeps the old take-colours-from-photo');
  ok(parseTitleColour('auto').mode === 'auto' && parseTitleColour('FF0000').value === '#ff0000' && parseTitleColour('').mode === 'default',
    'Title colour: auto, a hex, or empty');
  ok(throws(() => parseTitleColour('blue')), 'anything else is refused');
}

/* ───────────────────────────────────────────── browser sections */
let buildOk = true;
try { checkBuild(); } catch (e) { buildOk = false; say(`\n  (browser sections skipped: ${e.message})`); fail++; }

/** A cut-out fixture: transparent, with a figure that reaches the bottom. */
async function fixturePng(file) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1350">
    <ellipse cx="470" cy="330" rx="150" ry="180" fill="#e8b48a"/>
    <path d="M150 1350 L230 620 Q470 470 710 620 L790 1350 Z" fill="#2b6cb0"/>
    <rect x="380" y="700" width="180" height="120" fill="#f6e05e"/></svg>`;
  await sharp(Buffer.from(svg)).png().toFile(file);
}

if (buildOk) {
  const server = await startServer({ mode: 'stub' });
  const browser = await launch();
  try {
    /* ─────────────────────────────── 8. present in studio only */
    say('\n8. the hook, by mode');
    {
      const studio = await openStudio(browser, server.origin);
      const members = await studio.page.evaluate(() => Object.keys(window.__cscStudio || {}).sort().join(','));
      ok(members === 'boxColours,coverLayout,exportDesign,fieldOutline,fitSubject,iconLayout,moveBoxes,placeArt,placeFile,placeFurniture,sampleColours,setBarcode,setBg,setText,template,textColours',
        'studio mode exposes the hook', members);
      ok(await studio.page.evaluate(() => Object.isFrozen(window.__cscStudio)), 'and it is frozen');
      await studio.context.close();

      const absent = async (at) => {
        const ctx = await browser.newContext();
        const page = await ctx.newPage();
        await page.goto(server.origin + at, { waitUntil: 'load' });
        await page.waitForFunction(() => !!document.getElementById('csc-builder-root'));
        await page.waitForTimeout(1500);
        const r = await page.evaluate(() => ({
          mode: document.getElementById('csc-builder-root').dataset.mode,
          hook: typeof window.__cscStudio,
          badgeControl: (() => { const e = document.getElementById('badgeSize'); return e ? (e.hidden ? 'hidden' : 'shown') : 'absent'; })(),
        }));
        await ctx.close();
        return r;
      };
      const cust = await absent('/store/personalised-book-covers/');
      ok(cust.mode === 'customer' || cust.mode === undefined, 'the customer page mounts the customer builder', String(cust.mode));
      ok(cust.hook === 'undefined', 'and has no hook', cust.hook);
      ok(cust.badgeControl !== 'shown', 'and no badge size control (the badge stays automatic and draggable)', cust.badgeControl);
      const store = path.join(DIST, 'store');
      const customise = fs.readdirSync(store).find((s) => fs.existsSync(path.join(store, s, 'customise', 'index.html')));
      const cus = await absent(`/store/${customise}/customise/?style=classic`);
      ok(cus.mode === 'customise', `a customise page (${customise}) mounts the customise builder`, cus.mode);
      ok(cus.hook === 'undefined', 'and has no hook', cus.hook);
      ok(cus.badgeControl !== 'shown', 'nor a badge size control', cus.badgeControl);

      /* A customer's barcode comes from the name line, live as they type. */
      const bctx = await browser.newContext();
      const bp = await bctx.newPage();
      await bp.goto(server.origin + '/store/personalised-book-covers/', { waitUntil: 'load' });
      await bp.waitForSelector('#tx-caption-2');
      await bp.evaluate(() => document.fonts.ready);
      const typed = await bp.evaluate(() => {
        const printed = () => (document.querySelector('[data-role="barcode-text"]') || {}).textContent;
        const type = (id, v) => { const el = document.getElementById(`tx-${id}`); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); return printed(); };
        const start = { value: document.getElementById('tx-caption-2').value, printed: printed() };
        type('title', 'KA-POW!');
        const untouched = (type('issue-date', '24 JUL 2026'), printed());
        return {
          start, untouched,
          retyped: type('caption-2', '– your name –'),
          name: (type('issue-date', '24 JUL 2026'), type('caption-2', '– Olivia & Sam –')),
          long: type('caption-2', 'Christopher Robinson-Smythe'),
          date: type('issue-date', '1 JAN 2027'),
          title: type('title', 'ZAP!'),
          empty: type('caption-2', ''),
          emptyTitle: type('title', 'KA-POW!'),
        };
      });
      await bctx.close();
      ok(typed.name === 'CSC-OLIVIASAM-240726', 'customer builder: the barcode is built from the name line (– Olivia & Sam – on 24 Jul 2026)', typed.name);
      ok(typed.long === 'CSC-CHRISTOPHE-240726', 'it follows the typing, capped at 10 letters, dashes and spaces dropped', typed.long);
      ok(typed.date === 'CSC-CHRISTOPHE-010127', 'and the date', typed.date);
      ok(typed.title === 'CSC-CHRISTOPHE-010127', 'the title does not change it while there is a name', typed.title);
      const TAG = /^CSC-KAPOW-240726-([ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4})$/;
      const tag = (TAG.exec(typed.untouched) || [])[1];
      ok(typed.start.value === 'Your Name', 'the name line starts as "Your Name", asking to be replaced', typed.start.value);
      ok(!!tag && /-[A-Z2-9]{4}$/.test(typed.start.printed), 'left untouched, it is no name: CSC-<title>-<date>-<the design\'s own 4-character code>', `${typed.start.printed} → ${typed.untouched}`);
      ok(typed.retyped === typed.untouched, 'typing the placeholder back counts as no name too', typed.retyped);
      ok(typed.empty === `CSC-ZAP-010127-${tag}` && typed.emptyTitle === `CSC-KAPOW-010127-${tag}`,
        'an empty name line falls back to the title, with the same code (made once for the design)', `${typed.empty}, ${typed.emptyTitle}`);

      /* The studio keeps the title (or the sheet's Barcode cell, set by compose). */
      const sb = await openStudio(browser, server.origin);
      const studioCode = await sb.page.evaluate(() => {
        const H = window.__cscStudio;
        H.setText({ title: 'KA-POW!', 'caption-2': '– Olivia & Sam –', 'issue-date': '24 JUL 2026' });
        return H.coverLayout().barcode;
      });
      ok(studioCode === 'CSC-KAPOW-240726', 'the studio is unchanged: CSC-<title>-<date> when the sheet gives no Barcode, no code added', studioCode);

      /* The studio's badge size control: 60-125%, by hand, clamped inside the safe margin. */
      const sized = await sb.page.evaluate(() => {
        const H = window.__cscStudio, box = document.getElementById('badgeSize'), input = document.getElementById('badgeScale');
        const pct = () => document.getElementById('badgePct').textContent;
        const set = (v) => { input.value = String(v); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); return { ...H.coverLayout().furniture.badge, pct: pct() }; };
        const out = { shown: !!box && !box.hidden, min: input.min, max: input.max, autoBefore: H.coverLayout().furniture.badge.auto };
        out.big = set(125); out.low = set(40); out.mid = set(90);
        document.getElementById('badgeBigger').click(); out.plus = { ...H.coverLayout().furniture.badge, pct: pct() };
        document.getElementById('badgeSmaller').click(); document.getElementById('badgeSmaller').click(); out.minus = { ...H.coverLayout().furniture.badge, pct: pct() };
        /* Placed hard into the bottom right corner, then grown: kept whole inside. */
        H.placeFurniture({ badge: { x: 3700, y: 5500, scale: 0.8 } });
        out.corner = H.coverLayout().furniture.badge;
        out.grown = set(125);
        out.saved = H.exportDesign().recipe.furniture.badge;
        return out;
      });
      await sb.context.close();
      const inSafe = (b) => b.x >= SAFE.left && b.y >= SAFE.top && b.x + b.w <= SAFE.right + 1 && b.y + b.h <= SAFE.bottom + 1;
      ok(sized.shown && sized.min === '60' && sized.max === '125', 'the studio shows a badge size control, 60% to 125%', `${sized.min}-${sized.max}`);
      ok(sized.big.scale === 1.25 && sized.big.pct === '125%' && sized.low.scale === 0.6 && sized.low.pct === '60%',
        'it sizes the badge from 60% to 125%, showing the percentage', `${sized.big.pct}, ${sized.low.pct}`);
      ok(sized.autoBefore === true && sized.big.auto === false, 'sizing by hand is placing by hand: the badge stops moving by itself');
      ok(sized.plus.scale === 0.95 && sized.minus.scale === 0.85, 'the + and − buttons step it 5%', `${sized.plus.pct}, ${sized.minus.pct}`);
      ok([sized.big, sized.low, sized.mid, sized.corner, sized.grown].every(inSafe), 'whatever the size, the badge stays inside the safe margin',
        `corner ${sized.corner.x},${sized.corner.y} @${sized.corner.scale}; grown ${sized.grown.x},${sized.grown.y} ${sized.grown.w}x${sized.grown.h}`);
      ok(sized.saved.scale === 1.25 && sized.saved.auto === false && sized.saved.x === sized.grown.x && sized.saved.y === sized.grown.y,
        'and the recipe records it', JSON.stringify(sized.saved));
    }

    /* ─────────────────────────────── 9. hook == controls */
    say('\n9. the hook gives the same recipe as the controls');
    {
      const art = path.join(TMP, 'fixture-cutout.png');
      await fixturePng(art);
      const fields = { 'caption-1': 'This time next year, we\'ll be millionaires!', 'caption-2': '— Del Boy',
        'issue-date': '8 SEP 1981', 'issue-number': '31', title: 'KA-POW!', masthead: 'EXCLUSIVE COLLECTORS EDITION',
        'page-count': 'PAGE SPECIAL', launch: '', price: '4.99' };
      const ZOOM = 1.25;

      /* The controls. */
      const ui = await openStudio(browser, server.origin, { path: '/admin/studio/?t=cover&dev' });
      await ui.context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.origin });
      const url = server.offer(art);
      const before = server.stored.size;
      await ui.page.evaluate(async (u) => {
        const blob = await (await fetch(u)).blob();
        const dt = new DataTransfer();
        dt.items.add(new File([blob], 'fixture-cutout.png', { type: 'image/png' }));
        const hit = document.querySelector('#csc-builder-root svg .hit');
        hit.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
      }, url);
      const t0 = Date.now();
      while (server.stored.size === before && Date.now() - t0 < 30000) await new Promise((r) => setTimeout(r, 100));
      await ui.page.waitForFunction(() => document.querySelector('image[data-panel="art"]')?.getAttribute('opacity') === '1');
      /* The day box is not typed (it shows the issue date's day), so the
         issue-number input is not on the page; the hook ignores it too. */
      const shownInputs = await ui.page.$$eval('[id^="tx-"]', (els) => els.map((e) => e.id.slice(3)));
      for (const [id, v] of Object.entries(fields)) if (shownInputs.includes(id)) await ui.page.fill(`#tx-${id}`, v, { force: true });
      await ui.page.$eval('#sampleArt', (el) => el.click());
      await ui.page.$eval('#copy', (el) => { el.hidden = false; el.click(); });
      await ui.page.waitForTimeout(300);
      const viaControls = JSON.parse(await ui.page.evaluate(() => navigator.clipboard.readText()));
      await ui.context.close();

      /* The hook, on a fresh page. */
      const hk = await openStudio(browser, server.origin);
      const viaHook = await hk.page.evaluate(async ({ u, fields, z }) => {
        const H = window.__cscStudio;
        H.template('cover');
        const blob = await (await fetch(u)).blob();
        /* The drop places the art and the furniture (the Classic layout);
           neither path touches the zoom, so the automatic placement itself
           is part of what is compared. */
        const placed = await H.placeFile('art', new File([blob], 'fixture-cutout.png', { type: 'image/png' }));
        H.setText(fields);
        H.sampleColours();
        return { placed, recipe: H.exportDesign().recipe };
      }, { u: server.offer(art), fields, z: ZOOM });
      await hk.context.close();

      ok(viaHook.placed.variant === 'cutout', 'the drop path took the fixture as a cut-out', viaHook.placed.variant);
      ok(server.stored.has(viaHook.recipe.panels[0].rawKey), 'placeFile resolved after the (stub) upload, with its key',
        viaHook.recipe.panels[0].rawKey);
      const strip = (r) => JSON.stringify({ ...r, panels: r.panels.map((p) => ({ ...p, rawKey: p.rawKey ? '<key>' : null })) });
      const a = strip(viaControls), b = strip(viaHook.recipe);
      ok(a === b, 'recipe via the hook === recipe via the controls (upload key aside)',
        a === b ? `${a.length} chars, svg included` : firstDiff(a, b));
      ok(!shownInputs.includes('issue-number') && shownInputs.includes('issue-date'), 'the issue number has no input; the issue date does', shownInputs.join(','));
      {
        const svgH = viaHook.recipe.svg || '';
        const tsp = (v) => new RegExp(`<tspan[^>]*>${v}</tspan>`).test(svgH);
        ok(viaHook.recipe.text.find((t) => t.id === 'issue-date').value === '8 SEP 1981' && (!svgH || (tsp('8') && tsp('SEP') && tsp('1981'))),
          'the date boxes show the issue date: 8, then SEP over 1981');
      }
      ok(viaHook.recipe.text.find((t) => t.id === 'launch').value === '', 'an empty cell empties the field');
      ok(viaHook.recipe.text.find((t) => t.id === 'publisher').value === viaControls.text.find((t) => t.id === 'publisher').value,
        'publisher is left as the template has it');
      ok(viaHook.recipe.background.artColours.join() !== coverPaletteList().join(), 'colours were taken from the cut-out',
        viaHook.recipe.background.artColours.join(' '));

      /* The automatic fit, through the page. */
      const auto = await openStudio(browser, server.origin);
      const fitted = await auto.page.evaluate(async (u) => {
        const H = window.__cscStudio;
        const blob = await (await fetch(u)).blob();
        await H.placeFile('art', new File([blob], 'fixture-cutout.png', { type: 'image/png' }));
        return H.fitSubject('art');
      }, server.offer(art));
      await auto.context.close();
      ok(Math.abs(fitted.fit.achieved.top - COVER_SUBJECT_FIT.top) < 12 && fitted.fit.achieved.bottom > 5800,
        'fitSubject() with no numbers puts the head at the target and bleeds the bottom',
        `zoom ${fitted.zoom}, top ${fitted.fit.achieved.top.toFixed(0)}, bottom ${fitted.fit.achieved.bottom.toFixed(0)}`);
      ok(fitted.zoom === fitted.fit.zoom && fitted.offsetY === fitted.fit.oy, 'layout() kept the fitted numbers (no clamp)');

      /* ───── 9c. the Classic layout through the page ─────
         The fixture's head is an ellipse at (470, 330) with radii 150 x 180;
         as YuNet would box it, with eye landmarks. */
      const FACE = { x: 330, y: 170, w: 280, h: 330, landmarks: { rightEye: [420, 300], leftEye: [520, 300], mouthRight: [430, 420], mouthLeft: [510, 420] } };
      const cl = await openStudio(browser, server.origin);
      const classic = await cl.page.evaluate(async ({ u, face, fields }) => {
        const H = window.__cscStudio;
        const blob = await (await fetch(u)).blob();
        await H.placeFile('art', new File([blob], 'fixture-cutout.png', { type: 'image/png' }));
        H.setText(fields);
        await document.fonts.ready;
        const auto = H.fitSubject('art', { faces: [face] });
        const autoLayout = H.coverLayout();
        const autoScene = H.exportDesign();
        const over = H.fitSubject('art', { faces: [face], furniture: { badge: { x: 300, y: 4000, scale: 0.8 }, caption: { x: 400, y: 5150 }, barcode: { x: 3400, y: 4700 } } });
        const overLayout = H.coverLayout();
        const coded = H.setBarcode('CSC-TEST-123');
        const codedScene = H.exportDesign();
        return { auto, autoLayout, autoScene, over, overLayout, coded, codedScene };
      }, { u: server.offer(art), face: FACE, fields });
      await cl.context.close();
      const { auto: cAuto, autoLayout } = classic;
      const img = cAuto.image, k = img.w / 900;
      ok(cAuto.status === 'auto' && img.w >= 4199.5 && img.x <= 0.5 && img.x + img.w >= 4199.5,
        'the cut-out is at least full width and covers the cover side to side', `x ${Math.round(img.x)}, w ${Math.round(img.w)}, ${cAuto.artScale}x`);
      const tp = autoLayout.title, lowAt = (x) => tp[3].y + (x - tp[3].x) * (tp[2].y - tp[3].y) / (tp[2].x - tp[3].x);
      const eyes = img.y + (300 - 0.04 * 330) * k;
      const fx0 = img.x + 330 * k, fx1 = img.x + 610 * k;
      ok(eyes >= Math.max(lowAt(fx0), lowAt(fx1)), 'the face (eyes to chin) is below the title as drawn', `eyes y ${Math.round(eyes)}, title bottom ${Math.round(Math.max(lowAt(fx0), lowAt(fx1)))}`);
      const headTop = img.y + 150 * k;
      ok(headTop < Math.max(lowAt(fx0), lowAt(fx1)), 'and the head tucks under the title', `head top y ${Math.round(headTop)}`);
      const fr = autoLayout.furniture, rects = ['badge', 'caption', 'barcode'].map((id) => ({ id, ...fr[id] }));
      const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
      /* The protected face: the ellipse in the face box, from the eye line round the chin, plus 3% of the width. */
      const m = 0.03 * 4200, ecx = (fx0 + fx1) / 2, ecy = img.y + 335 * k, ea = 140 * k, eb = 165 * k;
      const facePoly = [];
      for (let i = 0; i <= 48; i++) { const t = Math.asin(Math.max(-1, Math.min(1, (eyes - ecy) / eb))); const a = t + (Math.PI - 2 * t) * i / 48; facePoly.push([ecx + ea * Math.cos(a), ecy + eb * Math.sin(a)]); }
      ok(rects.every((r) => rectPolyDistance(r, facePoly) >= m - 2), 'no piece within the margin of the face', rects.map((r) => `${r.id} ${r.x},${r.y} (${Math.round(rectPolyDistance(r, facePoly))})`).join('; '));
      ok(rects.every((r) => r.x >= SAFE.left - 1 && r.y >= SAFE.top - 1 && r.x + r.w <= SAFE.right + 1 && r.y + r.h <= SAFE.bottom + 1), 'all inside the safe margin');
      {
        const tag = (classic.autoScene.svg.match(/<g[^>]*data-role="badge"[^>]*>/) || [''])[0];
        const tr = tag.match(/translate\(([-\d.]+)[ ,]+([-\d.]+)\)/) || [];
        ok(tr.length && Number.isInteger(+tr[1]) && Number.isInteger(+tr[2]) && +tr[1] === fr.badge.x && +tr[2] === fr.badge.y,
          'the badge is drawn in whole units, where the recipe says (a reopened design comes back exactly)', tr.length ? `${tr[1]}, ${tr[2]}` : 'badge transform not found');
      }
      ok(!hit(rects[0], rects[1]) && !hit(rects[0], rects[2]) && !hit(rects[1], rects[2]), 'none overlapping');
      const o = classic.overLayout.furniture;
      ok(o.badge.x === 300 && o.badge.y === 4000 && o.badge.scale === 0.8 && o.caption.x === 400 && o.caption.y === 5150 && o.barcode.x === 3400 && o.barcode.y === 4700,
        'the sheet\'s overrides win', JSON.stringify(o));
      const svg = classic.autoScene.svg, rec = classic.autoScene.recipe;
      ok(/data-role="masthead-bar"/.test(svg) && !/\{\{OVERLAY\}\}/.test(svg) && !/\{\{LOGO\}\}/.test(svg), 'the scene has the vector bar and no overlay or customer logo');
      ok(['panel', 'stamp', 'logo-stamp', 'badge', 'barcode-label'].every((n) => svg.includes(`{{PART:${n}}}`)), 'and the five fixed parts as tokens');
      const titleEl = (svg.match(/<text[^>]*font-family="Bangers"[^>]*>/g) || []);
      ok(titleEl.length >= 2 && /data-role="title-halo"/.test(svg), 'the title is Bangers, with its white outer outline', `${titleEl.length} Bangers element(s)`);
      const mast = svg.match(/<text[^>]*font-size="([\d.]+)"[^>]*style="[^"]*stroke-width: ([\d.]+)px[^"]*"[^>]*>(?:(?!<\/text>).)*EXCLUSIVE/);
      ok(mast && Math.abs(Number(mast[2]) / Number(mast[1]) - 0.23) < 0.01, 'EXCLUSIVE COLLECTORS EDITION carries a 23% key line', mast ? `${mast[2]} at ${mast[1]}` : 'not found');
      ok(rec.layout === 'classic-2' && rec.furniture && rec.furniture.barcode.encoded === 'CSC-KAPOW-080981',
        'the recipe records the layout, the furniture and the barcode text (title and issue date by default)', rec.furniture && rec.furniture.barcode.encoded);
      ok(classic.coded === 'CSC-TEST-123' && classic.codedScene.recipe.furniture.barcode.text === 'CSC-TEST-123', 'setBarcode overrides it');
      ok(/data-role="panel-extension"/.test(svg), 'the 92 panel runs up into the wrap (the vector extension)');
      ok(svg.includes('>\u2013 Del Boy \u2013<') && !svg.includes('\u2014 Del Boy'), 'the name line is "– Del Boy –": the sheet\'s em dash replaced, never doubled');
      const tsp = (v) => new RegExp(`<tspan[^>]*>${v}</tspan>`).test(svg);
      ok(tsp('8') && tsp('SEP') && tsp('1981') && !tsp('31'), 'the date boxes show 8, then SEP over 1981 -- no "31"');
      const capEls = svg.match(/<text[^>]*>(?:(?!<\/text>).)*(?:millionaires|Del Boy)(?:(?!<\/text>).)*<\/text>/g) || [];
      ok(capEls.length === 2 && capEls.every((e) => /fill: rgb\(255, 255, 255\)|fill: #FFFFFF|fill:#FFFFFF/i.test(e) && /stroke: rgb\(0, 0, 0\)|stroke: #000000/i.test(e)),
        'both caption lines white with a black key line', capEls.map((e) => (e.match(/style="([^"]*)"/) || [])[1]).join(' | '));

      /* ───── 9d. the full-bleed cover on the same furniture ───── */
      const fbp = await openStudio(browser, server.origin);
      const fb = await fbp.page.evaluate(async ({ u, face, fields }) => {
        const H = window.__cscStudio;
        H.template('cover-fullbleed');
        const blob = await (await fetch(u)).blob();
        await H.placeFile('art', new File([blob], 'fixture-picture.png', { type: 'image/png' }));
        H.setText(fields);
        await document.fonts.ready;
        const fit = H.fitSubject('art', { faces: [face] });
        return { fit, layout: H.coverLayout(), scene: H.exportDesign() };
      }, { u: server.offer(art), face: FACE, fields });
      await fbp.context.close();
      const fsvg = fb.scene.svg, fi = fb.fit.image;
      ok(/data-role="masthead-bar"/.test(fsvg) && /data-role="panel-extension"/.test(fsvg) && !/\{\{OVERLAY\}\}/.test(fsvg) && !/\{\{LOGO\}\}/.test(fsvg)
        && ['panel', 'stamp', 'logo-stamp', 'badge', 'barcode-label'].every((n) => fsvg.includes(`{{PART:${n}}}`)),
      'full bleed: the split masthead, the panel extension, the stamp with the CSC logo, the badge and the barcode; no overlay');
      ok(/font-family="Bangers"/.test(fsvg) && fsvg.includes('>\u2013 Del Boy \u2013<') && /<tspan[^>]*>SEP<\/tspan>/.test(fsvg), 'KA-POW! in Bangers, the caption treatment and the date boxes');
      ok(fi.x <= 0.5 && fi.y <= 0.5 && fi.x + fi.w >= 4199.5 && fi.y + fi.h >= 5799.5, 'the picture covers the canvas', JSON.stringify(fi));
      const ff = fb.layout.furniture, frs = ['badge', 'caption', 'barcode'].map((id) => ({ id, ...ff[id] }));
      ok(frs.every((r) => r.x >= SAFE.left - 1 && r.x + r.w <= SAFE.right + 1 && r.y + r.h <= SAFE.bottom + 1), 'its furniture inside the margins');
      ok(fb.scene.recipe.layout === 'fullbleed-2' && Array.isArray(fb.fit.colours) && fb.fit.colours.length === 2, 'the recipe records the layout; the caption boxes took two colours from the picture', JSON.stringify(fb.fit.colours));
      ok(['picture', 'palette'].includes(fb.fit.colourSource) && fb.fit.colours.every((c) => /^#[0-9a-f]{6}$/i.test(c)),
        'the full bleed says where its caption colours came from (the picture\'s vivid pair, or the palette)', fb.fit.colourSource);
      /* The scene as the press gets it, at the smallest poster (12 in tall at
         300 dpi), and the barcode scanned off the pixels. */
      const png = await renderPreview({ svg: classic.codedScene.svg, recipe: classic.codedScene.recipe, origin: server.origin,
        imageBytes: { art: { mime: 'image/png', buffer: fs.readFileSync(art) } }, tall: 3600 });
      const raw = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      const vb = classic.codedScene.svg.match(/viewBox="([^"]+)"/)[1].split(/\s+/).map(Number);
      const sc = raw.info.height / vb[3], bc = classic.overLayout.furniture.barcode;
      const col = Math.round((bc.x + 186 + 115 - vb[0]) * sc);
      const line = [];
      for (let y = Math.round((bc.y + BARCODE_BOX.h - vb[1]) * sc); y >= Math.round((bc.y - vb[1]) * sc); y--) line.push(raw.data[(y * raw.info.width + col) * 3]);
      let scanned = null; try { scanned = decodeScanline(line); } catch (e) { scanned = e.message; }
      ok(scanned === 'CSC-TEST-123', 'rendered through the print renderer at 12 in / 300 dpi, the barcode scans', scanned);

      /* KA-POW! wears a caption box's colour: the bottom box's by default,
         following every colour change; a box picked by hand stays picked. */
      const tc = await openStudio(browser, server.origin);
      const follow = await tc.page.evaluate(() => {
        const H = window.__cscStudio;
        const title = () => H.exportDesign().recipe.text.find((t) => t.id === 'title');
        const caps = () => H.coverLayout().captionColours;
        const out = {};
        out.fresh = { title: title(), caps: caps() };
        H.setBg(['#00aeef', '#8a2be2']);
        out.afterBurst = { title: title(), caps: caps() };
        out.viaHook = H.textColours('title', { colours: [caps().top] });
        out.hookRecipe = H.exportDesign().recipe;
        H.setBg(['#ff1039', '#daff11']);
        out.pickedThenBurst = { title: title(), caps: caps() };
        let refused = null; try { H.textColours('title', { colours: ['#123456'] }); } catch (e) { refused = e.message; }
        out.refused = refused;
        const fld = document.querySelector('#tx-title').closest('.b-fld');
        out.inputs = fld.querySelectorAll('.b-fld-top input[type="color"]').length;
        out.buttons = [...fld.querySelectorAll('.b-fld-top button')].map((x) => x.id);
        /* A caption box's colour changed by hand: the title follows that box too. */
        const top = document.getElementById('boxfill-caption-0');
        top.value = '#336699'; top.dispatchEvent(new Event('input', { bubbles: true }));
        out.handFill = { title: title(), caps: caps() };
        return out;
      });
      await tc.context.close();
      const tm = await openStudio(browser, server.origin);
      const viaButton = await tm.page.evaluate(() => {
        const H = window.__cscStudio;
        H.setBg(['#00aeef', '#8a2be2']);
        document.getElementById('titlebox-top').click();
        return H.exportDesign().recipe;
      });
      await tm.context.close();
      const lc = (v) => String(v).toLowerCase();
      ok(lc(follow.fresh.title.colours[0]) === lc(follow.fresh.caps.bottom) && follow.fresh.title.follow === 'bottom' && follow.fresh.title.keyLine === '#000000',
        'a new cover\'s title is the bottom caption box\'s colour, black key line', `${follow.fresh.title.colours[0]} = ${follow.fresh.caps.bottom}`);
      ok(lc(follow.afterBurst.title.colours[0]) === lc(follow.afterBurst.caps.bottom) && lc(follow.afterBurst.caps.bottom) === '#00aeef',
        'the burst changes: the title follows the bottom box (the left burst colour)', follow.afterBurst.title.colours[0]);
      ok(follow.viaHook.follow === 'top' && lc(follow.pickedThenBurst.title.colours[0]) === lc(follow.pickedThenBurst.caps.top),
        'picked by hand (top box), it stays on the top box as the colours change', `${follow.pickedThenBurst.title.colours[0]} = top ${follow.pickedThenBurst.caps.top}`);
      ok(/one of the caption colours/.test(follow.refused || ''), 'a colour that is neither caption colour is refused', follow.refused);
      ok(follow.inputs === 0 && follow.buttons.join() === 'titlebox-top,titlebox-bottom', 'the title colour control offers just the two caption colours', follow.buttons.join(', '));
      ok(lc(follow.handFill.title.colours[0]) === '#336699', 'a caption box recoloured by hand carries the title with it', follow.handFill.title.colours[0]);
      const recipeDiff = [];
      const walk = (x, y, at) => {
        if (JSON.stringify(x) === JSON.stringify(y)) return;
        if (x && y && typeof x === 'object' && typeof y === 'object') {
          for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) walk(x[k], y[k], `${at}.${k}`);
        } else recipeDiff.push(`${at}: ${JSON.stringify(x)} vs ${JSON.stringify(y)}`);
      };
      walk(follow.hookRecipe, viaButton, 'recipe');
      ok(!recipeDiff.length, 'textColours does exactly what the top-box button does (whole recipe)', recipeDiff.slice(0, 6).join('; '));
    }

    /* ─────────────────────────────── 10. save guards */
    say('\n10. --save refuses unapproved rows; --dry-run sends nothing');
    {
      const artRoot = path.join(TMP, 'covers');
      fs.mkdirSync(path.join(artRoot, 'Fixture One'), { recursive: true });
      fs.mkdirSync(path.join(artRoot, 'Fixture Two'), { recursive: true });
      await fixturePng(path.join(artRoot, 'Fixture One', 'one-cutout.png'));
      await fixturePng(path.join(artRoot, 'Fixture Two', 'two-cutout.png'));
      const df = detectFace(path.join(artRoot, 'Fixture One', 'one-cutout.png'));
      ok(Array.isArray(df.faces), 'face.py runs through python and OpenCV YuNet', `${df.faces.length} face(s) on the drawn fixture`);
      const head = 'Cover,Status,Approved,Caption 1,Caption 2,Issue date,Notes / to check,Artwork in folder,Title,'
        + 'Masthead,Issue no.,Page count,Launch,Price,Burst colour,Slug,Product ID';
      const csv = path.join(TMP, 'sheet.csv');
      fs.writeFileSync(csv, [head,
        'Fixture One,Art ready,TRUE,"Hello, world",— Me,\'1 JAN 2000,,one-cutout.png (cutout only),KA-POW!,EXCLUSIVE,\'7,PAGE SPECIAL,LAUNCH,\'4.99,auto,fixture-one,PRODUCT1',
        'Fixture Two,Art ready,FALSE,Nope,,,,two-cutout.png,KA-POW!,EXCLUSIVE,8,PAGE SPECIAL,LAUNCH,4.99,#336699,fixture-two,PRODUCT2',
      ].join('\n'));

      /* Every fetch the Node side makes, outside 127.0.0.1, is a send. */
      const realFetch = globalThis.fetch;
      const outside = [];
      globalThis.fetch = (u, init) => {
        const s = String(u && u.url ? u.url : u);
        if (!/^http:\/\/127\.0\.0\.1:/.test(s)) { outside.push(`${(init && init.method) || 'GET'} ${s}`); throw new Error('network is off in this test'); }
        return realFetch(u, init);
      };
      const spy = [];
      const fetchImpl = async (...a) => { spy.push(String(a[0])); throw new Error('nothing may be sent'); };
      const quiet = () => {};
      const findFace = () => ({ face: { x: 330, y: 170, w: 280, h: 330, score: 0.9 }, faces: [{}] });
      /* A dry run reads Sanity (the target's details, the duplicate check) and
         writes nothing; this stub has no write method at all. */
      const reads = [];
      const readOnly = {
        getDocument: async (id) => { reads.push(id); return id === 'PRODUCT1' ? { _id: 'PRODUCT1', title: 'Fixture One', slug: { current: 'fixture-one' }, category: 'comic-book-covers' } : null; },
        products: async () => { reads.push('products'); return []; },
      };
      try {
        const dry = await main(['--csv', csv, '--art-root', artRoot, '--out', path.join(TMP, 'out-dry', 'run1'),
          '--save', '--dry-run'], { log: quiet, fetchImpl, findFace, sanity: readOnly });
        const one = dry.rows.find((r) => r.slug === 'fixture-one'), two = dry.rows.find((r) => r.slug === 'fixture-two');
        ok(one.result === 'ok' && one.wouldSend && one.wouldSend.productId === 'PRODUCT1', 'dry run: the approved row is built and reported',
          one.result === 'ok' ? `upload ${one.wouldSend.uploads[0].bytes} bytes, title "${one.wouldSend.title}"` : one.detail);
        ok(one.wouldSend.text['issue-date'] === '1 JAN 2000' && one.wouldSend.text['caption-1'] === 'Hello, world',
          'with the recipe text fields as they would go', JSON.stringify(one.wouldSend.text['caption-1']));
        ok(two.result === 'skipped' && /not approved/.test(two.detail), 'dry run: the unapproved row is refused', two.detail);
        ok(spy.length === 0 && outside.length === 0, 'dry run: nothing sent', `${spy.length + outside.length} request(s)`);
        ok(dry.apiCalls.every((c) => c.url === '/api/studio-upload'), 'the page only ever reached the local upload stub',
          [...new Set(dry.apiCalls.map((c) => c.url))].join(','));
        ok(fs.existsSync(path.join(TMP, 'out-dry', 'run1', 'fixture-one.png'))
          && fs.existsSync(path.join(TMP, 'out-dry', 'run1', 'contact-sheet.jpg')), 'and still writes the preview and the contact sheet');

        /* A live --save over a sheet with nothing approved runs nothing. */
        const unapproved = path.join(TMP, 'sheet-unapproved.csv');
        fs.writeFileSync(unapproved, fs.readFileSync(csv, 'utf8').replace(',TRUE,', ',FALSE,'));
        process.env.CSC_INTERNAL_SECRET = process.env.CSC_INTERNAL_SECRET || 'test-only';
        const sanity = { getDocument: async () => { spy.push('sanity'); return null; } };
        const live = await main(['--csv', unapproved, '--art-root', artRoot, '--out', path.join(TMP, 'out-live', 'run1'),
          '--save'], { log: quiet, fetchImpl, sanity, findFace });
        ok(live.rows.every((r) => r.result === 'skipped' && /not approved/.test(r.detail)), '--save: every unapproved row is refused',
          live.rows.map((r) => `${r.slug}:${r.result}`).join(' '));
        ok(spy.length === 0 && outside.length === 0 && live.apiCalls.length === 0, '--save: and nothing was sent or read',
          `${spy.length + outside.length + live.apiCalls.length}`);

        /* Padding, end to end, through main(): a tall cut-out whose (stubbed)
           face is too big at zoom 1, once as the sheet leaves it and once
           with Zoom / OffsetX / OffsetY filled in. */
        const tallDir = path.join(artRoot, 'Tall One');
        fs.mkdirSync(tallDir, { recursive: true });
        const tall = path.join(tallDir, 'tall-cutout.png');
        await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="900" height="3000">
          <ellipse cx="450" cy="600" rx="300" ry="600" fill="#e8b48a"/>
          <path d="M60 3000 L140 1150 Q450 1000 760 1150 L840 3000 Z" fill="#c53030"/></svg>`)).png().toFile(tall);
        const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
        const before = sha(tall);
        const tallCsv = path.join(TMP, 'sheet-tall.csv');
        fs.writeFileSync(tallCsv, [`${head},Title colour,Zoom,OffsetX,OffsetY`,
          'Tall One,Art ready,FALSE,Cap,,,,tall-cutout.png,KA-POW!,EXCLUSIVE,1,PAGE SPECIAL,LAUNCH,4.99,auto,tall-one,P1,auto,,,',
          'Tall One,Art ready,FALSE,Cap,,,,tall-cutout.png,KA-POW!,EXCLUSIVE,1,PAGE SPECIAL,LAUNCH,4.99,auto,tall-two,P2,auto,1.3,0,0',
        ].join('\n'));
        const outT = path.join(TMP, 'out-tall', 'run1');
        const tallRun = await main(['--csv', tallCsv, '--art-root', artRoot, '--out', outT],
          { log: quiet, fetchImpl, findFace: () => ({ face: { x: 150, y: 0, w: 600, h: 1200, score: 0.9 }, faces: [{}] }) });
        const t1 = tallRun.rows.find((r) => r.slug === 'tall-one'), t2 = tallRun.rows.find((r) => r.slug === 'tall-two');
        /* No padded copy any more (since the Classic layout, a3af5b1): the
           layout sizes the cut-out against the title itself, so a face too
           big at zoom 1 is fitted from the original file. */
        ok(t1.result === 'ok' && t1.padding === null && !fs.existsSync(path.join(outT, 'padded')),
          'main(): a tall cut-out is laid out from the original, with no padded copy', `${t1.result} ${t1.placement}`);
        ok(t1.uploads.art.name === path.basename(tall) || /tall-cutout/.test(t1.uploads.art.name), 'and the original is what was dropped', t1.uploads.art.name);
        ok(sha(tall) === before, 'the original file is unchanged');
        ok(t1.bleed && t1.bleed.ok, 'its cut bottom runs past the trim', JSON.stringify(t1.bleed && t1.bleed.short));
        ok(t2.padding === null && t2.placement === 'override', 'Zoom / OffsetX / OffsetY filled: used as given', `${t2.placement}`);
        ok(t1.burst.mode === 'auto' && !t1.burst.pair.includes('#00b140'), 'auto burst never picks green', t1.burst.names.join('/'));

        /* ─────────────────────────────── 11. create mode, through main() */
        say('\n11. blank Product ID: CREATE (dry run, live against stubs, ids file honoured), duplicates refused');
        for (const name of ['Frida Kahlo', 'Bob Marley']) {
          fs.mkdirSync(path.join(artRoot, name), { recursive: true });
          await fixturePng(path.join(artRoot, name, 'one-cutout.png'));
        }
        const cdir = fs.mkdtempSync(path.join(TMP, 'create-'));
        const ccsv = path.join(cdir, 'Cover Sheet.csv');
        fs.writeFileSync(ccsv, [`${head},Description,SEO title,SEO description`,
          'Frida Kahlo,Art ready,TRUE,Cap,— Frida,,,one-cutout.png,KA-POW!,EXCLUSIVE,1,PAGE SPECIAL,LAUNCH,4.99,auto,frida-kahlo,,Painted by hand.,,',
          'Bob Marley,Art ready,TRUE,Cap,,,,one-cutout.png,KA-POW!,EXCLUSIVE,1,PAGE SPECIAL,LAUNCH,4.99,auto,bob-marley-new,,,,',
          'Fixture One,Art ready,TRUE,Cap,,,,one-cutout.png,KA-POW!,EXCLUSIVE,1,PAGE SPECIAL,LAUNCH,4.99,auto,fixture-one,PRODUCT1,,,',
        ].join('\n'));
        const idsPath = path.join(cdir, 'Cover Sheet.ids.csv');

        /* One fake catalogue for every run: documents gain a history entry, a
           listing and a print file each time studio-save is "called". */
        const catalogue = [
          { _id: 'C1', title: 'Bob Marley', slug: 'bob-marley-cover', category: 'comic-book-covers', sortOrder: 6 },
          { _id: 'I1', title: 'Frida Kahlo', slug: 'frida-kahlo-icon', category: 'comic-book-icons' },
          { _id: 'PRODUCT1', title: 'Fixture One', slug: 'fixture-one', category: 'comic-book-covers', sortOrder: 9 },
        ];
        const version = new Map([['PRODUCT1', 0]]);
        const docFor = (id) => {
          const v = version.get(id);
          if (v === undefined) return null;
          const p = catalogue.find((c) => c._id === id) || { title: id };
          return { _id: id, title: p.title, slug: { current: p.slug }, category: p.category,
            artworkHistory: Array.from({ length: v }, (_, k) => ({ _key: `h${k}`, sceneId: id })),
            images: v ? [{ _key: 'listing', asset: { _ref: `L${v}` } }] : [], printFile: v ? { asset: { _ref: `F${v}` } } : undefined };
        };
        const patches = [];
        const fakeSanity = {
          getDocument: async (id) => docFor(String(id).replace(/^drafts\./, '')),
          products: async () => catalogue.slice(),
          patchDraft: async (id, ops) => { patches.push({ id, ops }); },
        };
        const posts = [];
        const stubFetch = async (url, init) => {
          const u = String(url);
          if (!u.endsWith('/api/studio-save')) throw new Error(`unexpected ${u}`);
          const f = Object.fromEntries([...init.body.entries()].map(([k, v]) => [k, String(v)]));
          posts.push(f);
          const r = (b) => ({ status: 200, ok: true, text: async () => JSON.stringify(b) });
          if (f.productId) {
            version.set(f.productId, (version.get(f.productId) || 0) + 1);
            return r({ ok: true, mode: 'replace', id: f.productId, docId: `drafts.${f.productId}`, wrote: 'updated the draft' });
          }
          const id = 'studio-' + 'c'.repeat(24);
          version.set(id, 1);
          catalogue.push({ _id: `drafts.${id}`, title: f.title, slug: 'frida-kahlo', category: 'comic-book-covers' });
          return r({ ok: true, mode: 'create', id, docId: `drafts.${id}`, title: f.title, category: 'comic-book-covers', wrote: 'created a new draft product' });
        };

        const lines = [];
        const capture = (s) => lines.push(String(s));
        const cdry = await main(['--csv', ccsv, '--art-root', artRoot, '--out', path.join(cdir, 'out', 'dry'), '--save', '--dry-run'],
          { log: capture, fetchImpl: stubFetch, findFace, sanity: { getDocument: fakeSanity.getDocument, products: fakeSanity.products } });
        const [fk, bm, f1] = ['frida-kahlo', 'bob-marley-new', 'fixture-one'].map((s) => cdry.rows.find((r) => r.slug === s));
        const out = lines.join('\n');
        ok(fk.result === 'ok' && fk.mode === 'create' && fk.wouldSend.create.slug === 'frida-kahlo-cover' && fk.wouldSend.productId === null,
          'dry run: blank Product ID is a CREATE, slug frida-kahlo-cover (an icon has the name)', fk.detail);
        ok(/CREATE {3}frida-kahlo — title "Frida Kahlo" {2}slug frida-kahlo-cover {2}category comic-book-covers/.test(out)
          && /duplicate check: no duplicate; "Frida Kahlo" exists as frida-kahlo-icon/.test(out),
          'dry run prints CREATE, title, slug, category and the duplicate check');
        ok(/slug frida-kahlo -> frida-kahlo-cover/.test(out) && /setIfMissing +description/.test(out) === false
          && /set +description +"Painted by hand\." +\[sheet\]/.test(out) && /setIfMissing +seo\.metaTitle +"Frida Kahlo \| Comic Cover Art UK" +\[template\]/.test(out),
          'and the slug patch and the copy patch, each value with its source');
        ok(/studio-save sets: title=Frida Kahlo {2}slug=frida-kahlo {2}category=comic-book-covers {2}isPersonalised=false/.test(out),
          'and exactly what studio-save itself sets');
        ok(bm.result === 'refused' && bm.mode === 'create' && /refused, not created: comic-book-covers already has this title/.test(bm.detail)
          && /Replace with Product ID C1/.test(bm.detail), 'a blank-ID row whose title exists is refused and pointed at the Replace', bm.detail);
        ok(f1.result === 'ok' && f1.mode === 'replace' && /REPLACE {2}fixture-one — "Fixture One" {2}slug fixture-one/.test(out), 'a filled Product ID is a REPLACE');
        ok(posts.length === 0 && patches.length === 0 && !fs.existsSync(idsPath), 'dry run: nothing posted, nothing patched, no ids file');

        /* LIVE, against a fake site (studio-upload) and stubbed studio-save and Sanity. */
        process.env.CSC_INTERNAL_SECRET = 'test-only';
        const fakeSite = await startServer({ mode: 'stub', secret: 'test-only' });
        try {
          const live1 = await main(['--csv', ccsv, '--art-root', artRoot, '--out', path.join(cdir, 'out', 'live1'), '--save', '--site', fakeSite.origin],
            { log: quiet, fetchImpl: stubFetch, findFace, sanity: fakeSanity });
          const [lf, lb, l1] = ['frida-kahlo', 'bob-marley-new', 'fixture-one'].map((s) => live1.rows.find((r) => r.slug === s));
          const createPost = posts.find((p) => !p.productId);
          ok(lf.result === 'ok' && lf.created && lf.created.id === 'studio-' + 'c'.repeat(24), 'live: the new subject was created', lf.detail);
          ok(createPost && createPost.title === 'Frida Kahlo' && Object.keys(createPost).join() === 'title,sceneSvg,recipe,upload:art',
            'live: POSTed exactly as Save as product does', createPost && Object.keys(createPost).join());
          ok(readIds(idsPath).get('frida-kahlo')?.id === lf.created.id, 'the new id is in Cover Sheet.ids.csv beside the sheet');
          const runLog = JSON.parse(fs.readFileSync(live1.runFile, 'utf8'));
          ok(runLog.rows.find((r) => r.slug === 'frida-kahlo').created.id === lf.created.id, 'and in the run log');
          ok(patches.length === 2 && patches.every((p) => p.id === `drafts.${lf.created.id}`), 'two patches, both on the new DRAFT',
            patches.map((p) => p.id).join(' '));
          ok(JSON.stringify(patches[0].ops) === '[{"set":{"slug":{"_type":"slug","current":"frida-kahlo-cover"}}}]', 'first the -cover slug');
          const copyOps = patches[1].ops;
          ok(copyOps.at(-1).set && copyOps.at(-1).set.description === 'Painted by hand.' && copyOps[1].setIfMissing['seo.metaTitle'] === 'Frida Kahlo | Comic Cover Art UK'
            && copyOps[1].setIfMissing.sortOrder === 10, 'then, after the render, the copy: sheet Description SET, templates and sortOrder setIfMissing');
          ok(lb.result === 'refused' && /refused/.test(lb.detail) && posts.filter((p) => p.title === 'Bob Marley').length === 0, 'live: the duplicate was never sent');
          ok(l1.result === 'ok' && posts.some((p) => p.productId === 'PRODUCT1'), 'live: the REPLACE row replaced as before');
          ok(posts.length === 2, 'two studio-save calls in all', posts.length);

          /* Again: the sheet still has a blank Product ID. Without --force the
             row is done; with it, it is a Replace of the product made above. */
          const live2 = await main(['--csv', ccsv, '--art-root', artRoot, '--out', path.join(cdir, 'out', 'live2'), '--save', '--site', fakeSite.origin,
            '--only', 'frida-kahlo'], { log: quiet, fetchImpl: stubFetch, findFace, sanity: fakeSanity });
          ok(live2.rows[0].result === 'skipped' && /already replaced/.test(live2.rows[0].detail), 'run again: already done, skipped');
          const before3 = posts.length;
          const lines3 = [];
          const live3 = await main(['--csv', ccsv, '--art-root', artRoot, '--out', path.join(cdir, 'out', 'live3'), '--save', '--site', fakeSite.origin,
            '--only', 'frida-kahlo', '--force'], { log: (s) => lines3.push(String(s)), fetchImpl: stubFetch, findFace, sanity: fakeSanity });
          const r3 = live3.rows[0];
          ok(r3.result === 'ok' && r3.mode === 'replace' && !r3.created && posts.length === before3 + 1 && posts.at(-1).productId === lf.created.id,
            'with --force: a REPLACE of the id in the ids file, never a second create', `${r3.mode} ${posts.at(-1).productId}`);
          ok(/Product ID is still blank in the sheet/.test(r3.warning || '') && lines3.some((l) => /WARNING frida-kahlo/.test(l)),
            'and a warning that the sheet\'s Product ID is still blank');
          ok(readIds(idsPath).size === 1 && patches.length === 2, 'ids file unchanged; no copy patch on a replace');
        } finally {
          await fakeSite.close();
        }

        /* ─────────────────────────────── 12. icons, through main() */
        say('\n12. --kind icons: template by orientation, words, colours, boxes moved as a linked drag, refusals');
        const iroot = path.join(TMP, 'icons');
        const opaque = async (file, w, h) => {
          fs.mkdirSync(path.dirname(file), { recursive: true });
          await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
            <rect width="${w}" height="${h}" fill="#3a6ea5"/><ellipse cx="${w / 2}" cy="${h / 3}" rx="${w / 6}" ry="${h / 7}" fill="#e8b48a"/></svg>`))
            .png().toFile(file);
        };
        await opaque(path.join(iroot, 'Under One', 'under.png'), 1200, 1800);
        await opaque(path.join(iroot, 'Clear One', 'clear.png'), 1200, 1800);
        await opaque(path.join(iroot, 'Land One', 'land.png'), 1800, 1200);
        await opaque(path.join(iroot, 'Blank One', 'blank.png'), 1200, 1800);
        const iconHead = 'Subject,Status,Approved,Orientation,Quote,Attribution,Source / notes,Artwork in folder,Quote box colour,Attribution box colour,Zoom,OffsetX,OffsetY,Slug,Product ID';
        const icsv = path.join(TMP, 'icons.csv');
        fs.writeFileSync(icsv, [iconHead,
          'Under One,Art ready,FALSE,portrait,Same words here.,— Someone,,under.png (1200×1800),auto,auto,,,,icon-under,',
          'Clear One,Art ready,FALSE,portrait,Same words here.,— Someone,,clear.png,auto,auto,,,,icon-clear,',
          'Land One,Art ready,FALSE,landscape,Sideways.,— Someone Else,,land.png,palette,#fff200,,,,icon-land,',
          'Blank One,Art ready,FALSE,portrait,,,,blank.png,auto,auto,,,,icon-blank,',
        ].join('\n'));
        /* Faces by file, in each image's own pixels: under the default boxes
           (canvas ~800-1600 x 6100-6900 at 4x), well clear of them, and clear
           on the landscape. */
        const faceFor = (file) => ({
          'under.png': { face: { x: 200, y: 1525, w: 200, h: 200, score: 0.9 }, faces: [{ x: 200, y: 1525, w: 200, h: 200, score: 0.9 }] },
          'clear.png': { face: { x: 450, y: 200, w: 300, h: 360, score: 0.9 }, faces: [{ x: 450, y: 200, w: 300, h: 360, score: 0.9 }] },
          'land.png': { face: { x: 300, y: 150, w: 260, h: 300, score: 0.9 }, faces: [{ x: 300, y: 150, w: 260, h: 300, score: 0.9 }] },
        })[path.basename(file)] || { face: null, faces: [] };
        const iout = path.join(TMP, 'out-icons', 'run1');
        const icons = await main(['--kind', 'icons', '--csv', icsv, '--art-root', iroot, '--out', iout], { log: quiet, fetchImpl, findFace: faceFor });
        const by = (s) => icons.rows.find((r) => r.slug === s);
        const rcp = (s) => JSON.parse(fs.readFileSync(path.join(iout, `${s}.recipe.json`), 'utf8'));
        const [u, c, l, b] = ['icon-under', 'icon-clear', 'icon-land', 'icon-blank'].map(by);
        ok(rcp('icon-under').template === 'icon-portrait' && rcp('icon-land').template === 'icon-landscape', 'orientation picks the template');
        ok(b.result === 'refused' && /Quote is blank/.test(b.detail) && !fs.existsSync(path.join(iout, 'icon-blank.png')), 'a blank quote is refused; nothing is built or printed', b.detail);
        ok(c.result === 'ok' && c.placement === 'clear', 'a face clear of the default boxes: kept as it is', c.detail);
        ok(u.result === 'ok' && u.placement === 'boxes-moved' && (u.boxes.moved.x || u.boxes.moved.y), 'a face under the boxes, no room to pan: the boxes move', u.detail);
        const ru = rcp('icon-under'), rc = rcp('icon-clear');
        const qb = (r) => r.boxes.find((x) => x.id === 'quote').offset, ab = (r) => r.boxes.find((x) => x.id === 'attribution').offset;
        ok(ru.boxesLinked === true && rc.boxesLinked === true, 'recipe: boxesLinked true (a linked drag, as Alan\'s were)');
        ok(Math.abs(qb(rc).x - (-0.333 * 4800)) < 1 && Math.abs(qb(rc).y - 0.803 * 7200) < 1 && qb(rc).x === ab(rc).x && qb(rc).y === ab(rc).y,
          'recipe: the measured default move on both boxes', JSON.stringify(qb(rc)));
        ok(Math.abs(qb(ru).x - qb(rc).x - u.boxes.moved.x) < 1 && Math.abs(qb(ru).y - qb(rc).y - u.boxes.moved.y) < 1 && qb(ru).x === ab(ru).x && qb(ru).y === ab(ru).y,
          'recipe: the extra move recorded on both boxes\' own offsets, together', `${JSON.stringify(qb(ru))} vs ${JSON.stringify(qb(rc))}`);
        const tq = (r) => r.text.find((t) => t.id === 'quote');
        ok(Math.abs(tq(ru).pos.y - tq(rc).pos.y - u.boxes.moved.y) < 1 && Math.abs(tq(ru).pos.x - tq(rc).pos.x - u.boxes.moved.x) < 1 && tq(ru).movesWithBox,
          'and the words moved with their box', `${JSON.stringify(tq(ru).pos)} vs ${JSON.stringify(tq(rc).pos)}`);
        ok(ru.panels[0].transform.zoom === 1 && ru.panels[0].transform.offsetX === 0 && ru.panels[0].transform.offsetY === 0, 'the art was not zoomed or panned');
        /* The fixture is a blue field (#3a6ea5) with a skin-tone ellipse (#e8b48a). */
        const near = (h, want) => [1, 3, 5].every((i) => Math.abs(parseInt(h.slice(i, i + 2), 16) - parseInt(want.slice(i, i + 2), 16)) <= 6);
        ok(near(ru.boxes.find((x) => x.id === 'quote').fillColour, '#3a6ea5') && contrastRatio('#ffffff', ru.boxes.find((x) => x.id === 'attribution').fillColour) >= 3,
          'auto: the artwork\'s own two colours, the stronger (the blue field) on the quote', ru.boxes.map((x) => x.fillColour).join(' '));
        const ta = (r) => r.text.find((t) => t.id === 'attribution');
        ok([tq(ru), ta(ru)].every((t) => t.colours[0] === '#ffffff' && t.keyLine === '#000000'), 'white text, black key line, in both boxes');
        const rl = rcp('icon-land');
        ok(COMIC_PALETTE.some((p) => p.hex === rl.boxes.find((x) => x.id === 'quote').fillColour) && rl.boxes.find((x) => x.id === 'attribution').fillColour === '#fff200'
          && ta(rl).colours[0] === '#ffffff', 'landscape: palette quote box, hex attribution box, white text even on yellow');
        ok(tq(ru).value === 'Same words here.' && ta(ru).value === '— Someone', 'the words are the sheet\'s');
        {
          /* Display only: the recipe keeps the sheet's "— Someone", the picture shows "– Someone –". */
          const shows = [['icon-under', 'Someone'], ['icon-land', 'Someone Else']].map(([s, who]) => {
            const t = fs.readFileSync(path.join(iout, `${s}.scene.svg`), 'utf8');
            return t.includes(`\u2013 ${who} \u2013`) && !t.includes(`\u2014 ${who}`);
          });
          ok(shows.every(Boolean),
            'the attribution box shows "– Someone –", portrait and landscape, as the cover\'s name line does');
        }
        ok(icons.rows.every((r) => r.result !== 'failed'), 'no failures', icons.rows.map((r) => `${r.slug}:${r.result}`).join(' '));
        const bad = await main(['--kind', 'posters', '--csv', icsv], { log: quiet, fetchImpl, findFace: faceFor });
        ok(bad.exitCode === 2, 'an unknown --kind is refused before anything runs');

        /* ─────────────────────────────── 13. strips, through main() */
        say('\n13. --kind strips: --pick, the styled-file rule, --raw watermark, layout, create/replace routing');
        const sroot = path.join(TMP, 'strips');
        const sdir = path.join(sroot, 'Fixture Strip');
        fs.mkdirSync(sdir, { recursive: true });
        const drawStill = async (file, w, h, seed) => {
          const hue = (seed * 47) % 360, rects = Array.from({ length: 6 }, (_, k) => {
            const x = ((seed * 131 + k * 211) % 80) / 100 * w, y = ((seed * 71 + k * 157) % 70) / 100 * h;
            return `<rect x="${x}" y="${y}" width="${w / 5}" height="${h / 4}" fill="hsl(${(hue + k * 60) % 360},80%,${30 + (k * 9) % 40}%)"/>`;
          }).join('');
          await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="hsl(${hue},60%,50%)"/>${rects}</svg>`))
            .jpeg({ quality: 90 }).toFile(file);
        };
        for (let i = 1; i <= 14; i++) await drawStill(path.join(sdir, `${String(i).padStart(2, '0')}.jpg`), 1500, 900, i);
        await drawStill(path.join(sdir, '15.jpg'), 900, 500, 15);                      // under 700 on its short side
        fs.copyFileSync(path.join(sdir, '04.jpg'), path.join(sdir, '04b.jpg'));      // a duplicate frame
        await drawStill(path.join(sdir, 'ComicStrip.jpg'), 1500, 900, 99);            // the old strip: not a still
        const shead = 'Strip folder,Product title,Status,Approved,Usable stills,"Panels (12, in order)",Background colour,Notes,Slug,Product ID';
        const scsv = path.join(TMP, 'strips.csv');
        const sheetRows = (panels = '') => [shead,
          `Fixture Strip,Fixture Strip,New,TRUE,16,${panels},auto,,fixture-strip,`,
          `Fixture Strip,Live Strip Title,Refresh (live),TRUE,16,${panels},#00aeef,,live-strip,PSTRIP`,
          `Fixture Strip,Wrong Slug,New,TRUE,16,${panels},auto,,not-what-it-makes,`,
        ].join('\n');
        fs.writeFileSync(scsv, sheetRows());
        const sheetBefore = fs.readFileSync(scsv, 'utf8');
        const sout = (n) => path.join(TMP, 'out-strips', n);
        const spick = await main(['--kind', 'strips', '--csv', scsv, '--art-root', sroot, '--pick', '--only', 'fixture-strip', '--out', sout('pick')], { log: quiet, fetchImpl, findFace });
        const sp1 = spick.rows[0];
        const picksFile = path.join(TMP, 'strips.picks.csv');
        ok(spick.exitCode === 0 && sp1.result === 'ok' && sp1.picks.length === 12, '--pick proposes twelve', sp1.detail || '');
        ok(sp1.candidates === 16 && !sp1.picks.some((p) => p.file === 'ComicStrip.jpg'), 'from the stills only (the old strip is not one)', `${sp1.candidates} candidates`);
        ok(sp1.dropped.some((d) => d.file === '15.jpg' && /under 700/.test(d.why)) && sp1.dropped.some((d) => /^04b?\.jpg$/.test(d.file) && /near-duplicate/.test(d.why)),
          'the small still and the duplicate frame are dropped', JSON.stringify(sp1.dropped));
        ok(readPicks(picksFile).get('Fixture Strip').length === 12 && fs.existsSync(sp1.sheet), '<csv>.picks.csv written, and a pick sheet', sp1.sheet);
        ok(fs.readFileSync(scsv, 'utf8') === sheetBefore, 'the sheet itself is never written');
        ok(spick.apiCalls === undefined && outside.length === 0, 'no browser, no network');

        const unst = await main(['--kind', 'strips', '--csv', scsv, '--art-root', sroot, '--only', 'fixture-strip', '--out', sout('unstyled')], { log: quiet, fetchImpl, findFace });
        ok(unst.rows[0].result === 'refused' && /12 of 12 panels are not styled/.test(unst.rows[0].detail) && /style\.mjs --in/.test(unst.rows[0].detail),
          'without styled copies the strip is refused, with the style command', unst.rows[0].detail.slice(0, 120));
        const rawRun = await main(['--kind', 'strips', '--csv', scsv, '--art-root', sroot, '--only', 'fixture-strip', '--raw', '--out', sout('raw')], { log: quiet, fetchImpl, findFace });
        const rr = rawRun.rows[0];
        ok(rr.result === 'ok' && rr.raw && /UNSTYLED/.test(rr.detail) && rr.warnings.some((w) => /proposed picks/.test(w)), '--raw lays it out from the raw stills (proposed picks, said so)', rr.detail.slice(0, 160));
        const rrec = JSON.parse(fs.readFileSync(path.join(sout('raw'), 'fixture-strip.recipe.json'), 'utf8'));
        ok(rrec.template === 'strip' && rrec.panels.length === 12 && rrec.panels.every((p) => p.rawKey && !p.placeholder), 'twelve panels filled through the normal drop path');
        ok(rrec.panels.every((p, i) => p.id === STRIP_PANELS[i].id) && rr.panels.every((p, i) => p.file === readPicks(picksFile).get('Fixture Strip')[i]),
          'panel N holds pick N');
        const redShare = async (file) => {
          const { data, info } = await sharp(file).resize(400).raw().toBuffer({ resolveWithObject: true });
          let n = 0;
          for (let i = 0; i < data.length; i += info.channels) if (data[i] > 200 && data[i + 1] < 60 && data[i + 2] < 60) n++;
          return n / (info.width * info.height);
        };
        const rawRed = await redShare(path.join(sout('raw'), 'fixture-strip.png'));

        fs.mkdirSync(path.join(sdir, 'styled'), { recursive: true });
        for (const f of readPicks(picksFile).get('Fixture Strip')) {
          await sharp(path.join(sdir, f)).modulate({ saturation: 1.3 }).png().toFile(path.join(sdir, 'styled', `${path.basename(f, path.extname(f))}.png`));
        }
        const styledRun = await main(['--kind', 'strips', '--csv', scsv, '--art-root', sroot, '--only', 'fixture-strip', '--out', sout('styled')], { log: quiet, fetchImpl, findFace });
        const sr = styledRun.rows[0];
        const styledRed = await redShare(path.join(sout('styled'), 'fixture-strip.png'));
        ok(sr.result === 'ok' && !sr.raw && sr.panels.every((p) => p.used.startsWith('styled')), 'with all twelve styled, the styled copies are laid out', sr.detail.slice(0, 120));
        ok(rawRed > styledRed + 0.02, 'the --raw preview carries the red UNSTYLED watermark; the styled one does not', `${(rawRed * 100).toFixed(1)}% vs ${(styledRed * 100).toFixed(1)}% red`);
        const srec = JSON.parse(fs.readFileSync(path.join(sout('styled'), 'fixture-strip.recipe.json'), 'utf8'));
        ok(COMIC_PALETTE.some((c) => c.hex === sr.background.hex) && sr.background.mode === 'auto' && JSON.stringify(srec.background).toLowerCase().includes(sr.background.hex),
          'auto background: a palette colour, in the recipe', `${sr.background.hex} (${sr.background.candidates.join(' ')})`);
        ok(sr.panels.every((p) => ['faces', 'saliency'].includes(p.crop)), 'every panel cropped around faces or the saliency centre');

        const rs = await main(['--kind', 'strips', '--csv', scsv, '--art-root', sroot, '--raw', '--save', '--out', sout('rs')], { log: quiet, fetchImpl, findFace });
        const ps = await main(['--kind', 'strips', '--csv', scsv, '--art-root', sroot, '--pick', '--save', '--out', sout('ps')], { log: quiet, fetchImpl, findFace });
        const pc = await main(['--csv', csv, '--art-root', artRoot, '--pick', '--out', sout('pc')], { log: quiet, fetchImpl, findFace });
        ok(rs.exitCode === 2 && ps.exitCode === 2 && pc.exitCode === 2, '--raw and --pick never go with --save, and --pick is for strips only');

        /* Save routing, dry run: Panels now filled in the sheet. */
        fs.writeFileSync(scsv, sheetRows(readPicks(picksFile).get('Fixture Strip').join(';')));
        const sReads = [];
        const sSanity = {
          getDocument: async (id) => { sReads.push(id); return id === 'PSTRIP' ? { _id: 'PSTRIP', title: 'Live Strip Title', slug: { current: 'live-strip' }, category: 'comic-book-strips' } : null; },
          products: async () => [{ _id: 'I9', title: 'Wrong Slug', slug: 'wrong-slug', category: 'comic-book-icons' }],
        };
        const sdry = await main(['--kind', 'strips', '--csv', scsv, '--art-root', sroot, '--save', '--dry-run', '--out', sout('dry')], { log: quiet, fetchImpl, findFace, sanity: sSanity });
        const [d1, d2, d3] = ['fixture-strip', 'live-strip', 'not-what-it-makes'].map((x) => sdry.rows.find((r) => r.slug === x));
        ok(d1.result === 'ok' && d1.mode === 'create' && d1.wouldSend.create.title === 'Fixture Strip' && d1.wouldSend.create.slug === 'fixture-strip'
          && d1.wouldSend.create.category === 'comic-book-strips', 'blank Product ID: CREATE, title from Product title, slug matching the sheet', d1.detail.slice(0, 100));
        ok(d2.result === 'ok' && d2.mode === 'replace' && d2.wouldSend.productId === 'PSTRIP' && d2.target.slug === 'live-strip', 'Product ID set: REPLACE, slug untouched');
        ok(d3.result === 'refused' && /sheet's Slug is not-what-it-makes but the product would be wrong-slug-strip/.test(d3.detail),
          'a create whose slug would not match the sheet\'s is refused (and -strip where the name is shared)', d3.detail);
        ok(spy.length === 0 && outside.length === 0, 'and nothing was sent');

        /* style.mjs's own layout: styled\<slug>\styled-2k.png for every panel
           -- twelve files of one name -- holding JPEG bytes, as the model
           returns them. Every panel must render. */
        say('\n13b. twelve panels all named styled-2k.png (JPEG inside), separate folders: every panel renders');
        fs.rmSync(path.join(sdir, 'styled'), { recursive: true, force: true });
        for (const f of readPicks(picksFile).get('Fixture Strip')) {
          const dir = path.join(sdir, 'styled', path.basename(f, path.extname(f)).toLowerCase());
          fs.mkdirSync(dir, { recursive: true });
          await sharp(path.join(sdir, f)).modulate({ saturation: 1.3 }).jpeg({ quality: 90 }).toFile(path.join(dir, 'styled-2k.png'));
        }
        ok(sniffImage(fs.readFileSync(path.join(sdir, 'styled', '01', 'styled-2k.png'))).ext === '.jpg', 'fixture: JPEG bytes in styled-2k.png, as style.mjs writes');
        const same12 = await main(['--kind', 'strips', '--csv', scsv, '--art-root', sroot, '--only', 'fixture-strip', '--out', sout('same12')], { log: quiet, fetchImpl, findFace });
        const s12 = same12.rows[0];
        ok(s12.result === 'ok' && s12.panels.every((p) => /styled-2k\.png$/.test(p.used)), 'laid out from the twelve styled-2k.png files', s12.detail.slice(0, 140));
        const r12 = JSON.parse(fs.readFileSync(path.join(sout('same12'), 'fixture-strip.recipe.json'), 'utf8'));
        const imgs = r12.panels.map((p) => p.image);
        ok(new Set(imgs).size === 12 && imgs.every((n, i) => n === `fixture-strip-p${String(i + 1).padStart(2, '0')}-${path.basename(readPicks(picksFile).get('Fixture Strip')[i], path.extname(readPicks(picksFile).get('Fixture Strip')[i]))}.jpg`),
          'recipe images are distinct, named after their sources, typed by their bytes', imgs.slice(0, 3).join(' '));
        ok(r12.panels.every((p) => p.rawKey.endsWith('.jpg')), 'and so every upload key is .jpg');
        const png12 = path.join(sout('same12'), 'fixture-strip.png');
        ok((await blankStripPanels(fs.readFileSync(png12), fs.readFileSync(path.join(sout('same12'), 'fixture-strip.scene.svg'), 'utf8'))).length === 0, 'no panel blank at its centre');
        const white = await sharp({ create: { width: 2400, height: 1600, channels: 3, background: '#ffffff' } }).png().toBuffer();
        ok((await blankStripPanels(white, fs.readFileSync(path.join(sout('same12'), 'fixture-strip.scene.svg'), 'utf8'))).length === 12,
          'negative control: a render with white panels is caught, all twelve');
        /* And inside each panel's whole shape: a mask per panel, the share of
           its pixels that are not the white page. */
        const meta12 = await sharp(png12).metadata();
        const vb12 = fs.readFileSync(path.join(sout('same12'), 'fixture-strip.scene.svg'), 'utf8').match(/viewBox="([^"]+)"/)[1].split(/\s+/).map(Number);
        const { data: px12 } = await sharp(png12).removeAlpha().raw().toBuffer({ resolveWithObject: true });
        const filled = [];
        for (const p of STRIP_PANELS) {
          const pts = p.poly.map((q) => `${((q.x - vb12[0]) / vb12[2]) * meta12.width},${((q.y - vb12[1]) / vb12[3]) * meta12.height}`).join(' ');
          const mask = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${meta12.width}" height="${meta12.height}"><polygon points="${pts}" fill="#fff"/></svg>`))
            .removeAlpha().greyscale().raw().toBuffer();
          let inside = 0, painted = 0;
          for (let i = 0; i < mask.length; i++) {
            if (mask[i] < 250) continue;
            inside++;
            const r = px12[i * 3], g = px12[i * 3 + 1], b = px12[i * 3 + 2];
            if (!(r > 245 && g > 245 && b > 245)) painted++;
          }
          filled.push(inside ? painted / inside : 0);
        }
        ok(filled.every((f) => f > 0.9), 'every panel is painted across its whole shape (per-panel mask)', filled.map((f) => f.toFixed(2)).join(' '));
      } finally {
        globalThis.fetch = realFetch;
      }
    }
  } finally {
    await browser.close();
    await server.close();
  }
}

function firstDiff(a, b) {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return `differ at ${i}: …${a.slice(Math.max(0, i - 60), i + 60)}… vs …${b.slice(Math.max(0, i - 60), i + 60)}…`;
}

try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* tmp */ }
say(`\n${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
