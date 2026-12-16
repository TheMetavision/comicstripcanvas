// face-screen-tests.mjs - plausibleFaces: doubtful faces are set aside, real ones kept.
//   node tools/builder/face-screen-tests.mjs
import { plausibleFaces, FACE_MIN } from './compose-lib.mjs';

let pass = 0, fail = 0;
const ok = (c, l) => { if (c) { pass++; console.log(`  ok   ${l}`); } else { fail++; console.log(`  FAIL ${l}`); } };

// Jules Winnfield, 16 Dec 2026: the only hit was in his hair
const jules = { width: 2688, height: 3600, face: { x: 1422, y: 313, w: 57, h: 72, score: 0.615 } };
jules.faces = [jules.face];
let r = plausibleFaces(jules);
ok(r.dropped.length === 1 && r.detected.face === null && r.detected.faces.length === 0, 'Jules: the 72 px, 0.62 hit in his hair is set aside');

// Cliff Booth: the smallest real face that day (full-length, seated)
const cliff = { width: 2009, height: 3600, faces: [{ h: 688, w: 480, score: 0.933 }] }; cliff.face = cliff.faces[0];
r = plausibleFaces(cliff);
ok(r.dropped.length === 0 && r.detected === cliff, 'Cliff: a 19% face at 0.93 is kept untouched');

// a real face plus a doubtful one: the real one stays the face
const both = { height: 3600, faces: [{ h: 900, score: 0.92 }, { h: 60, score: 0.6 }] }; both.face = both.faces[0];
r = plausibleFaces(both);
ok(r.dropped.length === 1 && r.detected.face.h === 900 && r.detected.faces.length === 1, 'real face kept, doubtful one dropped');

// a large but unsure face is still set aside
r = plausibleFaces({ height: 2000, faces: [{ h: 800, score: 0.4 }] });
ok(r.dropped.length === 1, `score below ${FACE_MIN.score} is set aside`);

// Paul Weller, 16 Dec 2026: a real face at 0.71 must stay
r = plausibleFaces({ height: 5056, faces: [{ h: 756, score: 0.71 }] });
ok(r.dropped.length === 0, 'Paul Weller: a 15% face at 0.71 is kept');

// no height known (stubbed detector): size test skipped, score still applies
r = plausibleFaces({ faces: [{ h: 10, score: 0.95 }] });
ok(r.dropped.length === 0, 'no picture height: a confident face is kept');

// nothing found, or no detection at all
ok(plausibleFaces({ face: null, faces: [] }).dropped.length === 0, 'no faces: nothing to drop');
ok(plausibleFaces(null).detected === null, 'no detection: passed through');

console.log(`\n${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
