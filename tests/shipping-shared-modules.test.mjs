// The shipping classifier, its adapter and the stall sweep are copied byte for
// byte to every brand site (Pixel8, Comic Strip Canvas, The Fuglys, Labrats,
// Cats On Crack, The Biker Babies, Wyrmfuel, Dotty & Friends). Each site builds
// its own bundle, so they cannot share one module; this test, identical in
// every site, stops the copies drifting apart.
//
// Changing one of these files? Change it in EVERY site and update its hash
// here in EVERY site, in the same change. To get the new hash:
//   node -e "const c=require('crypto'),f=require('fs');console.log(c.createHash('sha256').update(f.readFileSync(process.argv[1],'utf8').replace(/\r\n/g,'\n')).digest('hex'))" netlify/functions/_shared/shipping-status.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const PINNED = {
  'shipping-status.mjs': '3f639646ad41ccf893b02ca886ad3287a3822519bb77eb2b9259011c75969dda',
  'tracking-status.mjs': '1c22cdef98792cc6b71d71eff969b2de0d8128f158ef17dc8abee81532e2f1c3',
  'shipping-sweep.mjs': '981d164ec98bf8040c61fa3c6e990cc34892f255b05f0111923cfd0d9daf3a6e',
};

for (const [file, want] of Object.entries(PINNED)) {
  test(`shared shipping module ${file} is the estate-wide copy`, () => {
    const url = new URL(`../netlify/functions/_shared/${file}`, import.meta.url);
    // Line endings normalised, so a Windows checkout (CRLF) hashes the same.
    const got = createHash('sha256').update(readFileSync(url, 'utf8').replace(/\r\n/g, '\n')).digest('hex');
    assert.equal(got, want, `${file} differs from the copy on the other brand sites; change it everywhere and re-pin`);
  });
}
