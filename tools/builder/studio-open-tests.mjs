/**
 * "Open existing design" in the studio.
 *
 *   npm run build && node tools/builder/studio-open-tests.mjs
 *
 *   1  which scene is the latest, and the keys the edge and the function share
 *   2  /admin/api/studio-open: guarded path, internal secret, latest scene, the
 *      no-scene answer, reuseKey only when studio-save would take it
 *   3  /admin/api/studio-open-art (the edge logic): Basic Auth, secret, and a
 *      key that is read from the scene, never from the request
 *   4  in Chromium, on the built studio page, against the REAL function and edge
 *      code (Sanity and Blobs stubbed): open a design through the UI, export it
 *      unchanged and get the same recipe back; the artwork is editable; Replace
 *      is aimed at the same product and style; a stored upload is reused rather
 *      than sent again; a product with no scene says it needs rebuilding
 *
 * No network beyond 127.0.0.1, no live Sanity, nothing written anywhere real.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register, createRequire } from 'node:module';

register('./_stubs/hooks.mjs', import.meta.url);
const sanityStub = await import('./_stubs/sanity-client.mjs');
const blobStub = await import('./_stubs/netlify-blobs.mjs');

const SECRET = 'test-secret-for-studio-open';
process.env.CSC_INTERNAL_SECRET = SECRET;
process.env.SANITY_READ_TOKEN = 'stub';

const studioOpen = (await import('../../netlify/functions/studio-open.mjs')).default;
const { serveStudioArt, servableArtKey, scenePath, legacyScenePath } = await import('../../netlify/edge-lib/studio-open-art.mjs');
const { checkBasicAuth } = await import('../../netlify/edge-lib/basic-auth.mjs');
const { sceneKey, legacySceneKey, artKey } = await import('../../netlify/functions/_shared/artwork-styles.mjs');
const { latestSceneId, sceneKeysFor, NO_SCENE_MESSAGE, imageUrl, productSummary } =
  await import('../../netlify/functions/_shared/studio-open.mjs');
const compose = await import('./compose.mjs');

const require = createRequire(path.join(compose.REPO, 'package.json'));
const sharp = require('sharp');

let pass = 0, fail = 0;
const say = console.log.bind(console);
const ok = (c, l, e = '') => {
  if (c) { pass++; say(`  PASS  ${l}${e !== '' ? ' — ' + e : ''}`); }
  else { fail++; say(`  FAIL  ${l}${e !== '' ? ' — ' + e : ''}`); }
};
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-open-tests-'));
const studio = () => blobStub.getStore({ name: 'studio' });

/* ───────────────────────────── 1. latest scene, shared keys */
say('\n1. which scene, and the keys');
{
  ok(latestSceneId({ artworkHistory: [{ sceneId: 'new' }], classicSceneId: 'old' }, 'classic', 'base') === 'new',
    'the newest save (the draft’s history entry) wins');
  ok(latestSceneId({ classicSceneId: 'rendered' }, 'classic', 'base') === 'rendered', 'then the renderer’s classicSceneId');
  ok(latestSceneId({}, 'classic', 'base') === 'base', 'then the product’s own id, which a replace keys on');
  ok(latestSceneId({ artworkHistory: [{ sceneId: 'c' }], fullBleed: { artworkHistory: [{ sceneId: 'f' }] } }, 'fullBleed', 'b') === 'f',
    'Full bleed reads its own history');
  ok(latestSceneId({ artworkHistory: [{ sceneId: '../x' }] }, 'classic', 'base') === 'base', 'a malformed id is skipped');
  for (const st of ['classic', 'fullBleed']) {
    ok(scenePath('P1', st) === sceneKey('P1', st), `the edge builds the same scene key as the function (${st})`);
  }
  ok(legacyScenePath('P1') === legacySceneKey('P1') && sceneKeysFor('P1', 'classic').length === 2 && sceneKeysFor('P1', 'fullBleed').length === 1,
    'and the pre-style Classic address, for Classic only');
  ok(servableArtKey(artKey('P1', 'classic', 'art', 'png'), 'P1', 'classic', 'art'), 'the durable copy under the same scene is servable');
  ok(servableArtKey('studio/up-' + 'a'.repeat(32) + '/art.png', 'P1', 'classic', 'art'), 'an upload not yet rendered is servable');
  ok(!servableArtKey(artKey('OTHER', 'classic', 'art', 'png'), 'P1', 'classic', 'art'), 'another product’s artwork is not');
  ok(!servableArtKey('personalisation/pp-' + 'a'.repeat(32) + '/art.png', 'P1', 'classic', 'art'), 'a customer photo is not');
  ok(!servableArtKey(artKey('P1', 'fullBleed', 'art', 'png'), 'P1', 'classic', 'art'), 'the other style’s artwork is not');
  ok(imageUrl('image-abc123-800x1200-jpg') === 'https://cdn.sanity.io/images/lwbwahym/production/abc123-800x1200.jpg'
    && imageUrl('nope') === null, 'an image ref becomes its CDN URL');
  const sum = productSummary({ title: 'T', slug: { current: 's' }, category: 'c', images: [{ _key: 'listing', asset: { _ref: 'image-a-1x1-png' } }] }, 'P1', true);
  ok(sum._id === 'P1' && sum.draft && sum.hasListing && !sum.hasFullBleed && sum.image.endsWith('/a-1x1.png'),
    'the product summary has the fields the search returns');
}

