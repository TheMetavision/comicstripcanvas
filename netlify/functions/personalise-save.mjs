import crypto from 'node:crypto';
import { createClient } from '@sanity/client';
import { getStore } from '@netlify/blobs';
import { styleSizeForTemplate, MAX_STYLE_CALLS } from './_shared/style.mjs';
import { findStyledTwin, adoptStyledTwin } from './_shared/style-dedupe.mjs';
import {
  guardStore, visitorKey, checkVisitor, bumpVisitor, readGlobal, LIMIT_MESSAGE,
  requestOrigin, originOr, CUSTOMER, isStyleLimit, familyForTemplate,
} from './_shared/spend-guard.mjs';
import { pausePanel, limitPanel } from './_shared/style-resume.mjs';
import { notifyBreakerTripped } from './_shared/breaker-email.mjs';
import { notifyStyleLimit } from './_shared/limit-email.mjs';
import { STUDIO_STORE } from './_shared/studio-uploads.mjs';
import { CLASSIC, FULL_BLEED, styleOr, sceneKey, isArtKey } from './_shared/artwork-styles.mjs';
import { moderate, MODERATION_MESSAGE } from './_shared/moderation.mjs';
import { internalOrigin } from './_shared/origin.mjs';
import { docIdFor } from './_shared/pp-id.mjs';
import { lockStamp } from './_shared/customise-stamp.mjs';

const sanity = createClient({
  projectId: 'lwbwahym',
  dataset: 'production',
  apiVersion: '2026-04-11',
  token: process.env.SANITY_WRITE_TOKEN,
  useCdn: false,
});

/**
 * Two operations, both multipart, told apart by whether a file came with them:
 *
 *   photo     photo=<file> panelId=<id> [id] [consentAt]  -> { id, key }
 *             The first one creates the pendingPersonalisation document and
 *             returns its id; every later one carries that id and appends a key.
 *
 *   finalise  id=<id> recipe=<json> [notes]               -> { id }
 *             Called once from Add to basket, when every panel is filled.
 *
 *   thumb     id=<id> thumb=<file>                        -> { id, key }
 *             The builder's own snapshot of the live preview, for the basket
 *             line and the Stripe line-item image. Best-effort: Add to basket
 *             has already succeeded by the time this is sent, and a failure
 *             only costs the basket its picture.
 *
 * Photos go to Netlify Blobs. Only their keys are ever written to Sanity.
 *
 * One request carries one photo on purpose. Functions run on Lambda with a
 * ~6 MB request payload cap, so a whole strip in a single post cannot work; the
 * browser re-encodes each photo to fit under MAX_BYTES before sending it.
 */
const MAX_BYTES = 5.5 * 1024 * 1024;   // matches the builder's encode ceiling
const MAX_PHOTOS = 12;                 // the strip is the widest template
const STORE = 'personalisation';

// A 600px JPEG at q0.8 lands well under 200 KB. The cap is generous enough to
// absorb a busy strip without giving the endpoint a way to store real photos.
const MAX_THUMB_BYTES = 512 * 1024;

const EXT = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/avif': 'avif',
  'image/gif': 'gif',
};

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

// Sanity ids allow [A-Za-z0-9._-]; short, opaque, and safe as a Blob path segment.
function newId() {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return 'pp-' + [...b].map((n) => n.toString(16).padStart(2, '0')).join('');
}
const isId = (s) => typeof s === 'string' && /^pp-[0-9a-f]{32}$/.test(s);

// A panel id off the wire becomes part of a Blob key, so hold it to the shape
// the builder actually produces (panel-01 … panel-12, art) and nothing else.
const isPanelId = (s) => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,40}$/.test(s);

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

/**
 * The only status in which a build may still be written to.
 *
 * Everything past `draft` means somebody has paid: the webhook stamps `paid`,
 * the renderer moves through `preparing` and `rendered`, a reviewer `approved`,
 * the customer `in_production`, and `on_hold` is a build a reviewer has stopped
 * to look at. `awaiting_payment` counts as locked too -- the fee was read off
 * the product when the Stripe session was made, and a design that changes
 * between the session and the payment is one nobody agreed a price for.
 *
 * This endpoint is public. It has to be: the photographs come from a browser
 * with no account behind it, and the id is the only thing identifying a build.
 * That is fine while the only thing anyone can do with an id is finish a design
 * they are already making -- and it stops being fine the moment the design has
 * been bought, because from then on the document is the record of what was
 * sold, what was rendered, and what a reviewer approved. Anyone holding the id
 * of a paid build could otherwise rewrite its wording or swap a photograph
 * after approval, and the print file is rebuilt from the scene, so the change
 * would reach the press without appearing on any proof anybody had seen.
 *
 * An absent status is refused with the rest. Only three documents have ever
 * lacked one -- May and June 2026, no photographs, no scene -- and none of them
 * can be addressed here anyway: their ids predate the pp-<32 hex> shape isId()
 * requires. So there is nothing to be gained by guessing on a missing field.
 */
