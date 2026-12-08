#!/usr/bin/env node
/**
 * Regenerate a product's two mockups from its DRAFT's listing image and write
 * them back to the same keys on that draft. For after `compose --save`, which
 * gives the draft a new images[_key=="listing"] while mockup-poster and
 * mockup-room still show the old artwork.
 *
 *   node tools/mockup/refresh-draft.mjs --slug del-boy --dry-run
 *   node tools/mockup/refresh-draft.mjs --slug del-boy
 *   node tools/mockup/refresh-draft.mjs --slug a --slug b ...
 *
 * mockup-poster  render.py --from-draft --scenes poster (the poster scene that
 *                made every poster mockup; see README).
 * mockup-room    room.py: the product's own current room mockup is the plate,
 *                and only its canvas is replaced (see room.py for where the
 *                room mockups came from and how the canvas was measured).
 *
 * What it will and will not do:
 *
 *   - Drafts only, and only drafts that exist. No createIfNotExists, no
 *     publish, no write to a published document. A slug with no draft is
 *     skipped: there is no new listing to render from.
 *   - Only the keys the draft already has. A draft without mockup-room gets
 *     its poster refreshed and is told the room was not there; nothing is
 *     inserted.
 *   - Only images[_key=="listing"] is read as the artwork, never images[0].
 *   - Every patch carries ifRevisionID: if the draft changes between reading
 *     it and writing (a Studio edit, a second compose run), Sanity refuses the
 *     write and nothing lands. The listing is also re-checked just before the
 *     write, so mockups rendered from one listing never land beside another.
 *   - --dry-run reads and renders locally (so the files can be looked at), and
 *     uploads and patches nothing.
 *   - Every run writes tools/mockup/upload-backup-<stamp>.json with each
 *     draft's images[] as it was, before anything is sent.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { keyFor, altFor } from './upload.mjs';

const PROJECT = 'lwbwahym';
const DATASET = 'production';
const API = `https://${PROJECT}.api.sanity.io/v2021-10-21`;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
export const SCENES = ['poster', 'room'];
const LISTING_KEY = 'listing';

export function parseArgs(argv) {
  const slugs = [];
  let dry = false;
  let out = path.join(HERE, 'out', 'draft-refresh');
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--slug' && argv[i + 1]) slugs.push(...argv[++i].split(',').map((s) => s.trim()).filter(Boolean));
    else if (a === '--dry-run') dry = true;
    else if (a === '--out' && argv[i + 1]) out = path.resolve(argv[++i]);
    else throw new Error(`unknown argument ${a}`);
  }
  if (!slugs.length) throw new Error('give --slug (repeatable or comma separated); there is no --category on purpose');
  return { slugs: [...new Set(slugs)], dry, out };
}

const refOf = (images, key) => (images || []).find((im) => im?._key === key)?.asset?._ref || null;

export function cdnUrl(ref) {
  const m = /^image-([a-f0-9]+)-(\d+x\d+)-(\w+)$/.exec(ref || '');
  return m ? `https://cdn.sanity.io/images/${PROJECT}/${DATASET}/${m[1]}-${m[2]}.${m[3]}` : null;
}

/**
 * What one slug needs, from what is in Sanity now. Pure: no I/O.
 * draft / published: {_id, _rev, title, images} or null.
 */
export function planFor(slug, draft, published) {
  if (!draft) return { slug, ok: false, reason: 'no draft (compose --save makes one) -- nothing to render from' };
  const listing = refOf(draft.images, LISTING_KEY);
  if (!listing) return { slug, ok: false, reason: `draft has no images[_key=="${LISTING_KEY}"]` };
  const scenes = SCENES.filter((s) => refOf(draft.images, keyFor(s)));
  const absent = SCENES.filter((s) => !scenes.includes(s));
  if (!scenes.length) return { slug, ok: false, reason: 'draft has neither mockup-poster nor mockup-room -- nothing to replace' };
  const sameAsPublished = !!published && refOf(published.images, LISTING_KEY) === listing;
  return {
    slug,
    ok: true,
    draftId: draft._id,
    rev: draft._rev,
    title: draft.title,
    listing,
    scenes,
    absent,
    current: Object.fromEntries(scenes.map((s) => [s, refOf(draft.images, keyFor(s))])),
    sameAsPublished,
  };
}

