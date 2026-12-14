/**
 * The deployed handlers, called.
 *
 *   node tools/builder/handler-tests.mjs
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * A temporal dead zone in personalise-save reached production behind 146 green
 * assertions and took every customer upload down with a 500. Nothing was wrong
 * with those assertions; they were about the wrong thing. They exercised the
 * spend-guard helpers in isolation -- checkVisitor, readVisitor, bumpVisitor,
 * familyForTemplate -- and the fault was in the CALLER, in the order two
 * statements appeared inside savePhoto. No test had ever invoked the function
 * that runs in production.
 *
 * Nothing else caught it either, and it is worth writing down why, because each
 * of these looks like it should have:
 *
 *   node --check   passes. `const x` used above its declaration is valid
 *                  SYNTAX; it fails at run time, on that line, only when
 *                  reached.
 *   npm run build  passes. Astro never bundles netlify/functions -- they are
 *                  deployed as they are -- so the build never loads the file.
 *   guard-tests    passes. It imports _shared/spend-guard.mjs and never
 *                  personalise-save.mjs.
 *
 * So the gap was not thin coverage of the guards. It was that the entry point
 * had no coverage at all. This calls it: a real multipart Request in, a real
 * Response out, and the stored document read back afterwards.
 *
 * Sanity, Netlify Blobs and Resend are redirected to in-memory stubs by a
 * module resolution hook (_stubs/hooks.mjs) so the handler's own source runs
 * unmodified, imported by its real path. Nothing reaches the network, Sanity or
 * Stripe.
 */
import { register } from 'node:module';
import fsSync from 'node:fs';
import path from 'node:path';

/* Builds are addressed by ref (pp-<hex>); their documents live at
   pendingPersonalisation.<ref> -- netlify/functions/_shared/pp-id.mjs. */
const DOC = (ref) => (String(ref).startsWith('pendingPersonalisation.') ? ref : `pendingPersonalisation.${ref}`);
import { fileURLToPath } from 'node:url';

register('./_stubs/hooks.mjs', import.meta.url);

const sanityStub = await import('./_stubs/sanity-client.mjs');
const blobStub = await import('./_stubs/netlify-blobs.mjs');
const resendStub = await import('./_stubs/resend.mjs');
const stripeStub = await import('./_stubs/stripe.mjs');

/* The handler is imported by the same specifier the deploy uses. If this line
   throws, the function is broken before a request has even been made -- which
   is itself worth knowing, and used not to be. */
const ROOT = new URL('../../', import.meta.url).href;
const personaliseSave = (await import(`${ROOT}netlify/functions/personalise-save.mjs`)).default;
const checkout = (await import(`${ROOT}netlify/functions/checkout.mjs`)).default;
const webhook = (await import(`${ROOT}netlify/functions/webhook.mjs`)).default;
const orderPrintFile = (await import(`${ROOT}netlify/functions/order-print-file.mjs`)).default;
const orderPrintRender = (await import(`${ROOT}netlify/functions/order-print-file-background.mjs`)).default;
const stylePhoto = (await import(`${ROOT}netlify/functions/style-photo-background.mjs`)).default;
const genaiStub = await import('./_stubs/google-genai.mjs');
const sharp = (await import('sharp')).default;
const guard = await import(`${ROOT}netlify/functions/_shared/spend-guard.mjs`);
const { deleteBuild } = await import(`${ROOT}netlify/functions/_shared/delete-build.mjs`);
const retention = await import(`${ROOT}netlify/functions/retention.mjs`);
const personalisationScene = (await import(`${ROOT}netlify/functions/personalisation-scene.mjs`)).default;
const personalisationEditSave = (await import(`${ROOT}netlify/functions/personalisation-edit-save.mjs`)).default;
const personalisationAction = (await import(`${ROOT}netlify/functions/personalisation-action.mjs`)).default;
const personalisationApprove = (await import(`${ROOT}netlify/functions/personalisation-approve.mjs`)).default;

let pass = 0, fail = 0;
const ok = (c, l, e = '') => {
  if (c) { pass++; console.log(`  PASS  ${l}${e ? ' — ' + e : ''}`); }
  else { fail++; console.log(`  FAIL  ${l}${e ? ' — ' + e : ''}`); }
};
const say = console.log.bind(console);

/* A real JPEG, small but genuine: the handler reads file.type and hashes the
   bytes, and a string pretending to be an image would not exercise either. */
const JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0a'
  + 'HBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAA'
  + 'AAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==',
  'base64'
);

const env = { ...process.env };
function resetAll() {
  sanityStub.reset();
  blobStub.reset();
  resendStub.reset();
  stripeStub.reset();
  genaiStub.reset();
  process.env = { ...env };
  process.env.SANITY_WRITE_TOKEN = 'stub-token';
  process.env.URL = 'https://test.local';
  process.env.RESEND_API_KEY = 'stub-resend-key';
  process.env.TEAM_EMAIL = 'team@test.local';
  process.env.STRIPE_SECRET_KEY = 'sk_test_stub';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_stub';
  process.env.GOOGLE_AI_API_KEY = 'stub-gemini-key';
  /* The renderer refuses a job without this, and refuses outright when it is
     unset, so the harness has to be configured the way production is or every
     print-file test would be exercising the "not configured" branch. */
  process.env.CSC_INTERNAL_SECRET = 'stub-action-secret';
  printJobs = [];
  delete process.env.STYLE_DAILY_MAX;
  delete process.env.STUDIO_STYLE_DAILY_MAX;
  delete process.env.CUTOUT_SERVICE_URL;
  delete process.env.CUTOUT_TOKEN;
  delete process.env.STYLE_LIMIT_COVERS;
  delete process.env.STYLE_LIMIT_ICONS;
  delete process.env.STYLE_LIMIT_STRIPS;
}

/* The styling trigger is a fetch to the site's own /api/style-photo. Answered
   here so the handler's real trigger path runs and nothing leaves the process;
   the calls are recorded because "did it try to style this" is part of what a
   successful upload means. */
let triggers = [];
const realFetch = globalThis.fetch;
let renders = [];
let printJobs = [];
globalThis.fetch = async (url, init = {}) => {
  const href = String(url);
  if (href.includes('/api/style-photo')) {
    triggers.push(JSON.parse(init.body || '{}'));
    return new Response('Accepted', { status: 202 });
  }
  /* The webhook's render trigger. Recorded rather than performed, because
     "was the print job started for this order" is the thing worth asserting
     and the job itself is another function's business. */
  if (href.includes('/api/render-personalisation')) {
    renders.push({ url: href, body: JSON.parse(init.body || '{}') });
    return new Response('Accepted', { status: 202 });
  }
  /* The print-file trigger, PERFORMED rather than recorded. The rewrite in
     netlify.toml is the only thing between the two halves in production, so
     running the renderer here is what makes this an end-to-end test of the
     click-through rather than a test of one half and a promise about the
     other. The job is still recorded, so "was it started exactly once" stays
     answerable -- which is what the cache assertions turn on. */
  /* The renderer pulls its fonts and template artwork off the deployed site by
     absolute URL. They are the files in public/, served at the same paths, so
     the harness reads them from disk instead of refusing the request -- and the
     print then contains the real overlay and the real fonts, which is the point
     of rendering at all. A missing font makes prepareScene throw rather than
     substitute, so this also keeps that guard honest. */
  if (/^https?:\/\/[^/]+\/builder\//.test(href)) {
    const rel = href.replace(/^https?:\/\/[^/]+/, '');
    const onDisk = path.join(fileURLToPath(ROOT), 'public', rel);
    try {
      return new Response(fsSync.readFileSync(decodeURIComponent(onDisk)), { status: 200 });
    } catch {
      return new Response('not found', { status: 404 });
    }
  }
  if (href.includes('order-print-file-background')) {
    const body = JSON.parse(init.body || '{}');
    printJobs.push(body);
    /* The headers are forwarded, not replaced: the renderer checks the shared
       action secret, so dropping them here would test a door with no lock. */
    return orderPrintRender(new Request(href, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(init.headers || {}) },
      body: init.body,
    }));
  }
  throw new Error(`handler-tests: unexpected fetch to ${href}`);
};

/** One photo upload, exactly as the builder sends it. */
function uploadRequest({ panelId = 'art', templateId = 'cover', id = null, ip = '203.0.113.7' } = {}) {
  const form = new FormData();
  form.set('photo', new Blob([JPEG], { type: 'image/jpeg' }), 'holiday.jpg');
  form.set('panelId', panelId);
  if (templateId) form.set('templateId', templateId);
  if (id) form.set('id', id);
  form.set('consentAt', new Date().toISOString());
  return [
    new Request('https://test.local/api/personalise-save', { method: 'POST', body: form }),
    { ip },
  ];
}

const upload = async (opts) => {
  triggers = [];
  const [req, ctx] = uploadRequest(opts);
  const res = await personaliseSave(req, ctx);
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body, res };
};

/* ------------------------------------------ 1. the entry point, per template */

say('\n1. A REAL UPLOAD, FOR EVERY TEMPLATE\n');

const TEMPLATES = [
  ['cover', 'art', 'covers'],
  ['cover-fullbleed', 'art', 'covers'],
  ['icon-portrait', 'art', 'icons'],
  ['icon-landscape', 'art', 'icons'],
  ['strip', 'panel-01', 'strips'],
];

for (const [templateId, panelId, family] of TEMPLATES) {
  resetAll();
  const { status, body } = await upload({ templateId, panelId });

  /* THE ASSERTION THAT WOULD HAVE CAUGHT IT. A temporal dead zone throws a
     ReferenceError, the handler's own try/catch turns it into a 500, and the
     customer gets "Failed to save personalisation". Nothing subtler than this
     was needed. */
  ok(status === 200, `${templateId}: the upload succeeds`,
    `${status}${body.error ? ' — ' + body.error : ''}`);
  ok(!/before initialization/i.test(body.error || ''),
    `${templateId}: and not with a temporal dead zone`, body.error || 'no error');
  ok(typeof body.id === 'string' && /^pp-[0-9a-f]{32}$/.test(body.id),
    `${templateId}: it hands back a build id`, body.id);

  /* A 200 is not the same as having stored anything. */
  const doc = sanityStub.docs.get(DOC(body.id));
  ok(!!doc, `${templateId}: a document was actually written`, doc ? 'yes' : 'no');

  /* Everything below reads that document, so a missing one is reported once
     per assertion and the run carries on. A suite that throws here stops at
     the first template and hides the other four -- which is the opposite of
     what you want from the test that exists because something got through. */
  const field = (get, label, expected) => {
    if (!doc) { ok(false, `${templateId}: ${label}`, 'no document to read'); return; }
    const actual = get(doc);
    ok(actual === expected || (typeof expected === 'function' && expected(actual)),
      `${templateId}: ${label}`, JSON.stringify(actual));
  };
  field((d) => d.templateId, 'with the template on it', templateId);
  field((d) => d.photos?.[0]?.panel, 'and the panel', panelId);
  field((d) => d.photoKeys?.[0], 'keyed under the build',
    `personalisation/${body.id}/${panelId}.jpg`);
  field((d) => d.guardKey, 'the visitor is recorded as a hash',
    (v) => typeof v === 'string' && v.startsWith('v'));
  field((d) => d.origin, 'as a customer build', 'customer');

  /* The photograph itself. */
  const blobs = blobStub.dump('personalisation');
  ok(Object.keys(blobs).length === 1, `${templateId}: the photo is in the blob store`,
    Object.keys(blobs).join(', '));

  /* And the styling was asked for, which is the point of the upload. */
  ok(triggers.length === 1 && triggers[0].id === body.id && triggers[0].panel === panelId,
    `${templateId}: styling was triggered for it`, JSON.stringify(triggers[0] || null));

  /* The counter it will spend from, chosen from the template. The design was
     counted; the STYLE counter is not touched here, because the upload has not
     styled anything yet -- the background job bills that, and billing it twice
     is exactly the kind of thing worth being able to see. */
  const guard = blobStub.dump('spend-guard');
  ok(Object.keys(guard).some((k) => k.endsWith('/designs.json')),
    `${templateId}: the new design was counted`, Object.keys(guard).join(', '));
  ok(!Object.keys(guard).some((k) => k.includes('/style-')),
    `${templateId}: and no ${family} attempt was spent by the upload itself`,
    Object.keys(guard).join(', '));
}

/* --------------------------------------- 2. a second photo on the same build */

say('\n2. A SECOND PHOTO ON AN EXISTING BUILD\n');
{
  resetAll();
  const first = await upload({ templateId: 'strip', panelId: 'panel-01' });
  ok(first.status === 200, 'the first panel lands', String(first.status));

  const second = await upload({ templateId: 'strip', panelId: 'panel-02', id: first.body.id });
  ok(second.status === 200, 'and so does the second', String(second.status));
  ok(second.body.id === first.body.id, 'on the same build', second.body.id);

  const doc = sanityStub.docs.get(DOC(first.body.id)) || {};
  ok(doc.photos?.length === 2, 'the document holds both panels',
    (doc.photos || []).map((p) => p.panel).join(', ') || 'no document');
  ok(doc.photoKeys?.length === 2, 'and both keys', String(doc.photoKeys?.length));
  ok(Object.keys(blobStub.dump('personalisation')).length === 2, 'and both photos are stored');
}

/* --------------------------------- 3. at the limit: stored, not refused */

say('\n3. A CUSTOMER AT THEIR LIMIT KEEPS THEIR PHOTO\n');
{
  resetAll();
  /* One attempt, so the second upload is over the line. Read per request, so
     setting it here is all it takes. */
  process.env.STYLE_LIMIT_COVERS = '1';

  const first = await upload({ templateId: 'cover' });
  ok(first.status === 200, 'the first cover is fine', String(first.status));

  /* Spend the allowance the way the styler does. */
  const { bumpVisitor, visitorKey } = await import(`${ROOT}netlify/functions/_shared/spend-guard.mjs`);
  const guardStore = blobStub.getStore('spend-guard');
  const key = visitorKey(null, { ip: '203.0.113.7' });
  await bumpVisitor(guardStore, key, 'covers', 1);

  const second = await upload({ templateId: 'cover' });
  ok(second.status === 200, 'the upload at the limit is NOT refused', String(second.status));
  ok(second.status !== 429, 'specifically not a 429 before storage');

  const doc = sanityStub.docs.get(DOC(second.body.id)) || {};
  ok(!!doc._id, 'their build was still written', doc._id || 'no document');
  ok(Object.keys(blobStub.dump('personalisation')).length === 2,
    'and their photograph was still stored — both uploads are on disk',
    String(Object.keys(blobStub.dump('personalisation')).length));

  const row = doc.photos?.[0] || {};
  ok(row.styleStatus === 'limited', 'the panel says they are out of attempts',
    row.styleStatus || 'no row');
  ok(/maximum number of style attempts/i.test(row.styleError || ''),
    'with the message, not a failure', (row.styleError || 'no row').slice(0, 60));
  ok(!!row.limitedAt, 'and when it happened');
  ok(triggers.length === 0, 'nothing was sent to be styled', String(triggers.length));

  ok(second.body.style?.limited === true, 'the reply says so', JSON.stringify(second.body.style));
  ok(/contact\?/.test(second.body.style?.notice?.ctaHref || ''),
    'and carries the way to the artwork team', second.body.style?.notice?.ctaHref);

  /* And the team hears about it, once. */
  ok(resendStub.sent.length === 1, 'the team was emailed once', String(resendStub.sent.length));
  ok(/style attempts for today/i.test(resendStub.sent[0]?.subject || ''),
    'about the right thing', resendStub.sent[0]?.subject);

  const third = await upload({ templateId: 'cover' });
  ok(third.status === 200, 'a third upload still stores', String(third.status));
  ok(resendStub.sent.length === 1, 'and does not email again the same day',
    String(resendStub.sent.length));
}

/* ------------------------------ 4. the designs-per-hour guard still refuses */

say('\n4. THE DESIGNS-PER-HOUR GUARD STILL REFUSES OUTRIGHT\n');
{
  resetAll();
  const results = [];
  for (let i = 0; i < 5; i++) results.push(await upload({ templateId: 'cover' }));

  const okCount = results.filter((r) => r.status === 200).length;
  ok(okCount === 4, 'four new designs in an hour are allowed', String(okCount));

  const last = results[4];
  ok(last.status === 429, 'the fifth is refused', String(last.status));
  ok(last.body.reason === 'visitor-designs-per-hour', 'for the right reason', last.body.reason);
  ok(Object.keys(blobStub.dump('personalisation')).length === 4,
    'and nothing was stored for it — there is nothing to preserve at that point',
    String(Object.keys(blobStub.dump('personalisation')).length));
}

/* ------------------------------------------------- 5. the ordinary refusals */

say('\n5. THE REQUEST IS STILL VALIDATED\n');
{
  resetAll();
  const bad = new FormData();
  bad.set('photo', new Blob([JPEG], { type: 'image/jpeg' }), 'x.jpg');
  bad.set('panelId', 'not a panel id!');
  const res = await personaliseSave(
    new Request('https://test.local/api/personalise-save', { method: 'POST', body: bad }),
    { ip: '203.0.113.9' }
  );
  ok(res.status === 400, 'a bad panel id is a 400', String(res.status));

  const wrongType = new FormData();
  wrongType.set('photo', new Blob([JPEG], { type: 'application/pdf' }), 'x.pdf');
  wrongType.set('panelId', 'art');
  const res2 = await personaliseSave(
    new Request('https://test.local/api/personalise-save', { method: 'POST', body: wrongType }),
    { ip: '203.0.113.9' }
  );
  ok(res2.status === 400, 'so is a file that is not an image', String(res2.status));

  const res3 = await personaliseSave(
    new Request('https://test.local/api/personalise-save', { method: 'GET' }), {}
  );
  ok(res3.status === 405, 'and a GET is a 405', String(res3.status));

  ok(sanityStub.docs.size === 0, 'none of which wrote a document', String(sanityStub.docs.size));
}