const WRITABLE_STATUS = 'draft';

/**
 * Refuse a write to a build that is no longer the customer's to change.
 *
 * 409 rather than 403: nothing is wrong with the request or the caller, the
 * document is simply past the point where this is allowed. The message says
 * what to do instead, because replying to the order email is genuinely the
 * route -- there is no self-service way to change a paid build.
 */
function locked(id, status, what) {
  console.warn(`personalise-save: refused ${what} on ${id} — status is ${JSON.stringify(status ?? null)}`);
  return json({
    error: 'This design has already been paid for, so it cannot be changed here. '
      + 'Reply to your order email and we will sort out any changes before anything is printed.',
    locked: true,
    status: status ?? null,
  }, 409);
}

export default async (req, context) => {
  if (req.method !== 'POST') {
    return json({ error: 'Method not allowed' }, 405);
  }
  if (!(req.headers.get('content-type') || '').includes('multipart/form-data')) {
    return json({ error: 'Content-Type must be multipart/form-data' }, 400);
  }

  try {
    let form;
    try {
      form = await req.formData();
    } catch {
      return json({ error: 'Malformed form data' }, 400);
    }

    const thumb = form.get('thumb');
    if (thumb && typeof thumb !== 'string') return await saveThumb(form, thumb);

    /* A customise build has no photograph at any point: the artwork is the
       shop's and the customer only writes over it. So it arrives whole, once,
       and this is the only shape that creates its own document. */
    if ((form.get('kind') || '').toString() === 'customise') return await saveCustomise(form);

    const photo = form.get('photo');
    return photo && typeof photo !== 'string'
      ? await savePhoto(form, photo, req, context)
      : await finalise(form);
  } catch (error) {
    console.error('Personalisation save error:', error);
    return json({ error: error.message || 'Failed to save personalisation' }, 500);
  }
};