/** The mutations for one planned slug, given the uploaded asset ids. Pure. */
export function mutationsFor(plan, assets) {
  const set = {};
  for (const s of plan.scenes) {
    if (!assets[s]) throw new Error(`no uploaded asset for ${s}`);
    set[`images[_key=="${keyFor(s)}"]`] = {
      _type: 'image',
      _key: keyFor(s),
      asset: { _type: 'reference', _ref: assets[s] },
      alt: altFor(plan.title),
    };
  }
  if (!plan.draftId.startsWith('drafts.')) throw new Error(`refusing to patch a non-draft ${plan.draftId}`);
  return [{ patch: { id: plan.draftId, ifRevisionID: plan.rev, set } }];
}

function readToken() {
  if (process.env.SANITY_WRITE_TOKEN) return process.env.SANITY_WRITE_TOKEN.trim();
  const env = fs.readFileSync(path.join(ROOT, '.env'), 'utf8');
  const t = (/^SANITY_WRITE_TOKEN\s*=\s*(.+)$/m.exec(env) || [])[1]?.trim().replace(/^["']|["']$/g, '');
  if (!t) throw new Error('no SANITY_WRITE_TOKEN in the environment or .env');
  return t;
}

function client(fetchImpl, token) {
  const auth = { Authorization: `Bearer ${token}` };
  const json = async (r) => {
    const body = await r.json();
    if (!r.ok || body.error) throw new Error(JSON.stringify(body.error || body));
    return body;
  };
  return {
    async query(q, params = {}) {
      let url = `${API}/data/query/${DATASET}?query=${encodeURIComponent(q)}`;
      for (const [k, v] of Object.entries(params)) url += `&$${k}=${encodeURIComponent(JSON.stringify(v))}`;
      return (await json(await fetchImpl(url, { headers: auth }))).result;
    },
    async upload(file) {
      const url = `${API}/assets/images/${DATASET}?filename=${encodeURIComponent(path.basename(file))}`;
      const r = await fetchImpl(url, { method: 'POST', headers: { ...auth, 'Content-Type': 'image/jpeg' }, body: fs.readFileSync(file) });
      return (await json(r)).document._id;
    },
    async mutate(mutations) {
      const r = await fetchImpl(`${API}/data/mutate/${DATASET}?returnIds=true`, {
        method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ mutations }),
      });
      return json(r);
    },
  };
}

const DOCS = `*[_type == "product" && slug.current in $slugs]{_id, _rev, title, "slug": slug.current, images}`;

function defaultRun(cmd, args) {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8' });
  return { status: r.status, out: `${r.stdout || ''}${r.stderr || ''}`.trim() };
}

/** Render both mockups for one plan into <out>/<slug>/. Returns {files, problems}. */
function renderPlan(plan, out, run, log) {
  const dir = path.join(out, plan.slug);
  fs.mkdirSync(dir, { recursive: true });
  const files = {};
  const problems = [];
  if (plan.scenes.includes('poster')) {
    const r = run('python', [path.join(HERE, 'render.py'), '--from-draft', '--slug', plan.slug,
      '--scenes', 'poster', '--out', out, '--force']);
    const f = path.join(dir, 'poster.jpg');
    log(r.out.split('\n').filter((l) => l.trim()).map((l) => `    ${l.trim()}`).join('\n'));
    if (r.status === 0 && fs.existsSync(f) && /poster\.jpg/.test(r.out)) files.poster = f;
    else problems.push('poster did not render');
  }
  if (plan.scenes.includes('room')) {
    const f = path.join(dir, `${plan.slug}-room.jpg`);
    const r = run('python', [path.join(HERE, 'room.py'), '--plate', cdnUrl(plan.current.room),
      '--art', cdnUrl(plan.listing), '--out', f]);
    log(`    ${r.out}`);
    if (r.status === 0 && fs.existsSync(f)) files.room = f;
    else problems.push(`room did not render${/REFUSED/.test(r.out) ? `: ${r.out.replace(/^\s*REFUSED:\s*/, '')}` : ''}`);
  }
  return { files, problems };
}