say('\n5b. COVERS ARE CLASSIC ONLY (December 2026)\n');
{
  resetAll();
  const post = (fd) => personaliseSave(new Request('https://test.local/api/personalise-save', { method: 'POST', body: fd }), { ip: '203.0.113.9' });
  const cust = new FormData();
  cust.set('kind', 'customise'); cust.set('productId', 'product-gizmo'); cust.set('style', 'fullbleed');
  cust.set('recipe', JSON.stringify({ template: 'cover-fullbleed', svg: '<svg/>' }));
  let r = await post(cust);
  ok(r.status === 400 && /Classic/.test((await r.json()).error || ''), 'a customise of the full-bleed design is refused', String(r.status));

  const { body: made } = await upload({ templateId: 'cover' });
  const fin = new FormData();
  fin.set('id', made.id);
  fin.set('recipe', JSON.stringify({ template: 'cover-fullbleed', svg: '<svg/>' }));
  const before = JSON.stringify(sanityStub.docs.get(DOC(made.id)));
  r = await post(fin);
  ok(r.status === 400 && /no longer available/.test((await r.json()).error || ''), 'a new build finalised as the full-bleed cover is refused', String(r.status));
  ok(JSON.stringify(sanityStub.docs.get(DOC(made.id))) === before, 'and its document is left as it was');
}
{
  /* The studio: neither the full-bleed slot nor the full-bleed template can be saved. */
  resetAll();
  const studioSave = (await import(`${ROOT}netlify/functions/studio-save.mjs`)).default;
  const hadSecret = process.env.CSC_INTERNAL_SECRET, hadToken = process.env.SANITY_WRITE_TOKEN;
  process.env.CSC_INTERNAL_SECRET = 'studio-secret'; process.env.SANITY_WRITE_TOKEN ||= 'test-token';
  const save = (fields) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    return studioSave(new Request('https://test.local/api/studio-save', {
      method: 'POST', body: fd, headers: { 'X-CSC-Internal-Secret': 'studio-secret' },
    }));
  };
  const recipe = (template) => JSON.stringify({ template });
  let r = await save({ productId: 'product-gizmo', style: 'fullBleed', sceneSvg: '<svg/>', recipe: recipe('cover') });
  ok(r.status === 400 && /Classic only/.test((await r.json()).error || ''), 'studio: a replace into the full-bleed slot is refused', String(r.status));
  r = await save({ title: 'New Cover', sceneSvg: '<svg/>', recipe: recipe('cover-fullbleed') });
  ok(r.status === 400 && /Classic only/.test((await r.json()).error || ''), 'studio: a full-bleed cover cannot be saved as a product', String(r.status));
  ok(sanityStub.docs.size === 0, 'and neither wrote anything', String(sanityStub.docs.size));
  process.env.CSC_INTERNAL_SECRET = hadSecret; if (hadToken === undefined) delete process.env.SANITY_WRITE_TOKEN;
  if (hadSecret === undefined) delete process.env.CSC_INTERNAL_SECRET;
}

/* ----------------------------------- 6. no template is not a broken template */

say('\n6. AN UPLOAD WITH NO TEMPLATE\n');
{
  resetAll();
  const { status, body } = await upload({ templateId: null });
  ok(status === 200, 'an upload without a templateId still works', String(status));
  const doc = sanityStub.docs.get(DOC(body.id)) || {};
  ok(!!doc._id, 'and still writes its document', doc._id || 'no document');
  ok(doc.templateId === undefined, 'with no template on it yet', String(doc.templateId));
  ok(doc.styleSize === '2K', 'defaulting to 2K until the recipe says otherwise',
    doc.styleSize || 'no document');
}

/* ============================================================ checkout.mjs */

say('\n7. CHECKOUT: WHAT THE CUSTOMER IS ACTUALLY CHARGED\n');

/* The price table the handler prices from. Copied here deliberately: a test
   that imported PRICES would agree with the handler by construction and prove
   nothing about the number. */
const PRICE = {
  poster: { small: 9.99, medium: 12.99, large: 16.99 },
  'canvas-standard': { small: 26.99, medium: 31.99, large: 44.99 },
  'canvas-gallery': { small: 28.99, medium: 33.99, large: 46.99 },
};
const SHIPPING_PENCE = 495;
const FREE_OVER_PENCE = 5000;

const product = (slug, extra = {}) => ({
  _id: `product-${slug}`, _type: 'product', slug: { current: slug },
  title: slug, ...extra,
});
const build = (id, extra = {}) => ({
  _id: DOC(id), _type: 'pendingPersonalisation', ...extra,
});
const seed = (...docs) => { for (const d of docs) sanityStub.docs.set(d._id, d); };

const line = (extra = {}) => ({
  productId: 'product-gizmo', slug: 'gizmo', title: 'Gizmo',
  format: 'poster', size: 'small', quantity: 1, unitPrice: 0.01, ...extra,
});

const postCheckout = async (items) => {
  const res = await checkout(
    new Request('https://test.local/api/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items }),
    }),
    {}
  );
  return { status: res.status, body: await res.json().catch(() => ({})) };
};

/* ---- the product's own _id goes to Stripe, from Sanity, not the basket ---- */
{
  resetAll();
  seed(product('gizmo'));
  const { status } = await postCheckout([line({ productId: 'whatever-the-browser-said' })]);
  const meta = stripeStub.linesOf(stripeStub.lastSession())[0]?.metadata || {};
  ok(status === 200 && meta.productDocId === 'product-gizmo',
    "checkout stamps the product's _id, read from Sanity by slug, as productDocId", JSON.stringify(meta));
  ok(meta.productId === 'whatever-the-browser-said' && meta.productDocId !== meta.productId,
    "and never takes it from the basket's productId");
}

/* ---- every product type, at its own price ---- */
for (const [format, sizes] of Object.entries(PRICE)) {
  for (const [size, pounds] of Object.entries(sizes)) {
    resetAll();
    seed(product('gizmo'));
    const { status } = await postCheckout([line({ format, size, quantity: 2 })]);
    const charged = stripeStub.linesOf(stripeStub.lastSession())[0];
    ok(status === 200 && charged?.unitPence === Math.round(pounds * 100),
      `${format}/${size} is charged £${pounds.toFixed(2)}`,
      charged ? `${charged.unitPence}p` : `status ${status}`);
  }
}

{
  /* ---- the client's price is ignored ---- */
  resetAll();
  seed(product('gizmo'));
  await postCheckout([line({ unitPrice: 0.01, format: 'poster', size: 'large' })]);
  ok(stripeStub.linesOf(stripeStub.lastSession())[0].unitPence === 1699,
    'a line claiming to cost 1p is charged the table price',
    `${stripeStub.linesOf(stripeStub.lastSession())[0].unitPence}p`);

  /* ---- shipping, and the free threshold ---- */
  resetAll();
  seed(product('gizmo'));
  await postCheckout([line({ format: 'poster', size: 'small' })]);
  let ship = stripeStub.lastSession().shipping_options[0].shipping_rate_data;
  ok(ship.fixed_amount.amount === SHIPPING_PENCE, 'a small order pays postage',
    `${ship.fixed_amount.amount}p`);
  /* Postage is a shipping rate, not a line, so a promotion code cannot touch it;
     and no `discounts` is passed, which Stripe would refuse alongside this. */
  ok(stripeStub.lastSession().allow_promotion_codes === true, 'promotion codes are accepted');
  ok(!('discounts' in stripeStub.lastSession()), 'and no discount is forced on the session');
  ok(!stripeStub.linesOf(stripeStub.lastSession()).some((l) => /deliver|postage|shipping/i.test(l.name)),
    'postage is not a line item');

  resetAll();
  seed(product('gizmo'));
  /* Two, because one gallery canvas at £46.99 is UNDER the threshold -- which
     this fixture got wrong first time round and the assertion caught. */
  await postCheckout([line({ format: 'canvas-gallery', size: 'large', quantity: 2 })]);
  ship = stripeStub.lastSession().shipping_options[0].shipping_rate_data;
  ok(ship.fixed_amount.amount === 0, `over £${FREE_OVER_PENCE / 100} postage is free`,
    `${ship.fixed_amount.amount}p`);
  ok(/FREE UK delivery/.test(ship.display_name), 'and says so', ship.display_name);
}

say('\n8. CHECKOUT: PERSONALISED AND CUSTOMISED LINES\n');
{
  const BUILD = `pp-${'a'.repeat(32)}`;

  /* ---- the £10 personalisation fee, off the product ---- */
  resetAll();
  seed(
    product('gizmo', { personalisationFee: 10 }),
    build(BUILD, { kind: null, productId: 'product-gizmo' })
  );
  let r = await postCheckout([line({ personalisationId: BUILD })]);
  let charged = stripeStub.linesOf(stripeStub.lastSession())[0];
  ok(r.status === 200, 'a personalised line is accepted', String(r.status));
  ok(charged.unitPence === Math.round((9.99 + 10) * 100),
    'charged the print price plus the £10 artwork fee', `${charged.unitPence}p`);
  ok(charged.metadata.buildKind === 'personalised', 'stamped as a personalised build',
    charged.metadata.buildKind);
  ok(charged.metadata.personalisationId === BUILD, 'with the build id for the webhook',
    charged.metadata.personalisationId);
  ok(charged.metadata.personalisationFee === '10', 'and the fee that was charged',
    charged.metadata.personalisationFee);
  ok(/includes £10.00 personalisation/.test(charged.description),
    'and the customer is told on the Stripe page', charged.description);

  /* ---- the thumbnail Stripe fetches, derived not supplied ---- */
  ok(charged.images.length === 1
    && charged.images[0] === `https://test.local/api/personalisation-thumb/${BUILD}`,
    'the line image is derived from the build id', charged.images[0]);

  resetAll();
  seed(product('gizmo'));
  await postCheckout([line({ images: ['https://evil.test/x.png'] })]);
  ok((stripeStub.linesOf(stripeStub.lastSession())[0].images || []).length === 0,
    'an ordinary line gets no image, and none can be supplied by the client');

  /* ---- a personalised product with no fee is REFUSED, never undercharged ---- */
  resetAll();
  seed(product('gizmo'), build(BUILD, { productId: 'product-gizmo' }));
  r = await postCheckout([line({ personalisationId: BUILD })]);
  ok(r.status === 400, 'a personalised line with no fee on the product is refused',
    String(r.status));
  ok(/not priced yet/.test(r.body.error || ''), 'and says so rather than selling it cheap',
    r.body.error);
  ok(stripeStub.sessions.length === 0, 'no session was created');

  /* ---- customise: the fee resolution, all three ways ---- */
  const CUSTOMISE = `pp-${'b'.repeat(32)}`;
  const customiseCase = async (customiseFee) => {
    resetAll();
    seed(
      product('gizmo', { personalisationFee: 10, ...(customiseFee === undefined ? {} : { customiseFee }) }),
      build(CUSTOMISE, { kind: 'customise', productId: 'product-gizmo', artworkStyle: 'fullBleed' })
    );
    const out = await postCheckout([line({ personalisationId: CUSTOMISE })]);
    return { ...out, charged: stripeStub.linesOf(stripeStub.lastSession())[0] || null };
  };

  let c = await customiseCase(undefined);
  ok(c.status === 200 && c.charged.unitPence === Math.round((9.99 + 5) * 100),
    'a customise line with NO fee on the product uses the £5 default',
    c.charged ? `${c.charged.unitPence}p` : `status ${c.status}`);
  ok(c.charged.metadata.buildKind === 'customise', 'and is stamped as a customise build',
    c.charged.metadata.buildKind);
  ok(/includes £5.00 customising/.test(c.charged.description), 'described as customising, not personalisation',
    c.charged.description);
  ok(c.charged.metadata.artworkStyle === 'fullBleed',
    'and takes its style from the BUILD, not the browser', c.charged.metadata.artworkStyle);

  c = await customiseCase(700);
  ok(c.status === 200 && c.charged.unitPence === Math.round((9.99 + 7) * 100),
    'a customise fee SET on the product is used', `${c.charged.unitPence}p`);

  for (const bad of [0, -5, 1.5, '700', null]) {
    c = await customiseCase(bad);
    if (bad === null) {
      ok(c.status === 200 && c.charged.unitPence === Math.round((9.99 + 5) * 100),
        'an explicit null is the ordinary case and takes the default', `${c.charged.unitPence}p`);
    } else {
      ok(c.status === 400, `a customise fee of ${JSON.stringify(bad)} is refused`, String(c.status));
      ok(/not priced yet/.test(c.body.error || ''), '  with a message, not a guess', c.body.error);
    }
  }

  /* ---- a customise line is NOT charged the personalisation fee ---- */
  c = await customiseCase(500);
  ok(c.charged.unitPence !== Math.round((9.99 + 10) * 100),
    'a customise line never picks up the £10 personalisation fee', `${c.charged.unitPence}p`);
}

say('\n9. CHECKOUT: THE REFUSALS\n');
{
  resetAll(); seed(product('gizmo'));
  ok((await postCheckout([])).status === 400, 'an empty basket is a 400');
  ok((await postCheckout([line({ format: 'nonsense' })])).status === 400,
    'an unknown format is a 400');
  ok((await postCheckout([line({ size: 'enormous' })])).status === 400,
    'an unknown size is a 400');
  for (const quantity of [0, -1, 1.5, 100, 'two', null]) {
    ok((await postCheckout([line({ quantity })])).status === 400,
      `a quantity of ${JSON.stringify(quantity)} is a 400`);
  }
  ok((await postCheckout([line({ personalisationId: 'not-a-build' })])).status === 400,
    'a malformed build reference is a 400');

  /* Covers are Classic only from December 2026: a full-bleed stock line is
     refused whether or not the product still has the slot, and says how to fix it. */
  resetAll(); seed(product('gizmo'));
  let r = await postCheckout([line({ artworkStyle: 'fullBleed' })]);
  ok(r.status === 400 && /no longer available/.test(r.body.error || ''),
    'a full-bleed line on a product without one is refused', r.body.error);

  resetAll();
  seed(product('gizmo', { fullBleed: { printFile: { asset: { _ref: 'image-x' } } } }));
  r = await postCheckout([line({ artworkStyle: 'fullBleed' })]);
  ok(r.status === 400 && /no longer available/.test(r.body.error || '') && !stripeStub.lastSession(),
    'and on a product that still has one: no session is made', r.body.error);
  await postCheckout([line({})]);
  let charged = stripeStub.linesOf(stripeStub.lastSession())[0];
  ok(charged.metadata.artworkStyle === 'classic' && !/Classic|Full bleed/.test(charged.description),
    'that product sells Classic, unlabelled: there is no style to name', charged.description);

  resetAll(); seed(product('gizmo'));
  await postCheckout([line({})]);
  charged = stripeStub.linesOf(stripeStub.lastSession())[0];
  ok(charged.metadata.artworkStyle === 'classic', 'a line that says nothing is Classic',
    charged.metadata.artworkStyle);
  ok(!/Classic/.test(charged.description),
    'and is not labelled, because there was no choice to get wrong', charged.description);

  /* the failure paths */
  resetAll(); seed(product('gizmo'));
  const res405 = await checkout(new Request('https://test.local/api/checkout', { method: 'GET' }), {});
  ok(res405.status === 405, 'a GET is a 405', String(res405.status));

  resetAll(); seed(product('gizmo'));
  stripeStub.failures.create = true;
  r = await postCheckout([line({})]);
  ok(r.status === 500, 'Stripe refusing the session is a 500', String(r.status));
  ok(/Failed to create checkout session/.test(r.body.error || ''),
    'with a message the browser can show', r.body.error);
  stripeStub.failures.create = false;

  resetAll(); seed(product('gizmo'));
  const badJson = await checkout(new Request('https://test.local/api/checkout', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'not json',
  }), {});
  ok(badJson.status === 500, 'a body that is not JSON is caught, not thrown',
    String(badJson.status));
}

/* ============================================================= webhook.mjs */

say('\n10. WEBHOOK: A PAID SESSION BECOMES AN ORDER\n');

const stripeEvent = (type, object) => JSON.stringify({
  id: `evt_${Math.random().toString(16).slice(2, 10)}`,
  type,
  data: { object },
});

const paidSession = (extra = {}) => ({
  id: 'cs_test_paid_1',
  payment_status: 'paid',
  payment_intent: 'pi_test_1',
  amount_total: 1999,
  currency: 'gbp',
  customer_details: { email: 'buyer@test.local', name: 'A Buyer', address: {} },
  collected_information: {
    shipping_details: {
      name: 'A Buyer',
      address: {
        line1: '1 Test Street', line2: '', city: 'London',
        state: '', postal_code: 'E1 1AA', country: 'GB',
      },
    },
  },
  metadata: {},
  ...extra,
});

const postWebhook = async (body, sig = 'good-signature') => {
  renders = [];
  const res = await webhook(
    new Request('https://test.local/api/webhook', {
      method: 'POST',
      headers: { 'stripe-signature': sig, 'Content-Type': 'application/json' },
      body,
    }),
    {}
  );
  return { status: res.status, text: await res.text() };
};

/** A paid session whose line item carries a build, as checkout stamps it. */
function seedPaidSessionWithBuild(buildId, id = 'cs_test_paid_1') {
  const session = paidSession({ id });
  stripeStub.sessions.push({
    ...session,
    line_items: [{
      price_data: {
        currency: 'gbp',
        unit_amount: 1999,
        product_data: {
          name: 'Gizmo',
          metadata: {
            productId: 'product-gizmo', slug: 'gizmo', format: 'poster', size: 'small',
            artworkStyle: 'classic',
            ...(buildId ? { personalisationId: buildId, personalisationFee: '10', buildKind: 'personalised' } : {}),
          },
        },
      },
      quantity: 1,
    }],
  });
  return session;
}

