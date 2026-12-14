import { createClient } from '@sanity/client';
import { getStore } from '@netlify/blobs';
import { STUDIO_STORE, uploadIdFromKey } from './_shared/studio-uploads.mjs';
import { CLASSIC, FULL_BLEED } from './_shared/artwork-styles.mjs';
import {
  isProductId, latestSceneId, sceneKeysFor, productSummary, NO_SCENE_MESSAGE,
} from './_shared/studio-open.mjs';

/**
 * "Open existing design" in the studio: a product's retained scene, for the
 * studio builder to reopen and edit.
 *
 *   GET /admin/api/studio-open/<productId>?style=classic|fullBleed
 *       X-CSC-Internal-Secret: <secret>
 *   -> { product, style, sceneId, rendered, template, recipe, sceneSvg,
 *        panels: { <panel>: { url, name, reuseKey } } }
 *   -> 404 { error: 'no-scene', message } for a product made before scenes
 *      were kept
 *
 * ADMIN ONLY, twice over. It is under /admin, where admin-auth.ts challenges
 * for Basic Auth, and it refuses any call that did not arrive on that path --
 * every function also answers at /.netlify/functions/<name> and, through the
 * forced rewrite, at /api/<name>, and neither of those is guarded. It also
 * wants the studio's internal secret, which is what studio-save and
 * studio-upload ask for: opening a design is the first half of writing one.
 *
 * Deliberately not /api/customise-scene. That one is public and must stay so;
 * it serves the PUBLISHED product's scene at screen size. This serves the
 * latest one -- the draft's, after a compose --save -- and the artwork at full
 * size (through the studio-open-art edge function, which can stream past the
 * 6 MB a function response is capped at).
 *
 * reuseKey is a panel's upload key when studio-save would still accept it:
 * an up- key whose blob is still in the store, which is only true of a scene
 * saved and not yet rendered. A rendered scene names the durable copies under
 * the product, which studio-save does not take, so the builder uploads the
 * file again through the normal chunked path.
 */

const json = (body, status = 200) =>
  new Response(JSON.stringify(body, null, 1), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
  });

function sameSecret(given, expected) {
  if (typeof given !== 'string' || typeof expected !== 'string') return false;
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

function readStyle(raw) {
  const v = String(raw || '').trim().toLowerCase().replace(/[^a-z]/g, '');
  if (v === 'fullbleed') return FULL_BLEED;
  if (v === 'classic' || v === '') return CLASSIC;
  return null;
}

const isPanelId = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(s);

let client;
function sanity() {
  if (client) return client;
  const token = process.env.SANITY_READ_TOKEN || process.env.SANITY_WRITE_TOKEN;
  if (!token) return null;
  client = createClient({ projectId: 'lwbwahym', dataset: 'production', apiVersion: '2026-04-11', token, useCdn: false });
  return client;
}

export default async (req) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return json({ error: 'Method not allowed' }, 405);
  const url = new URL(req.url);
  if (!/^\/admin\//.test(url.pathname)) {
    console.warn(`studio-open: refused a call off the guarded path (${url.pathname})`);
    return json({ error: 'Not found' }, 404);
  }
  const expected = process.env.CSC_INTERNAL_SECRET;
  if (!expected) {
    console.error('studio-open: CSC_INTERNAL_SECRET is not set — refusing.');
    return json({ error: 'Opening designs is not configured on this deploy' }, 503);
  }
  if (!sameSecret(req.headers.get('x-csc-internal-secret'), expected)) {
    console.warn('studio-open: rejected a call with a bad or missing secret');
    return json({ error: 'Not authorised' }, 401);
  }

  const segs = url.pathname.split('/').filter(Boolean);
  const at = segs.indexOf('studio-open');
  const raw = at >= 0 && segs[at + 1] ? decodeURIComponent(segs[at + 1]) : '';
  const base = raw.replace(/^drafts\./, '');
  if (!isProductId(base)) return json({ error: 'That product id is not well formed' }, 400);
  const style = readStyle(url.searchParams.get('style'));
  if (!style) return json({ error: 'Unknown style' }, 400);
  /* Covers are Classic only from December 2026: the studio no longer opens a
     product's full-bleed design (it stays in Sanity, untouched). */
  if (style === FULL_BLEED) {
    return json({ error: 'no-scene', message: 'Covers are Classic only now: a full-bleed design is not opened in the studio.' }, 404);
  }

  const db = sanity();
  if (!db) return json({ error: 'No Sanity read token on this deploy' }, 503);

  try {
    const [draft, published] = await Promise.all([
      db.getDocument(`drafts.${base}`).catch(() => null),
      db.getDocument(base).catch(() => null),
    ]);
    const doc = draft || published;
    if (!doc || doc._type !== 'product') return json({ error: `No product with id ${base}` }, 404);

    const sceneId = latestSceneId(doc, style, base);
    const store = getStore({ name: STUDIO_STORE, consistency: 'strong' });
    let job = null, sceneAt = null;
    for (const key of sceneKeysFor(sceneId, style)) {
      const text = await store.get(key, { type: 'text' });
      if (text) { job = JSON.parse(text); sceneAt = key; break; }
    }
    if (!job || !job.recipe || !job.svg) {
      return json({ error: 'no-scene', message: NO_SCENE_MESSAGE, productId: base, style, sceneId }, 404);
    }
    const meta = await store.getMetadata(sceneAt).catch(() => null);

    const panels = {};
    for (const [panelId, key] of Object.entries(job.images || {})) {
      if (!isPanelId(panelId)) continue;
      const fromRecipe = (job.recipe.panels || []).find((p) => p && p.id === panelId);
      let reuseKey = null;
      if (uploadIdFromKey(key) && await store.getMetadata(key).catch(() => null)) reuseKey = key;
      panels[panelId] = {
        url: `/admin/api/studio-open-art/${encodeURIComponent(sceneId)}/${style}/${encodeURIComponent(panelId)}`,
        name: (fromRecipe && fromRecipe.image) || `${panelId}.png`,
        reuseKey,
      };
    }
    if (!Object.keys(panels).length) {
      return json({ error: 'no-scene', message: NO_SCENE_MESSAGE, productId: base, style, sceneId }, 404);
    }

    return json({
      product: productSummary(doc, base, !!draft),
      style, sceneId,
      rendered: !!(meta && meta.metadata && meta.metadata.rendered === 'true'),
      renderedAt: job.renderedAt || null,
      savedAt: job.savedAt || null,
      template: job.recipe.template || null,
      recipe: job.recipe,
      sceneSvg: job.svg,
      panels,
    });
  } catch (err) {
    console.error(`studio-open: ${base} (${style}) failed:`, err.message);
    return json({ error: 'Could not open that design' }, 500);
  }
};

// NOTE: deliberately NO `export const config = { path }` here. Routed by the
// /admin/api/studio-open/* redirect in netlify.toml; an inline config.path
// collides with the forced /api/* rewrite and 404s.
