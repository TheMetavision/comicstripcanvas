/**
 * Does the name on a design match the product it is about to replace?
 *
 * 16 Dec 2026: Mia Wallace's design, still open in the studio, was put onto
 * Cliff Booth's product through "Replace artwork on existing product". Nothing
 * said the names differed. A cover carries its subject's name on the name line
 * ("— Mia Wallace") and an icon on its attribution, so the studio can compare
 * that with the picked product's title and ask before replacing.
 *
 * Loose on purpose: case, accents, punctuation, dashes and "The" are ignored,
 * and either name may contain the other ("Che" / "Che Guevara"). Only a clear
 * mismatch asks. No name on the design (a strip, an empty line) never asks.
 */
const norm = (s) => String(s || '')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase()
  .replace(/[‐-―−-]/g, ' ')
  .replace(/[^a-z0-9 ]+/g, ' ')
  .replace(/\b(the|a|an)\b/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

/** The name a design shows, from its text fields (cover name line or icon attribution). */
export function designNameFrom(fields) {
  const f = (fields || []).find((x) => x && (x.nameLine || x.dashes));
  return f ? String(f.value || '').replace(/^[\s‐-―-]+|[\s‐-―-]+$/g, '').trim() : '';
}

/** @returns {{ mismatch: boolean, design: string, product: string }} */
export function nameCheck(designName, productTitle) {
  const d = norm(designName), p = norm(productTitle);
  if (!d || !p) return { mismatch: false, design: designName || '', product: productTitle || '' };
  const same = d === p || d.includes(p) || p.includes(d);
  return { mismatch: !same, design: String(designName).trim(), product: String(productTitle).trim() };
}