/* ───────────────────────────── fixtures */
const RECIPE = { template: 'cover', canvas: { width: 4200, height: 5800 }, panels: [{ id: 'art', image: 'a.png' }], text: [] };
function seed() {
  sanityStub.reset(); blobStub.reset();
  const put = (id, doc) => sanityStub.docs.set(id, { _id: id, _type: 'product', ...doc });
  put('PROD1', { title: 'Fixture One', slug: { current: 'fixture-one' }, category: 'comic-book-covers', classicSceneId: 'PROD1' });
  put('PROD2', { title: 'Old One', slug: { current: 'old-one' }, category: 'comic-book-covers' });
  put('PROD4', { title: 'Redrawn', classicSceneId: 'PROD4' });
  put('drafts.PROD4', { title: 'Redrawn', classicSceneId: 'PROD4', artworkHistory: [{ _key: 'h', sceneId: 'studio-redraw' }] });
  const s = studio();
  s.set(sceneKey('PROD1', 'classic'), JSON.stringify({ svg: '<svg/>', recipe: RECIPE, images: { art: artKey('PROD1', 'classic', 'art', 'png') } }),
    { metadata: { rendered: 'true' } });
  s.set(artKey('PROD1', 'classic', 'art', 'png'), Buffer.from('PNGBYTES'));
  s.set(sceneKey('PROD4', 'classic'), JSON.stringify({ svg: '<svg/>', recipe: { ...RECIPE, marker: 'published' }, images: { art: artKey('PROD4', 'classic', 'art', 'png') } }));
  s.set(sceneKey('studio-redraw', 'classic'), JSON.stringify({ svg: '<svg/>', recipe: { ...RECIPE, marker: 'draft' }, images: { art: artKey('studio-redraw', 'classic', 'art', 'png') } }));
}