/* ---------- one photo ---------- */
async function savePhoto(form, file, req, context) {
  const panelId = form.get('panelId');
  if (!isPanelId(panelId)) return json({ error: 'Invalid panel id' }, 400);

  const type = (file.type || '').toLowerCase();
  if (!type.startsWith('image/') || !EXT[type]) {
    return json({ error: `Unsupported file type: ${file.type || 'unknown'}` }, 400);
  }

  const buf = await file.arrayBuffer();
  if (buf.byteLength > MAX_BYTES) {
    return json({ error: 'That photo is too large once encoded — try a smaller image' }, 413);
  }

  const given = form.get('id');
  if (given !== null && given !== '' && !isId(given)) {
    return json({ error: 'Invalid id' }, 400);
  }
  const creating = !given;
  const id = creating ? newId() : given;

  /* ---- what the request says ----
     Every field read off the form, in one place, before anything acts on any of
     it. These used to be scattered down the function, each one declared just
     above the first thing that wanted it -- which reads naturally right up to
     the moment a second reader appears higher up, and then it is a temporal
     dead zone rather than a mistake anyone can see. Reading the request, then
     deciding, then storing, in that order, is what makes that impossible
     rather than merely absent. */

  /* The template decides the style size, and it is not known here: the builder
     posts the recipe at Add to basket, long after the first photo goes up. An
     optional templateId on the upload lets it be right from the first call;
     without one this defaults to 2K and finalise() corrects the field later.

     It is also STORED, not just read. Styling starts within seconds of this
     upload and the cutout step asks the document which template it is for --
     so a templateId that only appears at Add to basket arrives long after the
     answer was needed, and every cover quietly skipped its cutout.

     And it decides which daily allowance this build spends from: a cover and a
     strip are not the same amount of work, so they do not share a counter. */
  const templateId = str(form.get('templateId'), 40) || null;

  const consentRaw = form.get('consentAt');
  const consentAt =
    typeof consentRaw === 'string' && !Number.isNaN(Date.parse(consentRaw))
      ? new Date(consentRaw).toISOString()
      : new Date().toISOString();

  /* Per-visitor spend guards, before a byte is stored. Checked here rather than
     at the styling trigger because the upload is the thing being asked for: a
     photograph stored and then refused a style is a build the customer cannot
     finish, and it would still have cost us the storage.

     The key is a salted hash of the address; the address itself is never held.
     Failing open is deliberate -- see checkVisitor. */
  const guard = guardStore();
  const gkey = visitorKey(req, context);
  /* Which daily budget this build will spend from, decided once, at the upload
     that creates it, and then carried on the document -- the function that
     actually spends runs in the background and never sees this request.

     Derived, never believed: requestOrigin ignores the claim unless the studio
     secret is with it. Nothing in the shop sends either today, so every build
     is a customer build and nothing about live behaviour changes.

     The per-visitor guards above are NOT skipped for a studio build. They are a
     separate limit answering a separate question -- how much one address may
     spend -- and letting an origin out of them would be the bypass this is
     explicitly not allowed to have. */
  const spendOrigin = requestOrigin(req, { claimed: form.get('origin') });
  const verdict = await checkVisitor(guard, gkey, { newDesign: creating, templateId });

  /* Two different answers, because they are two different situations.

     Out of style attempts for today is NOT a refusal any more: the photograph
     is stored, the build is written, and the panel is marked `limited` further
     down so the customer keeps everything they have done and gets a way to
     reach the artwork team. Refusing the upload here would throw away the very
     thing we are asking them to send us.

     Too many new designs in an hour still refuses outright. Nothing has been
     stored yet at that point, there is nothing to preserve, and the guard is
     there to stop document churn rather than to ration attempts. */
  const styleLimited = !verdict.ok && isStyleLimit(verdict.reason);
  if (!verdict.ok && !styleLimited) {
    console.warn(
      `spend-guard: refused an upload from ${gkey} — ${verdict.reason} ` +
      `(${verdict.designsThisHour} of ${verdict.designsLimit} new design(s) this hour)`
    );
    return json({ error: LIMIT_MESSAGE, reason: verdict.reason, limited: true }, 429);
  }
  if (styleLimited) {
    console.warn(
      `spend-guard: ${gkey} is out of ${verdict.family} attempts `
      + `(${verdict.styleCalls24h}/${verdict.limit} in 24h) — storing the photo and `
      + 'pointing them at the artwork team'
    );
  }

  // The key is deterministic per panel, so replacing a panel's photo overwrites
  // rather than accumulating.
  const key = `personalisation/${id}/${panelId}.${EXT[type]}`;

  /* Hoisted, because the revision read here is the one the patch below locks
     against. */
  let existing = null;
  if (!creating) {
    existing = await sanity.fetch('*[_id == $id][0]{ _rev, status, photoKeys }', { id: docIdFor(id) });
    if (!existing) return json({ error: 'Unknown personalisation' }, 404);
    /* BEFORE the blob is written, not after. The key is deterministic per
       panel, so a photo stored and then refused would already have overwritten
       the paid build's own photograph -- the refusal has to come first to mean
       anything. */
    if (existing.status !== WRITABLE_STATUS) {
      return locked(id, existing.status, `a photo for ${panelId}`);
    }
    const keys = existing.photoKeys || [];
    if (!keys.includes(key) && keys.length >= MAX_PHOTOS) {
      return json({ error: `No more than ${MAX_PHOTOS} photos` }, 400);
    }
  }

  const store = getStore(STORE);
  await store.set(key, buf, {
    metadata: {
      panelId,
      contentType: type,
      originalName: str(file.name, 120),
      // Read by the retention job's orphan sweep. Blobs carry no server-side
      // timestamp -- list() returns keys and etags only -- so the age of a blob
      // has to be something we write ourselves.
      uploadedAt: new Date().toISOString(),
    },
  });

  /* Identifies the photograph itself, not the upload. The same picture dropped
     into several panels of a strip is one model call, not twelve -- which on a
     12-panel strip is the difference between 36 seconds and seven minutes. */
  const sha256 = crypto.createHash('sha256').update(Buffer.from(buf)).digest('hex');

  /* The blob goes up before the document, and if the document write fails the
     blob is taken back down again.

     The blob is the half with no owner: nothing points at it, so nothing will
     ever find it again. Before this, a failed create left one behind for good
     -- retention walks documents, so a blob belonging to no document was
     invisible to it. A burst of failing uploads (a phone on a bad connection,
     which is exactly when creates fail) leaked one blob per attempt.

     Writing the document first was the other option and is worse: the id is
     only handed back on success, so a client that failed after the create
     would retry and make a SECOND document, leaking documents instead of
     blobs -- visible in the Studio, and referencing photos that may not exist.
     Keys are deterministic per panel, so a retry of this path overwrites
     rather than accumulating. The sweep in retention.mjs catches whatever
     still slips through, e.g. if this delete fails too. */
  try {
    if (creating) {
      await sanity.create({
        _id: docIdFor(id),
        _type: 'pendingPersonalisation',
        status: 'draft',
        photoKeys: [key],
        styledKeys: [],
        photos: [photoRow({ panel: panelId, rawKey: key, sha256 })],
        ...(templateId ? { templateId } : {}),
        styleSize: styleSizeForTemplate(templateId),
        styleCalls: 0,
        /* The hashed visitor key travels with the document, because the
           increment that actually spends money happens in a background
           function that never sees the request. Hashed, so what is stored
           still identifies nobody. */
        guardKey: gkey,
        /* Written even when it is the default, so a document always says which
           budget it spends from rather than leaving the answer to whatever the
           reader happens to default to. */
        origin: spendOrigin,
        consentAt,
        createdAt: new Date().toISOString(),
      });
    } else {
      /* Two arrays to append to, and a patch carries only ONE insert -- a
         second .append() on the same patch silently REPLACES the first rather
         than adding to it. Appending photoKeys and photos from one patch
         therefore wrote photos and quietly dropped photoKeys, which is the
         field kept for compatibility. Two patches in one transaction: still
         atomic, one insert each.

         unset-then-insert in each keeps it idempotent when a panel is
         re-uploaded. */
      /* ifRevisionId on the FIRST patch only. The transaction is atomic, so a
         failed precondition there takes the whole thing down and neither patch
         applies -- which is the guarantee wanted. Putting it on both would
         conflict with itself: the second patch would be checked against a
         revision the first one had just moved on from. */
      await sanity
        .transaction()
        .patch(docIdFor(id), (p) => p
          .ifRevisionId(existing._rev)
          .setIfMissing({ photoKeys: [], styleCalls: 0 })
          /* setIfMissing, not set: the recipe is the authority on the template
             and finalise() may already have written it. */
          .setIfMissing(templateId ? { templateId } : {})
          .unset([`photoKeys[@ == "${key}"]`])
          .append('photoKeys', [key]))
        .patch(docIdFor(id), (p) => p
          .setIfMissing({ photos: [] })
          .unset([`photos[panel == "${panelId}"]`])
          .append('photos', [photoRow({ panel: panelId, rawKey: key, sha256 })]))
        .commit();
    }
  } catch (err) {
    // Only the create can strand a blob: a failed patch leaves the document,
    // and the document still owns the prefix. Deleting on a failed patch would
    // throw away a photo the customer had already uploaded successfully.
    if (creating) {
      try {
        await store.delete(key);
        console.warn(`personalise-save: create failed for ${id}, removed orphaned blob ${key}`);
      } catch (delErr) {
        console.error(
          `personalise-save: create failed for ${id} AND its blob ${key} could not be removed ` +
          `(${delErr.message}) — retention's orphan sweep will collect it`
        );
      }
    }
    throw err;
  }

  /* Counted only once the document exists. A create that threw above never
     made a personalisation, so it must not spend one from the visitor's hour --
     and this is the only place a personalisation is born. */
  if (creating) {
    try {
      await bumpVisitor(guard, gkey, 'designs', 1);
    } catch (err) {
      console.warn(`spend-guard: could not count a new design for ${gkey}: ${err.message}`);
    }
  }

  // Styling is best-effort from here: the photo is stored and the document is
  // written, so a trigger that does not fire leaves a retryable 'pending' row
  // rather than losing anything.
  const style = await triggerStyle({
    id, panelId, sha256, req, guard, spendOrigin, styleLimited, templateId,
    guardKey: gkey, spent: verdict.styleCalls24h,
  });

  return json({ id, key, sha256, style });
}

