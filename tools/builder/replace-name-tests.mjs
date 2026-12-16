// replace-name-tests.mjs - the studio asks before replacing a product whose name differs from the design's.
//   node tools/builder/replace-name-tests.mjs
import { nameCheck, designNameFrom } from '../../src/scripts/replace-name.js';
let pass = 0, fail = 0;
const ok = (c, l) => { if (c) { pass++; console.log(`  ok   ${l}`); } else { fail++; console.log(`  FAIL ${l}`); } };

ok(nameCheck('Mia Wallace', 'Cliff Booth').mismatch, 'Mia Wallace onto Cliff Booth asks (16 Dec 2026)');
ok(!nameCheck('Cliff Booth', 'Cliff Booth').mismatch, 'the same name does not ask');
ok(!nameCheck('— Mia Wallace —', 'mia wallace').mismatch, 'dashes and case are ignored');
ok(!nameCheck('The Terminator', 'Terminator').mismatch, '"The" is ignored');
ok(!nameCheck('Kylian Mbappé', 'Kylian Mbappe').mismatch, 'accents are ignored');
ok(!nameCheck('Che', 'Che Guevara').mismatch, 'a shorter form of the name does not ask');
ok(!nameCheck('', 'Cliff Booth').mismatch, 'no name on the design never asks');
ok(!nameCheck('Neo', '').mismatch, 'no product title never asks');
ok(designNameFrom([{ id: 'title', value: 'KA-POW!' }, { id: 'caption-2', nameLine: true, value: '— Mia Wallace' }]) === 'Mia Wallace', 'the cover name line is read without its dash');
ok(designNameFrom([{ id: 'attribution', dashes: true, value: 'Bob Dylan' }]) === 'Bob Dylan', 'an icon attribution is read');
ok(designNameFrom([{ id: 'title', value: 'x' }]) === '', 'no name field: empty');

console.log(`\n${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