/* ───────────────────────────── 2. the function */
say('\n2. /admin/api/studio-open');
{
  seed();
  const call = (p, headers = { 'X-CSC-Internal-Secret': SECRET }) => studioOpen(new Request('http://x' + p, { headers }));
  const body = async (r) => JSON.parse(await r.text());
  ok((await call('/api/studio-open/PROD1')).status === 404, 'refused at /api/studio-open (the public rewrite)');
  ok((await call('/.netlify/functions/studio-open/PROD1')).status === 404, 'refused at /.netlify/functions/studio-open');
  ok((await call('/admin/api/studio-open/PROD1', {})).status === 401, 'no secret: 401');
  ok((await call('/admin/api/studio-open/PROD1', { 'X-CSC-Internal-Secret': 'wrong' })).status === 401, 'wrong secret: 401');
  delete process.env.CSC_INTERNAL_SECRET;
  ok((await call('/admin/api/studio-open/PROD1')).status === 503, 'secret not configured: 503, never open');
  process.env.CSC_INTERNAL_SECRET = SECRET;
  ok((await call('/admin/api/studio-open/..%2Fx')).status === 400, 'a malformed id: 400');

  const okr = await call('/admin/api/studio-open/PROD1?style=classic');
  const d = await body(okr);
  ok(okr.status === 200 && d.template === 'cover' && d.recipe.panels[0].image === 'a.png' && d.sceneSvg === '<svg/>',
    'with the secret on the guarded path: the scene and recipe', `${okr.status}`);
  ok(d.panels.art.url === '/admin/api/studio-open-art/PROD1/classic/art' && d.panels.art.name === 'a.png' && d.panels.art.reuseKey === null,
    'artwork by URL on the admin edge route; a rendered scene’s key is not reusable', JSON.stringify(d.panels.art));
  ok(d.product._id === 'PROD1' && d.product.title === 'Fixture One' && d.rendered === true, 'with the product summary and rendered flag');
  ok(okr.headers.get('cache-control').includes('no-store'), 'never cached');

  const latest = await body(await call('/admin/api/studio-open/PROD4'));
  ok(latest.recipe.marker === 'draft' && latest.sceneId === 'studio-redraw' && latest.product.draft,
    'the draft’s newest save is what opens, not the published scene', latest.sceneId);

  const none = await call('/admin/api/studio-open/PROD2');
  const nb = await body(none);
  ok(none.status === 404 && nb.error === 'no-scene' && nb.message === NO_SCENE_MESSAGE, 'no retained scene: 404 no-scene, with the message', nb.message);
  ok((await call('/admin/api/studio-open/NOPE')).status === 404, 'no such product: 404');
  /* Covers are Classic only from December 2026: a full-bleed design is never opened. */
  studio().set(sceneKey('PROD1', 'fullBleed'), JSON.stringify({ svg: '<svg/>', recipe: { ...RECIPE, template: 'cover-fullbleed' }, images: {} }));
  const fb = await call('/admin/api/studio-open/PROD1?style=fullBleed');
  const fbb = await body(fb);
  ok(fb.status === 404 && fbb.error === 'no-scene' && /Classic only/.test(fbb.message),
    'a full-bleed design is not opened, even where its scene exists', `${fb.status} ${fbb.message}`);

  const up = 'studio/up-' + 'b'.repeat(32) + '/art.png';
  studio().set(sceneKey('PROD1', 'classic'), JSON.stringify({ svg: '<svg/>', recipe: RECIPE, images: { art: up } }));
  ok((await body(await call('/admin/api/studio-open/PROD1'))).panels.art.reuseKey === null, 'an upload key whose blob is gone: not reusable');
  studio().set(up, Buffer.from('x'));
  ok((await body(await call('/admin/api/studio-open/PROD1'))).panels.art.reuseKey === up, 'an upload studio-save would still accept: reusable');
}