const photoRow = ({ panel, rawKey, sha256, styleStatus = 'pending' }) => ({
  _type: 'styledPhoto',
  _key: `p-${panel}`,
  panel,
  rawKey,
  sha256,
  styleStatus,
});

/**
 * Decide what should happen to a freshly stored photo, and set it going.
 *
 * Three outcomes, in order of preference: reuse an identical photo already
 * styled on this document, refuse because the personalisation has used its
 * quota, or invoke the background styler.
 *
 * Never throws. The caller has already stored the photo and answered for it;
 * a styling trigger that fails leaves the row 'pending' and is retryable
 * through /api/personalisation-style.
 */
async function triggerStyle({
  id, panelId, sha256, req, guard, spendOrigin = CUSTOMER, styleLimited = false, templateId = null,
  guardKey = null, spent = null,
}) {
  try {
    const doc = await sanity.fetch('*[_id == $id][0]{ photos, styleCalls, styledKeys }', { id: docIdFor(id) });
    const photos = doc?.photos || [];

    // Dedupe before anything is spent -- see _shared/style-dedupe.mjs.
    const twin = findStyledTwin(photos, { panel: panelId, sha256 });
    if (twin) {
      await adoptStyledTwin(sanity, id, panelId, twin);
      console.log(`personalise-save: dedupe hit — ${id} ${panelId} reused the styled photo from ${twin.panel} (same sha256)`);
      return { deduped: true, from: twin.panel };
    }

    /* Out of attempts, checked after the dedupe for the same reason the breaker
       is: a dedupe costs nothing, so it is never worth refusing one. Ahead of
       the breaker because this is the customer's own allowance and it is the
       more specific answer -- being told the shop is busy when the truth is
       that you personally are out of attempts would be misleading. */
    if (styleLimited) {
      const notice = await limitPanel(sanity, id, panelId, templateId);
      /* And tell somebody. The customer has been given a way to ask for help,
         but they may not take it, and until this existed nobody on our side
         ever knew they had been stopped. Awaited rather than left dangling:
         the function's environment freezes the moment it returns. */
      await notifyStyleLimit({
        store: guard || guardStore(), key: guardKey, buildId: id, templateId, calls: spent,
      });
      return { limited: true, notice };
    }

    /* The circuit breaker. Checked AFTER the dedupe and before the cap, in the
       order the money is: a dedupe costs nothing so it is never worth pausing,
       and a design that has spent its own cap has a different answer to give.

       The photograph is already stored and the document already written, so
       pausing costs the customer nothing except time -- the panel says so, the
       Add to basket gate stays shut behind it, and style-resume picks it up
       when the counter resets. */
    const store = guard || guardStore();
    const which = originOr(spendOrigin);
    const breaker = await readGlobal(store, new Date(), which);
    if (breaker.tripped) {
      await pausePanel(sanity, id, panelId, which);
      console.warn(
        `spend-guard: paused ${id} ${panelId} — the ${which} daily limit is reached ` +
        `(${breaker.calls}/${breaker.max} today)`
      );
      /* Claimed once a day, so this is a no-op for every refusal after the
         first. Here as well as at the crossing in style-photo-background
         because a ceiling lowered by hand trips the breaker without any call
         ever crossing it. */
      await notifyBreakerTripped({ store, calls: breaker.calls, origin: which });
      return { paused: true, until: 'the daily limit resets' };
    }

    if ((doc?.styleCalls || 0) >= MAX_STYLE_CALLS) {
      await markFailed(id, panelId, 'cap');
      console.warn(`personalise-save: ${id} ${panelId} refused — ${MAX_STYLE_CALLS} style calls already used`);
      return { capped: true };
    }

    // Same shape as the webhook's call to /api/render-personalisation: post to
    // the /api/* alias and let netlify.toml find the -background function.
    const origin = internalOrigin(req);
    const res = await fetch(`${origin}/api/style-photo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, panel: panelId }),
    });
    if (!res.ok) {
      console.error(`personalise-save: style trigger for ${id} ${panelId} returned ${res.status}`);
      return { triggered: false, status: res.status };
    }
    return { triggered: true };
  } catch (err) {
    console.error(`personalise-save: could not trigger styling for ${id} ${panelId}:`, err.message);
    return { triggered: false, error: err.message };
  }
}

/** Shared by the trigger and the retry endpoint. */
export async function markFailed(id, panelId, reason) {
  await sanity
    .patch(docIdFor(id))
    .set({
      [`photos[panel == "${panelId}"].styleStatus`]: 'failed',
      [`photos[panel == "${panelId}"].styleError`]: reason,
    })
    .unset([`photos[panel == "${panelId}"].failCode`])
    .commit();
}

/**
 * Re-seat photos[] into the panels the recipe puts them in.
 *
 * Matched on rawKey, which identifies the photograph's upload and never
 * changes, rather than on panel, which is exactly what a swap changes.
 *
 * Deliberately all-or-nothing. It only rewrites when the recipe's rawKeys are
 * a clean permutation of the existing rows' -- same set, no duplicates, none
 * missing. A partial match would mean the two disagree about which
 * photographs exist, and quietly writing half a mapping in that state is worse
 * than leaving a stale one: at least a stale mapping is coherent, and the
 * render job refuses a panel it cannot resolve rather than printing the wrong
 * photograph. Returns null to mean "leave it alone".
 */
export function remapPhotoPanels(photos, recipePanels) {
  if (!Array.isArray(photos) || !photos.length) return null;
  if (!Array.isArray(recipePanels) || !recipePanels.length) return null;

  const byRawKey = new Map();
  for (const row of photos) {
    if (!row || !row.rawKey) return null;          // nothing to match on
    if (byRawKey.has(row.rawKey)) return null;     // ambiguous
    byRawKey.set(row.rawKey, row);
  }

  const wanted = recipePanels.filter((p) => p && p.rawKey && !p.placeholder);
  if (wanted.length !== byRawKey.size) return null;

  const seen = new Set();
  const out = [];
  for (const p of wanted) {
    const row = byRawKey.get(p.rawKey);
    if (!row || seen.has(p.rawKey)) return null;   // unknown or duplicated
    seen.add(p.rawKey);
    if (!isPanelId(p.id)) return null;
    out.push({ ...row, _key: `p-${p.id}`, panel: p.id });
  }
  return out;
}

/* ---------- the basket thumbnail ---------- */
/* Stored beside the photos, under the same personalisation/<id>/ prefix, so the
   retention sweep collects it with everything else -- that job lists the prefix
   rather than trusting photoKeys, so it needs no change to cover this.
   Deliberately NOT appended to photoKeys: that array drives the render, where
   every entry is matched to a panel, and a key that answers to no panel has no
   business in it. */
async function saveThumb(form, file) {
  const id = form.get('id');
  if (!isId(id)) return json({ error: 'Invalid id' }, 400);

  const type = (file.type || '').toLowerCase();
  if (type !== 'image/jpeg' && type !== 'image/jpg') {
    return json({ error: `Thumbnail must be a JPEG (got ${file.type || 'unknown'})` }, 400);
  }

  const buf = await file.arrayBuffer();
  if (buf.byteLength > MAX_THUMB_BYTES) {
    return json({ error: 'Thumbnail is too large' }, 413);
  }

  const existing = await sanity.fetch('*[_id == $id][0]{ _id, status }', { id: docIdFor(id) });
  if (!existing) return json({ error: 'Unknown personalisation' }, 404);
  /* No design data in a thumbnail, and no patch here at all -- but the key is
     fixed, so this would still replace the picture the Studio and the
     personalisation queue show for a paid build with whatever was posted.
     Locked with the rest; the builder only ever sends this moments after Add to
     basket, while the build is still a draft. */
  if (existing.status !== WRITABLE_STATUS) {
    return locked(id, existing.status, 'a basket thumbnail');
  }

  const key = `personalisation/${id}/thumb.jpg`;
  await getStore(STORE).set(key, buf, {
    // uploadedAt as above: the orphan sweep has no other way to age a blob.
    metadata: {
      contentType: 'image/jpeg',
      role: 'basket-thumb',
      uploadedAt: new Date().toISOString(),
    },
  });

  return json({ id, key });
}

/* ---------- a stock design with the customer's own wording ---------- */
/**
 * "Customise this design": the shop's artwork, the customer's text.
 *
 * Nothing is uploaded and nothing is styled, so this path creates the document
 * in one request rather than growing it photo by photo. What arrives is a
 * recipe and the scene the builder exported from it; what is NOT trusted is
 * anything about the artwork. The panels are filled from the product's own
 * stored scene, resolved here, so a crafted request cannot point a print at a
 * blob that belongs to somebody else -- the browser names a PANEL, never a key.
 *
 * Three things are checked against that stored scene, because all three are
 * meant to be locked and a browser is not where locks live:
 *
 *   the template   a cover recipe cannot be saved against an icon's artwork
 *   the panels     same ids, same crop, same zoom -- the artwork does not move
 *   the furniture  the publisher stamp is ours, not theirs
 *
 * And the words themselves go past the filter. That is a speed bump rather
 * than a gate -- the gate is that a person approves the proof before anything
 * prints -- but it is the difference between a customer finding out now and
 * finding out after they have paid.
 */
const LOCKED_TEXT_IDS = new Set(['publisher']);

/** Panel crop, to the precision the recipe records it at. */
const sameTransform = (a, b) => {
  const t = (v) => (v ? `${v.zoom}|${v.offsetX}|${v.offsetY}` : 'none');
  return t(a) === t(b);
};

async function saveCustomise(form) {
  const productId = (form.get('productId') || '').toString().trim();
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(productId) || productId.includes('..')) {
    return json({ error: 'That product id is not well formed' }, 400);
  }
  const style = styleOr((form.get('style') || '').toString().trim().toLowerCase() === 'fullbleed'
    ? FULL_BLEED : (form.get('style') || '').toString().trim());
  /* Covers are Classic only from December 2026: a product's old full-bleed
     design is never offered for customising, so a request for it is refused. */
  if (style !== CLASSIC) {
    return json({ error: 'This design can only be customised in its Classic style' }, 400);
  }

  let recipe;
  try { recipe = JSON.parse((form.get('recipe') || '').toString()); }
  catch { return json({ error: 'Recipe is not valid JSON' }, 400); }
  if (!recipe || typeof recipe !== 'object' || !recipe.template) {
    return json({ error: 'Recipe is missing its template' }, 400);
  }
  const { svg: sentSvg, ...sentRecipe } = recipe;
  if (typeof sentSvg !== 'string' || !sentSvg.trim()) {
    return json({ error: 'The recipe carries no scene' }, 400);
  }
  /* The same guard studio-save has, for the same reason: an inlined image is a
     multi-megabyte request that the platform rejects with no body, and every
     exporter here tokenises. */
  if (/href\s*=\s*["']?\s*data:/i.test(sentSvg)) {
    return json({ error: 'The scene has an image inlined as data: — it must reference its panels by token.' }, 400);
  }

  /* ---- the words ---- */
  const notes = str(form.get('notes'), 4000);
  const verdict = moderate([
    ...(recipe.text || []).map((t) => ({ id: t.id, value: t.value })),
    { id: 'notes', value: notes },
  ]);
  if (!verdict.ok) {
    console.warn(`personalise-save: customise refused for ${productId} — ` +
      `blocked wording in ${verdict.fields.join(', ')} (${verdict.words.join(', ')})`);
    return json({ error: MODERATION_MESSAGE, blocked: true, fields: verdict.fields }, 422);
  }

  /* ---- the design it claims to be a version of ---- */
  const product = await sanity.fetch(
    `*[_type == "product" && _id == $id][0]{ _id, title, "slug": slug.current, customiseFee,
        classicSceneId, "fullBleedSceneId": fullBleed.sceneId }`,
    { id: productId }
  );
  if (!product) return json({ error: 'Unknown product' }, 404);
  const sceneId = style === FULL_BLEED ? product.fullBleedSceneId : product.classicSceneId;
  if (!sceneId) return json({ error: 'This design cannot be customised' }, 404);

  const studio = getStore(STUDIO_STORE);
  const rawScene = await studio.get(sceneKey(sceneId, style), { type: 'text' });
  if (!rawScene) return json({ error: 'This design cannot be customised' }, 404);
  const source = JSON.parse(rawScene);

  if (source.recipe?.template !== recipe.template) {
    return json({
      error: `This design is a ${source.recipe?.template || 'different'} layout, not ${recipe.template}`,
    }, 400);
  }

  /* ---- the publisher stamp: the product's, whatever was sent ----
     The builder offers no logo controls in this mode; this is the lock. The
     stamp (plate, logo, clip) and recipe.logo are put back exactly as the
     product's stored scene has them, and any image that is not one of the
     design's own tokens is refused. See _shared/customise-stamp.mjs. */
  const stamp = lockStamp(sentSvg, sentRecipe, source);
  if (!stamp.ok) {
    console.warn(`personalise-save: customise refused for ${productId} — ${stamp.error}`);
    return json({ error: stamp.error }, 422);
  }
  if (stamp.changed.length) {
    console.warn(`personalise-save: customise ${productId} — restored the product's ${stamp.changed.join(', ')}`);
  }
  const sceneSvg = stamp.svg;
  const recipeRest = stamp.recipe;

  /* ---- the artwork, resolved here and nowhere else ---- */
  const keys = source.images || {};
  const tokens = [...new Set([...sceneSvg.matchAll(/\{\{IMAGE:([^}]+)\}\}/g)].map((m) => m[1]))];
  if (!tokens.length) return json({ error: 'The scene has no panel to fill' }, 400);
  const unknown = tokens.filter((t) => !keys[t]);
  if (unknown.length) {
    return json({ error: `This design has no artwork for ${unknown.join(', ')}` }, 400);
  }
  const artworkKeys = tokens.map((panel) => ({
    _type: 'artworkKey', _key: `a-${panel}`, panel, key: keys[panel],
  }));
  if (!artworkKeys.every((a) => isArtKey(a.key))) {
    /* A scene whose images still point at upload keys is one the renderer has
       not finished with. Better to say so than to write a document that can
       never be rendered. */
    console.error(`personalise-save: customise refused — scene ${sceneId}/${style} has no durable artwork`);
    return json({ error: 'This design is not ready to customise yet' }, 409);
  }

  /* ---- what may not have changed ---- */
  const before = new Map((source.recipe?.text || []).map((t) => [t.id, t]));
  const changedLocked = (recipe.text || [])
    .filter((t) => LOCKED_TEXT_IDS.has(t.id))
    .filter((t) => before.has(t.id) && String(before.get(t.id).value) !== String(t.value))
    .map((t) => t.id);
  if (changedLocked.length) {
    console.warn(`personalise-save: customise refused for ${productId} — locked field(s) ${changedLocked.join(', ')} were changed`);
    return json({ error: `That part of the design cannot be changed (${changedLocked.join(', ')})` }, 422);
  }

  const panelsBefore = new Map((source.recipe?.panels || []).map((p) => [p.id, p]));
  const moved = (recipe.panels || [])
    .filter((p) => panelsBefore.has(p.id))
    .filter((p) => !sameTransform(panelsBefore.get(p.id).transform, p.transform))
    .map((p) => p.id);
  if (moved.length) {
    console.warn(`personalise-save: customise refused for ${productId} — panel(s) ${moved.join(', ')} were moved`);
    return json({ error: 'The artwork cannot be moved or resized on this design' }, 422);
  }

  /* ---- write it ----
     No status check on this path, and deliberately: the id is minted here and
     the write is a create, so there is no existing document to protect. A
     create against an id that somehow already existed fails rather than
     overwriting. Nothing off the wire reaches this id. */
  const id = newId();
  const out = recipe.output || {};
  try {
    await sanity.create({
      _id: docIdFor(id),
      _type: 'pendingPersonalisation',
      kind: 'customise',
      status: 'draft',
      productId,
      artworkStyle: style,
      sceneId,
      artworkKeys,
      templateId: recipe.template,
      printSize: out.faceInches ? `${out.faceInches[0]} × ${out.faceInches[1]} in` : '',
      outputFormat: out.format || '',
      recipe: JSON.stringify(recipeRest),
      sceneSvg,
      customerNotes: notes,
      customerTitle: (recipe.text || []).find((t) => t.id === 'title')?.value || '',
      /* Empty, and deliberately present: every reader of this document walks
         these arrays, and absent is a different shape from empty. */
      photoKeys: [],
      styledKeys: [],
      photos: [],
      styleCalls: 0,
      createdAt: new Date().toISOString(),
    });
  } catch (err) {
    console.error(`personalise-save: could not create the customise document for ${productId}:`, err.message);
    return json({ error: 'Could not save your design' }, 500);
  }

  console.log(
    `personalise-save: customise ${id} from ${productId} (${style}, scene ${sceneId}) — ` +
    `${artworkKeys.length} panel(s), template ${recipe.template}`
  );
  return json({
    id,
    kind: 'customise',
    productId,
    style,
    sceneId,
    customiseFee: typeof product.customiseFee === 'number' ? product.customiseFee : null,
  });
}