/* ---- the order line carries the product's _id beside its title and slug ---- */
{
  resetAll();
  seed(product('gizmo', { title: 'Gizmo' }));
  const withId = paidSession({ id: 'cs_test_with_id' });
  stripeStub.sessions.push({ ...withId, line_items: [{ price_data: { currency: 'gbp', unit_amount: 1999, product_data: {
    name: 'Gizmo', metadata: { productId: 'from-the-basket', productDocId: 'product-gizmo', slug: 'gizmo', format: 'poster', size: 'small', artworkStyle: 'classic' },
  } }, quantity: 1 }] });
  await postWebhook(stripeEvent('checkout.session.completed', withId));
  const l1 = (sanityStub.docs.get(`order.${withId.id}`)?.lineItems || []).find((l) => l.productTitle === 'Gizmo');
  ok(l1?.productId === 'product-gizmo' && l1?.productSlug === 'gizmo' && l1?.productTitle === 'Gizmo',
    "a catalogue line stores the product's _id (from productDocId) with its slug and title", JSON.stringify(l1 && { id: l1.productId, slug: l1.productSlug }));
  resetAll();
  seed(product('gizmo', { title: 'Gizmo' }));
  const noId = paidSession({ id: 'cs_test_no_id' });
  stripeStub.sessions.push({ ...noId, line_items: [{ price_data: { currency: 'gbp', unit_amount: 1999, product_data: {
    name: 'Gizmo', metadata: { productId: 'from-the-basket', slug: 'gizmo', format: 'poster', size: 'small', artworkStyle: 'classic' },
  } }, quantity: 1 }] });
  await postWebhook(stripeEvent('checkout.session.completed', noId));
  const l2 = (sanityStub.docs.get(`order.${noId.id}`)?.lineItems || [])[0];
  ok(l2 && !('productId' in l2), "a session from before (no productDocId) writes no productId, and never the basket's", JSON.stringify(l2 && Object.keys(l2)));
}

{
  resetAll();
  const session = seedPaidSessionWithBuild(null);
  const r = await postWebhook(stripeEvent('checkout.session.completed', session));
  ok(r.status === 200, 'a paid session is accepted', `${r.status} ${r.text}`);

  const order = sanityStub.docs.get(`order.${session.id}`);
  ok(!!order, 'an order document was created', order ? 'yes' : 'no');
  ok(order?._type === 'order', 'of type order', order?._type);
  ok(/^CSC-\d+$/.test(order?.orderNumber || ''), 'with a sequential order number',
    order?.orderNumber);
  ok(order?.status === 'received', 'marked received', order?.status);
  ok(order?.stripeSessionId === session.id, 'tied to the session', order?.stripeSessionId);
  ok(order?.customerEmail === 'buyer@test.local', 'with the customer on it', order?.customerEmail);
  ok(order?.shippingAddress?.postcode === 'E1 1AA', 'and the shipping address',
    order?.shippingAddress?.postcode);
  ok(!!order?.paidAt, 'and when it was paid');

  /* The counter, which is the part that must never hand out the same number
     twice. */
  const counter = sanityStub.docs.get('orderCounter.csc');
  ok(counter?.lastOrderNumber === 1001, 'the order counter was incremented once',
    String(counter?.lastOrderNumber));

  /* SHIPPING_ENABLED unset: the order is written exactly as before. */
  ok(!('parcelPlan' in (order || {})) && !('shipment' in (order || {})),
    'with shipping off, no parcel plan or shipment is written');
}

say('\n10s. WEBHOOK: WITH SHIPPING ON, THE ORDER IS PROPOSED A PARCEL PLAN\n');

{
  resetAll();
  process.env.SHIPPING_ENABLED = 'true';
  try {
    const session = seedPaidSessionWithBuild(null, 'cs_test_ship_1');
    const r = await postWebhook(stripeEvent('checkout.session.completed', session));
    ok(r.status === 200, 'a paid session is accepted', `${r.status} ${r.text}`);
    const order = sanityStub.docs.get(`order.${session.id}`);
    ok(order?.shipment?.status === 'none', 'the shipment starts "none"', order?.shipment?.status);
    ok(order?.parcelPlan?.length === 1 && order.parcelPlan[0].band === 'P1',
      'one parcel, in the poster 12x8 band', JSON.stringify(order?.parcelPlan?.map((p) => p.band)));
    ok(order?.parcelPlan?.[0]?.items?.[0]?.lineKey === order?.lineItems?.[0]?._key,
      '  holding the order line by its key');
    ok(!order?.shipment?.planProblem, '  with no problem to flag');
  } finally {
    delete process.env.SHIPPING_ENABLED;
  }
}

say('\n10p. WEBHOOK: A PROMOTION CODE IS RECORDED, AND SHIPPING IS NOT DISCOUNTED\n');

{
  /* £19.99 print + £4.95 delivery, 10% off the goods: Stripe charges
     1999 - 200 + 495 = 2294. The code is entered on Stripe's page, so the
     webhook is the first place it is known. */
  resetAll();
  stripeStub.promotionCodes.set('promo_test_1', { id: 'promo_test_1', code: 'POW10' });
  const session = seedPaidSessionWithBuild(null, 'cs_test_promo_1');
  const discounted = {
    ...session,
    amount_total: 2294,
    shipping_cost: { amount_total: 495 },
    total_details: { amount_discount: 200, amount_shipping: 495, amount_tax: 0 },
  };
  Object.assign(stripeStub.sessions.find((s) => s.id === session.id), {
    ...discounted,
    total_details: {
      ...discounted.total_details,
      breakdown: { discounts: [{ amount: 200, discount: { promotion_code: 'promo_test_1', coupon: { id: 'co_1', name: 'Welcome 10%' } } }] },
    },
  });
  const r = await postWebhook(stripeEvent('checkout.session.completed', discounted));
  ok(r.status === 200, 'a discounted session is accepted', `${r.status} ${r.text}`);

  const order = sanityStub.docs.get(`order.${session.id}`);
  ok(order?.discountAmount === 2, 'the order records the discount', String(order?.discountAmount));
  ok(order?.discountCode === 'POW10', 'and the code the customer typed', order?.discountCode);
  ok(order?.totalAmount === 22.94, 'the total is what Stripe charged', String(order?.totalAmount));
  ok(order?.shippingCost === 4.95, 'shipping is full price', String(order?.shippingCost));

  ok(resendStub.sent.length === 2, 'both emails went out', String(resendStub.sent.length));
  for (const [who, mail] of [['customer', resendStub.sent[0]], ['team', resendStub.sent[1]]]) {
    const html = mail?.html || '';
    ok(html.includes('Discount (POW10):') && html.includes('&minus;£2.00'),
      `the ${who} email shows "Discount (POW10) −£2.00"`);
    ok(html.includes('£4.95') && html.includes('£22.94'),
      `and full-price shipping with the real total`);
  }
}

{
  /* The code cannot be read (the lookup fails): the amount is on the event
     itself, so the order and emails still carry it, labelled plainly. */
  resetAll();
  const session = seedPaidSessionWithBuild(null, 'cs_test_promo_2');
  const discounted = {
    ...session,
    amount_total: 1799,
    shipping_cost: { amount_total: 0 },
    total_details: { amount_discount: 200 },
  };
  Object.assign(stripeStub.sessions.find((s) => s.id === session.id), {
    total_details: { amount_discount: 200, breakdown: { discounts: [{ amount: 200, discount: { promotion_code: 'promo_missing' } }] } },
  });
  const r = await postWebhook(stripeEvent('checkout.session.completed', discounted));
  ok(r.status === 200, 'a failed code lookup does not fail the order', `${r.status} ${r.text}`);
  const order = sanityStub.docs.get(`order.${session.id}`);
  ok(order?.discountAmount === 2 && order?.discountCode === undefined,
    'the amount is still recorded, without a code', `${order?.discountAmount} ${order?.discountCode}`);
  ok((resendStub.sent[1]?.html || '').includes('Discount:'), 'the email says "Discount"');
}

{
  /* No code: nothing about discounts appears anywhere. */
  resetAll();
  const session = seedPaidSessionWithBuild(null, 'cs_test_promo_3');
  await postWebhook(stripeEvent('checkout.session.completed', session));
  const order = sanityStub.docs.get(`order.${session.id}`);
  ok(order && !('discountAmount' in order) && !('discountCode' in order),
    'an undiscounted order carries no discount fields');
  ok(!resendStub.sent.some((m) => (m.html || '').includes('Discount')), 'and its emails no discount row');
}

say('\n10r. WEBHOOK: A WELCOME CODE FROM A REPEAT EMAIL IS FLAGGED, NOT BLOCKED\n');

/* Stripe cannot enforce POW10's "first order only" on a guest checkout, so
   the webhook looks for an earlier order from the same email and tells the
   team. The customer sees nothing and the order goes ahead. */
function discountedSession(id, promoId) {
  const session = seedPaidSessionWithBuild(null, id);
  const discounted = {
    ...session,
    amount_total: 2294,
    shipping_cost: { amount_total: 495 },
    total_details: { amount_discount: 200, amount_shipping: 495, amount_tax: 0 },
  };
  Object.assign(stripeStub.sessions.find((s) => s.id === id), {
    ...discounted,
    total_details: { ...discounted.total_details, breakdown: { discounts: [{ amount: 200, discount: { promotion_code: promoId } }] } },
  });
  return discounted;
}
const earlierOrder = () => sanityStub.docs.set('order.cs_test_earlier', {
  _id: 'order.cs_test_earlier', _type: 'order', orderNumber: 'CSC-0999',
  customerEmail: 'Buyer@Test.Local', stripeSessionId: 'cs_test_earlier', createdAt: '2026-10-01T10:00:00Z',
});
const welcome = { id: 'promo_pow10', code: 'POW10', restrictions: { first_time_transaction: true } };

{
  resetAll();
  earlierOrder();
  stripeStub.promotionCodes.set('promo_pow10', welcome);
  const r = await postWebhook(stripeEvent('checkout.session.completed', discountedSession('cs_test_repeat', 'promo_pow10')));
  const order = sanityStub.docs.get('order.cs_test_repeat');
  ok(r.status === 200 && !!order, 'the order is created, not blocked', `${r.status} ${r.text}`);
  ok(/CSC-0999/.test(order?.repeatWelcomeCode || ''), 'flagged repeatWelcomeCode, naming the earlier order (any case of email)',
    order?.repeatWelcomeCode);
  ok(order?.discountCode === 'POW10' && order?.totalAmount === 22.94, 'the discount is still recorded as charged');
  const team = resendStub.sent[1] || {};
  ok(/⚠ REPEAT WELCOME CODE — /.test(team.subject || '') && (team.html || '').includes('Repeat welcome code'),
    'the team email subject and banner say so', team.subject);
  const cust = resendStub.sent[0] || {};
  ok(!/repeat|welcome code|CSC-0999/i.test(`${cust.subject} ${cust.html}`), 'the customer email says nothing about it');
}
{
  resetAll();
  stripeStub.promotionCodes.set('promo_pow10', welcome);
  await postWebhook(stripeEvent('checkout.session.completed', discountedSession('cs_test_first', 'promo_pow10')));
  ok(!('repeatWelcomeCode' in (sanityStub.docs.get('order.cs_test_first') || {})), 'a genuine first order: no flag');
}
{
  resetAll();
  earlierOrder();
  stripeStub.promotionCodes.set('promo_pow10_plain', { id: 'promo_pow10_plain', code: 'POW10' });
  await postWebhook(stripeEvent('checkout.session.completed', discountedSession('cs_test_repeat2', 'promo_pow10_plain')));
  ok(!!sanityStub.docs.get('order.cs_test_repeat2')?.repeatWelcomeCode,
    'POW10 is recognised by name even without the first-time restriction');
}
{
  resetAll();
  earlierOrder();
  stripeStub.promotionCodes.set('promo_other', { id: 'promo_other', code: 'SUMMER5', restrictions: { first_time_transaction: false } });
  await postWebhook(stripeEvent('checkout.session.completed', discountedSession('cs_test_other', 'promo_other')));
  ok(!('repeatWelcomeCode' in (sanityStub.docs.get('order.cs_test_other') || {})), 'a repeat buyer with another code: no flag');
}

say('\n10a. WEBHOOK: A STOCK LINE WITH NO PRINT FILE IS FLAGGED, NOT BLOCKED\n');

/* 62 published products have a listing image and no print file, so they sell
   like anything else and produce an order nobody can fulfil. Purchase is
   deliberately NOT blocked -- the money is taken and the customer is owed the
   print either way -- so the whole defence is that the gap is impossible to
   miss afterwards. That is what these assertions are about. */

/* The team email, picked out by recipient: two sends happen per order, customer
   then team, and only the team one carries the alert. */
const teamMail = () => resendStub.sent.find((m) => (m.to || []).includes('team@test.local'));

/* The predicate behind "Orders → Needs attention" in studio/sanity.config.ts:
   count(lineItems[!defined(printFile) && !defined(buildKind)]) > 0. Written out
   here rather than imported -- the desk filter is GROQ in a TS config and cannot
   be -- so if one of the two changes, the other has to be looked at. */
const needsAttention = (order) =>
  (order?.lineItems || []).filter((l) => !l.printFile && !l.buildKind).length;

const LISTING_REF = 'image-listing-as-bought-1333x2000-jpg';