/* ───────────────────────────── 3. the edge */
say('\n3. /admin/api/studio-open-art');
{
  seed();
  const env = (n) => ({ ADMIN_BASIC_USER: 'u', ADMIN_BASIC_PASS: 'p', CSC_INTERNAL_SECRET: SECRET })[n] || '';
  const basic = 'Basic ' + Buffer.from('u:p').toString('base64');
  const get = (p, headers) => serveStudioArt(new Request('http://x' + p, { headers }), { env, getStore: blobStub.getStore, checkBasicAuth });
  const P = '/admin/api/studio-open-art/PROD1/classic/art';
  ok((await get(P, { 'X-CSC-Internal-Secret': SECRET })).status === 401, 'no Basic Auth: challenged');
  ok((await get(P, { Authorization: 'Basic ' + Buffer.from('u:no').toString('base64'), 'X-CSC-Internal-Secret': SECRET })).status === 401, 'wrong password: challenged');
  ok((await get(P, { Authorization: basic })).status === 401, 'Basic Auth without the secret: 401');
  const good = await get(P, { Authorization: basic, 'X-CSC-Internal-Secret': SECRET });
  ok(good.status === 200 && Buffer.from(await good.arrayBuffer()).toString() === 'PNGBYTES' && good.headers.get('content-type') === 'image/png',
    'both: the artwork, from the key the scene names');
  studio().set(sceneKey('PROD1', 'classic'), JSON.stringify({ images: { art: artKey('OTHER', 'classic', 'art', 'png') } }));
  studio().set(artKey('OTHER', 'classic', 'art', 'png'), Buffer.from('SOMEONE ELSE'));
  ok((await get(P, { Authorization: basic, 'X-CSC-Internal-Secret': SECRET })).status === 404, 'a scene naming another product’s blob: 404');
  for (const bad of ['/admin/api/studio-open-art/..%2Fx/classic/art', '/admin/api/studio-open-art/PROD1/weird/art', '/admin/api/studio-open-art/PROD1/classic/a%2Fb']) {
    ok((await get(bad, { Authorization: basic, 'X-CSC-Internal-Secret': SECRET })).status === 404, `refused: ${bad}`);
  }
}

/* ───────────────────────────── 4. the studio page */
say('\n4. the studio page');
let buildOk = true;
try { compose.checkBuild(); } catch (e) { buildOk = false; fail++; say(`  FAIL  no usable build — ${e.message}`); }
if (buildOk && !fs.readFileSync(path.join(compose.DIST, 'admin', 'studio', 'index.html'), 'utf8').includes('openDesignOpen')) {
  buildOk = false; fail++; say('  FAIL  dist/ was built before Open existing design — run npm run build');
}