/* ---------- the brief, once every panel is filled ---------- */
async function finalise(form) {
  const id = form.get('id');
  if (!isId(id)) return json({ error: 'Invalid id' }, 400);

  const recipeRaw = form.get('recipe');
  if (typeof recipeRaw !== 'string' || !recipeRaw.trim()) {
    return json({ error: 'Missing recipe' }, 400);
  }
  let recipe;
  try {
    recipe = JSON.parse(recipeRaw);
  } catch {
    return json({ error: 'Recipe is not valid JSON' }, 400);
  }
  if (!recipe || typeof recipe !== 'object' || !recipe.template) {
    return json({ error: 'Recipe is missing its template' }, 400);
  }
  /* Covers are Classic only from December 2026. The builder no longer offers
     the full-bleed cover, so a new build can never be one. (A build finalised
     as one before stays as it is: this only refuses new finalises.) */
  if (recipe.template === 'cover-fullbleed') {
    return json({ error: 'The full-bleed cover is no longer available — please choose the Classic cover.' }, 400);
  }

  const existing = await sanity.fetch('*[_id == $id][0]{ _id, _rev, status, photoKeys, photos }', { id: docIdFor(id) });
  if (!existing) return json({ error: 'Unknown personalisation' }, 404);
  /* The whole design in one patch -- recipe, scene, wording, the panel
     arrangement -- so this is the write that mattered: without this check a
     paid build could be given different artwork through a public endpoint, and
     the print file is keyed on the scene, so the press would get it. */
  if (existing.status !== WRITABLE_STATUS) {
    return locked(id, existing.status, 'a finalise');
  }
  if (!(existing.photoKeys || []).length) {
    return json({ error: 'No photos have been uploaded yet' }, 400);
  }

  // The scene is stored on its own field; the rest stays as the recipe.
  const { svg: sceneSvg, ...recipeRest } = recipe;
  const out = recipe.output || {};
  const dpis = Array.isArray(recipe.panels)
    ? recipe.panels.map((p) => p.effectiveDpi).filter((d) => typeof d === 'number')
    : [];

  const set = {
    templateId: recipe.template,
    printSize: out.faceInches ? `${out.faceInches[0]} × ${out.faceInches[1]} in` : '',
    outputFormat: out.format || '',
    recipe: JSON.stringify(recipeRest),
    sceneSvg: typeof sceneSvg === 'string' ? sceneSvg : '',
    customerNotes: str(form.get('notes'), 4000),
    // Authoritative: the template is known for certain here. Photos already
    // styled keep the size they were done at -- correcting the field does not
    // re-style them, and re-styling a finished cover to gain 4K would double
    // its cost for a difference the customer has already approved.
    styleSize: styleSizeForTemplate(recipe.template),
  };

  /* Panels can be swapped in the builder after their photographs were
     uploaded, so the panel a photograph sits in at Add to basket is not
     necessarily the one it was uploaded under.
     photos[] is rewritten to the customer's final arrangement rather than
     leaving the render job to consult the recipe instead. photos[] is what the
     status endpoint, the styled-photo endpoint, the Studio panel and the
     render job all read; teaching only the renderer about the recipe would
     leave every other reader describing an arrangement the customer never
     approved, and two sources of truth to keep in step. One rewrite here and
     everything downstream stays correct without knowing swapping exists. */
  const remapped = remapPhotoPanels(existing.photos, recipe.panels);
  if (remapped) {
    set.photos = remapped;
    const moved = remapped.filter((r, i) => r.panel !== (existing.photos || [])[i]?.panel).length;
    if (moved) console.log(`personalise-save: ${id} remapped ${moved} panel(s) after a swap`);
  }
  // omit rather than send null -- an absent field reads better in the Studio
  if (dpis.length) set.minEffectiveDpi = Math.min(...dpis);

  await sanity.patch(docIdFor(id)).ifRevisionId(existing._rev).set(set).commit();
  return json({ id });
}

// NOTE: deliberately NO `export const config = { path }` here.
// /api/personalise-save is routed by the forced /api/* redirect in netlify.toml
// (/api/* -> /.netlify/functions/:splat). An inline config.path collides with
// that forced rewrite and 404s, so we rely on the redirect like contact does.