{
  resetAll();
  /* A product exactly as those 62 are in production: a listing image, so it
     looks complete and sells normally, and no print file behind it. */
  seed(product('gizmo', { images: [{ asset: { _ref: LISTING_REF } }] }));
  const session = seedPaidSessionWithBuild(null);
  const r = await postWebhook(stripeEvent('checkout.session.completed', session));

  ok(r.status === 200, 'the order is NOT blocked', `${r.status} ${r.text}`);
  const order = sanityStub.docs.get(`order.${session.id}`);
  ok(!!order, 'the order document was still created');
  ok(order?.lineItems?.[0]?.printFile === undefined,
    'and its line carries no print file');
  ok(resendStub.sent.length === 2, 'both emails still went out',
    String(resendStub.sent.length));

  const html = teamMail()?.html || '';
  /* No style in the parentheses: gizmo has one style, so there was nothing to
     choose and naming "Classic cover" against it would be wrong. A cover with
     both styles is covered in section 10b. */
  ok(html.includes('PRINT FILE MISSING &mdash; Gizmo'),
    'the team email names the product');
  ok(!/PRINT FILE MISSING &mdash; Gizmo \(/.test(html),
    'and does NOT invent a style for a one-style product');
  ok(html.indexOf('PRINT FILE MISSING') < html.indexOf('Shipping Address'),
    'at the top, above the order detail rather than buried in it');
  /* fix/email-logos: the team alert opens with CSC's own logo bar, and names
     no other brand of the estate. */
  const CSC_LOGO = 'https://cdn.sanity.io/images/lwbwahym/production/d3b36041ed3eb60d6ef9e6a6353c30ab79363be4-440x440.png';
  ok(html.includes(CSC_LOGO) && html.indexOf(CSC_LOGO) < html.indexOf('NEW ORDER RECEIVED'),
    'the team email opens with the CSC logo, above the banner');
  const otherBrand = ['pixel8multimedia', 'wyrmfuel', 'thefuglys', 'labrats', 'catsoncrack', 'bikerbabies', 'dottyandfriends', 'themetavision']
    .find((b) => html.toLowerCase().includes(b));
  ok(!otherBrand, 'and carries no other brand\'s logo or domain', otherBrand);
  ok(needsAttention(order) === 1, 'and the order matches Needs attention',
    `${needsAttention(order)} line(s)`);

  ok(order?.lineItems?.[0]?.listingImageRef?.asset?._ref === LISTING_REF,
    'the image as bought is pinned to the asset the customer saw',
    order?.lineItems?.[0]?.listingImageRef?.asset?._ref);
}

{
  resetAll();
  seed(product('gizmo', {
    images: [{ asset: { _ref: LISTING_REF } }],
    printFile: { asset: { _ref: 'file-print-master', url: 'https://cdn.test/print.png' } },
  }));
  const session = seedPaidSessionWithBuild(null, 'cs_test_paid_2');
  const r = await postWebhook(stripeEvent('checkout.session.completed', session));
  ok(r.status === 200, 'a printable line is accepted', String(r.status));

  const order = sanityStub.docs.get(`order.${session.id}`);
  ok(order?.lineItems?.[0]?.printFile === 'https://cdn.test/print.png',
    'the line carries the resolved print file', order?.lineItems?.[0]?.printFile);
  ok(!(teamMail()?.html || '').includes('PRINT FILE MISSING'),
    'no alert in the team email');
  ok(needsAttention(order) === 0, 'and nothing for Needs attention');
  ok(order?.lineItems?.[0]?.listingImageRef?.asset?._ref === LISTING_REF,
    'the image as bought is pinned on a good line too');
}

{
  /* A built line carries no print file BY DESIGN -- it is printed from the
     render on its own Personalisations entry. If that counted as missing, every
     personalised order would raise a false alarm, which is the fastest way to
     teach somebody to ignore the banner. */
  resetAll();
  const BUILD = `pp-${'d'.repeat(32)}`;
  seed(product('gizmo', { images: [{ asset: { _ref: LISTING_REF } }] }));
  sanityStub.docs.set(DOC(BUILD), {
    _id: DOC(BUILD), _type: 'pendingPersonalisation', status: 'draft',
    photos: [{ panel: 'art', styleStatus: 'done', styledKey: 'k' }],
    templateId: 'cover',
  });
  const session = seedPaidSessionWithBuild(BUILD, 'cs_test_paid_3');
  const r = await postWebhook(stripeEvent('checkout.session.completed', session));
  ok(r.status === 200, 'a built line is accepted', String(r.status));

  const order = sanityStub.docs.get(`order.${session.id}`);
  ok(order?.lineItems?.[0]?.printFile === undefined,
    'it carries no print file, as designed');
  ok(!(teamMail()?.html || '').includes('PRINT FILE MISSING'),
    'and raises NO false alarm');
  ok(needsAttention(order) === 0, 'nor appears under Needs attention');
}

say('\n10b. WEBHOOK: SIZE READS THE WAY THE PICTURE IS SHAPED\n');
{
  /* A cover is portrait, so Medium is 12x18 on its order line -- not 18x12,
     which is the same size the other way up and the wrong number to put in
     front of the person buying a portrait picture. The orientation comes from
     the listing image's aspect ratio because no product carries an orientation
     field and 117 of the 311 are landscape. */
  resetAll();
  seed(product('gizmo', {
    images: [{ asset: { _ref: LISTING_REF, url: 'https://cdn.test/l.jpg', metadata: { dimensions: { aspectRatio: 0.6667 } } } }],
    printFile: { asset: { _ref: 'file-p', url: 'https://cdn.test/print.png' } },
  }));
  const session = seedPaidSessionWithBuild(null, 'cs_test_paid_pt');
  await postWebhook(stripeEvent('checkout.session.completed', session));
  const line = sanityStub.docs.get(`order.${session.id}`)?.lineItems?.[0];
  /* The fixture orders Small; what is under test is which way up it reads. */
  ok(line?.size === 'Small (8×12")', 'a portrait product says 8×12, not 12×8', line?.size);
  ok(!line?.artworkStyleLabel,
    'and a one-style product stores no style label', String(line?.artworkStyleLabel));
}
{
  resetAll();
  seed(product('gizmo', {
    images: [{ asset: { _ref: LISTING_REF, url: 'https://cdn.test/l.jpg', metadata: { dimensions: { aspectRatio: 1.5 } } } }],
    printFile: { asset: { _ref: 'file-p', url: 'https://cdn.test/print.png' } },
  }));
  const session = seedPaidSessionWithBuild(null, 'cs_test_paid_ls');
  await postWebhook(stripeEvent('checkout.session.completed', session));
  const line = sanityStub.docs.get(`order.${session.id}`)?.lineItems?.[0];
  ok(line?.size === 'Small (12×8")', 'a landscape product says 12×8, not 8×12', line?.size);
}
{
  /* A product that still has the old full-bleed slot (December 2026: covers
     are Classic only). Its Classic line is not labelled: there is no choice. */
  resetAll();
  seed(product('gizmo', {
    images: [{ asset: { _ref: LISTING_REF, url: 'https://cdn.test/l.jpg', metadata: { dimensions: { aspectRatio: 0.6667 } } } }],
    printFile: { asset: { _ref: 'file-p', url: 'https://cdn.test/print.png' } },
    fullBleed: { printFile: { asset: { _ref: 'file-fb', url: 'https://cdn.test/fb.png' } } },
  }));
  const session = seedPaidSessionWithBuild(null, 'cs_test_paid_two');
  await postWebhook(stripeEvent('checkout.session.completed', session));
  const line = sanityStub.docs.get(`order.${session.id}`)?.lineItems?.[0];
  ok(!line?.artworkStyleLabel,
    'a product with an old full-bleed slot no longer names Classic on the line', String(line?.artworkStyleLabel));
}

say('\n10c. THE PRINT FILE FOR AN ORDER LINE\n');
{
  /* The whole click-through, with nothing mocked but the network and the
     stores: start the job the way the page does, let the renderer run, ask for
     the status the way the page polls, and download the bytes. Then do it
     again to prove the cache, then change the artwork to prove it does not
     serve the old picture. */
  const SCENE_ID = 'studio-print-test';
  const scenePng = await sharp({
    create: { width: 64, height: 96, channels: 3, background: '#2266cc' },
  }).png().toBuffer();

  /* A minimal but real scene: a tokenised panel that covers the canvas, which
     is the shape every icon has. */
  const sceneDoc = {
    template: 'icon-portrait',
    canvas: { width: 1200, height: 1800, dpi: 300 },
    output: { format: 'poster', faceInches: [4, 6], wrapInches: 0, fileInches: [4, 6] },
    panels: [{ id: 'art' }],
    svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 1800" width="1200" height="1800">'
      + '<defs><clipPath id="clip-art"><rect x="0" y="0" width="1200" height="1800"/></clipPath></defs>'
      + '<g clip-path="url(#clip-art)">'
      + '<image data-role="panel" data-panel="art" preserveAspectRatio="none" '
      + 'href="{{IMAGE:art}}" x="0" y="0" width="1200" height="1800"/></g></svg>',
  };

  const seedForPrint = (sceneBytes) => {
    resetAll();
    blobStub.getStore('studio').set(`studio/${SCENE_ID}/classic/scene.json`, sceneBytes);
    blobStub.getStore('studio').set(`studio/${SCENE_ID}/classic/art/art.png`, scenePng);
    seed(product('gizmo', {
      title: 'Gizmo',
      classicSceneId: SCENE_ID,
      images: [{ asset: { _ref: 'image-x', metadata: { dimensions: { aspectRatio: 0.6667 } } } }],
    }));
    sanityStub.docs.set('order-print-1', {
      _id: 'order-print-1', _type: 'order', orderNumber: 'CSC-2001',
      status: 'received',
      lineItems: [{
        _key: 'line-a', productTitle: 'Gizmo', productSlug: 'gizmo',
        size: 'Small (8×12")', sizeKey: 'small',
        format: 'Canvas (Gallery Frame)', formatKey: 'canvas-gallery',
        artworkStyle: 'classic', quantity: 1, unitPrice: 28.99,
      }],
    });
  };

  const api = (action, extra = '') =>
    new Request(`https://test.local/admin/api/order-print-file?action=${action}`
      + `&order=order-print-1&line=line-a${extra}`,
    { method: action === 'start' ? 'POST' : 'GET' });

  seedForPrint(JSON.stringify(sceneDoc));

  const started = await orderPrintFile(api('start'));
  const startBody = await started.json();
  ok(started.status === 202 || started.status === 200,
    'the page can start the job', `${started.status} ${JSON.stringify(startBody)}`);
  ok(printJobs.length === 1, 'and exactly one job reached the renderer',
    JSON.stringify(printJobs));
  ok(printJobs[0]?.orderId === 'order-print-1' && printJobs[0]?.lineKey === 'line-a',
    'for this order and this line');

  const st = await (await orderPrintFile(api('status'))).json();
  ok(st.state === 'ready', 'and the status says ready once it has run', JSON.stringify(st).slice(0, 160));
  /* 8x12 face + 2.5in gallery wrap = 13x17 in = 3900x5100 at 300dpi. */
  ok(st.width === 3900 && st.height === 5100,
    'at the size that line was ordered, wrap included', `${st.width}x${st.height}`);
  ok(st.dpi === 300, 'and 300 dpi', String(st.dpi));
  ok(st.route === 'scene', 'made from the saved design', st.route);

  /* The bytes no longer come from this function: a serverless response is
     capped at 6 MB buffered and 20 MB streamed, and every print file CSC makes
     is over the first. They are streamed by an edge function instead, and this
     action redirects to it so an old link still lands somewhere that works.
     See tools/builder/print-download-tests.mjs. */
  const dl = await orderPrintFile(api('download'));
  ok(dl.status === 302, 'the download action redirects to the streaming route', String(dl.status));
  const to = dl.headers.get('location') || '';
  ok(to.startsWith('/admin/api/print-file/download?'), 'to the edge route', to);
  ok(/order=order-print-1/.test(to) && /line=line-a/.test(to),
    'carrying this order and line', to);

  /* What the edge function would then serve: the note names a key, and the key
     holds the finished file. Fetched the way the edge function fetches it. */
  const prints = blobStub.getStore('order-prints');
  const note = JSON.parse(await prints.get('pending/order-print-1/line-a.state'));
  ok(note?.state === 'ready' && !!note.key, 'and the note it reads names a file', note?.key);
  const meta = await prints.getMetadata(note.key);
  ok(/csc-2001-gizmo-small-portrait-gallery\.png/.test(meta?.metadata?.filename || ''),
    'named so a human can file it', meta?.metadata?.filename);
  const bytes = Buffer.from(await prints.get(note.key, { type: 'arrayBuffer' }));
  ok(bytes.length > 1000 && bytes[0] === 0x89 && bytes.toString('ascii', 1, 4) === 'PNG',
    'and the bytes really are a PNG', `${bytes.length} bytes`);
  const dims = await sharp(bytes).metadata();
  ok(dims.width === 3900 && dims.height === 5100,
    'of the right pixel size', `${dims.width}x${dims.height}`);

  /* ---- second request: the same file, not a second render ----
     The renderer is asked again on purpose -- only it can tell whether the
     artwork still matches -- so what proves the cache is that the file was not
     REMADE: same key, same madeAt. */
  const firstMadeAt = st.madeAt;
  const again = await orderPrintFile(api('start'));
  const againBody = await again.json();
  ok(againBody.state === 'ready' && againBody.cached === true,
    'a second request is served from the cache', JSON.stringify(againBody).slice(0, 120));
  ok(againBody.madeAt === firstMadeAt,
    'and nothing was rasterised again', `${firstMadeAt} -> ${againBody.madeAt}`);

  /* ---- the artwork changes: the cached file must NOT be served ---- */
  const keyBefore = (await (await orderPrintFile(api('status'))).json()).source;
  const changed = { ...sceneDoc, canvas: { width: 1200, height: 1800, dpi: 300 }, note: 'redrawn' };
  blobStub.getStore('studio').set(`studio/${SCENE_ID}/classic/scene.json`, JSON.stringify(changed));
  await orderPrintFile(api('start'));
  const after = await (await orderPrintFile(api('status'))).json();
  ok(after.source !== keyBefore,
    'a changed design makes a different file rather than serving the old one',
    `${keyBefore} -> ${after.source}`);
  ok(after.state === 'ready' && after.width === 3900, 'and the new one is still right');

  /* ---- a product renamed since the order: found by its _id ----
     The line was stamped with the product's _id, title "Gizmo" and slug
     "gizmo"; since then both title and slug have changed. By id it still
     prints; a line without the id (an older order) fails exactly as before. */
  const seedRenamed = (withId) => {
    resetAll();
    blobStub.getStore('studio').set(`studio/${SCENE_ID}/classic/scene.json`, JSON.stringify(sceneDoc));
    blobStub.getStore('studio').set(`studio/${SCENE_ID}/classic/art/art.png`, scenePng);
    seed(product('gizmo-deluxe', {
      _id: 'product-gizmo', title: 'Gizmo Deluxe', classicSceneId: SCENE_ID,
      images: [{ asset: { _ref: 'image-x', metadata: { dimensions: { aspectRatio: 0.6667 } } } }],
    }));
    sanityStub.docs.set('order-print-1', {
      _id: 'order-print-1', _type: 'order', orderNumber: 'CSC-2001', status: 'received',
      lineItems: [{
        _key: 'line-a', productTitle: 'Gizmo', productSlug: 'gizmo', ...(withId ? { productId: 'product-gizmo' } : {}),
        size: 'Small (8×12")', sizeKey: 'small', format: 'Canvas (Gallery Frame)', formatKey: 'canvas-gallery',
        artworkStyle: 'classic', quantity: 1, unitPrice: 28.99,
      }],
    });
  };
  seedRenamed(true);
  await orderPrintFile(api('start'));
  const renamed = await (await orderPrintFile(api('status'))).json();
  ok(renamed.state === 'ready' && renamed.route === 'scene' && renamed.width === 3900,
    "a renamed product (new title AND slug) still prints, found by the line's productId", JSON.stringify(renamed).slice(0, 140));
  seedRenamed(false);
  await orderPrintFile(api('start'));
  const legacy = await (await orderPrintFile(api('status'))).json();
  /* The renderer answers 409 ("no product with slug ...") and the trigger
     records its own summary of that refusal; either way nothing is made. */
  ok(legacy.state === 'error' && /refused the job \(409\)|no product with slug "gizmo"/.test(legacy.error || '')
    && !(await blobStub.getStore('order-prints').list({ prefix: 'print/' })).blobs.length,
    'an older line without productId resolves exactly as before (and cannot follow the rename)', legacy.error);

  /* ---- a cover bought in both styles: two designs, two files ----
     The failure this guards is the one the order line's style exists for: two
     lines that look identical until you read which file to print. */
  resetAll();
  const sceneFor = (tint) => JSON.stringify({
    ...sceneDoc,
    template: 'cover-fullbleed',
    svg: sceneDoc.svg.replace('viewBox="0 0 1200 1800"', `viewBox="0 0 1200 1800" data-tint="${tint}"`),
  });
  blobStub.getStore('studio').set('studio/bl-classic/classic/scene.json', sceneFor('a'));
  blobStub.getStore('studio').set('studio/bl-classic/classic/art/art.png', scenePng);
  blobStub.getStore('studio').set('studio/bl-fb/fullBleed/scene.json', sceneFor('b'));
  blobStub.getStore('studio').set('studio/bl-fb/fullBleed/art/art.png', scenePng);
  seed(product('bruce-lee-cover', {
    title: 'Bruce Lee',
    classicSceneId: 'bl-classic',
    images: [{ asset: { _ref: 'image-bl', metadata: { dimensions: { aspectRatio: 0.6665 } } } }],
    fullBleed: {
      sceneId: 'bl-fb',
      listingImage: { asset: { _ref: 'image-blfb', metadata: { dimensions: { aspectRatio: 0.6665 } } } },
    },
  }));
  const twoLines = ['classic', 'fullBleed'].map((style, i) => ({
    _key: `bl-${style}`, productTitle: 'Bruce Lee', productSlug: 'bruce-lee-cover',
    size: 'Medium (12×18")', sizeKey: 'medium',
    format: 'Poster Print', formatKey: 'poster',
    artworkStyle: style, quantity: 1, unitPrice: 12.99 + i,
  }));
  sanityStub.docs.set('order-print-2', {
    _id: 'order-print-2', _type: 'order', orderNumber: 'CSC-2002',
    status: 'received', lineItems: twoLines,
  });

  const forLine = async (lineKey) => {
    const url = `https://test.local/admin/api/order-print-file?action=start`
      + `&order=order-print-2&line=${lineKey}`;
    await orderPrintFile(new Request(url, { method: 'POST' }));
    return (await orderPrintFile(new Request(
      url.replace('action=start', 'action=status'), { method: 'GET' }))).json();
  };

  const classic = await forLine('bl-classic');
  const fullBleed = await forLine('bl-fullBleed');

  ok(classic.state === 'ready' && fullBleed.state === 'ready',
    'a cover renders in both styles', `${classic.state}/${fullBleed.state}`);
  ok(classic.width === 3600 && classic.height === 5400,
    'Classic at Medium poster is 12x18 in = 3600x5400', `${classic.width}x${classic.height}`);
  ok(fullBleed.width === 3600 && fullBleed.height === 5400,
    'and so is Full bleed', `${fullBleed.width}x${fullBleed.height}`);
  ok(classic.source !== fullBleed.source,
    'but they are different files, made from different designs',
    `${classic.source} vs ${fullBleed.source}`);
  ok(/fullbleed/.test(fullBleed.filename) && !/fullbleed/.test(classic.filename),
    'and the filenames say which is which',
    `${classic.filename} | ${fullBleed.filename}`);

  /* ---- the locks ----
     Both of these are the only thing standing between an order id and a print
     file, so both are exercised rather than trusted. The edge function guards
     /admin/*, but a function is permanently addressable at
     /.netlify/functions/<name>, which no redirect and no edge function covers. */
  for (const bypass of [
    'https://test.local/api/order-print-file?action=status&order=order-print-2&line=bl-classic',
    'https://test.local/.netlify/functions/order-print-file?action=status&order=order-print-2&line=bl-classic',
    'https://test.local/order-print-file?action=download&order=order-print-2&line=bl-classic',
  ]) {
    const res = await orderPrintFile(new Request(bypass, { method: 'GET' }));
    ok(res.status === 404, `refused off the guarded path: ${new URL(bypass).pathname}`,
      String(res.status));
  }

  /* The renderer, reached directly with no shared secret. It answers 202
     whatever happens -- a background function acks before it runs -- so what
     proves the refusal is that it did no work. */
  const jobsBefore = printJobs.length;
  const sneaked = await orderPrintRender(new Request(
    'https://test.local/.netlify/functions/order-print-file-background',
    { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId: 'order-print-2', lineKey: 'bl-classic' }) }));
  ok(sneaked.status === 404, 'the renderer refuses a job with no shared secret',
    String(sneaked.status));
  ok(printJobs.length === jobsBefore, 'and nothing was queued by it');
  const wrong = await orderPrintRender(new Request(
    'https://test.local/.netlify/functions/order-print-file-background',
    { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSC-Internal-Secret': 'not-it' },
      body: JSON.stringify({ orderId: 'order-print-2', lineKey: 'bl-classic' }) }));
  ok(wrong.status === 404, 'and refuses a wrong one', String(wrong.status));
}

say('\n11. WEBHOOK: A PERSONALISED ORDER STARTS ITS RENDER\n');
{
  resetAll();
  const BUILD = `pp-${'c'.repeat(32)}`;
  sanityStub.docs.set(DOC(BUILD), {
    _id: DOC(BUILD), _type: 'pendingPersonalisation', status: 'draft',
    photos: [{ panel: 'art', styleStatus: 'done', styledKey: 'k' }],
    templateId: 'cover',
  });
  const session = seedPaidSessionWithBuild(BUILD);
  const r = await postWebhook(stripeEvent('checkout.session.completed', session));
  ok(r.status === 200, 'the paid personalised session is accepted', `${r.status} ${r.text}`);

  const order = sanityStub.docs.get(`order.${session.id}`);
  ok(!!order, 'the order exists');
  ok(order?.isPersonalised === true, 'and is marked personalised',
    String(order?.isPersonalised));

  /* The render is the whole reason a personalised order is different. */
  ok(renders.length === 1, 'the render job was triggered exactly once',
    String(renders.length));
  ok(renders[0]?.body?.id === BUILD || JSON.stringify(renders[0]?.body).includes(BUILD),
    'for the build that was bought', JSON.stringify(renders[0]?.body));

  const buildDoc = sanityStub.docs.get(DOC(BUILD));
  ok(buildDoc?.status !== 'draft', 'and the build is no longer a draft',
    buildDoc?.status);
}