if (buildOk) {
  seed();
  const art = path.join(TMP, 'fixture-cutout.png');
  await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1350">
    <ellipse cx="470" cy="330" rx="150" ry="180" fill="#e8b48a"/>
    <path d="M150 1350 L230 620 Q470 470 710 620 L790 1350 Z" fill="#2b6cb0"/></svg>`)).png().toFile(art);
  const artBytes = fs.readFileSync(art);

  const pipe = async (r, res) => {
    res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'application/octet-stream' });
    res.end(Buffer.from(await r.arrayBuffer()));
    return true;
  };
  let origin = null;
  const handle = async (req, res) => {
    const u = req.url;
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([, v]) => typeof v === 'string'));
    if (u.startsWith('/admin/api/studio-open-art/')) {
      return pipe(await serveStudioArt(new Request(origin + u, { headers }), {
        env: (n) => process.env[n] || '', getStore: blobStub.getStore, checkBasicAuth, isLocal: true,
      }), res);
    }
    if (u.startsWith('/admin/api/studio-open/')) return pipe(await studioOpen(new Request(origin + u, { headers })), res);
    if (u.startsWith('/api/studio-save?q=')) {
      const q = decodeURIComponent(u.split('q=')[1] || '').toLowerCase();
      const products = [...sanityStub.docs.values()].filter((d) => !d._id.startsWith('drafts.') && (d.title || '').toLowerCase().includes(q))
        .map((d) => productSummary(d, d._id, false));
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ products }));
      return true;
    }
    return false;
  };
  const server = await compose.startServer({ mode: 'stub', secret: SECRET, handle });
  origin = server.origin;
  const browser = await compose.launch();
  try {
    /* The design the product "has": built through the hook, as compose would. */
    const a = await compose.openStudio(browser, server.origin, { secret: SECRET });
    const made = await a.page.evaluate(async (u) => {
      const H = window.__cscStudio;
      const blob = await (await fetch(u)).blob();
      await H.placeFile('art', new File([blob], 'fixture-cutout.png', { type: 'image/png' }));
      H.setText({ 'caption-1': 'Opened, edited, replaced.', 'caption-2': '— Test', 'issue-date': '7 DEC 2026', title: 'KA-POW!', launch: '' });
      await document.fonts.ready;
      H.fitSubject('art', { zoom: 1.3, offsetX: 20, offsetY: -40 });
      H.setBg(['#00aeef', '#8a2be2']);
      /* The title wears a caption box's colour: the top box's here, so the
         reopened design has to bring back which box it follows, not only the colour. */
      H.textColours('title', { colours: [H.coverLayout().captionColours.top] });
      return H.exportDesign();
    }, server.offer(art));
    await a.context.close();
    const stored = { ...made.recipe }; delete stored.svg;
    studio().set(sceneKey('PROD1', 'classic'), JSON.stringify({
      id: 'PROD1', style: 'classic', svg: made.svg, recipe: stored, images: { art: artKey('PROD1', 'classic', 'art', 'png') },
    }), { metadata: { rendered: 'true' } });
    studio().set(artKey('PROD1', 'classic', 'art', 'png'), artBytes);

    /* Open it through the UI. */
    const b = await compose.openStudio(browser, server.origin, { secret: SECRET });
    const p = b.page;
    const missing = [];
    p.on('response', (r) => { if (r.status() >= 400) missing.push(`${r.status()} ${r.url().replace(server.origin, '')}`); });
    const before = server.stored.size;
    await p.click('#openDesignOpen');
    /* Classic only (December 2026): there is no Style row to choose from. */
    ok(!(await p.$('#openStyle')), 'Open has no Style row: a design opens as Classic');
    await p.fill('#openSearch', 'Fixture');
    await p.waitForSelector('#openResults button', { timeout: 15000 });
    await p.click('#openResults button');
    await p.click('#openConfirm');
    await p.waitForFunction(() => /^Opened/.test(document.querySelector('#openHint').textContent)
      || document.querySelector('#openHint').classList.contains('b-hint-bad'), null, { timeout: 60000 });
    const hint = await p.textContent('#openHint');
    ok(/^Opened "Fixture One" — Classic cover/.test(hint), 'the design opens through the picker', hint.slice(0, 90));
    const got = await p.evaluate(() => window.__cscStudio.exportDesign());
    const strip = (r) => { const c = { ...r }; delete c.svg; return JSON.stringify({ ...c, panels: c.panels.map((x) => ({ ...x, rawKey: '<key>' })) }); };
    const A = strip(stored), B = strip(got.recipe);
    ok(A === B, 'opened and exported with no changes: the same recipe back (upload key aside)',
      A === B ? `${A.length} chars` : firstDiff(A, B));
    /* The recipe records text positions as whole units (recipe() rounds
       them), so a reopened field can sit up to half a unit from where an
       unrounded one was drawn. Equal once numbers are rounded; and exactly
       equal on a second round trip, which the next check shows. */
    /* Also set aside: a <text>'s stroke ATTRIBUTE. layoutText() paints the key
       line through the inline style, which wins, and leaves the attribute as
       build() first wrote it -- so after a key-line change in the studio the
       attribute is stale in any design, and a rebuilt one has it fresh. It
       renders identically either way. */
    const plain = (s) => s.replace(/<text\b[^>]*>/g, (tag) => tag.replace(/ (stroke|fill)="[^"]*"/g, ''));
    const NUM = /-?\d+(?:\.\d+)?/g;
    const nums = (s) => (plain(s).match(NUM) || []).map(Number);
    const [na, nb] = [nums(made.svg), nums(got.svg)];
    const worst = na.length === nb.length ? Math.max(0, ...na.map((v, i) => Math.abs(v - nb[i]))) : Infinity;
    const sameShape = plain(made.svg).replace(NUM, '#') === plain(got.svg).replace(NUM, '#');
    ok(sameShape && worst <= 1, 'and the same scene SVG, to the unit the recipe keeps',
      got.svg === made.svg ? 'identical'
        : sameShape ? `same markup; numbers differ by at most ${worst.toFixed(2)} (sub-unit text anchors)`
          : firstDiff(made.svg.replace(NUM, '#'), got.svg.replace(NUM, '#')));
    const firstOpen = got;
    ok(server.stored.size === before + 1 && server.stored.has(got.recipe.panels[0].rawKey),
      'the retained artwork went up again through putChunks, and the recipe names the new key');
    ok(Buffer.compare(server.stored.get(got.recipe.panels[0].rawKey), artBytes) === 0, 'byte for byte the retained file');

    const rep = await p.evaluate(() => ({
      box: !document.querySelector('#replaceBox').hidden,
      pick: document.querySelector('#replacePick').textContent,
      style: document.querySelector('#replaceStyle') ? 'a style row' : 'classic',   // Classic only: no row
      confirm: !document.querySelector('#replaceCompare').hidden,
    }));
    ok(rep.box && rep.confirm && /Fixture One/.test(rep.pick) && rep.style === 'classic',
      'Replace artwork is open, aimed at the same product, Classic (no style row)', `${rep.pick} · ${rep.style}`);

    const edited = await p.evaluate(() => {
      const H = window.__cscStudio;
      /* Variant first: switching it resets the placement, in a fresh build too. */
      document.querySelector('#csc-builder-root #variantStyled').click();
      H.fitSubject('art', { zoom: 1.6, offsetX: 0, offsetY: 0 });
      H.setText({ 'caption-1': 'Changed' });
      H.setBg(['#ec008c', '#fff200']);
      return H.exportDesign().recipe;
    });
    ok(edited.panels[0].transform.zoom === 1.6 && edited.panels[0].imageVariant === 'styled'
      && edited.text.find((t) => t.id === 'caption-1').value === 'Changed' && edited.background.artColours[2] === '#ec008c' && edited.background.artColours[1] === '#fff200',
      'and everything stays editable: zoom, Cutout/Full picture, text, burst colours (left = region B, right = region A)',
      `zoom ${edited.panels[0].transform.zoom}, ${edited.panels[0].imageVariant}`);
    const errors = b.problems.filter((x) => x.startsWith('pageerror'));
    ok(!errors.length && !missing.length, 'no page errors and no failed requests while opening', [...errors, ...missing].join(' | '));
    await b.context.close();

    /* Saved from the studio once, a design reopens exactly: the second round
       trip gives back the identical recipe AND the identical SVG. */
    const again = { ...firstOpen.recipe }; delete again.svg;
    studio().set(sceneKey('PROD1', 'classic'), JSON.stringify({
      id: 'PROD1', style: 'classic', svg: firstOpen.svg, recipe: again, images: { art: artKey('PROD1', 'classic', 'art', 'png') },
    }), { metadata: { rendered: 'true' } });
    const e2 = await compose.openStudio(browser, server.origin, { secret: SECRET, path: '/admin/studio/?t=cover&open=PROD1&style=classic' });
    await e2.page.waitForFunction(() => /^Opened/.test(document.querySelector('#openHint').textContent)
      || document.querySelector('#openHint').classList.contains('b-hint-bad'), null, { timeout: 60000 });
    const second = await e2.page.evaluate(() => window.__cscStudio.exportDesign());
    ok(strip(second.recipe) === strip(again) && second.svg === firstOpen.svg, 'a second round trip is exact, SVG included');
    await e2.context.close();

    /* A scene saved but not yet rendered: its upload is reused, not sent again. */
    const up = 'studio/up-' + 'c'.repeat(32) + '/art.png';
    sanityStub.docs.set('PROD3', { _id: 'PROD3', _type: 'product', title: 'Unrendered', classicSceneId: 'PROD3' });
    studio().set(sceneKey('PROD3', 'classic'), JSON.stringify({ svg: made.svg, recipe: stored, images: { art: up } }));
    studio().set(up, artBytes);
    const c = await compose.openStudio(browser, server.origin, { secret: SECRET, path: '/admin/studio/?t=cover&open=PROD3&style=classic' });
    const n0 = server.stored.size;
    await c.page.waitForFunction(() => /^Opened|b-hint-bad/.test(document.querySelector('#openHint').textContent
      + (document.querySelector('#openHint').classList.contains('b-hint-bad') ? 'b-hint-bad' : '')), null, { timeout: 60000 });
    const reused = await c.page.evaluate(() => ({ r: window.__cscStudio.exportDesign().recipe, hint: document.querySelector('#openHint').textContent }));
    ok(reused.r.panels[0].rawKey === up && server.stored.size === n0, 'an upload studio-save still accepts is reused: nothing re-sent',
      reused.r.panels[0].rawKey);
    ok(/not yet rendered/.test(reused.hint), 'and the page says the design is saved but not yet rendered');
    await c.context.close();

    /* A saved design keeps the barcode it was saved with, until what it was
       built from (title, name line, date) changes. */
    const pinned = JSON.parse(JSON.stringify(stored));
    pinned.furniture.barcode = { ...pinned.furniture.barcode, text: null, encoded: 'CSC-SAVEDONE-071226' };
    /* And a badge sized and placed by hand in the studio. */
    pinned.furniture.badge = { x: 412, y: 3010, scale: 1.17, auto: false };
    sanityStub.docs.set('PROD5', { _id: 'PROD5', _type: 'product', title: 'Pinned barcode', classicSceneId: 'PROD5' });
    studio().set(sceneKey('PROD5', 'classic'), JSON.stringify({
      id: 'PROD5', style: 'classic', svg: made.svg, recipe: pinned, images: { art: artKey('PROD5', 'classic', 'art', 'png') },
    }), { metadata: { rendered: 'true' } });
    studio().set(artKey('PROD5', 'classic', 'art', 'png'), artBytes);
    const g = await compose.openStudio(browser, server.origin, { secret: SECRET, path: '/admin/studio/?t=cover&open=PROD5&style=classic' });
    await g.page.waitForFunction(() => /^Opened/.test(document.querySelector('#openHint').textContent)
      || document.querySelector('#openHint').classList.contains('b-hint-bad'), null, { timeout: 60000 });
    const kept = await g.page.evaluate(() => {
      const H = window.__cscStudio;
      const before = { layout: H.coverLayout().barcode, printed: (document.querySelector('[data-role="barcode-text"]') || {}).textContent };
      const badge = { layout: H.coverLayout().furniture.badge, saved: H.exportDesign().recipe.furniture.badge,
        pct: (document.getElementById('badgePct') || {}).textContent, slider: (document.getElementById('badgeScale') || {}).value };
      H.setText({ title: 'ZAP!' });
      return { before, badge, after: H.coverLayout().barcode };
    });
    const bl = kept.badge.layout, bs = kept.badge.saved;
    ok(bl.x === 412 && bl.y === 3010 && bl.scale === 1.17 && bl.auto === false
      && JSON.stringify(bs) === JSON.stringify({ x: 412, y: 3010, scale: 1.17, auto: false }),
    'a badge sized by hand (117%) reopens exactly: place, size, still placed by hand, and saves the same', JSON.stringify(kept.badge));
    ok(kept.badge.pct === '117%' && kept.badge.slider === '117', 'and the size control shows it', `${kept.badge.pct}, ${kept.badge.slider}`);
    ok(kept.before.layout === 'CSC-SAVEDONE-071226' && kept.before.printed === 'CSC-SAVEDONE-071226', 'a reopened design keeps the barcode it was saved with', JSON.stringify(kept.before));
    ok(kept.after === 'CSC-ZAP-071226', 'until the title it was built from changes', kept.after);
    await g.context.close();

    /* No retained scene: told so, plainly. */
    const d = await compose.openStudio(browser, server.origin, { secret: SECRET, path: '/admin/studio/?t=cover&open=PROD2&style=classic' });
    await d.page.waitForFunction(() => document.querySelector('#openHint').classList.contains('b-hint-bad'), null, { timeout: 30000 });
    const msg = await d.page.textContent('#openHint');
    ok(msg === NO_SCENE_MESSAGE, 'a product with no retained scene shows the needs-rebuilding message', msg);
    await d.context.close();
  } finally {
    await browser.close();
    await server.close();
  }
}

function firstDiff(a, b) {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return `differ at ${i}: …${a.slice(Math.max(0, i - 80), i + 80)}… vs …${b.slice(Math.max(0, i - 80), i + 80)}…`;
}

try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* tmp */ }
say(`\n${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