export async function main(argv, { fetchImpl = fetch, run = defaultRun, log = console.log, token = null } = {}) {
  const { slugs, dry, out } = parseArgs(argv);
  const sanity = client(fetchImpl, token || readToken());
  log(`  ${slugs.length} slug(s)${dry ? '  (dry run: renders locally, uploads and patches nothing)' : ''}`);

  const docs = (await sanity.query(DOCS, { slugs })) || [];
  const plans = slugs.map((slug) => planFor(
    slug,
    docs.find((d) => d.slug === slug && d._id.startsWith('drafts.')) || null,
    docs.find((d) => d.slug === slug && !d._id.startsWith('drafts.')) || null,
  ));

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(HERE, `upload-backup-${stamp}.json`);
  const backup = docs.filter((d) => d._id.startsWith('drafts.'))
    .map((d) => ({ _id: d._id, _rev: d._rev, slug: d.slug, title: d.title, images: d.images }));
  fs.writeFileSync(backupPath, JSON.stringify({ when: stamp, tool: 'refresh-draft', dryRun: dry, documents: backup }, null, 2));
  log(`  backup of ${backup.length} draft(s) -> ${path.relative(ROOT, backupPath)}`);

  const results = [];
  for (const plan of plans) {
    if (!plan.ok) {
      log(`\n  ${plan.slug}: SKIPPED -- ${plan.reason}`);
      results.push({ slug: plan.slug, skipped: plan.reason });
      continue;
    }
    log(`\n  ${plan.slug}: ${plan.draftId} (rev ${plan.rev})`);
    log(`    listing ${cdnUrl(plan.listing)}${plan.sameAsPublished ? '  (same as published -- mockups may already match)' : ''}`);
    for (const s of plan.scenes) log(`    ${keyFor(s)} now ${cdnUrl(plan.current[s])}`);
    for (const s of plan.absent) log(`    ${keyFor(s)} not on the draft -- left alone, nothing inserted`);

    const { files, problems } = renderPlan(plan, out, run, log);
    if (problems.length) {
      log(`    NOT WRITTEN: ${problems.join('; ')}`);
      results.push({ slug: plan.slug, failed: problems });
      continue;
    }
    for (const s of plan.scenes) log(`    rendered ${keyFor(s)} -> ${files[s]}`);

    if (dry) {
      const fake = Object.fromEntries(plan.scenes.map((s) => [s, `image-<uploaded-${s}>`]));
      log(`    would send: ${JSON.stringify(mutationsFor(plan, fake))}`);
      results.push({ slug: plan.slug, dryRun: true, files });
      continue;
    }

    // Re-read just before writing: the listing must be the one rendered from.
    const fresh = await sanity.query('*[_id == $id][0]{_id, _rev, title, images}', { id: plan.draftId });
    if (!fresh || refOf(fresh.images, LISTING_KEY) !== plan.listing) {
      log('    NOT WRITTEN: the draft\'s listing changed since it was read');
      results.push({ slug: plan.slug, failed: ['listing changed'] });
      continue;
    }
    const assets = {};
    for (const s of plan.scenes) assets[s] = await sanity.upload(files[s]);
    const writePlan = { ...plan, rev: fresh._rev };
    await sanity.mutate(mutationsFor(writePlan, assets));

    const after = await sanity.query('*[_id == $id][0]{images}', { id: plan.draftId });
    const landed = plan.scenes.every((s) => refOf(after?.images, keyFor(s)) === assets[s])
      && refOf(after?.images, LISTING_KEY) === plan.listing;
    for (const s of plan.scenes) log(`    ${keyFor(s)} -> ${cdnUrl(assets[s])}`);
    log(`    ${landed ? 'verified on the draft' : 'WRITE NOT VERIFIED -- check the draft'}; nothing published`);
    results.push({ slug: plan.slug, written: Object.fromEntries(plan.scenes.map((s) => [s, cdnUrl(assets[s])])), verified: landed });
  }
  log(`\n  ${dry ? 'dry run: nothing uploaded, nothing patched' : 'done. Drafts only: nothing is live until somebody publishes.'}`);
  return results;
}

if (process.argv[1] && path.basename(process.argv[1]) === 'refresh-draft.mjs') {
  main(process.argv.slice(2)).catch((e) => { console.error(`  failed: ${e.message}`); process.exit(1); });
}
