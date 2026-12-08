/**
 * A photo the browser cannot display says so, on its panel.
 *
 *   npm run build && node tools/builder/unreadable-photo-tests.mjs
 *
 * place() waits for the browser to decode the file (an <img> onload) before it
 * does anything. A file it cannot decode -- a HEIC outside Safari, a damaged
 * download -- never fires onload, and used to leave the panel exactly as it was
 * with nothing said. Now onerror puts "We couldn't read that photo. Please use
 * a JPEG or PNG." on that panel: over an empty panel, and over a panel that
 * already holds a photo (which stays), until a readable photo replaces it.
 *
 * The built bundle runs in jsdom, the way hand-tool-tests runs it, with an
 * Image whose decode fails for any file named *.heic. Customer mode (a store
 * page) and studio mode (/admin/studio). Customise mode takes no photo drops
 * at all -- place() returns at once there -- so it has nothing to say.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const REPO = path.resolve(new URL('../../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const { JSDOM } = createRequire(path.join(REPO, 'tools/builder/renderer/package.json'))('jsdom');
const DIST = path.join(REPO, 'dist');
const MESSAGE = "We couldn't read that photo. Please use a JPEG or PNG.";

let pass = 0, fail = 0;
const REAL = console;
const say = REAL.log.bind(REAL);
const ok = (c, l, e = '') => {
  if (c) { pass++; say(`  PASS  ${l}${e ? ' — ' + e : ''}`); }
  else { fail++; say(`  FAIL  ${l}${e ? ' — ' + e : ''}`); }
};
const HUSH = { log() {}, error() {}, warn() {}, info() {} };
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

for (const page of ['store/personalised-book-covers/index.html', 'admin/studio/index.html']) {
  if (!fs.existsSync(path.join(DIST, page))) { say(`\nNo dist/${page} — run "npm run build" first.\n`); process.exit(1); }
}

async function open(page, url, tag) {
  const html = fs.readFileSync(path.join(DIST, page), 'utf8');
  const bundle = html.match(/src="\/(_astro\/ProductBuilder\.astro[^"]+\.js)"/)[1];
  const dom = new JSDOM(html, {
    runScripts: 'outside-only', pretendToBeVisual: true, url,
    beforeParse(w) {
      /* Decodes anything except a .heic, which errors -- as Chrome does. */
      class Img {
        constructor() { this.complete = false; this._l = []; }
        set src(v) {
          this._src = v;
          const bad = /\.heic$/i.test(String(v));
          if (!bad) { this.complete = true; this.naturalWidth = 1600; this.naturalHeight = 1600; this.width = 1600; this.height = 1600; }
          queueMicrotask(() => {
            if (bad) { if (this.onerror) this.onerror(new w.Event('error')); return; }
            this._l.forEach((f) => f()); if (this.onload) this.onload();
          });
        }
        get src() { return this._src; }
        addEventListener(t, f) { if (t === 'load') this._l.push(f); }
        removeEventListener() {}
      }
      w.Image = Img;
      w.SVGElement.prototype.getComputedTextLength = () => 1;
      w.SVGElement.prototype.getBBox = () => ({ x: 0, y: 0, width: 9, height: 9 });
      w.Element.prototype.setPointerCapture = () => {};
      w.Element.prototype.releasePointerCapture = () => {};
      w.Element.prototype.scrollIntoView = () => {};
      w.Element.prototype.animate = () => ({ finished: Promise.resolve(), cancel() {} });
      w.HTMLCanvasElement.prototype.getContext = () => null;
      Object.defineProperty(w.HTMLElement.prototype, 'clientWidth', { get() { return 1200; } });
      Object.defineProperty(w.HTMLElement.prototype, 'clientHeight', { get() { return 800; } });
      w.document.fonts = { ready: Promise.resolve(), load: () => Promise.resolve(), check: () => true };
      w.console = HUSH;
      /* The object URL carries the file's name, so the Image can tell a .heic. */
      w.URL.createObjectURL = (f) => `blob:test/${(f && f.name) || 'photo'}`;
      w.URL.revokeObjectURL = () => {};
      w.fetch = async () => ({ ok: false, status: 404, json: async () => ({}), text: async () => '' });
      w.Element.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 });
      try { w.sessionStorage.setItem('csc-studio-secret', 'x'); } catch (e) { /* none */ }
    },
  });
  const { window } = dom, doc = window.document;
  for (const k of ['window', 'document', 'Image', 'FileReader', 'XMLSerializer', 'DOMParser',
    'Event', 'MouseEvent', 'KeyboardEvent', 'PointerEvent', 'CustomEvent', 'localStorage', 'sessionStorage',
    'getComputedStyle', 'URLSearchParams', 'Blob', 'File', 'FormData', 'location', 'navigator',
    'URL', 'HTMLElement', 'SVGElement', 'Element', 'Node', 'fetch', 'console']) {
    if (window[k] === undefined && k !== 'console') continue;
    Object.defineProperty(globalThis, k, { value: k === 'console' ? HUSH : window[k], configurable: true, writable: true });
  }
  await import(pathToFileURL(path.join(DIST, bundle)).href + `?run=${encodeURIComponent(tag)}`);
  await tick(250);
  const root = doc.getElementById('csc-builder-root');
  const $ = (id) => root.querySelector('#' + id);
  /* replace: through the Replace button (ask()), which is how a filled panel
     takes a new file -- a picker with no target only fills FREE panels. */
  const drop = async (name, type, { replace = false } = {}) => {
    const consent = root.querySelector('#consent');
    if (consent && !consent.checked) { consent.checked = true; consent.dispatchEvent(new window.Event('change', { bubbles: true })); await tick(30); }
    if (replace) { $('replace').dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await tick(10); }
    const picker = root.querySelector('#picker');
    Object.defineProperty(picker, 'files', { value: [new window.File([new Uint8Array([1, 2, 3])], name, { type })], configurable: true });
    picker.dispatchEvent(new window.Event('change', { bubbles: true }));
    await tick(150);
  };
  const hint = () => { const h = $('uploadHint'); return h && !h.hidden ? h.textContent : ''; };
  const filled = () => !!root.ownerDocument.getElementById('svg').querySelector('.hit.filled');
  return { window, root, $, drop, hint, filled, close: () => dom.window.close() };
}

for (const [label, page, url] of [
  ['customer mode (a store page)', 'store/personalised-book-covers/index.html', 'https://x/store/personalised-book-covers'],
  ['studio mode', 'admin/studio/index.html', 'https://x/admin/studio/?t=cover'],
]) {
  say(`\n${label}`);
  const b = await open(page, url, label);
  try {
    await b.drop('IMG_0042.heic', 'image/heic');
    ok(b.hint() === MESSAGE, 'an unreadable photo on an empty panel says so', JSON.stringify(b.hint()));
    ok(b.$('uploadHint').classList.contains('b-hint-bad'), 'as a problem, not a status');
    ok(!b.filled(), 'and the panel is still empty (nothing was placed or uploaded)');
    await b.drop('good.png', 'image/png');
    ok(b.filled() && b.hint() !== MESSAGE, 'a readable photo then goes in and the message goes', JSON.stringify(b.hint()));
    await b.drop('another.heic', 'image/heic', { replace: true });
    ok(b.filled() && b.hint() === MESSAGE, 'an unreadable photo over one already there: the photo stays, the message shows',
      JSON.stringify(b.hint()));
    await b.drop('good-again.png', 'image/png', { replace: true });
    ok(b.hint() !== MESSAGE, 'and a readable replacement clears it', JSON.stringify(b.hint()));
  } finally { b.close(); }
}

say(`\n${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
