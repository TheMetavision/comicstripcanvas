#!/usr/bin/env node
/**
 * refresh-draft.mjs against a stubbed Sanity and stubbed renderers: no
 * network, no Python.
 *
 *   node tools/mockup/test-refresh-draft.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planFor, mutationsFor, parseArgs, main } from './refresh-draft.mjs';

let pass = 0;
let fail = 0;
const check = (name, ok, extra = '') => {
  if (ok) pass += 1; else fail += 1;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && extra ? `  -- ${extra}` : ''}`);
};

const L_OLD = 'image-aaaa-1153x1745-jpg';
const L_NEW = 'image-bbbb-1333x2000-jpg';
const P_OLD = 'image-cccc-2000x1333-jpg';
const R_OLD = 'image-dddd-2528x1696-jpg';
const img = (key, ref) => ({ _type: 'image', _key: key, asset: { _type: 'reference', _ref: ref }, alt: 'x' });
const published = { _id: 'P1', _rev: 'pr1', title: 'Del Boy', slug: 'del-boy', images: [img('img-1', L_OLD), img('mockup-poster', P_OLD), img('mockup-room', R_OLD)] };
const draft = { _id: 'drafts.P1', _rev: 'dr1', title: 'Del Boy', slug: 'del-boy', images: [img('listing', L_NEW), img('mockup-poster', P_OLD), img('mockup-room', R_OLD)] };

// ── planFor ──────────────────────────────────────────────────────────────
{
  const p = planFor('del-boy', draft, published);
  check('plans both scenes from the draft listing', p.ok && p.listing === L_NEW && p.scenes.join() === 'poster,room');
  check('records the draft revision', p.rev === 'dr1' && p.draftId === 'drafts.P1');
  check('no draft -> skipped', !planFor('x', null, published).ok);
  const noListing = { ...draft, images: [img('img-1', L_NEW), img('mockup-poster', P_OLD)] };
  check('no listing key -> skipped, never images[0]', !planFor('x', noListing, published).ok);
  const posterOnly = { ...draft, images: [img('listing', L_NEW), img('mockup-poster', P_OLD)] };
  const po = planFor('x', posterOnly, published);
  check('missing room key -> poster only, room reported absent', po.ok && po.scenes.join() === 'poster' && po.absent.join() === 'room');
  const neither = { ...draft, images: [img('listing', L_NEW)] };
  check('no mockup keys -> skipped (nothing inserted)', !planFor('x', neither, published).ok);
  const same = { ...published, images: [img('listing', L_NEW)] };
  check('flags a listing identical to published', planFor('del-boy', draft, same).sameAsPublished === true);
}

// ── mutationsFor ─────────────────────────────────────────────────────────
{
  const p = planFor('del-boy', draft, published);
  const m = mutationsFor(p, { poster: 'image-new-p', room: 'image-new-r' });
  check('one mutation, a patch', m.length === 1 && Object.keys(m[0]).join() === 'patch');
  check('patch is on the draft with ifRevisionID', m[0].patch.id === 'drafts.P1' && m[0].patch.ifRevisionID === 'dr1');
  const keys = Object.keys(m[0].patch.set);
  check('sets only the two mockup keys', keys.join() === 'images[_key=="mockup-poster"],images[_key=="mockup-room"]');
  check('never addresses the listing', !JSON.stringify(m).includes('"listing"'));
  check('keeps the alt contract', m[0].patch.set['images[_key=="mockup-room"]'].alt === 'Del Boy lifestyle mockup — Comic Strip Canvas');
  let threw = false;
  try { mutationsFor({ ...p, draftId: 'P1' }, { poster: 'a', room: 'b' }); } catch { threw = true; }
  check('refuses a non-draft id', threw);
}

// ── parseArgs ────────────────────────────────────────────────────────────
{
  let threw = false;
  try { parseArgs(['--dry-run']); } catch { threw = true; }
  check('needs --slug', threw);
  threw = false;
  try { parseArgs(['--category', 'covers']); } catch { threw = true; }
  check('no --category', threw);
  check('comma and repeat slugs', parseArgs(['--slug', 'a,b', '--slug', 'a']).slugs.join() === 'a,b');
}

// ── main, stubbed ────────────────────────────────────────────────────────
function harness({ docs, freshListing = L_NEW }) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body });
    const ok = (b) => ({ ok: true, json: async () => b });
    if (url.includes('/data/query/')) {
      const q = decodeURIComponent(url);
      if (q.includes('slug.current in $slugs')) return ok({ result: docs });
      if (q.includes('{_id, _rev, title, images}')) return ok({ result: { ...draft, _rev: 'dr2', images: [img('listing', freshListing), img('mockup-poster', P_OLD), img('mockup-room', R_OLD)] } });
      const sent = calls.find((c) => c.url.includes('/data/mutate/'));
      const set = sent ? JSON.parse(sent.body).mutations[0].patch.set : {};
      return ok({ result: { images: [img('listing', L_NEW), ...Object.values(set)] } });
    }
    if (url.includes('/assets/images/')) return ok({ document: { _id: url.includes('room') ? 'image-0e0e02-2528x1696-jpg' : 'image-0e0e01-2000x1333-jpg' } });
    if (url.includes('/data/mutate/')) return ok({ results: [] });
    throw new Error(`unexpected ${url}`);
  };
  const runs = [];
  const run = (cmd, args) => {
    runs.push(args);
    const outIdx = args.indexOf('--out');
    if (args[0].endsWith('render.py')) {
      const f = path.join(args[outIdx + 1], 'del-boy', 'poster.jpg');
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, 'jpg');
      return { status: 0, out: 'poster.jpg 2000x1333' };
    }
    fs.mkdirSync(path.dirname(args[outIdx + 1]), { recursive: true });
    fs.writeFileSync(args[outIdx + 1], 'jpg');
    return { status: 0, out: 'room: ok' };
  };
  return { calls, runs, fetchImpl, run };
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'refresh-draft-'));
const quiet = () => {};
const backupsBefore = new Set(fs.readdirSync(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1'))));

{
  const h = harness({ docs: [published, draft] });
  const res = await main(['--slug', 'del-boy', '--dry-run', '--out', tmp], { ...h, log: quiet, token: 't' });
  check('dry run renders both', h.runs.length === 2 && res[0].dryRun);
  check('dry run sends no POST at all', h.calls.every((c) => c.method === 'GET'));
  check('dry run touches no asset or mutate endpoint', !h.calls.some((c) => /assets|mutate/.test(c.url)));
  check('poster rendered from the draft', h.runs[0].includes('--from-draft'));
  check('room plate is the draft room mockup, art the draft listing',
    h.runs[1].includes('https://cdn.sanity.io/images/lwbwahym/production/dddd-2528x1696.jpg')
    && h.runs[1].includes('https://cdn.sanity.io/images/lwbwahym/production/bbbb-1333x2000.jpg'));
}
{
  const h = harness({ docs: [published, draft] });
  const res = await main(['--slug', 'del-boy', '--out', tmp], { ...h, log: quiet, token: 't' });
  const muts = h.calls.filter((c) => c.url.includes('/data/mutate/'));
  check('live: exactly one mutate call', muts.length === 1);
  const body = JSON.parse(muts[0].body);
  check('live: patch only, no create, no publish', body.mutations.every((m) => Object.keys(m).join() === 'patch'));
  check('live: uses the fresh revision', body.mutations[0].patch.ifRevisionID === 'dr2');
  check('live: two uploads', h.calls.filter((c) => c.url.includes('/assets/images/')).length === 2);
  check('live: no actions endpoint (publish)', !h.calls.some((c) => c.url.includes('/data/actions/')));
  check('live: verified and reports both URLs', res[0].verified && /0e0e01/.test(res[0].written.poster) && /0e0e02/.test(res[0].written.room));
}
{
  const h = harness({ docs: [published, draft], freshListing: 'image-zzzz-1333x2000-jpg' });
  const res = await main(['--slug', 'del-boy', '--out', tmp], { ...h, log: quiet, token: 't' });
  check('listing changed before write -> nothing uploaded or patched',
    res[0].failed && !h.calls.some((c) => /assets|mutate/.test(c.url)));
}
{
  const h = harness({ docs: [published] });
  const res = await main(['--slug', 'del-boy', '--out', tmp], { ...h, log: quiet, token: 't' });
  check('no draft -> skipped, nothing rendered or sent', res[0].skipped && !h.runs.length && h.calls.every((c) => c.method === 'GET'));
}
{
  const h = harness({ docs: [published, draft] });
  h.run = (cmd, args) => (args[0].endsWith('room.py') ? { status: 2, out: '  REFUSED: artwork is landscape but ...' } : harness({ docs: [] }).run(cmd, args));
  const res = await main(['--slug', 'del-boy', '--out', tmp], { ...h, log: quiet, token: 't' });
  check('a refused render writes nothing for that product', res[0].failed && !h.calls.some((c) => /assets|mutate/.test(c.url)));
}

// The backups the runs above wrote are test output, not history.
const dir = path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1'));
for (const f of fs.readdirSync(dir)) if (!backupsBefore.has(f) && /^upload-backup-.*\.json$/.test(f)) fs.unlinkSync(path.join(dir, f));
fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\n  ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