say('\n12. WEBHOOK: DUPLICATES, AND WHAT IS NOT A PAID ORDER\n');
{
  /* ---- the same event twice ---- */
  resetAll();
  const session = seedPaidSessionWithBuild(null);
  const body = stripeEvent('checkout.session.completed', session);
  const first = await postWebhook(body);
  const counterAfterFirst = sanityStub.docs.get('orderCounter.csc')?.lastOrderNumber;
  const second = await postWebhook(body);

  ok(first.status === 200 && second.status === 200, 'both deliveries are accepted',
    `${first.status} / ${second.status}`);
  ok(/already processed/i.test(second.text), 'the second says it was already done',
    second.text);
  ok(sanityStub.docs.get('orderCounter.csc')?.lastOrderNumber === counterAfterFirst,
    'and does NOT take another order number',
    `${counterAfterFirst} -> ${sanityStub.docs.get('orderCounter.csc')?.lastOrderNumber}`);
  ok([...sanityStub.docs.values()].filter((d) => d._type === 'order').length === 1,
    'there is exactly one order', String([...sanityStub.docs.values()].filter((d) => d._type === 'order').length));
  ok(renders.length === 0, 'and nothing was rendered a second time', String(renders.length));

  /* ---- completed but NOT paid: Klarna and friends ---- */
  resetAll();
  const unpaid = paidSession({ id: 'cs_test_unpaid', payment_status: 'unpaid' });
  const r = await postWebhook(stripeEvent('checkout.session.completed', unpaid));
  ok(r.status === 200, 'an unpaid completed session is accepted', String(r.status));
  ok(/awaiting payment/i.test(r.text), 'but only to say it is waiting', r.text);
  ok(!sanityStub.docs.get(`order.${unpaid.id}`), 'no order was created');

  /* ...and then the payment clears. The session has to be the SAME one, line
     items and all -- the first attempt at this seeded a different id and the
     stub refused to invent line items for a session it had never seen, which
     is exactly what a stub that throws on the unrecognised is for. */
  seedPaidSessionWithBuild(null, 'cs_test_unpaid');
  const cleared = await postWebhook(
    stripeEvent('checkout.session.async_payment_succeeded', paidSession({ id: 'cs_test_unpaid' }))
  );
  ok(cleared.status === 200, 'async_payment_succeeded fulfils it', String(cleared.status));
  ok(!!sanityStub.docs.get('order.cs_test_unpaid'), 'and the order appears then');

  /* ---- a failed async payment creates nothing ---- */
  resetAll();
  const failed = await postWebhook(
    stripeEvent('checkout.session.async_payment_failed', paidSession({ id: 'cs_test_failed' }))
  );
  ok(failed.status === 200, 'a failed async payment is acknowledged', String(failed.status));
  ok(!sanityStub.docs.get('order.cs_test_failed'), 'and creates no order');

  /* ---- an expired session bins the pending build and its photos ---- */
  resetAll();
  const BUILD = `pp-${'d'.repeat(32)}`;
  sanityStub.docs.set(DOC(BUILD), { _id: DOC(BUILD), _type: 'pendingPersonalisation' });
  const expired = await postWebhook(stripeEvent('checkout.session.expired',
    paidSession({ id: 'cs_test_expired', metadata: { personalisationRef: BUILD } })));
  ok(expired.status === 200, 'an expired session is acknowledged', String(expired.status));
  ok(!sanityStub.docs.has(DOC(BUILD)), 'and the abandoned build is deleted with its photos');
}

say('\n13. WEBHOOK: MALFORMED AND UNAUTHORISED\n');
{
  resetAll();
  const bad = await postWebhook(stripeEvent('checkout.session.completed', paidSession()), 'forged');
  ok(bad.status === 400, 'a bad signature is a 400', String(bad.status));
  ok(/Webhook Error/.test(bad.text), 'and says why', bad.text.slice(0, 60));
  ok(sanityStub.docs.size === 0, 'nothing was written', String(sanityStub.docs.size));

  resetAll();
  const notJson = await postWebhook('this is not json at all');
  ok(notJson.status === 400, 'a body that is not JSON is a 400, not a crash',
    String(notJson.status));

  resetAll();
  const res405 = await webhook(new Request('https://test.local/api/webhook', { method: 'GET' }), {});
  ok(res405.status === 405, 'a GET is a 405', String(res405.status));

  /* NOT COVERED HERE, deliberately: the 503 when STRIPE_SECRET_KEY is absent.
     getStripe() memoises its client at module scope, so by the time this file
     has run one checkout the variable can no longer change the outcome within
     this process. Reaching it honestly needs a second module registry, which is
     a bigger harness than the branch is worth -- and the branch itself is three
     lines with no logic in it. Written down rather than faked with an assertion
     that would pass for the wrong reason. */

  resetAll();
  const unknown = await postWebhook(stripeEvent('customer.subscription.created', { id: 'sub_1' }));
  ok(unknown.status === 200, 'an event type we do not handle is acknowledged',
    String(unknown.status));
  ok([...sanityStub.docs.values()].every((d) => d._type !== 'order'),
    'and changes nothing');
}

/* ============================================== style-photo-background.mjs */

say('\n14. STYLING: THE HAPPY PATH\n');

/* A real PNG for the model to "return", because the handler re-encodes it with
   sharp and measures the result. */
const STYLED_PNG = await sharp({
  create: { width: 40, height: 60, channels: 3, background: { r: 200, g: 40, b: 90 } },
}).png().toBuffer();

/** Seed a build with one uploaded photo, ready to style. */
async function seedBuild({
  id = `pp-${'e'.repeat(32)}`, panel = 'art', templateId = 'cover',
  origin = 'customer', guardKey = 'vtesthash00000001', styleCalls = 0,
} = {}) {
  const rawKey = `personalisation/${id}/${panel}.jpg`;
  sanityStub.docs.set(DOC(id), {
    _id: DOC(id), _type: 'pendingPersonalisation', templateId, origin, guardKey, styleCalls,
    styleSize: '2K',
    photos: [{ panel, rawKey, styleStatus: 'pending' }],
  });
  const jpeg = await sharp({
    create: { width: 60, height: 40, channels: 3, background: { r: 10, g: 20, b: 30 } },
  }).jpeg().toBuffer();
  await blobStub.getStore('personalisation').set(rawKey, jpeg.buffer.slice(
    jpeg.byteOffset, jpeg.byteOffset + jpeg.byteLength,
  ));
  return { id, panel, rawKey };
}

const runStyle = async (id, panel) => {
  const res = await stylePhoto(new Request('https://test.local/api/style-photo', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, panel }),
  }));
  return { status: res.status, text: await res.text() };
};

const panelOf = (id, panel) =>
  (sanityStub.docs.get(DOC(id))?.photos || []).find((p) => p.panel === panel) || {};

{
  resetAll();
  genaiStub.setImage(STYLED_PNG);
  genaiStub.willReturnImage();
  const { id, panel } = await seedBuild();

  const r = await runStyle(id, panel);
  ok(r.status === 200, 'the styling run succeeds', `${r.status} ${r.text}`);

  const row = panelOf(id, panel);
  ok(row.styleStatus === 'done', 'the panel is marked done', row.styleStatus);
  ok(!!row.styledKey, 'with a styled image key', row.styledKey);
  ok(row.styledWidth === 40 && row.styledHeight === 60, 'and the size it came back',
    `${row.styledWidth}x${row.styledHeight}`);

  const stored = blobStub.dump('personalisation');
  ok(Object.keys(stored).some((k) => k.includes('styled-')),
    'the styled image is in the blob store', Object.keys(stored).join(', '));

  /* One call, and the real _shared/style.mjs built it. */
  ok(genaiStub.calls.length === 1, 'the model was called once', String(genaiStub.calls.length));
  const call = genaiStub.calls[0];
  ok(call.config.imageConfig.imageSize === '2K', 'at the size the build asked for',
    call.config.imageConfig.imageSize);
  ok(call.config.responseModalities?.[0] === 'IMAGE', 'asking for an image only');
  const parts = call.contents[0].parts;
  ok(parts.length === 7, 'three references, the photo and three lines of text',
    String(parts.length));
  ok(!!parts[5].inlineData, 'the photograph goes last, after the references',
    Object.keys(parts[5]).join(','));

  /* The money. */
  const counters = blobStub.dump('spend-guard');
  ok(Object.keys(counters).some((k) => k.includes('/style-covers.json')),
    'a cover call is billed to the covers allowance', Object.keys(counters).join(', '));
  ok(Object.keys(counters).some((k) => k === `global/${new Date().toISOString().slice(0, 10)}.json`),
    'and to the customer day counter');
  ok(sanityStub.docs.get(DOC(id)).styleCalls === 1, 'the per-design cap was charged',
    String(sanityStub.docs.get(DOC(id)).styleCalls));
}

say('\n15. STYLING: WHICH BUDGET IT SPENDS\n');
{
  /* A strip bills the strips allowance, not covers. */
  resetAll();
  genaiStub.setImage(STYLED_PNG); genaiStub.willReturnImage();
  let seeded = await seedBuild({ id: `pp-${'1'.repeat(32)}`, panel: 'panel-01', templateId: 'strip' });
  await runStyle(seeded.id, seeded.panel);
  let counters = Object.keys(blobStub.dump('spend-guard'));
  ok(counters.some((k) => k.includes('/style-strips.json')), 'a strip bills strips',
    counters.join(', '));
  ok(!counters.some((k) => k.includes('/style-covers.json')), 'and not covers');

  /* A studio build bills the studio day counter, never the customer's. */
  resetAll();
  genaiStub.setImage(STYLED_PNG); genaiStub.willReturnImage();
  seeded = await seedBuild({ id: `pp-${'2'.repeat(32)}`, origin: 'studio' });
  await runStyle(seeded.id, seeded.panel);
  counters = Object.keys(blobStub.dump('spend-guard'));
  const today = new Date().toISOString().slice(0, 10);
  ok(counters.includes(`global-studio/${today}.json`), 'a studio build bills the studio budget',
    counters.join(', '));
  ok(!counters.includes(`global/${today}.json`), 'and leaves the customer budget alone');

  /* The site-wide breaker pauses rather than refuses, and nothing is billed. */
  resetAll();
  genaiStub.setImage(STYLED_PNG); genaiStub.willReturnImage();
  process.env.STYLE_DAILY_MAX = '1';
  const store = blobStub.getStore('spend-guard');
  await guard.bumpGlobal(store, 1);
  seeded = await seedBuild({ id: `pp-${'3'.repeat(32)}` });
  let r = await runStyle(seeded.id, seeded.panel);
  ok(r.status === 200, 'a tripped breaker is not an error', `${r.status} ${r.text}`);
  ok(/paused/i.test(r.text), 'it pauses', r.text);
  ok(panelOf(seeded.id, seeded.panel).styleStatus === 'paused', 'and says so on the panel',
    panelOf(seeded.id, seeded.panel).styleStatus);
  ok(genaiStub.calls.length === 0, 'the model was never called', String(genaiStub.calls.length));
  ok(sanityStub.docs.get(DOC(seeded.id)).styleCalls === 0, 'and nothing was charged',
    String(sanityStub.docs.get(DOC(seeded.id)).styleCalls));
  delete process.env.STYLE_DAILY_MAX;

  /* The customer's own allowance stops it differently: limited, not paused. */
  resetAll();
  genaiStub.setImage(STYLED_PNG); genaiStub.willReturnImage();
  process.env.STYLE_LIMIT_COVERS = '1';
  const gkey = 'vtesthash00000001';
  await guard.bumpVisitor(blobStub.getStore('spend-guard'), gkey, 'covers', 1);
  seeded = await seedBuild({ id: `pp-${'4'.repeat(32)}`, guardKey: gkey });
  r = await runStyle(seeded.id, seeded.panel);
  ok(r.status === 200, 'an exhausted allowance is not an error either', String(r.status));
  ok(panelOf(seeded.id, seeded.panel).styleStatus === 'limited',
    'the panel is limited, NOT paused — nothing will resume it',
    panelOf(seeded.id, seeded.panel).styleStatus);
  ok(/maximum number of style attempts/i.test(panelOf(seeded.id, seeded.panel).styleError || ''),
    'with the message that offers the artwork team',
    (panelOf(seeded.id, seeded.panel).styleError || '').slice(0, 50));
  ok(genaiStub.calls.length === 0, 'and the model was not called');
  ok(resendStub.sent.length === 1, 'the team was told once', String(resendStub.sent.length));
  delete process.env.STYLE_LIMIT_COVERS;

  /* The per-design cap, which is underneath all of them. */
  resetAll();
  genaiStub.setImage(STYLED_PNG); genaiStub.willReturnImage();
  seeded = await seedBuild({ id: `pp-${'5'.repeat(32)}`, styleCalls: 16 });
  r = await runStyle(seeded.id, seeded.panel);
  ok(r.status === 200 && /cap/i.test(r.text), 'a design at its cap stops', `${r.status} ${r.text}`);
  ok(panelOf(seeded.id, seeded.panel).styleError === 'cap', 'and the panel says why',
    panelOf(seeded.id, seeded.panel).styleError);
  ok(genaiStub.calls.length === 0, 'without calling the model');
}

say('\n16. STYLING: WHEN THE MODEL SAYS NO\n');
{
  /* A safety refusal has to arrive INTACT. This is the whole reason the
     StyleError carries fields at all -- "the model returned no image" on its
     own is indistinguishable from a bug. */
  resetAll();
  genaiStub.willRefuse({
    finishReason: 'IMAGE_SAFETY',
    blockReason: 'PROHIBITED_CONTENT',
    safetyRatings: [{ category: 'HARM_CATEGORY_DANGEROUS_CONTENT', probability: 'HIGH', blocked: true }],
    modelText: "I can't create images that depict a real person.",
  });
  let seeded = await seedBuild({ id: `pp-${'6'.repeat(32)}` });
  let r = await runStyle(seeded.id, seeded.panel);
  /* 500, and that is correct: this is a background function, so nobody is
     waiting on the status -- the caller had its 202 long ago -- and the code
     the platform records for a run that produced nothing should say so. What
     the CUSTOMER sees is the panel, which is the assertion below. (This test
     first asserted 200, on my assumption rather than on the handler. The
     handler was right.) */
  ok(r.status === 500, 'a refusal is recorded as a failed run', `${r.status} ${r.text}`);
  let row = panelOf(seeded.id, seeded.panel);
  ok(row.styleStatus === 'failed', 'the panel is marked failed', row.styleStatus);
  ok(/safety/i.test(row.styleError || ''), 'with a reason the builder can read',
    row.styleError);

  /* Asked once. A refusal repeated is a refusal paid for twice. */
  ok(genaiStub.calls.length === 1, 'and the model was asked exactly once',
    String(genaiStub.calls.length));

  /* The billing: NOT refunded, and the handler is explicit about why -- "the
     model looked at the photograph and gave its answer". A refusal costs money
     because the generation ran. Only a status that means the request never
     reached the model (401, 403, 429) or a 5xx is handed back. */
  ok(sanityStub.docs.get(DOC(seeded.id)).styleCalls === 1,
    'the call is NOT refunded — the model was reached and answered',
    String(sanityStub.docs.get(DOC(seeded.id)).styleCalls));

  /* An empty response is a different thing and must not read as a refusal. */
  resetAll();
  genaiStub.willReturnNothing();
  seeded = await seedBuild({ id: `pp-${'7'.repeat(32)}` });
  r = await runStyle(seeded.id, seeded.panel);
  ok(r.status === 500, 'an empty response is a failed run too', String(r.status));
  row = panelOf(seeded.id, seeded.panel);
  ok(row.styleStatus === 'failed', 'as a failure', row.styleStatus);
  ok(!/safety/i.test(row.styleError || ''), 'but NOT as a safety refusal', row.styleError);

  /* A transient upstream fault is retried by the real _shared/style.mjs. */
  resetAll();
  genaiStub.willThrow(503, 'upstream wobble');
  seeded = await seedBuild({ id: `pp-${'8'.repeat(32)}` });
  r = await runStyle(seeded.id, seeded.panel);
  ok(genaiStub.calls.length === 2, 'a 503 is tried twice before giving up',
    String(genaiStub.calls.length));
  ok(panelOf(seeded.id, seeded.panel).styleStatus === 'failed', 'then fails',
    panelOf(seeded.id, seeded.panel).styleStatus);

  /* A 5xx never got an answer, so it IS handed back -- the other half of the
     rule, and the one that stops an outage eating a build's sixteen calls. */
  ok(sanityStub.docs.get(DOC(seeded.id)).styleCalls === 0,
    'a 503 hands the call back — nothing was generated',
    String(sanityStub.docs.get(DOC(seeded.id)).styleCalls));
  const afterOutage = Object.keys(blobStub.dump('spend-guard'))
    .filter((k) => k.includes('/style-'));
  ok(afterOutage.length === 0 || JSON.parse(blobStub.dump('spend-guard')[afterOutage[0]]).hours
    && Object.keys(JSON.parse(blobStub.dump('spend-guard')[afterOutage[0]]).hours).length === 0,
    'and the visitor keeps their attempt', afterOutage.join(', '));

  /* A 400 is a decision and must not be retried. */
  resetAll();
  genaiStub.willThrow(400, 'bad request');
  seeded = await seedBuild({ id: `pp-${'9'.repeat(32)}` });
  await runStyle(seeded.id, seeded.panel);
  ok(genaiStub.calls.length === 1, 'a 400 is asked once and not retried',
    String(genaiStub.calls.length));
  ok(!panelOf(seeded.id, seeded.panel).failCode, 'and a 400 is NOT marked unavailable',
    String(panelOf(seeded.id, seeded.panel).failCode));

  /* Upstream unavailable: 401/403 (key or access), 402 (out of credit), 429
     and 5xx. The panel carries
     failCode 'unavailable' so the builder can say "try again later" instead of
     blaming the photo; the call goes back to the design cap AND to the day's
     breaker; and one fixed log line is written for the alert to match. */
  const captureErrors = async (fn) => {
    const lines = [];
    const orig = console.error;
    console.error = (...a) => { lines.push(a.map(String).join(' ')); };
    try { await fn(); } finally { console.error = orig; }
    return lines;
  };
  const dayCalls = async () => (await guard.readGlobal(guard.guardStore(), new Date(), 'customer')).calls;

  for (const [status, n] of [[401, '4'], [402, 'a'], [403, '5'], [429, 'b'], [500, 'c'], [503, 'd']]) {
    resetAll();
    genaiStub.willThrow(status, `upstream ${status}`);
    seeded = await seedBuild({ id: `pp-${n.repeat(32)}` });
    const logs = await captureErrors(() => runStyle(seeded.id, seeded.panel));
    row = panelOf(seeded.id, seeded.panel);
    ok(row.styleStatus === 'failed' && row.failCode === 'unavailable',
      `a ${status} marks the panel failed with failCode 'unavailable'`,
      `${row.styleStatus} / ${row.failCode}`);
    ok(sanityStub.docs.get(DOC(seeded.id)).styleCalls === 0,
      `a ${status} refunds the per-design cap`,
      String(sanityStub.docs.get(DOC(seeded.id)).styleCalls));
    ok(await dayCalls() === 0, `a ${status} refunds the daily breaker`, String(await dayCalls()));
    const want = `[ai-upstream] UNAVAILABLE brand=csc feature=style status=${status}`;
    ok(logs.filter((l) => l === want).length === 1, `a ${status} logs exactly "${want}"`,
      logs.filter((l) => l.startsWith('[ai-upstream]')).join(' | ') || '(none)');
  }
  /* 401, 402 and 403 are answers, not wobbles: refunded, but not retried. */
  for (const [status, n] of [[401, '1'], [402, '2'], [403, '6']]) {
    resetAll();
    genaiStub.willThrow(status, `upstream ${status}`);
    seeded = await seedBuild({ id: `pp-${n.repeat(32)}` });
    await captureErrors(() => runStyle(seeded.id, seeded.panel));
    ok(genaiStub.calls.length === 1, `a ${status} is asked once and not retried`,
      String(genaiStub.calls.length));
  }
  let logs;

  /* A later failure of another kind must not inherit a stale 'unavailable'. */
  resetAll();
  genaiStub.willThrow(503, 'down');
  seeded = await seedBuild({ id: `pp-${'3'.repeat(32)}` });
  await captureErrors(() => runStyle(seeded.id, seeded.panel));
  ok(panelOf(seeded.id, seeded.panel).failCode === 'unavailable', 'first run: unavailable');
  genaiStub.willRefuse({ finishReason: 'IMAGE_SAFETY', blockReason: 'PROHIBITED_CONTENT' });
  logs = await captureErrors(() => runStyle(seeded.id, seeded.panel));
  row = panelOf(seeded.id, seeded.panel);
  ok(/safety/i.test(row.styleError || '') && !row.failCode,
    'a safety block afterwards clears failCode and keeps its own reason',
    `${row.styleError} / ${row.failCode}`);
  ok(!logs.some((l) => l.startsWith('[ai-upstream]')), 'and a safety block does not log the upstream line');
}

