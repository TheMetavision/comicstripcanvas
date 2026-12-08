#!/usr/bin/env node
/**
 * Give every product a true, category-appropriate seo.metaDescription.
 *
 *   node --env-file=.env tools/fix-meta-descriptions.mjs --dry-run     reads only
 *   node --env-file=.env tools/fix-meta-descriptions.mjs --apply       writes
 *
 * The old copy, on every product, offered a framed print (none is sold), said
 * "Free P&P" flat (it is free on orders of £50 and over), and on personalised
 * products said "From £9.99" (they cost the personalisation fee more). The new
 * wording is tools/builder/meta-copy.mjs, which compose-lib uses too.
 *
 * WHAT IS CHANGED
 *   template             the old template under the product's own title
 *   template-other-name  the old template under a name that is not its current
 *                        title (the title changed after the copy was written);
 *                        listed separately, and left alone with --skip-renamed
 *   empty                no meta description at all (studio-made products)
 * WHAT IS NOT
 *   custom               anything else: somebody wrote it, nothing here touches it
 *
 * Every document is patched under its own _id: a published document stays
 * published and a draft stays a draft (a product with both gets both, so
 * publishing the draft later does not bring the old copy back). Each patch
 * carries ifRevisionID, so a document edited since it was read is refused, not
 * overwritten. --apply writes tools/meta-backup-<stamp>.json (every touched
 * document's previous value) before sending anything.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { metaDescriptionFor, classifyMeta, META_MAX } from './builder/meta-copy.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(HERE, '..', 'package.json'));

const CHANGE = new Set(['template', 'template-other-name', 'empty']);

/** Pure: the plan for every product document. */
export function planMeta(docs, { skipRenamed = false } = {}) {
  return docs.map((d) => {
    const cls = classifyMeta(d);
    const base = { id: d._id, rev: d._rev, title: d.title, category: d.category || '-',
      state: String(d._id).startsWith('drafts.') ? 'draft' : 'published', kind: cls.kind, oldName: cls.name || null, before: d.md || '' };
    if (!CHANGE.has(cls.kind) || (skipRenamed && cls.kind === 'template-other-name')) return { ...base, change: false };
    let next;
    try { next = metaDescriptionFor({ category: d.category, title: d.title, slug: d.slug, fee: d.fee }); }
    catch (e) { return { ...base, change: false, error: e.message }; }
    return { ...base, change: next.text !== (d.md || ''), after: next.text, variant: next.variant };
  });
}

/** Pure: the mutations for the changed rows, one patch per document, in its own id. */
export function mutationsFor(plan) {
  return plan.filter((r) => r.change).map((r) => ({
    patch: { id: r.id, ifRevisionID: r.rev, setIfMissing: { seo: {} }, set: { 'seo.metaDescription': r.after } },
  }));
}

function summarise(plan, log) {
  const cats = [...new Set(plan.map((r) => r.category))].sort();
  log(`\n  ${'category'.padEnd(20)} ${'docs'.padStart(5)} ${'change'.padStart(7)} ${'template'.padStart(9)} ${'renamed'.padStart(8)} ${'empty'.padStart(6)} ${'custom'.padStart(7)}`);
  for (const c of [...cats, 'ALL']) {
    const rows = c === 'ALL' ? plan : plan.filter((r) => r.category === c);
    const n = (k) => rows.filter((r) => r.kind === k).length;
    log(`  ${c.padEnd(20)} ${String(rows.length).padStart(5)} ${String(rows.filter((r) => r.change).length).padStart(7)} `
      + `${String(n('template')).padStart(9)} ${String(n('template-other-name')).padStart(8)} ${String(n('empty')).padStart(6)} ${String(n('custom')).padStart(7)}`);
  }
}

