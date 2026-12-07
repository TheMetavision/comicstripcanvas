/**
 * The artwork behind "Open existing design", full size, streamed.
 *
 *   GET /admin/api/studio-open-art/<sceneId>/<style>/<panelId>
 *       X-CSC-Internal-Secret: <secret>
 *
 * The logic of netlify/edge-functions/studio-open-art.ts, kept here, free of
 * Deno and of node built-ins, so compose-tests can call it with a stub store.
 *
 * An edge function because a full-resolution cut-out can pass the 6 MB a
 * serverless response is capped at; a stream has no ceiling.
 *
 * Guarded like the print-file download: Basic Auth checked here as well as by
 * admin-auth.ts, and the studio's internal secret on top, as studio-open asks.
 *
 * THE KEY IS NEVER THE CALLER'S. It is read out of the retained scene for the
 * scene id in the path, and served only if it has one of the two shapes a
 * scene can name: the durable copy under that same scene id and style, or an
 * upload a save has not yet rendered.
 */
import { STUDIO_STORE, CLASSIC, FULL_BLEED, isProductId, isPanelId, readStyle } from './image-keys.mjs';

const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

/** studio/<id>/<style>/scene.json, and the pre-style address Classic may still be at. */
export const scenePath = (id, style) => `studio/${id}/${style === FULL_BLEED ? FULL_BLEED : CLASSIC}/scene.json`;
export const legacyScenePath = (id) => `studio/${id}/scene.json`;

/** Is this a key the scene for (id, style, panel) may name? */
export function servableArtKey(key, id, style, panel) {
  const k = String(key || '');
  const durable = new RegExp(`^studio/${id.replace(/[.]/g, '\\.')}/${style}/art/${panel}\\.(png|jpe?g|webp)$`);
  const upload = /^studio\/up-[0-9a-f]{32}\/art\.(png|jpe?g|webp)$/;
  return durable.test(k) || upload.test(k);
}

function sameSecret(given, expected) {
  if (typeof given !== 'string' || typeof expected !== 'string' || !expected) return false;
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

const reply = (status, body) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
});

/**
 * @param {Request} request
 * @param {object} deps  { env: (name) => string, getStore, checkBasicAuth, isLocal }
 */
export async function serveStudioArt(request, { env, getStore, checkBasicAuth, isLocal = false }) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return reply(405, { error: 'Method not allowed' });
  const denied = await checkBasicAuth(request, {
    user: env('ADMIN_BASIC_USER') || '', pass: env('ADMIN_BASIC_PASS') || '', isLocal,
  });
  if (denied) return denied;
  const expected = env('CSC_INTERNAL_SECRET') || '';
  if (!expected) return reply(503, { error: 'Opening designs is not configured on this deploy' });
  if (!sameSecret(request.headers.get('x-csc-internal-secret'), expected)) return reply(401, { error: 'Not authorised' });

  const url = new URL(request.url);
  const segs = url.pathname.split('/').filter(Boolean);
  const at = segs.indexOf('studio-open-art');
  const rest = at >= 0 ? segs.slice(at + 1) : [];
  if (rest.length !== 3) return reply(404, { error: 'Not found' });
  const id = decodeURIComponent(rest[0]);
  const style = readStyle(rest[1]);
  const panel = decodeURIComponent(rest[2]);
  if (!isProductId(id) || !style || !isPanelId(panel)) return reply(404, { error: 'Not found' });

  const store = getStore({ name: STUDIO_STORE, consistency: 'strong' });
  let job = null;
  for (const key of (style === CLASSIC ? [scenePath(id, style), legacyScenePath(id)] : [scenePath(id, style)])) {
    const text = await store.get(key, { type: 'text' }).catch(() => null);
    if (text) { try { job = JSON.parse(text); } catch { job = null; } break; }
  }
  const key = job && job.images ? job.images[panel] : null;
  if (!key || !servableArtKey(key, id, style, panel)) return reply(404, { error: 'Not found' });

  const body = await store.get(key, { type: 'stream' }).catch(() => null);
  if (!body) return reply(404, { error: 'Not found' });
  const ext = String(key).split('.').pop().toLowerCase();
  return new Response(request.method === 'HEAD' ? null : body, {
    status: 200,
    headers: { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'private, no-store' },
  });
}