say('\n17. STYLING: THE REQUESTS THAT GO NOWHERE\n');
{
  resetAll();
  let res = await stylePhoto(new Request('https://test.local/api/style-photo', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  }));
  ok(res.status === 400, 'no id and no panel is a 400', String(res.status));

  res = await stylePhoto(new Request('https://test.local/api/style-photo', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: `pp-${'0'.repeat(32)}`, panel: 'art' }),
  }));
  ok(res.status === 404, 'a build that does not exist is a 404', String(res.status));
  ok(genaiStub.calls.length === 0, 'and the model is never called for one');

  resetAll();
  sanityStub.docs.set(`pp-${'f'.repeat(32)}`, {
    _id: `pp-${'f'.repeat(32)}`, _type: 'pendingPersonalisation',
    templateId: 'cover', photos: [],
  });
  res = await stylePhoto(new Request('https://test.local/api/style-photo', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: `pp-${'f'.repeat(32)}`, panel: 'art' }),
  }));
  ok(res.status === 404, 'a panel that does not exist on it is a 404', String(res.status));
}

/* ================================================ replacing a panel's photo */

say('\n18. REPLACING A PHOTO OVERWRITES IT, AND DOES NOT ACCUMULATE\n');
{
  /* The behaviour that looks like data loss and is not.
   *
   * A customer who tries five photographs on one cover produces ONE build with
   * ONE row and ONE blob per key, overwritten each time -- not five of
   * anything. That is deliberate (the key is deterministic per panel, and the
   * patch unsets the row before appending it), but it is invisible from
   * outside, and looking for the last two generations after five of them and
   * finding a single record dated to the first is exactly how it reads as
   * nothing having been saved.
   *
   * Nothing asserted this. Section 1 uploads once, section 2 uploads to two
   * DIFFERENT panels. So the one case that actually surprises anybody was the
   * one case with no test, and a change that made replacement accumulate --
   * dropping the unset, say -- would have gone out green.
   *
   * This runs the whole loop the customer runs: upload, style, replace, style.
   */
  resetAll();
  genaiStub.setImage(STYLED_PNG);

  const first = await upload({ templateId: 'cover', panelId: 'art' });
  ok(first.status === 200, 'the first photo is accepted', String(first.status));
  const id = first.body.id;

  genaiStub.willReturnImage();
  let styled = await runStyle(id, 'art');
  ok(styled.status === 200, 'and styled', `${styled.status} ${styled.text}`);
  ok(sanityStub.docs.get(DOC(id)).styleCalls === 1, 'one style call so far',
    String(sanityStub.docs.get(DOC(id)).styleCalls));

  const afterFirst = {
    keys: Object.keys(blobStub.dump('personalisation')).sort(),
    raw: blobStub.dump('personalisation')[`personalisation/${id}/art.jpg`],
    row: panelOf(id, 'art'),
  };

  /* The same panel again, on the same build -- which is what Replace does. */
  const second = await upload({ templateId: 'cover', panelId: 'art', id });
  ok(second.status === 200, 'the replacement is accepted', String(second.status));
  ok(second.body.id === id, 'on the same build, not a new one', second.body.id);

  genaiStub.willReturnImage();
  styled = await runStyle(id, 'art');
  ok(styled.status === 200, 'and is styled too', `${styled.status} ${styled.text}`);

  const doc = sanityStub.docs.get(DOC(id)) || {};

  /* ---- ONE of everything ---- */
  ok(doc.photos?.length === 1, 'the document still has ONE photos row',
    `${doc.photos?.length} — ${(doc.photos || []).map((p) => p.panel).join(', ')}`);
  ok(doc.photos?.[0]?.panel === 'art', 'and it is the panel that was replaced',
    doc.photos?.[0]?.panel);
  ok(doc.photoKeys?.length === 1, 'and ONE photoKey', String(doc.photoKeys?.length));
  ok(doc.photoKeys?.[0] === `personalisation/${id}/art.jpg`,
    'which is the deterministic key for that panel', doc.photoKeys?.[0]);

  const keysNow = Object.keys(blobStub.dump('personalisation')).sort();
  ok(keysNow.length === afterFirst.keys.length,
    'the blob store holds no more keys than it did before the replacement',
    `${afterFirst.keys.length} -> ${keysNow.length}`);
  ok(keysNow.join(',') === afterFirst.keys.join(','),
    'and exactly the same ones', keysNow.join(', '));
  ok(keysNow.filter((k) => k === `personalisation/${id}/art.jpg`).length === 1,
    'one raw photo key, not two');
  ok(keysNow.filter((k) => k.includes('styled-')).length === 1,
    'and one styled key', keysNow.filter((k) => k.includes('styled-')).join(', '));

  /* ---- but the CONTENT was replaced, not left alone ---- */
  ok(blobStub.dump('personalisation')[`personalisation/${id}/art.jpg`] !== undefined,
    'the raw photo is still there');
  ok(panelOf(id, 'art').styleStatus === 'done',
    'the row is done again after the second styling', panelOf(id, 'art').styleStatus);

  /* ---- and the spend is counted TWICE, because it was two generations ---- */
  ok(doc.styleCalls === 2, 'styleCalls counted both generations — overwriting is not free',
    String(doc.styleCalls));
  ok(genaiStub.calls.length === 2, 'the model really was called twice',
    String(genaiStub.calls.length));

  const counters = blobStub.dump('spend-guard');
  const coverCounter = Object.keys(counters).find((k) => k.includes('/style-covers.json'));
  const spent = coverCounter
    ? Object.values(JSON.parse(counters[coverCounter]).hours || {}).reduce((a, b) => a + b, 0)
    : 0;
  ok(spent === 2, "and both came out of the visitor's cover allowance", String(spent));

  /* ---- a THIRD, to be sure it is not a two-only accident ---- */
  await upload({ templateId: 'cover', panelId: 'art', id });
  genaiStub.willReturnImage();
  await runStyle(id, 'art');
  const after3 = sanityStub.docs.get(DOC(id));
  ok(after3.photos.length === 1 && after3.photoKeys.length === 1,
    'a third replacement is still one row and one key',
    `${after3.photos.length} / ${after3.photoKeys.length}`);
  ok(after3.styleCalls === 3, 'with three calls counted', String(after3.styleCalls));
  ok(Object.keys(blobStub.dump('personalisation')).length === keysNow.length,
    'and still the same blob keys', String(Object.keys(blobStub.dump('personalisation')).length));

  /* ---- replacing one panel of a strip leaves the others alone ---- */
  resetAll();
  genaiStub.setImage(STYLED_PNG);
  const strip = await upload({ templateId: 'strip', panelId: 'panel-01' });
  await upload({ templateId: 'strip', panelId: 'panel-02', id: strip.body.id });
  await upload({ templateId: 'strip', panelId: 'panel-01', id: strip.body.id });
  const stripDoc = sanityStub.docs.get(DOC(strip.body.id));
  ok(stripDoc.photos.length === 2, 'two panels, one of them replaced, is still two rows',
    stripDoc.photos.map((p) => p.panel).join(', '));
  ok(stripDoc.photos.filter((p) => p.panel === 'panel-01').length === 1,
    'the replaced panel appears once');
  ok(stripDoc.photoKeys.length === 2, 'and two keys', String(stripDoc.photoKeys.length));
  ok(Object.keys(blobStub.dump('personalisation')).length === 2,
    'and two blobs', String(Object.keys(blobStub.dump('personalisation')).length));
}

/* =============================================== deleting a build, in order */

say('\n19. deleteBuild: BLOBS FIRST, THEN THE DOCUMENT\n');
{
  /* The order is the whole point. A blob is only reachable through the document
     that names it, so document-first-then-fail leaves customer photographs in
     the store with nothing to find them by. */
  resetAll();
  const ID = `pp-${'7'.repeat(32)}`;
  const OTHER = `pp-${'8'.repeat(32)}`;
  const photos = blobStub.getStore('personalisation');
  const renders = blobStub.getStore('renders');
  await photos.set(`personalisation/${ID}/art.jpg`, 'raw');
  await photos.set(`personalisation/${ID}/styled-art.jpg`, 'styled');
  await photos.set(`personalisation/${OTHER}/art.jpg`, 'someone else');
  await renders.set(`renders/${ID}/print.png`, 'print');
  sanityStub.docs.set(DOC(ID), { _id: DOC(ID), _type: 'pendingPersonalisation' });
  sanityStub.docs.set(DOC(OTHER), { _id: DOC(OTHER), _type: 'pendingPersonalisation' });

  /* Watch the order rather than the outcome: both end up gone either way, and
     only the sequence says whether a half-failure would litter. */
  const order = [];
  const watched = {
    personalisation: { ...photos, async delete(k) { order.push(`blob:${k}`); return photos.delete(k); } },
    renders: { ...renders, async delete(k) { order.push(`blob:${k}`); return renders.delete(k); } },
  };
  const watchedSanity = {
    async delete(id) { order.push(`doc:${id}`); sanityStub.docs.delete(id); },
  };

  const r = await deleteBuild(ID, { sanity: watchedSanity, stores: watched });
  ok(r.blobs.length === 3, 'both prefixes are collected — photos and renders',
    r.blobs.join(', '));
  ok(order.filter((o) => o.startsWith('blob:')).length === 3, 'three blobs went');
  ok(order[order.length - 1] === `doc:${DOC(ID)}`, 'and the DOCUMENT went last', order.join(' | '));
  ok(order.slice(0, -1).every((o) => o.startsWith('blob:')),
    'with nothing after it — a failure mid-way leaves the record, not the litter');
  ok(!sanityStub.docs.has(DOC(ID)), 'the build is gone');
  ok(sanityStub.docs.has(DOC(OTHER)), "and the next build's document is untouched");
  ok(Object.keys(blobStub.dump('personalisation')).length === 1,
    "and so are its photographs", Object.keys(blobStub.dump('personalisation')).join(', '));

  /* Safe when the blobs have already gone -- a half-finished earlier attempt,
     or retention having swept them as orphans first. */
  sanityStub.docs.set(DOC(ID), { _id: DOC(ID), _type: 'pendingPersonalisation' });
  const again = await deleteBuild(ID, { sanity: watchedSanity, stores: watched });
  ok(again.blobs.length === 0 && again.deleted === true,
    'a build whose blobs are already gone still loses its document',
    `${again.blobs.length} blob(s)`);

  /* And safe on an id that never had blobs under these prefixes. */
  sanityStub.docs.set(DOC('legacy-thing'), { _id: DOC('legacy-thing'), _type: 'pendingPersonalisation' });
  const legacy = await deleteBuild('legacy-thing', { sanity: watchedSanity, stores: watched });
  ok(legacy.blobs.length === 0 && legacy.deleted === true,
    'a legacy id is deleted without asking the blob store anything');

  /* A dry run lists and touches nothing. */
  await photos.set(`personalisation/${ID}/art.jpg`, 'raw again');
  sanityStub.docs.set(DOC(ID), { _id: DOC(ID), _type: 'pendingPersonalisation' });
  const dry = await deleteBuild(ID, { sanity: watchedSanity, stores: watched, dryRun: true });
  ok(dry.blobs.length === 1 && dry.deleted === false, 'a dry run reports without deleting',
    `${dry.blobs.length} listed`);
  ok(sanityStub.docs.has(DOC(ID)) && blobStub.dump('personalisation')[`personalisation/${ID}/art.jpg`],
    'and both are still there');
}

say('\n20. AN ABANDONED CHECKOUT TAKES THE PHOTOGRAPHS WITH IT\n');
{
  /* This handler read session.metadata.personalisationRef, which only the
     deleted /personalise endpoint ever set -- so it has quietly done nothing
     since the builder replaced it, and every abandoned build waited out the
     full thirty-day sweep with the customer's photographs in it. */
  resetAll();
  const BUILD = `pp-${'9'.repeat(32)}`;
  sanityStub.docs.set(DOC(BUILD), { _id: DOC(BUILD), _type: 'pendingPersonalisation', status: 'draft' });
  const photos = blobStub.getStore('personalisation');
  await photos.set(`personalisation/${BUILD}/art.jpg`, 'the customer photo');
  await photos.set(`personalisation/${BUILD}/styled-art.jpg`, 'the styled one');

  /* An expired session whose LINE ITEM carries the build, exactly as checkout
     stamps it -- and with no session-level metadata at all, exactly as checkout
     creates it. */
  const session = paidSession({ id: 'cs_test_abandoned', payment_status: 'unpaid', metadata: {} });
  stripeStub.sessions.push({
    ...session,
    line_items: [{
      price_data: {
        currency: 'gbp', unit_amount: 1999,
        product_data: {
          name: 'Gizmo',
          metadata: { productId: 'p', slug: 'gizmo', personalisationId: BUILD },
        },
      },
      quantity: 1,
    }],
  });

  const r = await postWebhook(stripeEvent('checkout.session.expired', session));
  ok(r.status === 200, 'the expired event is acknowledged', String(r.status));
  ok(!sanityStub.docs.has(DOC(BUILD)), 'the abandoned build is deleted');
  ok(Object.keys(blobStub.dump('personalisation')).length === 0,
    "AND the customer's photographs go with it",
    Object.keys(blobStub.dump('personalisation')).join(', '));

  /* The old field still works, for an order that could only have come from the
     flow that is gone. */
  resetAll();
  const LEGACY = `pp-${'0'.repeat(31)}a`;
  sanityStub.docs.set(DOC(LEGACY), { _id: DOC(LEGACY), _type: 'pendingPersonalisation' });
  await blobStub.getStore('personalisation').set(`personalisation/${LEGACY}/art.jpg`, 'old');
  const legacySession = paidSession({
    id: 'cs_test_legacy_expired', metadata: { personalisationRef: LEGACY },
  });
  stripeStub.sessions.push({ ...legacySession, line_items: [] });
  await postWebhook(stripeEvent('checkout.session.expired', legacySession));
  ok(!sanityStub.docs.has(DOC(LEGACY)), 'a legacy personalisationRef is still honoured');
  ok(Object.keys(blobStub.dump('personalisation')).length === 0, 'with its blobs too');

  /* An ordinary abandoned basket has nothing to delete and says so. */
  resetAll();
  const plain = paidSession({ id: 'cs_test_plain_expired', metadata: {} });
  stripeStub.sessions.push({ ...plain, line_items: [{
    price_data: { currency: 'gbp', unit_amount: 999, product_data: { name: 'Gizmo', metadata: {} } },
    quantity: 1,
  }] });
  const plainRes = await postWebhook(stripeEvent('checkout.session.expired', plain));
  ok(plainRes.status === 200, 'an expired basket with no personalisation is fine',
    String(plainRes.status));

  /* A PAID order must NOT lose its build here -- the render has not run yet. */
  resetAll();
  const PAID = `pp-${'1'.repeat(31)}b`;
  sanityStub.docs.set(DOC(PAID), {
    _id: DOC(PAID), _type: 'pendingPersonalisation', status: 'draft',
    photos: [{ panel: 'art', styleStatus: 'done', styledKey: 'k' }],
  });
  const paid = paidSession({ id: 'cs_test_paid_keeps' });
  stripeStub.sessions.push({
    ...paid,
    line_items: [{
      price_data: {
        currency: 'gbp', unit_amount: 1999,
        product_data: {
          name: 'Gizmo',
          metadata: { productId: 'p', slug: 'gizmo', personalisationId: PAID, buildKind: 'personalised' },
        },
      },
      quantity: 1,
    }],
  });
  await postWebhook(stripeEvent('checkout.session.completed', paid));
  ok(sanityStub.docs.has(DOC(PAID)),
    'a PAID build survives fulfilment — it is what the print file is rendered from');
  ok(sanityStub.docs.get(DOC(PAID))?.status === 'paid', 'and is marked paid instead of deleted',
    sanityStub.docs.get(DOC(PAID))?.status);
}