export async function main(argv = process.argv.slice(2), { client = null, log = console.log, now = new Date() } = {}) {
  const DRY = argv.includes('--dry-run'), APPLY = argv.includes('--apply');
  const skipRenamed = argv.includes('--skip-renamed');
  if (DRY === APPLY) { log('  give exactly one of --dry-run or --apply'); return 2; }
  const sanity = client || require('@sanity/client').createClient({
    projectId: 'lwbwahym', dataset: 'production', apiVersion: '2026-04-11', useCdn: false, perspective: 'raw',
    token: APPLY ? process.env.SANITY_WRITE_TOKEN : (process.env.SANITY_READ_TOKEN || process.env.SANITY_WRITE_TOKEN),
  });
  const docs = await sanity.fetch(`*[_type == "product"]{ _id, _rev, title, category, "slug": slug.current,
    "fee": personalisationFee, "md": seo.metaDescription } | order(category asc, title asc, _id asc)`);
  const plan = planMeta(docs, { skipRenamed });

  log(`\n  ${docs.length} product documents (${plan.filter((r) => r.state === 'published').length} published, `
    + `${plan.filter((r) => r.state === 'draft').length} drafts)${APPLY ? '' : '  — DRY RUN, nothing is written'}`);
  log(`\n  BEFORE → AFTER (${plan.filter((r) => r.change).length} change)`);
  for (const r of plan) {
    if (!r.change && r.kind !== 'custom' && !r.error) continue;
    const tag = `${r.category.replace('comic-book-', '')}/${r.state === 'draft' ? 'draft' : 'pub'}`;
    if (r.error) { log(`\n  ! ${r.title} [${tag}] ${r.error}`); continue; }
    if (!r.change) { log(`\n  = ${r.title} [${tag}] custom — left as it is: ${r.before}`); continue; }
    log(`\n  ${r.title} [${tag}] ${r.kind}${r.oldName ? ` (old copy named "${r.oldName}")` : ''}`);
    log(`    before: ${r.before || '(empty)'}`);
    log(`    after:  ${r.after}  (${r.after.length})`);
  }
  summarise(plan, log);
  const long = plan.filter((r) => r.change && r.after.length > META_MAX);
  if (long.length) { log(`\n  REFUSED: ${long.length} new description(s) over ${META_MAX} characters`); return 1; }
  const variants = [0, 1, 2].map((v) => plan.filter((r) => r.change && r.variant === v).length);
  log(`\n  wording used: full formats ${variants[0]}, short formats ${variants[1]}, "poster or canvas" ${variants[2]} (long titles)`);
  if (DRY) { log('\n  dry run: nothing written. Run with --apply to write.\n'); return 0; }

  const muts = mutationsFor(plan);
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const backup = path.join(HERE, `meta-backup-${stamp}.json`);
  fs.writeFileSync(backup, JSON.stringify(plan.filter((r) => r.change).map((r) => ({ _id: r.id, _rev: r.rev, before: r.before })), null, 1));
  log(`\n  backup of ${muts.length} previous value(s) -> ${backup}`);
  let done = 0, refused = [];
  for (let i = 0; i < muts.length; i += 50) {
    const batch = muts.slice(i, i + 50);
    try {
      const tx = sanity.transaction();
      for (const m of batch) tx.patch(m.patch.id, (p) => p.ifRevisionId(m.patch.ifRevisionID).setIfMissing(m.patch.setIfMissing).set(m.patch.set));
      await tx.commit();
      done += batch.length;
    } catch (e) {
      /* One document edited since it was read fails its whole batch. Retry
         that batch one by one so only the edited documents are left out. */
      for (const m of batch) {
        try {
          await sanity.patch(m.patch.id).ifRevisionId(m.patch.ifRevisionID).setIfMissing(m.patch.setIfMissing).set(m.patch.set).commit();
          done++;
        } catch (e2) { refused.push(`${m.patch.id}: ${e2.message}`); }
      }
    }
  }
  log(`\n  wrote ${done} of ${muts.length}${refused.length ? `; ${refused.length} refused (edited since read):\n    ${refused.join('\n    ')}` : ''}\n`);
  return refused.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((c) => process.exit(c), (e) => { console.error(`  failed: ${e.message}`); process.exit(1); });
}