say('\n21. RETENTION, THROUGH THE SAME HELPER\n');
{
  const DAY = 24 * 60 * 60 * 1000;
  const NOW_R = new Date('2026-09-14T00:00:00Z');
  const ago = (days) => new Date(NOW_R.getTime() - days * DAY).toISOString();

  resetAll();
  const stores = {
    personalisation: blobStub.getStore('personalisation'),
    renders: blobStub.getStore('renders'),
    studio: blobStub.getStore('studio'),
  };

  /* One build long abandoned, one fresh. Only the first should go. */
  const OLD = `pp-${'a'.repeat(31)}1`;
  const NEW = `pp-${'b'.repeat(31)}2`;
  for (const [id, days] of [[OLD, 40], [NEW, 1]]) {
    sanityStub.docs.set(DOC(id), {
      _id: DOC(id), _type: 'pendingPersonalisation', status: 'draft', _createdAt: ago(days),
    });
    await stores.personalisation.set(`personalisation/${id}/art.jpg`, 'x',
      { metadata: { uploadedAt: ago(days) } });
    await stores.renders.set(`renders/${id}/print.png`, 'x',
      { metadata: { uploadedAt: ago(days) } });
  }

  const report = await retention.runRetention({
    now: NOW_R,
    deps: { sanity: { ...sanityStub.createClient(), async delete(id) { sanityStub.docs.delete(id); } }, stores },
  });

  ok(!sanityStub.docs.has(DOC(OLD)), 'a build past the abandoned window is deleted');
  ok(sanityStub.docs.has(DOC(NEW)), 'and a fresh one is kept');
  ok(!blobStub.dump('personalisation')[`personalisation/${OLD}/art.jpg`],
    'its photograph went with it');
  ok(!blobStub.dump('renders')[`renders/${OLD}/print.png`], 'and its render');
  ok(!!blobStub.dump('personalisation')[`personalisation/${NEW}/art.jpg`],
    "and the fresh build's photograph is untouched");
  ok(report.blobsDeleted === 2, 'the report counts both blobs', String(report.blobsDeleted));
  ok(report.deleted.length === 1 && report.deleted[0].id === OLD,
    'and names the build it took', JSON.stringify(report.deleted.map((d) => d.id)));
  ok(report.orphans?.orphaned?.length === 0,
    'the orphan sweep finds nothing left behind by it — the helper took the blobs first',
    String(report.orphans?.orphaned?.length));
}

say('\n22. THE ORPHAN SWEEP AT ONE DAY\n');
{
  const DAY = 24 * 60 * 60 * 1000;
  const NOW_R = new Date('2026-09-14T00:00:00Z');
  const ago = (h) => new Date(NOW_R.getTime() - h * 3600_000).toISOString();

  resetAll();
  const stores = { personalisation: blobStub.getStore('personalisation') };

  /* Three prefixes with no document: one from two days ago, one from two hours
     ago, and one that is referenced. Only the first is collectable. */
  const OLD = `pp-${'c'.repeat(31)}3`;
  const RECENT = `pp-${'d'.repeat(31)}4`;
  const LIVE = `pp-${'e'.repeat(31)}5`;
  await stores.personalisation.set(`personalisation/${OLD}/art.jpg`, 'x',
    { metadata: { uploadedAt: ago(48) } });
  await stores.personalisation.set(`personalisation/${RECENT}/art.jpg`, 'x',
    { metadata: { uploadedAt: ago(2) } });
  await stores.personalisation.set(`personalisation/${LIVE}/art.jpg`, 'x',
    { metadata: { uploadedAt: ago(72) } });
  sanityStub.docs.set(DOC(LIVE), { _id: DOC(LIVE), _type: 'pendingPersonalisation' });

  const r = await retention.sweepOrphanBlobs({
    now: NOW_R,
    deps: { sanity: sanityStub.createClient(), stores },
  });

  ok(r.examined === 3, 'three prefixes examined', String(r.examined));
  ok(r.orphaned.length === 1, 'one collected', r.orphaned.map((o) => o.id).join(', '));
  ok(r.orphaned[0]?.id === OLD, 'the one a day past its last write', r.orphaned[0]?.id);
  ok(!blobStub.dump('personalisation')[`personalisation/${OLD}/art.jpg`], 'and it is gone');
  ok(!!blobStub.dump('personalisation')[`personalisation/${RECENT}/art.jpg`],
    'a prefix written two hours ago is still inside the grace period');
  ok(!!blobStub.dump('personalisation')[`personalisation/${LIVE}/art.jpg`],
    'and one with a live document is never an orphan at any age');

  /* The grace period is for the milliseconds between personalise-save writing
     the blob and writing the document. A day is not a retention policy. */
  ok(r.orphaned[0]?.age === '2 days old', 'the age is reported from the newest blob',
    r.orphaned[0]?.age);
}

/* ═══════════════ 23. A BUILD THAT HAS BEEN PAID FOR IS CLOSED */

say('\n23. ONCE IT IS PAID FOR, THE DESIGN IS FIXED\n');

/** The finalise call, exactly as Add to basket sends it. */
const finaliseRequest = (id, recipe, notes = '') => {
  const form = new FormData();
  form.set('id', id);
  form.set('recipe', JSON.stringify(recipe));
  if (notes) form.set('notes', notes);
  return new Request('https://test.local/api/personalise-save', { method: 'POST', body: form });
};
const RECIPE = {
  template: 'cover',
  svg: '<svg viewBox="0 0 100 100"><text>THE ORIGINAL</text></svg>',
  output: { format: 'standard', faceInches: [16, 24] },
  panels: [{ id: 'art', effectiveDpi: 180 }],
  text: [{ id: 'title', value: 'THE ORIGINAL' }],
};
const REWRITE = {
  ...RECIPE,
  svg: '<svg viewBox="0 0 100 100"><text>REWRITTEN AFTER PAYMENT</text></svg>',
  text: [{ id: 'title', value: 'REWRITTEN AFTER PAYMENT' }],
};
const finalise = async (id, recipe = RECIPE) => {
  const res = await personaliseSave(finaliseRequest(id, recipe), { ip: '203.0.113.7' });
  return { status: res.status, body: await res.json().catch(() => ({})) };
};

/* A draft, the way the upload path leaves one. */
async function seedDraft(status = 'draft', id = `pp-${'a'.repeat(32)}`) {
  const rawKey = `personalisation/${id}/art.jpg`;
  sanityStub.docs.set(DOC(id), {
    _id: DOC(id), _type: 'pendingPersonalisation', _rev: 'rev-seed',
    ...(status === null ? {} : { status }),
    templateId: 'cover', styleSize: '4K', styleCalls: 0,
    guardKey: 'vtesthash00000001', origin: 'customer',
    photoKeys: [rawKey],
    photos: [{ _type: 'styledPhoto', panel: 'art', rawKey, styleStatus: 'done' }],
    recipe: JSON.stringify({ template: 'cover', text: [{ id: 'title', value: 'THE ORIGINAL' }] }),
    sceneSvg: RECIPE.svg,
  });
  await blobStub.getStore('personalisation').set(rawKey, Buffer.from(JPEG).buffer);
  return { id, rawKey };
}

/* ---- a draft is still the customer's to change ---- */
{
  resetAll();
  const { id } = await seedDraft('draft');
  const r = await finalise(id, REWRITE);
  ok(r.status === 200, 'a DRAFT accepts finalise', `${r.status} ${JSON.stringify(r.body)}`);
  const doc = sanityStub.docs.get(DOC(id));
  ok(doc.sceneSvg === REWRITE.svg, 'and the new scene is stored');
  ok(doc.printSize === '16 × 24 in', 'with the print size off the recipe', doc.printSize);
  ok(doc.minEffectiveDpi === 180, 'and the worst dpi', String(doc.minEffectiveDpi));
  ok(doc.status === 'draft', 'the status is left alone', doc.status);
}

/* ---- every other status refuses, and changes nothing ---- */
const LOCKED_STATUSES = [
  'awaiting_payment', 'paid', 'preparing', 'rendered',
  'approved', 'in_production', 'dispatched', 'on_hold',
];

for (const status of LOCKED_STATUSES) {
  resetAll();
  const { id } = await seedDraft(status);
  const before = JSON.stringify(sanityStub.docs.get(DOC(id)));

  const r = await finalise(id, REWRITE);
  const after = sanityStub.docs.get(DOC(id));
  ok(r.status === 409, `finalise on "${status}" is refused with 409`, String(r.status));
  ok(r.body.locked === true && r.body.status === status,
    `  and says which status refused it`, JSON.stringify(r.body.status));
  ok(/already been paid for/i.test(r.body.error || ''),
    '  with a message that says what to do instead');
  ok(JSON.stringify(after) === before, `  and "${status}" is byte-identical afterwards`);
  ok(after.sceneSvg === RECIPE.svg, '  the original scene survives');
}

/* ---- a status nobody set is refused too ---- */
{
  resetAll();
  const { id } = await seedDraft(null);
  const before = JSON.stringify(sanityStub.docs.get(DOC(id)));
  const r = await finalise(id, REWRITE);
  ok(r.status === 409, 'a document with NO status is refused as well', String(r.status));
  ok(r.body.status === null, '  and reports the absence rather than inventing one',
    JSON.stringify(r.body.status));
  ok(JSON.stringify(sanityStub.docs.get(DOC(id))) === before, '  unchanged');
}

/* ---- a photo cannot be swapped in either, and the blob is not touched ---- */
for (const status of ['paid', 'rendered', 'in_production']) {
  resetAll();
  const { id, rawKey } = await seedDraft(status);
  const wasBytes = Buffer.from(blobStub.dump('personalisation')[rawKey] || []).length;
  const before = JSON.stringify(sanityStub.docs.get(DOC(id)));
  /* resetAll does not clear this -- the upload() helper does, and this test
     calls the handler directly -- so without it the assertion below would be
     reading a styling trigger from an earlier section. */
  triggers = [];

  const [req, ctx] = uploadRequest({ id, panelId: 'art', templateId: 'cover' });
  const res = await personaliseSave(req, ctx);
  const body = await res.json().catch(() => ({}));

  ok(res.status === 409, `a photo posted to "${status}" is refused`, String(res.status));
  ok(body.locked === true, '  as locked');
  ok(JSON.stringify(sanityStub.docs.get(DOC(id))) === before, '  the document is unchanged');
  /* The point of refusing before the store write: the key is deterministic per
     panel, so a refusal that came after it would already have replaced the
     photograph that was actually bought. */
  const nowBytes = Buffer.from(blobStub.dump('personalisation')[rawKey] || []).length;
  ok(nowBytes === wasBytes, '  and the paid photograph was NOT overwritten',
    `${wasBytes} -> ${nowBytes} bytes`);
  ok(triggers.length === 0, '  no styling was triggered', String(triggers.length));
}

/* ---- nor a basket thumbnail ---- */
{
  resetAll();
  const { id } = await seedDraft('approved');
  const form = new FormData();
  form.set('id', id);
  form.set('thumb', new Blob([JPEG], { type: 'image/jpeg' }), 'thumb.jpg');
  const res = await personaliseSave(
    new Request('https://test.local/api/personalise-save', { method: 'POST', body: form }), {});
  ok(res.status === 409, 'a thumbnail for an approved build is refused', String(res.status));
  ok(!blobStub.dump('personalisation')[`personalisation/${id}/thumb.jpg`],
    '  and nothing was written to the thumbnail key');
}

/* ---- the revision lock, which is the other half ----

   The status check stops a build being edited after payment. This stops one
   being edited DURING the moment payment lands: finalise reads the document,
   then writes it, and the webhook patches the same document in between. Without
   a precondition the write would put back a status read before the webhook ran.

   Driven through the same stubbed client the handler uses, so the assertion is
   about the mechanism the handler relies on rather than a re-implementation of
   it. The stub honours ifRevisionId -- it used to ignore it, which is why this
   is worth asserting at all. */
{
  resetAll();
  const { id } = await seedDraft('draft');
  const client = sanityStub.createClient();
  const stale = sanityStub.docs.get(DOC(id))._rev;

  /* Something else writes first. */
  await client.patch(DOC(id)).set({ status: 'paid' }).commit();
  const moved = sanityStub.docs.get(DOC(id))._rev;
  ok(moved !== stale, 'a concurrent write moves the revision on', `${stale} -> ${moved}`);

  let conflict = null;
  try {
    await client.patch(DOC(id)).ifRevisionId(stale).set({ sceneSvg: 'clobbered' }).commit();
  } catch (e) { conflict = e; }
  ok(conflict && conflict.statusCode === 409,
    'and a patch holding the old revision is refused', conflict ? conflict.message : 'it was ALLOWED');
  ok(sanityStub.docs.get(DOC(id)).sceneSvg === RECIPE.svg, '  the scene was not clobbered');
  ok(sanityStub.docs.get(DOC(id)).status === 'paid', '  and the newer status stands', sanityStub.docs.get(DOC(id)).status);

  /* And the same patch with the CURRENT revision goes through, so the guard is
     a precondition rather than a blanket refusal. */
  let allowed = true;
  try {
    await client.patch(DOC(id)).ifRevisionId(sanityStub.docs.get(DOC(id))._rev).set({ customerNotes: 'ok' }).commit();
  } catch { allowed = false; }
  ok(allowed, 'while the same patch with the current revision is applied');
}

/* ---- and the whole customer journey still runs: build, finalise, pay ---- */
{
  resetAll();
  const up = await upload({ panelId: 'art', templateId: 'cover' });
  ok(up.status === 200, 'build: the first photo creates the document', String(up.status));
  const id = up.body.id;
  ok(sanityStub.docs.get(DOC(id)).status === 'draft', '  as a draft',
    sanityStub.docs.get(DOC(id)).status);

  const fin = await finalise(id, RECIPE);
  ok(fin.status === 200, 'finalise: the brief is accepted', `${fin.status} ${JSON.stringify(fin.body)}`);
  ok(sanityStub.docs.get(DOC(id)).sceneSvg === RECIPE.svg, '  and the scene is stored');

  const session = seedPaidSessionWithBuild(id, 'cs_test_lock_flow');
  const r = await postWebhook(stripeEvent('checkout.session.completed', session));
  ok(r.status === 200, 'pay: the webhook accepts the session', `${r.status} ${r.text}`);
  const paid = sanityStub.docs.get(DOC(id));
  ok(paid.status === 'paid', '  and the build is marked paid', paid.status);
  ok(!!paid.orderNumber, '  with its order number', paid.orderNumber);
  ok(renders.length === 1, '  and its render was asked for', String(renders.length));

  /* From here the door is shut -- which is the whole point. */
  const after = await finalise(id, REWRITE);
  ok(after.status === 409, 'and now the same finalise is refused', String(after.status));
  ok(sanityStub.docs.get(DOC(id)).sceneSvg === RECIPE.svg,
    '  the design that was paid for is what remains');

  /* ---- and the email the customer just got describes THIS flow ---- */
  const mail = resendStub.sent.find((m) => (m.to || []).includes('buyer@test.local'));
  ok(!!mail, 'the customer was emailed a confirmation');
  const html = mail?.html || '';
  ok(/proof to approve/i.test(html), '  which promises a proof to approve');
  ok(/nothing is printed until you/i.test(html), '  and says nothing prints before they approve');
  ok(/once you.{0,3}ve approved your proof/i.test(html),
    '  and starts the 7-10 days at approval, not at payment');
  ok(!/our artists will create your custom artwork/i.test(html),
    '  and no longer claims the artwork goes straight to print');
  ok(/your proof will be with you shortly/i.test(html),
    '  the closing line names the proof as the next email');
  ok(!/We'll send you another email when your order has been dispatched\./i.test(html),
    '  rather than the dispatch note');
}

/* ---- the strip says the same thing, and no longer claims we arrange it ----

   isStrip is only ever set in the legacyPersonalised branch -- the deleted
   five-step /api/personalise form -- so this is the one shape that reaches it,
   and a strip bought through the builder today gets the general personalised
   line instead. Driven anyway: the copy is still live code, and it was the copy
   that was wrong. */
{
  resetAll();
  const session = paidSession({ id: 'cs_test_legacy_strip' });
  stripeStub.sessions.push({ ...session, line_items: [] });
  await postWebhook(stripeEvent('checkout.session.completed', {
    ...session,
    metadata: {
      isPersonalised: 'true',
      style: 'Comic Book Strip',
      format: 'poster',
      size: 'large',
      basePrice: '59.99',
      artFee: '10',
    },
  }));

  const html = (resendStub.sent.find((m) => (m.to || []).includes('buyer@test.local')) || {}).html || '';
  ok(/Your personalised comic strip order has been received!/.test(html),
    'a strip order is still named as a strip');
  ok(/check your design over and email you a proof to approve/i.test(html),
    '  and gets the same proof wording as a cover');
  ok(!/arrange your 12 photos/i.test(html),
    '  it no longer says WE arrange the photos — the customer does');
  ok(!/strip panels/i.test(html), '  and does not mention arranging the panels');
  ok(/once you.{0,3}ve approved your proof/i.test(html),
    '  with the 7-10 days starting at approval');
}

/* ---- a plain stock order keeps its own wording ---- */
{
  resetAll();
  const session = seedPaidSessionWithBuild(null, 'cs_test_stock_copy');
  await postWebhook(stripeEvent('checkout.session.completed', session));
  const mail = resendStub.sent.find((m) => (m.to || []).includes('buyer@test.local'));
  const html = mail?.html || '';
  ok(/3-6 working days/.test(html), 'a stock order still quotes 3-6 working days');
  ok(!/proof/i.test(html), '  and says nothing about a proof — there is not one');
  ok(/another email when your order has been dispatched/i.test(html),
    '  with dispatch as the next email');
}


/* ═══════════ 24. EDITING A PAID BUILD ON THE CUSTOMER'S BEHALF */

say('\n24. EDIT AND RESEND THE PROOF\n');

const EDIT_ID = `pp-${'c'.repeat(32)}`;

/** The recipe a cover build carries, with a crop and paid artwork on it. */
const paidRecipe = (over = {}) => ({
  template: 'cover',
  svg: '<svg viewBox="0 0 100 100"><text>CUSTOMER TITLE</text></svg>',
  output: { format: 'standard', faceInches: [16, 24], sizeKey: 'large' },
  background: { artColours: ['#123456'] },
  panels: [{
    id: 'art',
    image: 'holiday.jpg',
    placeholder: false,
    /* The crop is the thing an edit must not silently lose. */
    transform: { zoom: 1.85, offsetX: -120, offsetY: 64 },
    sourcePx: [3000, 4000], effectiveDpi: 143,
    rawKey: `personalisation/${EDIT_ID}/art.jpg`,
    styledKey: `personalisation/${EDIT_ID}/styled-art.jpg`,
    styledPx: [3000, 4000],
    imageVariant: 'cutout',
    cutoutKey: `personalisation/${EDIT_ID}/cutout-art.png`,
    cutoutPx: [2900, 3900],
    removeBackground: { on: false, spread: 34, soften: 2 },
  }],
  text: [{ id: 'title', value: 'CUSTOMER TITLE', pos: { x: 10, y: 20 } }],
  boxes: [], logo: null,
  ...over,
});

/** A paid, rendered build with a proof, as the renderer leaves one. */
async function seedPaidBuild(status = 'rendered', over = {}) {
  const recipe = paidRecipe();
  const { svg, ...rest } = recipe;
  sanityStub.docs.set(DOC(EDIT_ID), {
    _id: DOC(EDIT_ID), _type: 'pendingPersonalisation', _rev: 'rev-paid-1',
    status,
    templateId: 'cover', printSize: '16 × 24 in', outputFormat: 'standard',
    orderNumber: 'CSC-1006', orderId: 'order-cs_live_x', minEffectiveDpi: 143,
    recipe: JSON.stringify(rest),
    sceneSvg: svg,
    proofUrl: `https://test.local/api/personalisation-proof/${EDIT_ID}`,
    photos: [{
      _type: 'styledPhoto', panel: 'art', styleStatus: 'done',
      rawKey: `personalisation/${EDIT_ID}/art.jpg`,
      styledKey: `personalisation/${EDIT_ID}/styled-art.jpg`,
      cutoutKey: `personalisation/${EDIT_ID}/cutout-art.png`,
    }],
    photoKeys: [`personalisation/${EDIT_ID}/art.jpg`],
    ...over,
  });
  await blobStub.getStore('renders').set(`renders/${EDIT_ID}/proof.png`, Buffer.from(JPEG).buffer);
  return { id: EDIT_ID, recipe };
}

const getScene = async (id = EDIT_ID, tail = '') => {
  const res = await personalisationScene(
    new Request(`https://test.local/admin/api/personalisation-scene/${id}${tail}`), {});
  const ct = res.headers.get('Content-Type') || '';
  return { status: res.status, ct, body: ct.includes('json') ? await res.json().catch(() => ({})) : null, res };
};
const editSave = async (payload, path = '/admin/api/personalisation-edit-save') => {
  renders = [];
  const res = await personalisationEditSave(new Request(`https://test.local${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  }), {});
  return { status: res.status, body: await res.json().catch(() => ({})) };
};

/* ---- the load ---- */
{
  resetAll();
  await seedPaidBuild('rendered');
  const r = await getScene();
  ok(r.status === 200, 'the admin load returns the build', String(r.status));
  ok(r.body.editable === true, '  and says it is editable');
  ok(r.body.template === 'cover', '  with its template', r.body.template);
  ok(r.body.recipe?.panels?.[0]?.transform?.zoom === 1.85,
    '  the crop comes back on the recipe', String(r.body.recipe?.panels?.[0]?.transform?.zoom));
  ok(r.body.panels?.art?.styled?.includes('/api/personalisation-photo/'),
    '  the panel points at the existing photo route', r.body.panels?.art?.styled);
  ok(r.body.panels?.art?.cutout?.includes('variant=cutout'),
    '  and offers the cut-out that was made');
  ok(typeof r.body.rev === 'string' && r.body.rev.length > 0,
    '  and hands back the revision to save against', r.body.rev);
  ok(!JSON.stringify(r.body).includes('styled-art.jpg') === false,
    '  the blob keys travel on the recipe, as the renderer needs them');
}

/* ---- the load refuses off the guarded path ---- */
{
  resetAll();
  await seedPaidBuild('rendered');
  const res = await personalisationScene(
    new Request(`https://test.local/api/personalisation-scene/${EDIT_ID}`), {});
  ok(res.status === 404, 'the load refuses a call that did not arrive under /admin/', String(res.status));
  const save = await editSave({ id: EDIT_ID, recipe: paidRecipe() }, '/api/personalisation-edit-save');
  ok(save.status === 404, 'and so does the save', String(save.status));
}

/* ---- statuses ---- */
for (const status of ['rendered', 'on_hold', 'approved']) {
  resetAll();
  await seedPaidBuild(status);
  const r = await getScene();
  ok(r.body.editable === true, `"${status}" can be opened for editing`);
}
for (const status of ['in_production', 'dispatched']) {
  resetAll();
  await seedPaidBuild(status);
  const r = await getScene();
  ok(r.body.editable === false, `"${status}" cannot be opened`);

  const before = JSON.stringify(sanityStub.docs.get(DOC(EDIT_ID)));
  const save = await editSave({ id: EDIT_ID, recipe: paidRecipe(), rev: 'rev-paid-1' });
  ok(save.status === 409, `  and a save from "${status}" is refused`, String(save.status));
  ok(/already approved this artwork/i.test(save.body.error || ''),
    '  saying the customer has already approved it', (save.body.error || '').slice(0, 60));
  ok(JSON.stringify(sanityStub.docs.get(DOC(EDIT_ID))) === before, '  with the document unchanged');
  ok(renders.length === 0, '  and no render started');
}
for (const status of ['draft', 'paid', 'preparing']) {
  resetAll();
  await seedPaidBuild(status);
  const save = await editSave({ id: EDIT_ID, recipe: paidRecipe(), rev: 'rev-paid-1' });
  ok(save.status === 409, `a save from "${status}" is refused too`, String(save.status));
}

/* ---- the save, and what it keeps ---- */
{
  resetAll();
  const { recipe } = await seedPaidBuild('rendered');
  const wasRecipe = sanityStub.docs.get(DOC(EDIT_ID)).recipe;
  const wasScene = sanityStub.docs.get(DOC(EDIT_ID)).sceneSvg;

  /* An edit: the title is retyped and the panel is nudged, but the paid keys
     and the crop's shape travel with it exactly as the builder re-emits them. */
  const edited = paidRecipe({
    svg: '<svg viewBox="0 0 100 100"><text>TIDIED TITLE</text></svg>',
    text: [{ id: 'title', value: 'TIDIED TITLE', pos: { x: 12, y: 18 } }],
  });
  edited.panels[0].transform = { zoom: 1.85, offsetX: -90, offsetY: 64 };

  const r = await editSave({ id: EDIT_ID, recipe: edited, rev: 'rev-paid-1' });
  ok(r.status === 200 && r.body.ok, 'the save is accepted', `${r.status} ${JSON.stringify(r.body).slice(0, 80)}`);

  const doc = sanityStub.docs.get(DOC(EDIT_ID));
  ok(doc.sceneSvg.includes('TIDIED TITLE'), '  the new scene is stored');
  const saved = JSON.parse(doc.recipe);
  ok(saved.panels[0].transform.offsetX === -90, '  the edited crop is stored',
    String(saved.panels[0].transform.offsetX));
  ok(saved.panels[0].transform.zoom === 1.85, '  and the zoom the customer chose survives',
    String(saved.panels[0].transform.zoom));
  ok(saved.panels[0].styledKey === `personalisation/${EDIT_ID}/styled-art.jpg`,
    '  the styled key survives — without it the renderer has nothing to print');
  ok(saved.panels[0].cutoutKey === `personalisation/${EDIT_ID}/cutout-art.png`,
    '  and the cut-out key');
  ok(saved.panels[0].imageVariant === 'cutout', '  and which image they chose');
  ok(!('svg' in saved), '  the scene is on its own field, not inside the recipe');

  /* The customer's own, kept once. */
  ok(doc.customerOriginal?.recipe === wasRecipe, '  the customer’s recipe is kept');
  ok(doc.customerOriginal?.sceneSvg === wasScene, '  and their scene');
  ok(doc.customerOriginal.sceneSvg.includes('CUSTOMER TITLE'),
    '  which still says what they wrote');
  ok(r.body.keptOriginal === true, '  and the save reports it kept it');
  ok(!!blobStub.dump('renders')[`renders/${EDIT_ID}/proof-customer.png`],
    '  their proof is kept aside before the re-render overwrites it');
  ok(r.body.originalProofKept === true, '  and the save says so');

  ok(doc.editCount === 1, '  the edit is counted', String(doc.editCount));
  ok(!!doc.editedAt, '  and stamped');
  ok(doc.status === 'preparing', '  the build goes to preparing', doc.status);
  ok(doc.proofUrl === undefined, '  the old proof url is cleared');
  ok(renders.length === 1 && renders[0].body.id === EDIT_ID,
    '  and the render was asked for', String(renders.length));
  ok(doc.printSize === '16 × 24 in', '  the print size is re-derived', doc.printSize);
}

/* ---- a second edit leaves the original alone ---- */
{
  resetAll();
  await seedPaidBuild('rendered');
  await editSave({ id: EDIT_ID, recipe: paidRecipe(), rev: 'rev-paid-1' });
  const firstOriginal = JSON.stringify(sanityStub.docs.get(DOC(EDIT_ID)).customerOriginal);

  /* Back to a status an edit is allowed from, as a re-render would leave it. */
  sanityStub.docs.set(DOC(EDIT_ID), { ...sanityStub.docs.get(DOC(EDIT_ID)), status: 'rendered' });
  const rev2 = sanityStub.docs.get(DOC(EDIT_ID))._rev;
  const second = paidRecipe({
    svg: '<svg viewBox="0 0 100 100"><text>SECOND PASS</text></svg>',
  });
  const r2 = await editSave({ id: EDIT_ID, recipe: second, rev: rev2 });
  ok(r2.status === 200, 'a second edit is accepted', String(r2.status));
  const doc = sanityStub.docs.get(DOC(EDIT_ID));
  ok(JSON.stringify(doc.customerOriginal) === firstOriginal,
    '  and customerOriginal is byte-identical — still THEIR design, not our first attempt');
  ok(doc.customerOriginal.sceneSvg.includes('CUSTOMER TITLE'), '  which it is');
  ok(doc.editCount === 2, '  the count goes up', String(doc.editCount));
  ok(r2.body.keptOriginal === false, '  and the save says it kept nothing new');
}

/* ---- saving from approved kills the old link ---- */
{
  resetAll();
  await seedPaidBuild('approved', {
    approveToken: 'a'.repeat(48),
    approvedAt: '2026-09-27T17:00:00Z',
  });
  const r = await editSave({ id: EDIT_ID, recipe: paidRecipe(), rev: 'rev-paid-1' });
  ok(r.status === 200, 'a save from approved is accepted', String(r.status));
  ok(r.body.tokenRevoked === true, '  and reports the token revoked');
  const doc = sanityStub.docs.get(DOC(EDIT_ID));
  ok(doc.approveToken === undefined,
    '  the approve token is gone — the emailed link now shows the expired page');
  ok(doc.approvedAt === undefined,
    '  and so is approvedAt: nobody has approved THIS design');

  /* Proved through the customer's own endpoint rather than by reading the
     field: the link is what the customer holds. */
  const res = await personalisationApprove(new Request(
    `https://test.local/api/personalisation-approve?id=${EDIT_ID}&t=${'a'.repeat(48)}`), {});
  ok(res.status === 410, '  and the old link itself now answers 410', String(res.status));
  ok(sanityStub.docs.get(DOC(EDIT_ID)).status === 'preparing',
    '  without advancing the build', sanityStub.docs.get(DOC(EDIT_ID)).status);
}

/* ---- the revision lock ---- */
{
  resetAll();
  await seedPaidBuild('rendered');
  const r = await editSave({ id: EDIT_ID, recipe: paidRecipe(), rev: 'rev-that-is-stale' });
  ok(r.status === 409, 'a save against a stale revision is refused', String(r.status));
  ok(r.body.conflict === true, '  as a conflict');
  ok(sanityStub.docs.get(DOC(EDIT_ID)).editCount === undefined, '  and nothing was counted');
  ok(renders.length === 0, '  and no render started');
}

/* ---- the template cannot be swapped ---- */
{
  resetAll();
  await seedPaidBuild('rendered');
  const r = await editSave({
    id: EDIT_ID, rev: 'rev-paid-1',
    recipe: paidRecipe({ template: 'strip' }),
  });
  ok(r.status === 400, 'a cover cannot be saved as a strip', String(r.status));
  ok(/is a cover, not a strip/i.test(r.body.error || ''), '  and says which is which', r.body.error);
}

/* ---- an inlined image is refused, as on every other save path ---- */
{
  resetAll();
  await seedPaidBuild('rendered');
  const r = await editSave({
    id: EDIT_ID, rev: 'rev-paid-1',
    recipe: paidRecipe({ svg: '<svg><image href="data:image/png;base64,AAA"/></svg>' }),
  });
  ok(r.status === 400, 'a scene with an inlined image is refused', String(r.status));
}

/* ---- the original proof route ---- */
{
  resetAll();
  await seedPaidBuild('rendered');
  const before = await getScene(EDIT_ID, '/original-proof');
  ok(before.status === 404, 'before any edit there is no original kept', String(before.status));
  await editSave({ id: EDIT_ID, recipe: paidRecipe(), rev: 'rev-paid-1' });
  const after = await getScene(EDIT_ID, '/original-proof');
  ok(after.status === 200, 'after an edit the customer’s proof can be viewed', String(after.status));
  ok(after.ct === 'image/png', '  as a PNG', after.ct);
}

/* ---- the note on the proof email ---- */
{
  resetAll();
  await seedPaidBuild('rendered');
  sanityStub.docs.set('order-cs_live_x', {
    _id: 'order-cs_live_x', _type: 'order', customerEmail: 'buyer@test.local',
  });
  const res = await personalisationAction(new Request(
    'https://test.local/admin/api/personalisation-action', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'approve', id: EDIT_ID, note: 'We nudged the title up a little.' }),
    }), {});
  const body = await res.json().catch(() => ({}));
  ok(res.status === 200 && body.ok, 'approve with a note succeeds', `${res.status}`);
  ok(body.noteSent === true, '  and says the note went');
  const mail = resendStub.sent.find((m) => m.to === 'buyer@test.local' || (m.to || []).includes?.('buyer@test.local'));
  ok(!!mail, '  the proof email was sent');
  ok(/A note from us/i.test(mail?.html || ''), '  with a labelled note box');
  ok(/We nudged the title up a little\./.test(mail?.html || ''), '  carrying what was written');
  ok((mail?.html || '').indexOf('A note from us') < (mail?.html || '').indexOf('personalisation-proof'),
    '  above the proof image');
  ok(sanityStub.docs.get(DOC(EDIT_ID)).proofNote === 'We nudged the title up a little.',
    '  and it is stored so the page can show what was sent');
}

{
  resetAll();
  await seedPaidBuild('rendered');
  sanityStub.docs.set('order-cs_live_x', {
    _id: 'order-cs_live_x', _type: 'order', customerEmail: 'buyer@test.local',
  });
  const res = await personalisationAction(new Request(
    'https://test.local/admin/api/personalisation-action', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'approve', id: EDIT_ID }),
    }), {});
  await res.json().catch(() => ({}));
  const mail = resendStub.sent.find((m) => m.to === 'buyer@test.local' || (m.to || []).includes?.('buyer@test.local'));
  ok(!/A note from us/i.test(mail?.html || ''),
    'with no note, no note box appears in the email');
  ok(sanityStub.docs.get(DOC(EDIT_ID)).proofNote === '',
    '  and the stored note is cleared rather than left from a previous send');
}

/* ---- a note with markup in it cannot break the email ---- */
{
  resetAll();
  await seedPaidBuild('rendered');
  sanityStub.docs.set('order-cs_live_x', {
    _id: 'order-cs_live_x', _type: 'order', customerEmail: 'buyer@test.local',
  });
  await personalisationAction(new Request(
    'https://test.local/admin/api/personalisation-action', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'approve', id: EDIT_ID, note: '<script>bad()</script> & "quoted"' }),
    }), {});
  const mail = resendStub.sent.find((m) => m.to === 'buyer@test.local' || (m.to || []).includes?.('buyer@test.local'));
  ok(!/<script>bad\(\)<\/script>/.test(mail?.html || ''), 'a note is escaped, not injected');
  ok(/&lt;script&gt;/.test(mail?.html || ''), '  and appears as text', 'escaped');
}

/* ---- the ordered finish, read from the order line ---- */
{
  resetAll();
  await seedPaidBuild('rendered');
  /* CSC-1006's real line: one personalised line, canvas with a standard wrap,
     large. The recipe says "standard", the line says "canvas-standard", and the
     editor has to be able to compare them. */
  sanityStub.docs.set('order-cs_live_x', {
    _id: 'order-cs_live_x', _type: 'order', orderNumber: 'CSC-1006',
    customerEmail: 'buyer@test.local',
    lineItems: [{
      buildKind: 'personalised', formatKey: 'canvas-standard', sizeKey: 'large',
      productSlug: 'personalised-book-covers', format: 'Canvas (Standard Frame)',
      size: 'Large (16x24")', quantity: 1, unitPrice: 54.99,
    }],
  });
  const r = await getScene();
  ok(r.body.orderedFormatKey === 'canvas-standard',
    'the load reports the ordered formatKey', r.body.orderedFormatKey);
  ok(r.body.orderedFormat === 'standard',
    "  translated into the recipe's own vocabulary", r.body.orderedFormat);
  ok(r.body.orderedSizeKey === 'large', '  and the ordered size', r.body.orderedSizeKey);
  ok(r.body.orderedUncheckable === null, '  with nothing preventing the check',
    JSON.stringify(r.body.orderedUncheckable));
}

{
  /* Two built lines and no way to tell which is this build: the answer must be
     "cannot be checked", not a guess. A guess either blocks a legitimate save or
     waves through the mismatch the check exists for. */
  resetAll();
  await seedPaidBuild('rendered');
  sanityStub.docs.set('order-cs_live_x', {
    _id: 'order-cs_live_x', _type: 'order', orderNumber: 'CSC-1007',
    lineItems: [
      { buildKind: 'personalised', formatKey: 'poster', sizeKey: 'small' },
      { buildKind: 'personalised', formatKey: 'canvas-gallery', sizeKey: 'large' },
    ],
  });
  const r = await getScene();
  ok(r.body.orderedFormat === null, 'two built lines give no ordered finish',
    JSON.stringify(r.body.orderedFormat));
  ok(/2 built lines/.test(r.body.orderedUncheckable || ''),
    '  and says why rather than guessing', r.body.orderedUncheckable);
}

{
  /* A draft has no order at all, which is not an error. */
  resetAll();
  await seedPaidBuild('rendered', { orderId: undefined, orderNumber: undefined });
  const r = await getScene();
  ok(r.body.orderedFormat === null, 'a build with no order has no ordered finish');
  ok(/no order line/.test(r.body.orderedUncheckable || ''),
    '  and says so', r.body.orderedUncheckable);
}

globalThis.fetch = realFetch;
say(`\n${pass} passed, ${fail} failed.`);
process.exitCode = fail ? 1 : 0;
