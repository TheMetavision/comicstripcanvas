/**
 * product-builder.js
 * ---------------------------------------------------------------------------
 * Behaviour for src/components/ProductBuilder.astro, ported from
 * tools/builder/product-builder.html. The prototype is the source of truth:
 * every control, every geometry rule, the recipe export and exportSVG() behave
 * identically. The layout maths is copied verbatim and must not be "improved".
 *
 * Deliberate differences, all forced by moving out of a single self-contained
 * file -- nothing else changed:
 *
 *   1. Assets load from /builder/ instead of inline base64 data: URIs.
 *   2. PATHS / COVER / CAPBOX / BOXES / METRICS are read from a
 *      <script type="application/json"> block the component renders at build
 *      time, instead of being inlined as literals.
 *   3. $() resolves inside the component root rather than the whole document,
 *      so the builder's generic ids cannot collide with the host page.
 *   4. --accent is set on the component root rather than <html>, so the
 *      per-product accent cannot leak into the surrounding page.
 *   5. The template switch offers only the current product's variants
 *      (orientation / full bleed) rather than all five templates.
 *   6. draftSVG() is async and inlines asset URLs. An SVG loaded as an <img>
 *      is sandboxed and cannot fetch external files, so with (1) in place the
 *      background, overlay, logo and placeholders would have dropped out of the
 *      downloaded draft. Inlining restores the prototype's draft exactly.
 */

import { PRICES } from '../data/products';
import {
  borderMarkup, resolvePalette, coverPaletteList, COVER_PALETTE_PICKERS,
  BORDER_MASKS_SCREEN,
} from './cover-border.js';
/* The arithmetic behind "Link boxes", kept where it can be read and checked --
   see the header of box-link.js for why this one earned a file of its own. */
import {
  boxTransform, grownInner, dragBoxes, planRecentre, applyRecentre, canLinkBoxes,
  sceneLinkFlag, linkFromScene, fieldMovesWithBox, applyFieldMovesWithBox,
  clampShift, boxesOutside,
} from './box-link.js';
/* Manual line breaks, kept out here for the same reason box-link is: they are
   rules about strings, and a rule about strings should be testable without
   mounting a component. See the header of text-lines.js, particularly the note
   about a value with no break in it coming back exactly as it went in. */
import {
  MAX_TEXT_LINES, LINE_HEIGHT, splitLines, explicitLines, linesFor,
  wantedGrowth, clampGrowth,
} from './text-lines.js';
/* How far above a box's top the artwork's safe margin sits, as a fraction of
   the canvas. A box grows upward until it reaches this and then stops; the
   shrink loop takes the strain from there. */
const BOX_SAFE_FRACTION = 0.02;
/* How a photograph is prepared before it goes up to be styled. Shared with
   tools/builder/style.mjs, because the two had drifted: a 5302px photograph
   the shop styles happily came back from the CLI as "the model returned no
   image", the CLI having sent the original bytes this ladder exists to avoid
   sending. The module is pure policy and imports nothing, so it bundles into
   this script as cheaply as a literal would. */
import {
  STUDIO_MAX_BYTES, STUDIO_SENDS_AS_IS, QUALITY_FLOOR,
  BLANK_FALLBACK_SIDES, fitWithin, ladderFor, targetBytesFor, stepQuality,
} from '../../netlify/functions/_shared/photo-input.mjs';
import { builderSizes, resumeSize } from '../../netlify/functions/_shared/sizes.mjs';
import {
  FIT, wrapInchesFor, geom as sharedGeom,
  CLIP_EDGES, CLIP_TO_FACE, CLIP_TO_WRAP, clipAll, normaliseCutoutClip,
  cutoutClipRect, faceBox, iconSafeRect,
} from '../../netlify/functions/_shared/print-geometry.mjs';
import { customiseCutout } from './customise-variant.js';
import { coloursFromImage } from './edge-colour.js';
import { hiddenControls } from './builder-locks.js';
/* Default placement of a cut-out, for the studio's batch hook only. Pure
   arithmetic -- see the header of subject-fit.js for where its targets came
   from. Nothing in the customer or customise path calls it. */
import { alphaBounds, scaleBounds, fitCutout, placeCover } from './subject-fit.js';
/* The Classic cover's layout (December 2026): where its fixed pieces go, the
   art's and the furniture's automatic placement, and the barcode. All three
   are pure modules shared with compose and the tests. */
import {
  classicFields, barMarkup, barPolygons, panelExtensionMarkup, foldClipMarkup, PANEL_RECT, STAMP_RECT, LOGO_RECT, BADGE, BARCODE,
  FURNITURE_DEFAULT, TITLE, TITLE_OUTLINE, PART_SOURCE, DATE_BOXES, clampBadge, NAME_PLACEHOLDER,
} from './cover-layout.js';
import {
  planCover, planPicture, placeFurniture, estimateFace, gridOf, STEP as FURNITURE_STEP,
} from './cover-furniture.js';
/* The text that fits a shape: the caption lines (to their box's inner shape),
   the date boxes and the masthead words, all measured on the glyph outlines;
   the "– Name –" line; the issue date's day, month and year. */
import {
  nameLine, dateParts, todayIssueDate, fitCaption, fitDate, fitLineToSpan, lineInk, anchorForInk, parsePoly, DATE_SIZE,
} from './cover-text.js';
import { pictureCaptionColours } from './cover-colours.js';
import { barcodeMarkup, barcodeText, barcodeName, barcodeTag, isBarcodeTag, cleanB } from './barcode128.js';
import { nameCheck, designNameFrom } from './replace-name.js';

const SVGNS = 'http://www.w3.org/2000/svg', SR = 0.065;

/* What counts as soft depends on what it is printed on. Canvas has texture and
   is viewed from further away, so it carries a lower resolution than a poster
   held at arm's length. This only changes the threshold we warn at -- the dpi
   figure itself is calculated exactly as before. */
const MIN_DPI_BY_FORMAT = { poster: 150, standard: 100, gallery: 100 };
const DPI_SURFACE = { poster: 'as a poster', standard: 'on canvas', gallery: 'on canvas' };

/** Builder format/size vocabulary -> the basket's. */
const CART_FORMAT = { poster: 'poster', standard: 'canvas-standard', gallery: 'canvas-gallery' };
const CART_SIZE = ['small', 'medium', 'large'];
const FORMAT_WORD = { poster: 'poster print', standard: 'standard wrap', gallery: 'gallery wrap' };
const TEMPLATE_WORD = {
  strip: 'Comic strip', cover: 'Comic cover', 'cover-fullbleed': 'Comic cover (full bleed)',
  'icon-portrait': 'Comic icon', 'icon-landscape': 'Comic icon',
};

/* Shop-window names for the two cover variants, deliberately separate from
   TEMPLATES[k].name: the internal names are what reach recipes, the basket and
   Stripe (through TEMPLATE_WORD above), and this wording is free to change
   without touching any saved order. */
const SWITCH_LABEL = { cover: 'Classic cover' };
/* Hover text for a switch button. None today: the cover has one style, and the
   icon's two (portrait, landscape) say what they are. */
const SWITCH_HINT = {};

/* Furniture the customer must not retype: the publisher stamp is our mark, not
   theirs. Studio still gets every field. The barcode is not listed because it is
   not a field at all -- it is painted into the cover overlay artwork. */
const LOCKED_FOR_CUSTOMER = new Set(['publisher']);

/* The same word list netlify/functions/_shared/moderation.mjs holds, mirrored
   here so a customer is told before they wait on a request -- the same
   arrangement PRICES has between products.ts and catalog.mjs, and for the same
   reason: two toolchains, one set of rules.

   The browser copy is a courtesy. The server checks again on every save,
   because a check that runs in the customer's own browser is not a check, and
   nothing prints until a person has approved the proof either way. */
const BLOCKED_WORDS = [
  'fuck', 'shit', 'cunt', 'bastard', 'wanker', 'bollocks', 'prick', 'twat',
  'arsehole', 'asshole', 'dickhead', 'motherfucker', 'bellend',
  'nigger', 'nigga', 'faggot', 'tranny', 'retard', 'paki', 'chink', 'spastic',
  'kike', 'gypo', 'gyppo', 'wog',
  'zzblockme',
];
const MODERATION_MESSAGE = 'Sorry — we can’t print that wording. Please edit the text and try again, '
  + 'or contact us if you think this is a mistake.';
const LEET_MAP = { 4: 'a', 3: 'e', 1: 'i', 0: 'o', 5: 's', 7: 't', $: 's', '@': 'a', '!': 'i' };
function foldForModeration(text) {
  const folded = String(text || '').toLowerCase()
    .replace(/[43105 7$@!]/g, (c) => (c === ' ' ? ' ' : LEET_MAP[c] ?? c))
    .replace(/[^a-z ]+/g, ' ');
  return folded.replace(/\b(?:[a-z] ){2,}[a-z]\b/g, (run) => run.replace(/ /g, ''))
    .replace(/([a-z])\1{1,}/g, '$1').replace(/\s+/g, ' ').trim();
}
const BLOCKED_FOLDED = BLOCKED_WORDS.map(foldForModeration);
/** Which fields, if any, a customer needs to edit before this can be sent. */
function moderationFailures(fields) {
  return (fields || []).filter(({ value }) => {
    const hay = ` ${foldForModeration(value)} `;
    return BLOCKED_FOLDED.some((w) => hay.includes(` ${w} `));
  }).map(({ id }) => id);
}

/* The artwork slot the studio writes to. Covers are sold in one style, Classic,
   from December 2026: the studio no longer offers the full-bleed slot, and
   nothing it opens or replaces is ever full bleed. (The slot names are
   netlify/functions/_shared/artwork-styles.mjs's.) */
const ARTWORK_STYLE_LABEL = { classic: 'Classic cover' };

/** Assets, previously base64 blobs in the prototype's `A` object. */
const ASSET = {
  cover_bg: '/builder/templates/comic-cover/background.png',
  cover_ov: '/builder/templates/comic-cover/overlay.png',
  logo: '/builder/csc-logo.png',
  placeholder: '/builder/placeholder.png',
  placeholder_cover: '/builder/placeholder-cover.png',
  placeholder_coverfb: '/builder/placeholder-coverfb.png',
};
/* The Classic cover's fixed pieces, cut from the old overlay by
   tools/builder/build-cover-parts.mjs. The screen copies are 0.3 scale; the
   renderer swaps {{PART:name}} for the -print file. */
const PART_HREF = (name) => (name === 'logo-stamp'
  ? '/builder/csc-logo-stamp.png'
  : `/builder/templates/comic-cover/parts/${name}.png`);
/* The layout version a Classic recipe records, so a design drawn on the
   older overlay layout is not restored into this one at its old positions. */
const CLASSIC_LAYOUT = 'classic-2';
/* The full-bleed cover on the same furniture (the split masthead, the date
   boxes, the fitted caption, the barcode), its picture running to the edges. */
const FULLBLEED_LAYOUT = 'fullbleed-2';

/** Which templates each mounted product may switch between.

   The full-bleed cover is no longer one of them (December 2026). Its template
   stays in TEMPLATES only so a scene drawn on it before -- an order still being
   printed, a build still awaiting approval -- can be opened and rendered; nothing
   offers it, so nothing new is ever drawn on it. */
const VARIANTS = {
  strip: ['strip'],
  cover: ['cover'],
  'icon-portrait': ['icon-portrait', 'icon-landscape'],
};

export function initProductBuilder() {
  const root = document.getElementById('csc-builder-root');
  const dataEl = document.getElementById('csc-builder-data');
  if (!root || !dataEl) return;

  const { PATHS, COVER, CAPBOX, BOXES, METRICS, PERSONALISATION_FEE } = JSON.parse(dataEl.textContent);

  /** "customer" | "studio" | "customise". */
  /* The third one is the shop's own artwork with the customer's wording over
     it. Everything visual about the design is fixed -- the picture, where it
     sits, how big it is -- and everything written is theirs. So it is the
     customer builder with the whole photograph half taken out rather than a
     builder of its own: same controls, same preview, same draft, same basket,
     and nothing that uploads, styles or crops. */
  /* ADMIN is a flag on top of customer mode, not a mode of its own, and that is
     deliberate. Editing somebody's build on their behalf IS customer editing:
     the same controls, the same geometry, the same crop handles, the same
     cut-out toggle, the same undo and the same zoom. A fourth MODE would make
     every `MODE === 'customer'` test in this file false and quietly turn all of
     that off one gate at a time.

     So MODE stays 'customer' and only the three things that genuinely differ
     are keyed on ADMIN: where the design is loaded FROM, that nothing may be
     uploaded, styled or cut out (all of it is paid for and already done), and
     where the save goes. */
  const ADMIN = root.dataset.mode === 'admin';
  const ADMIN_OF = ADMIN ? (root.dataset.buildId || '') : '';
  const MODE = ['studio', 'customise'].includes(root.dataset.mode) ? root.dataset.mode : 'customer';
  const CUSTOMISE = MODE === 'customise';
  /* A customer building or customising (not the studio, not the admin editor). */
  const SHOPPER = (MODE === 'customer' && !ADMIN) || CUSTOMISE;
  /* Controls this mode does not offer at all; see builder-locks.js. */
  const HIDDEN = hiddenControls(MODE);
  /* Which product's design, and in which of its two styles. Only set in
     customise mode; the page reads them off the product it is showing. */
  const CUSTOMISE_OF = root.dataset.productId || '';
  /* What the admin editor loaded, the revision it loaded at, and anything that
     went wrong doing so. adminScene is read the way customiseScene is. */
  let adminScene = null, adminRev = null, adminError = null;
  /* Always the Classic design. An old ?style=fullbleed link opens Classic too:
     a product's full-bleed design is never offered for customising. */
  const CUSTOMISE_STYLE = 'classic';

  /** A text field the customer may not edit or drag. Studio is unrestricted. */
  const locked = (f) => MODE !== 'studio' && LOCKED_FOR_CUSTOMER.has(f.id);
  const INITIAL = VARIANTS[root.dataset.template] ? root.dataset.template : 'cover';

  const $ = (id) => root.querySelector('#' + id);
  const svg = $('svg'), board = $('board'), picker = $('picker');
  const mk = (t, a) => { const e = document.createElementNS(SVGNS, t); for (const k in a) e.setAttribute(k, a[k]); return e; };

  /* Measure from the font's own advance widths rather than asking the browser.
     getComputedTextLength answers with whatever face is currently rendering, so
     before the webfont arrives it reports fallback metrics and the fit concludes
     text fits when it doesn't. This is deterministic and race-free. */
  /* Where the alphabetic baseline goes so a line of this font sits centred on a
     given y, as a fraction of the font size.

     This replaces dominant-baseline="central". That attribute is honoured by
     Blink, by Playwright's WebKit and by resvg -- but iOS Safari does not apply
     it to a <tspan>, and the masthead came out sitting high in its bar with the
     cap tops against the top edge, which is exactly where the glyphs land when
     the attribute is dropped and the baseline stays on y.

     The number is not a guess and not a measurement of a browser: resvg's
     central resolves to (hheaAscender + hheaDescender) / 2, and the values in
     METRICS are computed from the font files and agree with what resvg draws to
     five decimal places -- 0.33838 for Chewy, 0.20313 for Luckiest Guy. So the
     explicit baseline reproduces the print exactly while asking no renderer to
     interpret anything. */
  function baselineEm(family) {
    const m = METRICS[family] || METRICS.Chewy;
    return m.baseline !== undefined ? m.baseline : 0.33838;
  }

  function textWidth(str, size, family) {
    const m = METRICS[family] || METRICS.Chewy;
    let w = 0;
    for (const ch of String(str)) w += (m.adv[ch.codePointAt(0)] !== undefined ? m.adv[ch.codePointAt(0)] : m.default);
    return w * size;
  }
  const STROKE = {
    masthead: '#FFFFFF', title: '#000000', quote: '#000000', attribution: '#000000',
    'caption-1': '#000000', 'caption-2': '#000000',
  };
  // The family name must match the one inside the font file. Asking for
  // "LuckiestGuy" works in a browser via @font-face but silently falls back
  // in any renderer that matches on the font's own name.
  /* The Classic cover's title is Bangers; every other title keeps Luckiest
     Guy. A scene already saved keeps whatever face it names -- the renderer
     still carries both. */
  const FONTOF = (id) => (id === 'title' ? ((T && T.titleFont) || 'Luckiest Guy') : 'Chewy');
  const clone = (o) => JSON.parse(JSON.stringify(o));
  // the cover caption has two colour tiers, each its own editable line
  const capSlot = (f) => (f.id === 'caption-1' || f.id === 'caption-2'
    ? { ...f, boxRef: 'caption', slot: f.id } : f);
  const DEFAULT_LOGO = ASSET.logo;
  const PLACEHOLDER = ASSET.placeholder;
  const PLACEHOLDER_COVER = ASSET.placeholder_cover;
  const demoImg = new Image(); demoImg.src = PLACEHOLDER;
  const demoCover = new Image(); demoCover.src = PLACEHOLDER_COVER;
  // the standard cover already has its own colour burst, so the example there is
  // just the bubble on transparency and lets the artwork show through
  const PLACEHOLDER_COVERFB = ASSET.placeholder_coverfb;
  const demoCoverFB = new Image(); demoCoverFB.src = PLACEHOLDER_COVERFB;
  const demoFor = () => {
    if (TK === 'cover') return { img: demoCover, href: PLACEHOLDER_COVER };
    if (TK === 'cover-fullbleed') return { img: demoCoverFB, href: PLACEHOLDER_COVERFB };
    return { img: demoImg, href: PLACEHOLDER };
  };
  // The cover PSD positions its furniture right up to the artwork edge, which is
  // 2.5" outside the trim. Scaling it toward the centre restores a margin.
  /* The cover furniture occupies only the middle of its artwork, so at print size
     it reads small. Scale it about its own centre until it reaches the face. */
  // cx/cy is where the furniture currently centres; to is where it should end up
  /* Neither cover is inset any more: both have the layout of cover-layout.js
     (the full-bleed one was scaled 1.20 about { cx: 2118, cy: 2714 } onto
     { 2100, 2900 } until it took the same furniture as the Classic). */
  const FURNITURE_FIT = {};
  /** The caption box where the Classic layout first puts it, at its drawn size. */
  function classicBoxes() {
    return clone(CAPBOX).map((b) => ({
      ...b, x: FURNITURE_DEFAULT.caption.x, y: FURNITURE_DEFAULT.caption.y, lift: 0, auto: true,
    }));
  }
  /** The covers' text fields in the new layout; the issue date starts as today. */
  function layoutFields() {
    return classicFields(clone(COVER).map(capSlot))
      .map((f) => (f.id === 'issue-date' ? { ...f, value: todayIssueDate() }
        /* KA-POW! wears one of the caption boxes' colours: the bottom box's until somebody picks the top. */
        : f.id === 'title' ? { ...f, follow: 'bottom', stroke: '#000000' }
        /* A customer's name line asks to be replaced until they type their own. */
        : f.nameLine && MODE !== 'studio' ? { ...f, value: NAME_PLACEHOLDER } : f));
  }
  /** The badge and the barcode, placed automatically until somebody drags one. */
  function classicMovables() {
    return {
      badge: { ...FURNITURE_DEFAULT.badge, auto: true },
      /* tag: a customer's short random code, made once for the design and
         used only while there is no real name (barcodeBasis). */
      barcode: { ...FURNITURE_DEFAULT.barcode, scale: 1, auto: true, text: null, tag: MODE === 'studio' ? null : barcodeTag() },
    };
  }
  function applyFurnitureInset(t, key) {
    const F = FURNITURE_FIT[key]; if (!F || t._inset) return;
    const k = F.scale, cx = F.cx, cy = F.cy, tx = F.tx, ty = F.ty;
    const map = (x, y) => [tx + (x - cx) * k, ty + (y - cy) * k];
    t.furniture = { cx, cy, tx, ty, scale: k };
    t.text.forEach((f) => {
      f.fontSize *= k; f.pos = null;
      if (f.boxRef) return;               // its position comes from the box
      const [x, y] = map(f.cx, f.cy); f.cx = x; f.cy = y;
      f.boxW *= k; f.boxH *= k;
    });
    if (t.logo) {
      const [x, y] = map(t.logo.x, t.logo.y);
      t.logo.x = x; t.logo.y = y; t.logo.width *= k; t.logo.height *= k;
    }
    (t.boxes || []).forEach((b) => {
      const [x, y] = map(b.x, b.y);
      b.x = x; b.y = y - (b.lift || 0) * k;      // nudge the caption up off the page edge
      b.scale = (b.scale || 1) * k;
      b.width *= k; b.height *= k;
      b.inner = { x: b.inner.x * k, y: b.inner.y * k, w: b.inner.w * k, h: b.inner.h * k };
      (b.slots || []).forEach((s) => { s.x *= k; s.y *= k; s.w *= k; s.h *= k; });
    });
    t._inset = true;
  }
  const ACCENT = {
    strip: '#00AEEF', cover: '#EC008C', 'cover-fullbleed': '#EC008C',
    'icon-portrait': '#FFF200', 'icon-landscape': '#FFF200',
  };
  const onDark = (hex) => {
    const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
    return (r * 299 + g * 587 + b * 114) / 1000 > 150 ? '#000' : '#fff';
  };

  /* Icon geometry is vector, so it is stored as fractions of a reference canvas
     and rebuilt at whatever print size the customer picks. */
  const ICON_REF = { portrait: [3600, 5400], landscape: [5400, 3600] };
  const ICON_POS = {
    portrait: [[1408 / 3600, 294 / 5400], [1727 / 3600, 612 / 5400]],
    landscape: [[300 / 5400, 250 / 3600], [620 / 5400, 612 / 3600]],
  };
  function iconTemplate(name, orient, sizes) {
    const [rw, rh] = ICON_REF[orient], size = sizes[sizes.length - 1];
    const t = {
      name, orient, sizes, size, bg: null, boxes: [],
      text: [{
        id: 'quote', label: 'quote', value: 'Dummy wording — please replace', boxRef: 'quote',
        baseSize: 156.2, rot: 0, colours: ['#FFFFFF'], wrap: true,
      }, {
        id: 'attribution', label: 'attribution', value: '— your name here —', boxRef: 'attribution',
        baseSize: 104.2, rot: 0, colours: ['#FFFFFF'], wrap: true,
        /* Shown as "– Name –" like the cover's name line. Display only: not
           nameLine, which also brings the placeholder and the barcode. */
        dashes: true,
      }],
    };
    t.resize = (sz) => {
      const W = Math.round(sz.w * 300), H = Math.round(sz.h * 300), k = W / rw;
      t.canvas = { width: W, height: H, dpi: 300 };
      t.art = { id: 'art', x: 0, y: 0, width: W, height: H };
      t.panels = [t.art];
      t.boxes = clone(BOXES).map((b, i) => ({
        ...b,
        x: Math.round(ICON_POS[orient][i][0] * W), y: Math.round(ICON_POS[orient][i][1] * H),
        width: Math.round(b.width * k), height: Math.round(b.height * k),
        inner: { x: b.inner.x * k, y: b.inner.y * k, w: b.inner.w * k, h: b.inner.h * k },
        scale: k, dx: 0, dy: 0, lineColour: '#000000',
      }));
      t.text.forEach((f) => {
        f.fontSize = f.baseSize * k; f.dx = 0; f.dy = 0;
        const b = t.boxes.find((x) => x.id === f.boxRef);
        if (b) {
          const s = f.slot && (b.slots || []).find((o) => o.id === f.slot);
          f.pos = s ? { x: b.x + b.dx + s.x + s.w / 2, y: b.y + b.dy + s.y + s.h / 2 }
            : ((a) => ({ x: a.cx, y: a.cy }))(boxArea(b, t.boxes));
        }
      });
    };
    t.resize(size); return t;
  }
  /* WRAP, FIT and geom() moved to netlify/functions/_shared/print-geometry.mjs.
     Fulfilment has to lay a saved design onto the size that was ORDERED, which
     is the same arithmetic as this -- and two copies of it would be two answers
     to "where does the artwork sit", one of them reaching a press. */
  /* There was an ART_WRAP table here, recording "wrap already drawn into each
     template's artwork", and a banner that fired whenever the chosen finish
     asked for more wrap than the table declared. Every entry was 0, so it fired
     on every canvas order, and its premise was wrong: build() already extends
     the scene into the wrap region -- the background rect/image is drawn at
     -ex,-ey at canvas + 2*ex/ey, and a panel covering the whole canvas is
     expanded to match -- so the exported SVG does cover the wrap on all five
     templates. The table described the source artwork and took no account of
     that, which made the banner a false alarm rather than a misplaced one.
     Removed outright rather than hidden; the geometry it warned about is
     handled in geom() and build(). */
  const FORMAT_LABEL = {
    poster: 'Poster print', standard: 'Canvas — standard wrap',
    gallery: 'Canvas — gallery wrap',
  };
  /* Derived from _shared/sizes.mjs rather than written out, so a size cannot
     mean one thing here and another in the cart, the feed or an order.
     builderSizes() is called ONCE per orientation and the result shared: the
     chosen size is compared to the list by identity (`s === T.size` in
     buildSizes, `T.sizes.indexOf(T.size)` for the cart's size index), so two
     arrays with equal contents would not be interchangeable.
     tools/builder/product-builder.html keeps its own literal copy; sizes-tests
     fails if the two ever disagree. */
  const SIZES = {
    strip: builderSizes('landscape'),
    cover: builderSizes('portrait'),
    portrait: builderSizes('portrait'),
    landscape: builderSizes('landscape'),
  };
  const TEMPLATES = {
    strip: {
      name: 'Strip', canvas: { width: 7350, height: 4950, dpi: 300 },
      bg: { type: 'colour', value: '#EC008C' }, page: { x: 156, y: 176, w: 7014, h: 4586 },
      panels: PATHS.panels.map((p) => ({ id: p.id, x: p.x, y: p.y, width: p.width, height: p.height, d: p.d })),
      vectorOutlines: true, overlay: null, boxes: [], text: [],
    },
    /* The Classic cover: no overlay picture any more. The masthead bar is
       vector, the fixed panels and the stamp logo are part images, the LAUNCH
       badge and the barcode are movable pieces (T.movables) and the caption
       box is the template's one box. See cover-layout.js. */
    cover: {
      name: 'Cover', classic: true, layout: CLASSIC_LAYOUT, titleFont: TITLE.font,
      canvas: { width: 4200, height: 5800, dpi: 200 },
      bg: { type: 'image', href: ASSET.cover_bg, tintable: true },
      art: { id: 'art', x: 397, y: 378, width: 3411, height: 5000 },
      overlay: null,
      boxes: classicBoxes(), text: layoutFields(),
      movables: classicMovables(),
    },
    /* The full-bleed cover: the same furniture as the Classic -- no overlay
       picture and no customer logo any more (the stamp carries the CSC logo)
       -- over the whole picture, which runs into the wrap. */
    'cover-fullbleed': {
      name: 'Cover (full bleed)', layout: FULLBLEED_LAYOUT, titleFont: TITLE.font,
      canvas: { width: 4200, height: 5800, dpi: 200 },
      bg: null,
      art: { id: 'art', x: 0, y: 0, width: 4200, height: 5800 },
      overlay: null,
      boxes: classicBoxes(), text: layoutFields(),
      movables: classicMovables(),
    },
    'icon-portrait': iconTemplate('Icon portrait', 'portrait', SIZES.portrait),
    'icon-landscape': iconTemplate('Icon landscape', 'landscape', SIZES.landscape),
  };
  TEMPLATES.strip.sizes = SIZES.strip; TEMPLATES.strip.size = SIZES.strip[2];
  TEMPLATES.cover.sizes = SIZES.cover; TEMPLATES.cover.size = SIZES.cover[2];
  TEMPLATES['cover-fullbleed'].sizes = SIZES.cover;
  TEMPLATES['cover-fullbleed'].size = SIZES.cover[2];
  for (const k of ['cover', 'cover-fullbleed']) TEMPLATES[k].panels = [TEMPLATES[k].art];

  let T, TK, state, selected, pickTarget = null, bg, tint = { h: 0, s: 100 }, nodes = {}, moveMode = false;
  /* Do the speech boxes move as one?
   *
   * Only ever offered where there is more than one box to link, which today is
   * the icon templates and nothing else: a cover has a single caption box and a
   * strip has none, so the control is absent there rather than disabled.
   *
   * A TOGGLE rather than a modifier key held during the drag, and the two
   * requirements that settled it are the ones a modifier cannot meet: this has
   * to work on touch, where there is no modifier to hold, and it has to persist
   * into the retained scene, which a transient key state is not. A toggle is
   * also the thing you can see: linked is a mode the artwork is in, and a mode
   * nobody can see is a mode people trip over.
   */
  let boxesLinked = false;
  let fmt = 'poster';
  /* Customise mode only: the design arrives over the network, so there is a
     moment where the builder is mounted and has nothing to show. The gate
     reads these, which is why they live out here with the rest of the state. */
  let customiseReady = false, customiseError = null, customiseScene = null;
  let artworkFailed = false;
  /* An icon's canvas wrap: one flat colour, so the whole picture stays on the
     front (edge-colour.js). Picked from the picture as it lands; the customer
     may choose another of the picture's colours (wrapChoices). In customise
     mode it is the product's own edgeColour -- the colour its mockups were made
     with -- and is not offered for change (wrapLocked). The colour is a rect
     in the scene, so the proof and the print carry it by construction. */
  let wrapColour = null, wrapChoices = [], wrapLocked = false;
  const WRAP_FALLBACK = '#FFFFFF';
  const iconTK = () => /^icon-/.test(TK || '');

  const sw = $('switch');
  /* No style switcher when the style is not the customer's to change: a
     customised design IS one of the two styles, fixed by the scene that was
     retained for it, and the other one is a different design with its own
     artwork. Offering the switch would offer to throw their wording at a
     picture they did not choose. */
  if (CUSTOMISE) sw.hidden = true;
  /* Nor when there is nothing to switch between: the cover has one style. */
  if (VARIANTS[INITIAL].length < 2) sw.hidden = true;
  (CUSTOMISE || VARIANTS[INITIAL].length < 2 ? [] : VARIANTS[INITIAL]).forEach((k) => {
    const b = document.createElement('button');
    b.textContent = SWITCH_LABEL[k] || TEMPLATES[k].name; b.dataset.k = k; b.className = 'b-btn';
    if (SWITCH_HINT[k]) { b.title = SWITCH_HINT[k]; b.setAttribute('aria-description', SWITCH_HINT[k]); }
    b.addEventListener('click', () => load(k)); sw.appendChild(b);
  });
  /* Customise mode: the publisher stamp is the product's, and there is no
     customer photo to take colours from. Hidden, not just disabled -- a control
     that can never do anything is noise. The save path enforces the stamp
     (_shared/customise-stamp.mjs); this only stops offering it. */
  if (HIDDEN.sampleColours) {
    const sa0 = $('sampleArt');
    if (sa0) sa0.hidden = true;
  }

  function load(key) {
    TK = key; T = TEMPLATES[key]; state = new Map(); selected = null; tint = { h: 0, s: 100 };
    applyFurnitureInset(T, key);
    T.boxes.forEach((b) => { b.dx = b.dx || 0; b.dy = b.dy || 0; });
    T.text.forEach((f) => {
      if (f.stroke === undefined) f.stroke = STROKE[f.id] || null;
      f.strokeScale = f.strokeScale || 1; f.sizeScale = f.sizeScale || 1;
      if (f.linked === undefined) f.linked = true;
      if (f.badgeRef && f.baseSize === undefined) {
        f.baseSize = f.fontSize; f.baseW = f.boxW; f.baseH = f.boxH;
      }
      if (!f.pos) f.pos = defaultPos(f);
    });
    if (T.layout) syncBadgeFields();
    syncBadgeSize();
    bg = T.bg && T.bg.type === 'colour' ? T.bg.value : null;
    [...sw.children].forEach((b) => b.setAttribute('aria-pressed', b.dataset.k === key));
    const ac = ACCENT[key] || '#EC008C';
    root.style.setProperty('--b-accent', ac);
    root.style.setProperty('--b-on-accent', onDark(ac));
    /* A different template is a different sheet: the view starts at Fit. */
    resetView(); syncViewUI();
    sizeBoard();                    // one place decides the board's shape
    svg.setAttribute('viewBox', viewBoxApplied());
    buildSizes(); build(); rail(); seedDemo(); refresh();
    if (T.panels.length === 1) select(T.panels[0].id);
  }

  function wrapIn() { return wrapInchesFor(fmt); }
  /* The artwork has one fixed shape; the chosen face may not share it. Scale so
     the whole design fits the face, pad the short axis with border, then add the
     wrap outside that. Each axis is worked out separately. */
  function geom() {
    const c = T.canvas, sz = T.size || { w: 1, h: 1 }, w = wrapIn();
    /* The shared one, so the print made from a saved design sits exactly where
       the preview says it does. The extra fields are what this file already
       expected off geom(). */
    return { ...sharedGeom(c, sz, FIT[TK], w), c, sz, w };
  }
  function viewBoxNow() {
    const { c, dx, dy } = geom();
    return `${-dx} ${-dy} ${c.width + 2 * dx} ${c.height + 2 * dy}`;
  }

  /**
   * The viewBox actually in force, as four numbers.
   *
   * baseVal where the browser offers it, the attribute otherwise -- jsdom,
   * which the drag tests drive the built bundle through, implements the second
   * and not the first.
   */
  function viewBoxNums() {
    const v = svg.viewBox && svg.viewBox.baseVal;
    if (v && v.width) return [v.x, v.y, v.width, v.height];
    const a = (svg.getAttribute('viewBox') || '').split(/\s+/).map(Number);
    if (a.length === 4 && a.every(Number.isFinite)) return a;
    const c = (T && T.canvas) || { width: 1, height: 1 };
    return [0, 0, c.width, c.height];
  }

  /**
   * Canvas units per screen pixel: the ONE conversion between a pointer and
   * the drawing.
   *
   * It has to come from the VIEWBOX, not from the canvas. sizeBoard() sizes
   * the board to the viewBox extent -- the canvas plus its padding and wrap --
   * so that is what a screen pixel is a slice of. Four places computed it from
   * T.canvas.width instead, and the two differ by the padding and wrap on
   * every template and finish the shop sells: a cover at poster dragged 8.6%
   * too far, the same cover at gallery 17.2% too short, and only a strip at
   * poster was right. The photograph slid away from the finger holding it.
   *
   * Zero width means the board is not laid out yet -- during a rebuild, or in
   * a headless test before the first measure -- and 1 is what the old
   * expression fell back to there.
   */
  const unitsPerPx = () => {
    const w = viewBoxNums()[2];
    const px = svg.getBoundingClientRect().width;
    return px > 0 ? w / px : 1;
  };

  /* ---------- the VIEW: a magnifying glass over the design ----------

     Not part of the design. Nothing here reaches the recipe, the proof or the
     print -- it only decides which part of the same drawing fills the board,
     the way leaning closer does.

     viewBoxNow() stays the FIT: the whole sheet, wrap included. This composes
     a zoom and a pan on top of it and hands the result to the viewBox, so
     unitsPerPx() -- which reads the viewBox in force -- keeps every drag, every
     handle and the pinch correct at any magnification with no arithmetic of
     their own. That is the whole reason for doing it here rather than with a
     CSS transform: a transform would leave getBoundingClientRect reporting the
     transformed box while the viewBox stayed put, and all six pointer paths
     would have to unpick the matrix.

     It lives outside `nodes` on purpose. rebuildKeepingImages() throws every
     node away on a format or size change, and a view kept on one of them would
     go with it. */
  const VIEW_MIN = 1, VIEW_MAX = 4, VIEW_STEP = 0.25;
  const view = { zoom: VIEW_MIN, panX: 0, panY: 0 };
  const zoomed = () => view.zoom > VIEW_MIN + 1e-6;

  /* ---------- the Hand ----------
   *
   * Zoom without a Hand was half a feature. The pan only took drags on EMPTY
   * board, and on a finished design there is almost no empty board -- a cover is
   * photograph, burst and wording edge to edge -- so zooming in and dragging
   * moved a photograph instead of the view. Which is the opposite of what a
   * magnifier is for, and it moved something the customer had already placed.
   *
   * So the Hand is a mode, and while it is on it owns every drag on the board.
   * Not "owns the ones nothing else wanted": the whole point is that it takes
   * the gesture away from the photograph under it.
   *
   * It is VIEW state. It is not in the recipe, not in the export, not in a
   * snapshot and not undoable -- undoing a look at something is not what anybody
   * means by undo. The button carries data-no-undo for the same reason.
   */
  let hand = false;
  /* What the Hand was before Space was held, so the key can put it back rather
     than leaving it on. */
  let handBeforeSpace = null;

  /** The selection outline, lit or not: hidden while the Hand is on. */
  function paintOutline() {
    const o = selected && nodes[selected] && nodes[selected].outline;
    if (!o) return;
    o.setAttribute('stroke', hand ? '#000'
      : (getComputedStyle(root).getPropertyValue('--b-accent').trim() || '#EC008C'));
  }

  /**
   * Turn the Hand on or off.
   *
   * Deliberately does NOT touch `selected`. Clearing the selection would be the
   * obvious way to hide the handles, and it would also put a change into the
   * next undo snapshot -- so picking up the Hand would become an undoable edit.
   * The handles and the outline are hidden instead, and the selection is exactly
   * where it was when the Hand is put down.
   */
  function setHand(on) {
    const next = !!on;
    if (next === hand) return;
    hand = next;
    if (board) {
      board.classList.toggle('hand-on', hand);
      if (!hand) board.classList.remove('view-panning');
    }
    drawHandles();
    paintOutline();
    syncViewUI();
  }

  /** Is the caret in something that wants the space bar for itself? */
  const typing = () => {
    const el = document.activeElement;
    if (!el) return false;
    const tag = (el.tagName || '').toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable;
  };

  /** The fit viewBox as four numbers: what viewBoxNow() says, parsed. */
  function fitBox() {
    const { c, dx, dy } = geom();
    return { x: -dx, y: -dy, w: c.width + 2 * dx, h: c.height + 2 * dy };
  }

  /**
   * The view rect, clamped so the design can never be dragged off the board.
   *
   * The window is the fit divided by the zoom, and its centre may wander by at
   * most half the slack in each direction -- so at 100% there is no slack and
   * the pan is pinned to nothing, which is what Fit means.
   */
  function viewRect() {
    const f = fitBox();
    const w = f.w / view.zoom, h = f.h / view.zoom;
    const slackX = (f.w - w) / 2, slackY = (f.h - h) / 2;
    const panX = Math.max(-slackX, Math.min(slackX, view.panX));
    const panY = Math.max(-slackY, Math.min(slackY, view.panY));
    /* Written back so a clamped drag does not keep the overshoot and lurch
       when the finger comes back. */
    view.panX = panX; view.panY = panY;
    return { x: f.x + slackX + panX, y: f.y + slackY + panY, w, h };
  }

  const viewBoxApplied = () => {
    const r = viewRect();
    return `${r.x} ${r.y} ${r.w} ${r.h}`;
  };

  /** Put the view on the board, and re-draw what is sized in screen pixels. */
  function applyView() {
    svg.setAttribute('viewBox', viewBoxApplied());
    /* Both are drawn in canvas units but meant to be a fixed number of screen
       pixels, so they are re-made whenever the magnification changes. */
    if (T) { drawGuides(); drawFaceGuide(); }
    if (selected) drawHandles();
    syncViewUI();
  }

  /** Back to the whole sheet. */
  function resetView() {
    view.zoom = VIEW_MIN; view.panX = 0; view.panY = 0;
    setHand(false);
  }

  /**
   * Zoom, holding one point of the DESIGN still under the pointer.
   *
   * @param {number} next   the magnification wanted
   * @param {{x,y}=} about  a point in canvas units to keep put; the centre of
   *                        the current view when not given
   */
  function setZoom(next, about) {
    const z = Math.max(VIEW_MIN, Math.min(VIEW_MAX, Math.round(next * 100) / 100));
    if (Math.abs(z - view.zoom) < 1e-6) return;
    const before = viewRect();
    const at = about || { x: before.x + before.w / 2, y: before.y + before.h / 2 };
    /* Where that point sits in the window now, as a fraction, so it can be put
       back in the same place afterwards. */
    const fx = before.w ? (at.x - before.x) / before.w : 0.5;
    const fy = before.h ? (at.y - before.y) / before.h : 0.5;
    view.zoom = z;
    const f = fitBox();
    const w = f.w / z, h = f.h / z;
    /* The window that puts `at` back at the same fraction, expressed as the
       pan its centre needs. */
    view.panX = (at.x - fx * w + w / 2) - (f.x + f.w / 2);
    view.panY = (at.y - fy * h + h / 2) - (f.y + f.h / 2);
    /* Zooming in is almost always a prelude to looking around, so the Hand comes
       up with it and goes down again at Fit, where there is nothing to pan. It
       can be switched off while zoomed to edit, and back on. */
    setHand(z > VIEW_MIN + 1e-6);
    applyView();
  }

  /** Move the view by a distance in canvas units. */
  function panBy(dx, dy) {
    if (!zoomed()) return;
    view.panX += dx; view.panY += dy;
    applyView();
  }
  function drawGuides() {
    ['trimGuide', 'trimUnder', 'boxSafeGuide'].forEach((k) => { if (nodes[k]) { nodes[k].remove(); nodes[k] = null; } });
    /* While things can be moved, an icon shows where its boxes have to stay:
       the face less ICON_SAFE_MM. A guide, so exportSVG strips it. */
    const safe = moveMode && iconSafe();
    if (safe) {
      const c = T.canvas;
      const g = mk('rect', {
        x: safe.left, y: safe.top, width: safe.right - safe.left, height: safe.bottom - safe.top,
        'data-role': 'guide', fill: 'none', stroke: '#FFF200', 'pointer-events': 'none',
        'stroke-width': Math.max(4, c.width / 300) / view.zoom,
        'stroke-dasharray': `${c.width / 60 / view.zoom} ${c.width / 90 / view.zoom}`,
      });
      svg.appendChild(g); nodes.boxSafeGuide = g;
    }
    if (!T.size || !wrapIn()) return;
    // the face is the artwork plus its padding; everything beyond that wraps
    const { c, padX, padY } = geom();
    /* Divided by the magnification so the line stays the same thickness on
       screen: at Fit this is exactly what it has always been. */
    const wdt = Math.max(6, c.width / 230) / view.zoom;
    const box = { x: -padX, y: -padY, width: c.width + 2 * padX, height: c.height + 2 * padY };
    // a dark under-stroke so the white line reads on pale artwork too
    const under = mk('rect', {
      ...box, 'data-role': 'guide', fill: 'none', stroke: 'rgba(0,0,0,.55)',
      'stroke-width': wdt * 1.8, 'pointer-events': 'none',
    });
    const r = mk('rect', {
      ...box, 'data-role': 'guide', fill: 'none', stroke: '#FFFFFF', 'stroke-width': wdt,
      'stroke-dasharray': `${c.width / 34} ${c.width / 48}`, 'stroke-linecap': 'butt',
      'pointer-events': 'none',
    });
    svg.append(under, r); nodes.trimGuide = r; nodes.trimUnder = under;
  }
  /**
   * The face boundary, while the cutout layer is selected.
   *
   * drawGuides() already draws this box as the trim guide, but it says the same
   * thing on all four edges. Here each edge is drawn according to what it is
   * about to do: a solid bright line where the cutout stops at the face, and a
   * faint one where it is allowed to carry on into the wrap. So the question
   * "what will be trimmed" is answered by looking at the picture rather than by
   * reading the control.
   *
   * data-role="guide", like the others, so exportSVG strips it and no guide
   * ever reaches a print.
   */
  function drawFaceGuide() {
    ['faceGuide'].forEach((k) => {
      if (nodes[k]) { nodes[k].forEach((el) => el.remove()); nodes[k] = null; }
    });
    if (!bleedable(selected) || !bleeds(selected)) return;
    if (!T.size || !wrapIn()) return;           // nothing to trim without a wrap

    const g = geom();
    const f = faceBox(g.c, g);
    const wdt = Math.max(6, g.c.width / 260) / view.zoom;
    const line = (x1, y1, x2, y2, edge) => mk('line', {
      x1, y1, x2, y2, 'data-role': 'guide', 'pointer-events': 'none',
      stroke: cutoutClip[edge] === CLIP_TO_FACE ? '#00E5FF' : 'rgba(255,255,255,.28)',
      'stroke-width': cutoutClip[edge] === CLIP_TO_FACE ? wdt : wdt * 0.6,
      ...(cutoutClip[edge] === CLIP_TO_FACE
        ? {}
        : { 'stroke-dasharray': `${g.c.width / 60 / view.zoom} ${g.c.width / 60 / view.zoom}` }),
    });
    const els = [
      line(f.left, f.top, f.right, f.top, 'top'),
      line(f.right, f.top, f.right, f.bottom, 'right'),
      line(f.left, f.bottom, f.right, f.bottom, 'bottom'),
      line(f.left, f.top, f.left, f.bottom, 'left'),
    ];
    els.forEach((el) => svg.appendChild(el));
    nodes.faceGuide = els;
  }

  function showGuide() { $('guide').hidden = false; }
  $('help').addEventListener('click', showGuide);
  $('guideClose').addEventListener('click', () => {
    $('guide').hidden = true;
    try { localStorage.setItem('csc-guide-seen', '1'); } catch (e) { /* private mode */ }
  });
  /* Every template opens with an example so customers see a finished layout
     rather than empty frames. Anything they drop replaces it. */
  function seedDemo() {
    const put = () => {
      if (!T) return;
      const { img: dImg, href: dHref } = demoFor();
      T.panels.forEach((p) => {
        if (state.get(p.id) || !nodes[p.id]) return;
        state.set(p.id, {
          url: dHref, el: dImg, name: null, demo: true,
          natW: dImg.naturalWidth || 1600, natH: dImg.naturalHeight || 1600,
          zoom: 1, ox: 0, oy: 0, cut: false, tol: 34, feather: 2,
        });
        const n = nodes[p.id];
        n.img.setAttribute('href', dHref); n.img.setAttribute('opacity', 1);
        if (n.num) n.num.setAttribute('opacity', 0);
        if (n.plate) n.plate.setAttribute('opacity', 0);
        layout(p.id);
      });
      refresh();
    };
    const d = demoFor().img;
    if (d.complete && d.naturalWidth) put();
    else { d.addEventListener('load', put, { once: true }); setTimeout(put, 600); }
  }
  function sizeBoard() {
    const c = T.canvas;
    // scale the preview against the largest size on offer, so choosing a smaller
    // print actually looks smaller instead of always filling the stage
    let rel = 1;
    if (T.sizes && T.size) {
      const big = T.sizes.reduce((a, b) => (b.w * b.h > a.w * a.h ? b : a), T.sizes[0]);
      rel = Math.sqrt((T.size.w * T.size.h) / (big.w * big.h));
    }
    const { dx, dy } = geom();
    const extW = c.width + 2 * dx, extH = c.height + 2 * dy;
    // Size the board explicitly. Setting a width and a max-height together let the
    // browser clamp one without the other, which left the svg letterboxed inside.
    const stage = board.parentNode;
    /* The view controls sit UNDER the board now, in the same column, so the
       height they take is height the board cannot have. Measured rather than
       assumed, with a fallback for a headless run where nothing has a size. */
    const bar = $('viewZoom');
    const barH = bar ? (bar.offsetHeight || 34) + 8 : 0;
    const sw2 = (stage.clientWidth || 1000) - 52, sh = (stage.clientHeight || 700) - 52 - barH;
    const k = Math.min(sw2 / extW, sh / extH) * rel;
    board.style.aspectRatio = 'auto';
    board.style.maxWidth = 'none'; board.style.maxHeight = 'none';
    board.style.width = Math.max(40, Math.round(extW * k)) + 'px';
    board.style.height = Math.max(40, Math.round(extH * k)) + 'px';
  }
  window.addEventListener('resize', () => { if (T) sizeBoard(); });
  function buildSizes() {
    const sel = $('sizeSel'); sel.innerHTML = '';
    (T.sizes || []).forEach((s, i) => {
      const o = document.createElement('option'); o.value = i; o.textContent = s.label;
      if (s === T.size) o.selected = true; sel.appendChild(o);
    });
    sel.disabled = !T.sizes;
  }
  $('fmtSel').addEventListener('change', (e) => {
    fmt = e.target.value; rebuildKeepingImages();
    // multi-panel templates keep their selection through a rebuild but are not
    // re-synced by it, so the panel readout would otherwise show the old output
    if (selected && nodes[selected]) syncPanel();
  });
  $('sizeSel').addEventListener('change', (e) => {
    const s = T.sizes[+e.target.value]; T.size = s;
    if (T.resize) T.resize(s);              // icons rebuild their vector geometry
    rebuildKeepingImages();                 // every template re-fits to the new face
  });
  /* Rebuild the scene at the current size/format, putting the customer's images
     back where they were. */
  function rebuildKeepingImages() {
    /* A different sheet is a different thing to be looking at, so the
       magnifying glass comes off. Also the only honest answer: the pan is
       measured against a fit box that has just changed shape. syncViewUI here
       and not applyView: the viewBox is set below, once, after sizeBoard. */
    resetView(); syncViewUI();
    sizeBoard();
    svg.setAttribute('viewBox', viewBoxApplied());
    const keep = new Map(state); state = new Map();
    build(); rail();
    keep.forEach((v, k) => {
      if (nodes[k]) {
        state.set(k, v);
        const n = nodes[k];
        /* srcFor, not v.url: after a cutout has been chosen, v.url is the full
           picture, and changing print size would have quietly put it back
           while the toggle still said Cutout. */
        n.img.setAttribute('href', srcFor(v)); n.img.setAttribute('opacity', 1);
        applyPanelClip(k);
        if (n.num) n.num.setAttribute('opacity', 0);
        if (n.plate) n.plate.setAttribute('opacity', 0);
        n.hit.classList.add('filled'); layout(k);
        // build() threw the old nodes away, so a failed slot needs its flag
        // (and its dimmed artwork) put back on the new ones.
        if (v.uploadState && v.uploadState !== UPLOADED) n.img.setAttribute('opacity', 0.45);
        drawSlotFlag(k);
      }
    });
    seedDemo(); refresh();
    if (T.panels.length === 1) select(T.panels[0].id);
  }
  function build() {
    svg.textContent = ''; nodes = {};
    const c = T.canvas, defs = document.createElementNS(SVGNS, 'defs'); svg.appendChild(defs);
    const G = geom(), ex = Math.max(0, G.dx), ey = Math.max(0, G.dy);
    if (T.bg && T.bg.type === 'colour') {
      nodes.bgRect = mk('rect', { x: -ex, y: -ey, width: c.width + 2 * ex, height: c.height + 2 * ey, fill: bg, 'data-role': 'bg-colour' });
      svg.appendChild(nodes.bgRect);
    } else if (T.bg && T.bg.type === 'image') {
      /* The burst is composited from masks, not recoloured pixel by pixel, and
         the markup is built by the SAME function the print renderer uses --
         see scripts/cover-border.js. Parsed rather than hand-built with DOM
         calls so there is one description of the layering, not two.

         It still stretches over whatever padding and wrap the chosen face
         needs, because the rects and their masks share one box. */
      const markup = borderMarkup({
        x: -ex, y: -ey, width: c.width + 2 * ex, height: c.height + 2 * ey,
        colours: artColours, masks: BORDER_MASKS_SCREEN,
      });
      const parsed = new DOMParser().parseFromString(
        `<svg xmlns="${SVGNS}">${markup}</svg>`, 'image/svg+xml');
      nodes.border = document.importNode(parsed.documentElement.firstChild, true);
      nodes.borderRects = [...nodes.border.querySelectorAll('rect')];
      svg.appendChild(nodes.border);

      /* exportSVG puts the token back, so the scene that travels to the print
         renderer still says {{BACKGROUND}} and nothing downstream has to know
         the preview composited it locally. */
    }
    if (T.page) svg.appendChild(mk('rect', { x: T.page.x, y: T.page.y, width: T.page.w, height: T.page.h, fill: '#fff', stroke: '#000', 'stroke-width': 13 }));
    /* An icon on a canvas: the wrap is a flat colour and the picture stops at
       the face, rather than the picture being scaled up to cover the wrap too
       (which lost up to 40% of it round the sides). */
    const solidWrap = iconTK() && (ex > 0 || ey > 0);
    nodes.wrapRect = null;
    if (solidWrap) {
      nodes.wrapRect = mk('rect', {
        x: -ex, y: -ey, width: c.width + 2 * ex, height: c.height + 2 * ey,
        fill: wrapColour || WRAP_FALLBACK, 'data-role': 'wrap-colour',
      });
      svg.appendChild(nodes.wrapRect);
    }

    const EP = T.panels.map((p) => {
      const covers = p.x <= 0 && p.y <= 0 && p.width >= c.width && p.height >= c.height;
      return (covers && (ex > 0 || ey > 0) && !solidWrap)
        ? { ...p, x: -ex, y: -ey, width: c.width + 2 * ex, height: c.height + 2 * ey } : p;
    });
    EP.forEach((p, i) => {
      const cl = document.createElementNS(SVGNS, 'clipPath'); cl.id = 'clip-' + p.id;
      const clipShape = p.d
        ? mk('path', { d: p.d })
        : mk('rect', { x: p.x, y: p.y, width: p.width, height: p.height });
      cl.appendChild(clipShape);
      defs.appendChild(cl);
      const g = mk('g', { 'clip-path': `url(#clip-${p.id})` });
      const plate = p.d ? mk('path', { d: p.d, fill: '#fff' }) : mk('rect', { x: p.x, y: p.y, width: p.width, height: p.height, fill: T.bg ? 'none' : '#1A1A1A' });
      g.appendChild(plate);
      const img = mk('image', { opacity: 0, 'data-role': 'panel', 'data-panel': p.id });
      img.setAttribute('preserveAspectRatio', 'none');
      g.appendChild(img); svg.appendChild(g);
      let num = null;
      if (T.panels.length > 1) {
        /* Same treatment as the real text: an explicit baseline rather than an
           attribute iOS may ignore. This one is the grey number in an empty
           panel -- screen furniture that is hidden the moment a photo lands, so
           it never reaches a print -- but leaving one dominant-baseline behind
           is how the next person concludes the audit missed something. */
        num = mk('text', { x: p.x + p.width / 2, y: p.y + p.height / 2 + baselineEm('Chewy') * 190, 'text-anchor': 'middle', 'font-size': 190, 'font-weight': 800, fill: '#B9BCC2' });
        num.textContent = String(i + 1).padStart(2, '0'); svg.appendChild(num);
      }
      nodes[p.id] = { panel: p, img, num, index: i, plate, clip: clipShape };
    });
    if (T.vectorOutlines) EP.forEach((p) => {
      nodes[p.id].outline = mk('path', { d: p.d, fill: 'none', stroke: '#000', 'stroke-width': 9, 'stroke-linejoin': 'round' });
      svg.appendChild(nodes[p.id].outline);
    });
    if (T.overlay) {
      const F = T.furniture, k = F ? F.scale : 1;
      const fx = F ? F.cx : c.width / 2, fy = F ? F.cy : c.height / 2;
      const tx = F ? F.tx : c.width / 2, ty = F ? F.ty : c.height / 2;
      nodes.overlay = mk('image', {
        href: T.overlay, 'data-role': 'overlay',
        x: tx + (0 - fx) * k, y: ty + (0 - fy) * k, width: c.width * k, height: c.height * k,
      });
      svg.appendChild(nodes.overlay);
    }
    if (T.logo) {
      const L = T.logo;
      if (!L.href) L.href = DEFAULT_LOGO;
      nodes.logoPlate = mk('rect', { x: L.x, y: L.y, width: L.width, height: L.height, rx: 14, ry: 14, fill: 'none' });
      nodes.logo = mk('image', { href: L.href, x: L.x, y: L.y, width: L.width, height: L.height, 'data-role': 'logo' });
      nodes.logo.setAttribute('preserveAspectRatio', 'none');
      const lc = document.createElementNS(SVGNS, 'clipPath'); lc.id = 'logoClip';
      lc.appendChild(mk('rect', { x: L.x, y: L.y, width: L.width, height: L.height, rx: 14, ry: 14 }));
      defs.appendChild(lc);
      svg.append(nodes.logoPlate, nodes.logo);
      placeLogo();
    }
    if (T.layout) drawClassic();

    syncBoxFollowers();
    T.boxes.forEach((b) => {
      // the path data is in reference units, so it must be scaled as well as placed
      /* data-role so the view pan can tell a box from the scenery around
         it and leave its drag alone. */
      const g = mk('g', { transform: boxTransform(b), 'data-role': 'box' });
      const sh = mk('path', { d: b.shadow, fill: b.shadowColour });
      g.appendChild(sh);
      const fills = (b.fills || [{ d: b.fill, colour: b.fillColour }]).map((f) => {
        const el = mk('path', { d: f.d, fill: f.colour }); g.appendChild(el); return el;
      });
      svg.appendChild(g);
      nodes['b-' + b.id] = { g, sh, fl: fills[0], fills, box: b };
      let bd = null;
      g.addEventListener('pointerdown', (e) => {
        if (!moveMode) return; e.stopPropagation();
        g.setPointerCapture(e.pointerId);
        bd = {
          px: e.clientX, py: e.clientY, dx: b.dx, dy: b.dy,
          k: unitsPerPx(),
        };
      });
      g.addEventListener('pointermove', (e) => {
        if (!bd) return;
        const nx = bd.dx + (e.clientX - bd.px) * bd.k, ny = bd.dy + (e.clientY - bd.py) * bd.k;
        /* The step this move makes, which is what the others follow. Taken as a
           delta rather than by assigning each box the same dx: the boxes do not
           start level, and copying one's offset onto the other would snap them
           together the instant a linked drag began. A shared delta preserves
           whatever gap the design already has, exactly. */
        let sx = nx - b.dx, sy = ny - b.dy;
        /* An icon's boxes stop ICON_SAFE_MM inside the front face: never into
           the wrap. The boxes that move together stop together. */
        const safe = iconSafe();
        if (safe) ({ sx, sy } = clampShift(boxesLinked ? T.boxes : [b], sx, sy, safe));
        /* A box somebody has moved stays where they put it: the automatic
           placement leaves it alone from now on. */
        if (sx || sy) b.auto = false;
        /* The dragged box goes through the same mover as the ones following it,
           delta and all, rather than having its offset assigned here. An earlier
           cut set b.dx directly and then redrew it, which is correct for the box
           and silently drops "Move with box" for the words inside it -- the one
           thing that only happens on the box you are actually holding, so the
           one least likely to be noticed. */
        redrawBoxes(dragBoxes(T.boxes, T.text, b, sx, sy, boxesLinked));
        layoutAllText();
      });
      const bend = () => { bd = null; };
      g.addEventListener('pointerup', bend); g.addEventListener('pointercancel', bend);
    });

    T.text.forEach((f) => {
      const t = mk('text', {
        'text-anchor': 'middle', 'font-family': FONTOF(f.id),
        fill: f.colours[0], 'paint-order': 'stroke', 'stroke-linejoin': 'round', 'font-size': f.fontSize,
      });
      if (f.stroke) t.setAttribute('stroke', f.stroke);
      /* The Classic title's white outer outline: a copy of the title drawn
         first, in white, with a wider stroke. layoutText keeps it in step. */
      if (T.layout && f.id === 'title') {
        nodes['h-' + f.id] = mk('text', {
          'text-anchor': 'middle', 'font-family': FONTOF(f.id), 'data-role': 'title-halo',
          fill: '#FFFFFF', stroke: '#FFFFFF', 'paint-order': 'stroke', 'stroke-linejoin': 'round',
        });
        svg.appendChild(nodes['h-' + f.id]);
      }
      svg.appendChild(t); nodes['t-' + f.id] = t;
      wireMove(f);
    });

    EP.forEach((p) => {
      const hit = p.d ? mk('path', { d: p.d, fill: 'transparent' }) : mk('rect', { x: p.x, y: p.y, width: p.width, height: p.height, fill: 'transparent' });
      hit.classList.add('hit'); hit.tabIndex = 0; hit.setAttribute('role', 'button');
      const firstAbove = T.boxes.length ? nodes['b-' + T.boxes[0].id].g
        : (T.text.length ? nodes['t-' + T.text[0].id] : null);
      svg.insertBefore(hit, firstAbove);
      nodes[p.id].hit = hit; wire(p.id);
    });
    applyTint(); layoutAllText(); drawGuides(); drawFaceGuide();
    nodes.handles = null; drawHandles();   // build() discarded the old layer
  }
  /* ---------- the border: composited, not recoloured ---------- */
  /*
   * This used to classify every pixel of the burst into one of three bins and
   * repaint them, which could not help but destroy the antialiasing: a pixel
   * on the edge of a stroke is a BLEND of the stroke and the fill, and once
   * the fill changes there is no right value to give it. It also never reached
   * print -- exportSVG rewrites the background to {{BACKGROUND}} and the
   * renderer resolved that to the original file, so a colour chosen here was
   * shown in the preview and then quietly dropped on the way to the press.
   *
   * Now the colours are just three rect fills over three masks, and changing
   * one is setting an attribute. Same markup as the renderer builds.
   */
  let artColours = coverPaletteList();

  /**
   * Caption-box fills that follow the burst.
   *
   * A fill marked `follow: 'regionA'` (from "@regionA" in cover_boxes.json; see
   * ProductBuilder.astro) takes that burst region's current colour every time
   * the burst changes, so the box matches the artwork around it. The colour is
   * written into the fill and onto its path, so the exported scene -- which is
   * the proof and the print -- carries it as a plain fill: nothing downstream
   * resolves anything.
   *
   * Setting a region by hand in the Boxes panel drops its `follow`, and from
   * then on that region keeps the colour it was given.
   */
  /** A box's region fills as the snapshot and the recipe record them. */
  function boxFillsRecord(b) {
    return b.fills ? b.fills.map((f) => ({ colour: f.colour, ...(f.follow ? { follow: f.follow } : {}) })) : null;
  }
  /** Put recorded region fills back on a box; anything unrecorded is left as it is. */
  function restoreBoxFills(box, rec) {
    if (!box.fills || !Array.isArray(rec)) return;
    rec.forEach((r, i) => {
      const f = box.fills[i]; if (!f || !r) return;
      if (/^#[0-9a-f]{6}$/i.test(String(r.colour))) f.colour = r.colour;
      if (r.follow === 'regionA' || r.follow === 'regionB') f.follow = r.follow; else delete f.follow;
    });
  }

  function syncBoxFollowers() {
    if (!T || !T.boxes) return;
    const p = resolvePalette(artColours);
    T.boxes.forEach((b) => {
      (b.fills || []).forEach((f, i) => {
        if (!f.follow || !p[f.follow]) return;
        f.colour = p[f.follow];
        const n = nodes['b-' + b.id];
        if (n && n.fills[i]) n.fills[i].setAttribute('fill', f.colour);
        const ci = document.getElementById(`boxfill-${b.id}-${i}`);
        if (ci) ci.value = f.colour;
      });
    });
    syncTitle();
  }

  /* ---------- the cover title wears a caption box's colour ---------- */
  /** The cover title, on a layout cover; null elsewhere. */
  const coverTitle = () => (T && T.layout ? T.text.find((f) => f.id === 'title') || null : null);
  /** The caption boxes' two colours, [top box, bottom box], as drawn. */
  function captionPair() {
    const p = resolvePalette(artColours);
    const b = T && T.boxes && T.boxes[0];
    const of = (fill, fallback) => {
      if (!fill) return fallback;
      const c = String(fill.colour || '');
      return c.startsWith('@') ? (p[c.slice(1)] || fallback) : (c || fallback);
    };
    return b && b.fills && b.fills.length >= 2 ? [of(b.fills[0], p.regionA), of(b.fills[1], p.regionB)] : [p.regionA, p.regionB];
  }
  /**
   * The title on the box it follows ('top' or 'bottom'), with its black key
   * line: called whenever the burst or the box colours change. A title with
   * no box (a saved design whose title matched neither) keeps its colour.
   */
  function syncTitle() {
    const t = coverTitle(); if (!t || (t.follow !== 'top' && t.follow !== 'bottom')) return;
    const hex = captionPair()[t.follow === 'top' ? 0 : 1];
    if (!hex) return;
    if (t.colours[0] !== hex || t.stroke !== '#000000') {
      t.colours = [hex]; t.stroke = '#000000';
      if (nodes['t-title']) layoutText(t);
    }
    syncTitlePicker();
  }
  /** A saved design without a recorded box: the box its title colour matches, if any. */
  function deriveTitleFollow() {
    const t = coverTitle(); if (!t || t.follow !== 'derive') return;
    const [top, bottom] = captionPair().map((c) => String(c).toLowerCase());
    const c = String(t.colours[0] || '').toLowerCase();
    t.follow = c === bottom ? 'bottom' : c === top ? 'top' : null;
    syncTitlePicker();
  }
  function syncTitlePicker() {
    const t = coverTitle(); if (!t) return;
    const pair = captionPair();
    ['top', 'bottom'].forEach((box, i) => {
      const b = document.getElementById(`titlebox-${box}`); if (!b) return;
      b.style.background = pair[i];
      b.setAttribute('aria-pressed', String(t.follow === box));
    });
  }

  function repaintArt() {
    syncBoxFollowers();
    if (!nodes.borderRects) return;
    const p = resolvePalette(artColours);
    const fills = [p.regionA, p.regionB, p.line];
    nodes.borderRects.forEach((r, i) => { if (fills[i]) r.setAttribute('fill', fills[i]); });
  }

  function applyTint() {
    if (!(T.bg && T.bg.type === 'image')) return;
    repaintArt();
    buildArtPickers();
  }

  function buildArtPickers() {
    const box = $('artColours'); if (!box) return;
    box.innerHTML = '';
    /* Shown Line work, Left, Right; each picker edits its own place in
       artColours ([line, regionA, regionB]), whatever order it is shown in. */
    COVER_PALETTE_PICKERS.forEach(({ index: i, region, label }) => {
      if (i >= artColours.length) return;
      const ci = document.createElement('input'); ci.type = 'color'; ci.value = artColours[i];
      ci.className = 'b-colour'; ci.dataset.region = region;
      ci.title = label;
      const cap = document.createElement('span');
      cap.className = 'b-cap';
      cap.textContent = ci.title; box.appendChild(cap);
      const apply = () => { artColours[i] = ci.value; repaintArt(); };
      ci.addEventListener('input', apply); ci.addEventListener('change', apply);
      box.appendChild(ci);
    });
  }

  /* ---------- text: anchor, wrap, shrink ---------- */
  /* The two speech boxes overlap by design, so a box's usable area stops where
     the next one begins -- otherwise a wrapped second line lands underneath it. */
  function boxArea(b, boxes) {
    boxes = boxes || T.boxes;      // resize runs before T exists, so pass them in
    /* grownInner is the inner rect after a multi-line caption has stretched the
       box upward. With no growth it hands back b.inner unchanged, so every
       number below -- and therefore the auto-fit, and therefore the rendered
       font size -- is what it has always been for a design with no breaks. */
    const g = grownInner(b);
    const n = b.inner, top = g.top, left = b.x + (b.dx || 0) + n.x;
    const below = boxes.filter((o) => o !== b && (o.y + (o.dy || 0)) > (b.y + (b.dy || 0))).map((o) => o.y + (o.dy || 0));
    const limit = below.length ? Math.min(...below) - b.height * 0.06 : Infinity;
    const h = Math.max(g.height * 0.35, Math.min(g.height, limit - top));
    return { cx: left + n.w / 2, cy: top + h / 2, w: n.w, h };
  }

  /* ---------- how tall a box has to be for the breaks in it ---------- */

  /** The highest a box's top may climb: the artwork's safe margin, and on an
      icon never above the face's own (iconSafe). */
  const safeTop = () => Math.max((T.canvas ? T.canvas.height : 0) * BOX_SAFE_FRACTION,
    iconSafe() ? iconSafe().top : 0);
  /** Where an icon's caption boxes may go (print-geometry iconSafeRect); null off the icons. */
  function iconSafe() {
    return T && T.canvas && /^icon-/.test(TK || '') ? iconSafeRect(T.canvas) : null;
  }

  /**
   * Set b.grow for one box from the breaks in the fields that live in it.
   *
   * Slot-anchored fields are left out on purpose: a slot is a fixed sub-area of
   * the box with its own geometry, and stretching the whole box to suit one
   * slot would move every other slot in it.
   *
   * @returns {boolean} whether the value changed, so the caller can skip a redraw
   */
  function applyGrowth(b) {
    const mine = T.text.filter((f) => f.boxRef === b.id && !f.slot);
    const want = wantedGrowth(mine, MAX_TEXT_LINES);
    const grow = clampGrowth(want, b.y + (b.dy || 0), safeTop());
    const was = b.grow || 0;
    if (grow === was) return false;
    b.grow = grow;
    return true;
  }

  /** Grow every box that needs it, and redraw the ones that changed. */
  function growBoxes() {
    for (const b of T.boxes) {
      if (applyGrowth(b)) {
        const n = nodes['b-' + b.id];
        if (n) n.g.setAttribute('transform', boxTransform(b));
      }
    }
  }
  /* Where a text field sits when nobody has moved it.
     Its own centre for a fixed field, the middle of its slot or box for one
     that belongs to a caption box. Extracted because two things need it now:
     the first layout, and Recentre putting a moved field back. */
  function defaultPos(f) {
    if (f.badgeRef && T.movables) {
      const m = T.movables.badge, k = m.scale || 1;
      return { x: m.x + f.rel.x * k, y: m.y + f.rel.y * k };
    }
    if (!f.boxRef) return { x: f.cx, y: f.cy };
    const b = T.boxes.find((x) => x.id === f.boxRef);
    const s = f.slot && (b.slots || []).find((o) => o.id === f.slot);
    if (s) return { x: b.x + b.dx + s.x + s.w / 2, y: b.y + b.dy + s.y + s.h / 2 };
    const a = boxArea(b);
    return { x: a.cx, y: a.cy };
  }

  /** Put a field back on its default centre, undoing any Move text drag. */
  function recentreText(f) {
    f.pos = defaultPos(f); f.free = false;
    layoutText(f);
  }

  /** Write the transform for boxes whose offsets have just changed. */
  function redrawBoxes(moved) {
    for (const b of moved || []) {
      const n = nodes['b-' + b.id];
      if (n) n.g.setAttribute('transform', boxTransform(b));
    }
  }

  /** Put the boxes back -- as a pair while linked. See planRecentre. */
  function recentreBoxes() {
    redrawBoxes(applyRecentre(planRecentre(T.boxes, boxesLinked), T.text));
    layoutAllText();
  }

  function anchorOf(f) {
    if (f.boxRef) {
      const b = T.boxes.find((x) => x.id === f.boxRef);
      // a slot is an independent area inside a box; otherwise use the whole box
      const s = f.slot && (b.slots || []).find((o) => o.id === f.slot);
      if (s) return { cx: f.pos.x, cy: f.pos.y, w: s.w * 0.94, h: s.h * 0.94 };
      const a = boxArea(b);
      return { cx: f.pos.x, cy: f.pos.y, w: a.w * 0.82, h: a.h * 0.86 };
    }
    return { cx: f.pos.x, cy: f.pos.y, w: f.boxW, h: f.boxH };
  }
  function layoutText(f) {
    /* Before the anchor is taken, not after: the anchor is measured off the
       box, and a caption that has just gained a break needs the box to be the
       taller one by the time it is measured. Costs nothing when nothing
       changed -- applyGrowth returns false and no attribute is written. */
    if (f.boxRef && T.boxes) {
      const b = T.boxes.find((x) => x.id === f.boxRef);
      if (b && applyGrowth(b)) {
        const bn = nodes['b-' + b.id];
        if (bn) bn.g.setAttribute('transform', boxTransform(b));
      }
    }
    /* The new cover layout's fitted text: the date boxes and the caption
       lines go to their shapes (cover-text.js). */
    if (T.layout && (f.dateRole || (f.shapeFit && !f.free))) { layoutShaped(f); return; }
    const el = nodes['t-' + f.id], a = anchorOf(f);
    // Asking for bigger text means asking for a bigger element, so the allowance
    // scales too -- otherwise auto-fit immediately claws back whatever you added.
    const grow = f.sizeScale || 1;
    a.w *= grow; a.h *= grow;
    const shown = shownValue(f);
    let size = f.fontSize * grow, lines = [shown];
    const fam = FONTOF(f.id);
    const measure = (txt, s) => textWidth(txt, s, fam);
    /* The author's own breaks, decided once and outside the loop: they do not
       depend on the size, and re-splitting on every pass would be forty copies
       of the same answer. A value with no break gives [value], so the loop
       below runs exactly as it did before this feature. */
    const segs = splitLines(shown, MAX_TEXT_LINES);
    if (T.layout && f.fit) {
      /* One line, as large as fits between the 92 panel and the stamp with
         its ink, key line and slant (MASTHEAD_GAP clear of each). */
      lines = [String(shown).replace(/\s*\n\s*/g, ' ')];
      size = Math.min(size, fitLineToSpan({ text: lines[0], metrics: METRICS[fam] || METRICS.Chewy,
        span: f.fit.span, rot: f.rot || 0, key: f.fit.key, maxSize: size }));
    } else for (let pass = 0; pass < 40; pass++) {
      lines = linesFor(segs, f.wrap, (t) => wrap(t, size, a.w * 0.90, measure), MAX_TEXT_LINES);
      const tall = lines.length * size * LINE_HEIGHT > a.h;
      const wide = lines.some((l) => measure(l, size) > a.w * 0.92);
      if (!tall && !wide) break;
      size *= 0.94;
    }
    el.textContent = ''; el.setAttribute('font-size', size);
    el.style.fill = f.colours[0];
    el.style.stroke = f.stroke || 'none';
    el.style.strokeWidth = (f.stroke ? size * SR * 2 * (f.strokeScale || 1) : 0) + 'px';
    const lh = size * LINE_HEIGHT, top = a.cy - (lines.length - 1) * lh / 2;
    lines.forEach((ln, i) => {
      /* Explicit baseline, no dominant-baseline anywhere. See baselineEm. */
      const ink = f.inkCentre ? lineInk(ln, size, METRICS[fam] || METRICS.Chewy) : null;
      const ts = mk('tspan', { x: ink ? anchorForInk(ink, a.cx) : a.cx, y: top + i * lh + baselineEm(fam) * size });
      if (f.twoTone && lines.length === 1 && f.colours[1]) {
        const sp = ln.indexOf(' ');
        const a1 = mk('tspan', {}); a1.style.fill = f.colours[0]; a1.textContent = ln.slice(0, sp + 1);
        const a2 = mk('tspan', {}); a2.style.fill = f.colours[1]; a2.textContent = ln.slice(sp + 1);
        ts.append(a1, a2);
      } else { ts.style.fill = f.colours[0]; ts.textContent = ln; }
      el.appendChild(ts);
    });
    el.setAttribute('transform', `rotate(${-(f.rot || 0)} ${a.cx} ${a.cy})`);
    if (T.layout && (f.id === 'title' || f.nameLine) && nodes.barcode && !(T.movables.barcode.text)) drawBarcode();
    const halo = nodes['h-' + f.id];
    if (halo) {
      halo.textContent = '';
      halo.setAttribute('font-size', size);
      halo.setAttribute('stroke-width', size * (TITLE_OUTLINE.key + TITLE_OUTLINE.outer));
      halo.setAttribute('transform', el.getAttribute('transform'));
      for (const ts of el.children) {
        const h = mk('tspan', { x: ts.getAttribute('x'), y: ts.getAttribute('y') });
        h.textContent = ts.textContent;
        halo.appendChild(h);
      }
    }
    f.resolved = Math.round(size * 10) / 10; f.lines = lines.length;
  }
  /* ---------- the new cover layout's fitted text ---------- */
  /** What a field shows: the cover's name line and the icons' attribution as
      "– Name –", everything else as typed. The value itself is never changed. */
  const shownValue = (f) => (f.nameLine || f.dashes ? nameLine(f.value) : String(f.value ?? ''));
  /** A field the customer does not type: the day box shows the issue date's day. */
  const derivedField = (f) => !!(T && T.layout) && f.dateRole === 'day';
  /** Write lines already placed (cover-text.js) into a field's text element. */
  function setPlacedLines(f, size, lines) {
    const el = nodes['t-' + f.id]; if (!el) return;
    el.textContent = ''; el.setAttribute('font-size', size);
    el.removeAttribute('transform');
    el.style.fill = f.colours[0];
    el.style.stroke = f.stroke || 'none';
    el.style.strokeWidth = (f.stroke ? size * SR * 2 * (f.strokeScale || 1) : 0) + 'px';
    for (const ln of lines) {
      const ts = mk('tspan', { x: ln.x, y: ln.y });
      ts.style.fill = f.colours[0]; ts.textContent = ln.text;
      el.appendChild(ts);
    }
    f.resolved = Math.round(size * 10) / 10; f.lines = lines.length;
  }
  /** A caption box's inner shape on the canvas: fill 0 is the quote's, fill 1 the name's. */
  function boxShape(b, which) {
    const fill = (b.fills || [])[which === 'top' ? 0 : 1];
    if (!fill) return null;
    const k = b.scale || 1, x0 = b.x + (b.dx || 0), y0 = b.y + (b.dy || 0);
    return parsePoly(fill.d).map(([x, y]) => [x0 + x * k, y0 + y * k]);
  }
  function layoutShaped(f) {
    const M = METRICS.Chewy;
    if (f.dateRole) {
      /* One fit for both boxes, from the issue date: the day in the first, the
         month above the year in the second, all three one size. */
      const src = T.text.find((x) => x.dateRole === 'monthYear');
      const D = fitDate({
        parts: dateParts(src ? src.value : ''), box1: DATE_BOXES.day, box2: DATE_BOXES.monthYear, metrics: M,
        maxSize: DATE_SIZE * Math.min(1, (src && src.sizeScale) || 1),
      });
      for (const g of T.text) {
        if (!g.dateRole) continue;
        setPlacedLines(g, D.size, (g.dateRole === 'day' ? [D.day] : [D.month, D.year]).filter(Boolean));
      }
      if (nodes.barcode && !(T.movables.barcode.text)) drawBarcode();
      return;
    }
    const b = T.boxes.find((x) => x.id === f.boxRef);
    const poly = b && boxShape(b, f.shapeFit);
    const value = shownValue(f);
    const opts = { value, poly, metrics: M, maxLines: f.maxLines || 1, lineHeight: LINE_HEIGHT };
    let fit = poly ? fitCaption(opts) : null;
    /* A smaller size asked for is honoured; a bigger one could only touch the lines. */
    const want = f.sizeScale || 1;
    if (fit && want < 1) fit = fitCaption({ ...opts, maxSize: fit.size * want }) || fit;
    setPlacedLines(f, fit ? fit.size : f.fontSize, fit ? fit.lines : []);
    /* A customer's barcode is built from the name line: it follows the typing. */
    if (f.nameLine && nodes.barcode && !(T.movables.barcode.text)) drawBarcode();
  }
  function wrap(text, size, maxw, measure) {
    const words = text.split(/\s+/), lines = []; let cur = '';
    for (const w of words) {
      const t = cur ? cur + ' ' + w : w;
      if (cur && measure(t, size) > maxw) { lines.push(cur); cur = w; } else cur = t;
    }
    if (cur) lines.push(cur);
    return lines;
  }
  /* Boxes first, then text. Every box settles on its height before any field
     measures against one, so a two-line caption in a box that shares its space
     with another (boxArea's `limit`) sees the arrangement it will actually be
     laid out in rather than the one it started from. */
  function layoutAllText() { if (T.boxes) growBoxes(); T.text.forEach(layoutText); }
  function remeasure() { if (T) layoutAllText(); }
  try {
    if (document.fonts && typeof document.fonts.load === 'function') {
      Promise.all([document.fonts.load('160px Chewy'),
        document.fonts.load("160px 'Luckiest Guy'"), document.fonts.load('160px Bangers')])
        .then(remeasure).catch(remeasure);
    }
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(remeasure);
  } catch (e) { /* no font loading API */ }
  setTimeout(remeasure, 1200);            // last resort if the font events misfire

  /* ---------- moving text and boxes ---------- */
  function wireMove(f) {
    if (locked(f)) return;
    const el = nodes['t-' + f.id]; let d = null;
    el.addEventListener('pointerdown', (e) => {
      if (!moveMode) return; e.stopPropagation();
      el.setPointerCapture(e.pointerId);
      d = {
        px: e.clientX, py: e.clientY, ox: f.pos.x, oy: f.pos.y,
        k: unitsPerPx(),
      };
    });
    el.addEventListener('pointermove', (e) => {
      if (!d) return;
      f.pos.x = d.ox + (e.clientX - d.px) * d.k; f.pos.y = d.oy + (e.clientY - d.py) * d.k;
      /* A fitted caption line, once dragged, is laid out where it was put. */
      if (f.shapeFit) f.free = true;
      layoutText(f);
    });
    const end = () => { d = null; };
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
  }
  $('reposition').addEventListener('click', (e) => {
    moveMode = !moveMode; e.target.setAttribute('aria-pressed', moveMode);
    T.text.forEach((f) => { if (!locked(f)) nodes['t-' + f.id].classList.toggle('movable', moveMode); });
    T.boxes.forEach((b) => nodes['b-' + b.id].g.classList.toggle('movable', moveMode));
    ['badge', 'barcode'].forEach((k) => { if (nodes[k]) nodes[k].classList.toggle('movable', moveMode); });
    T.panels.forEach((p) => {
      if (!nodes[p.id].hit) return;
      /* In customise mode the panel never takes a pointer at all: there is
         nothing to drag, and leaving it clickable would offer a file chooser
         that ask() then refuses. */
      nodes[p.id].hit.style.pointerEvents = (moveMode || CUSTOMISE) ? 'none' : '';
    });
    drawHandles();   // the photo box would otherwise sit over the text being moved
    drawGuides();    // and an icon shows where its boxes have to stay
  });

  /* ---------- the Classic cover's pieces ---------- */
  /**
   * The masthead bar (vector), the 92 panel, the stamp and its fixed logo,
   * then the two movable pieces. Drawn in that order, after the art: the
   * cut-out goes under all of it.
   */
  function drawClassic() {
    /* The bar, then the 92 panel's run up to the top, both vector. */
    /* Through the fold clip: both stop at the front face plus 3 mm at this size. */
    const g = geom();
    const parsed = new DOMParser().parseFromString(`<svg xmlns="${SVGNS}">${foldClipMarkup(g.c, g)}${barMarkup()}${panelExtensionMarkup()}</svg>`, 'image/svg+xml');
    for (const el of [...parsed.documentElement.childNodes]) svg.appendChild(document.importNode(el, true));
    const part = (name, r, parent = svg) => {
      const im = mk('image', {
        href: PART_HREF(name), x: r.x, y: r.y, width: r.w, height: r.h,
        'data-role': 'part', 'data-part': name, preserveAspectRatio: 'none',
      });
      parent.appendChild(im);
      return im;
    };
    part('panel', PANEL_RECT);
    part('stamp', STAMP_RECT);
    part('logo-stamp', LOGO_RECT);
    nodes.badge = mk('g', { 'data-role': 'badge' });
    part('badge', { x: 0, y: 0, w: BADGE.w, h: BADGE.h }, nodes.badge);
    nodes.barcode = mk('g', { 'data-role': 'barcode' });
    svg.append(nodes.badge, nodes.barcode);
    drawBarcode();
    placeMovables();
    wireMovable('badge'); wireMovable('barcode');
  }

  /* The barcode's own layout inside its white box (441 x 756): the DIRECT
     EDITION wording on the left, the printed text beside it, the bars filling
     the rest. Read bottom to top like the wording. */
  const BARCODE_LAYOUT = Object.freeze({
    label: { x: 64, y: (BARCODE.h - PART_SOURCE['barcode-label'].h) / 2, w: PART_SOURCE['barcode-label'].w, h: PART_SOURCE['barcode-label'].h },
    caption: { x: 150, size: 36, family: 'Chewy' },
    bars: { x: 186, y: 24, w: 231, h: BARCODE.h - 48 },
  });
  /**
   * What the barcode says. The sheet's text when it gave one (studio and
   * compose); otherwise, on a customer's cover (the customer builder and
   * customise), CSC-<the name line>-<issue date> -- most keep the title
   * KA-POW!, so the title alone would give nearly every personalised cover the
   * same barcode -- and the title only when the name line is empty; in the
   * studio CSC-<title>-<issue date>. A design opened from a saved recipe keeps
   * the barcode it was saved with until its name, title or date is changed.
   */
  /* What a customer's barcode is built from: their name line, unless it is
     empty or still the placeholder -- then the title and the design's short
     random code, so two untouched covers do not share a barcode. The studio
     goes on using the title alone. */
  function barcodeBasis() {
    const val = (id) => ((T.text.find((f) => f.id === id) || {}).value || '');
    let name = MODE === 'studio' ? '' : barcodeName((T.text.find((f) => f.nameLine) || {}).value || '');
    if (name === barcodeName(NAME_PLACEHOLDER)) name = '';
    const m = T.movables && T.movables.barcode;
    const tag = MODE !== 'studio' && !name && m && isBarcodeTag(m.tag) ? m.tag : '';
    return { core: name || val('title'), date: val('issue-date'), tag };
  }
  function basisKey(b) { return `${b.core}|${b.date}|${b.tag}`; }
  function barcodeValue() {
    const m = T.movables && T.movables.barcode;
    if (m && m.text && cleanB(m.text)) return cleanB(m.text);
    const b = barcodeBasis();
    if (m && m.saved && m.saved.basis === basisKey(b)) return m.saved.encoded;
    return barcodeText(b.core, b.date, b.tag);
  }
  function drawBarcode() {
    if (!nodes.barcode) return;
    const { markup } = barcodeMarkup({
      text: barcodeValue(), w: BARCODE.w, h: BARCODE.h,
      labelHref: PART_HREF('barcode-label'), label: BARCODE_LAYOUT.label,
      bars: BARCODE_LAYOUT.bars, caption: BARCODE_LAYOUT.caption,
    });
    const parsed = new DOMParser().parseFromString(`<svg xmlns="${SVGNS}">${markup}</svg>`, 'image/svg+xml');
    nodes.barcode.textContent = '';
    for (const el of [...parsed.documentElement.childNodes]) nodes.barcode.appendChild(document.importNode(el, true));
  }

  /** Put the badge and the barcode where T.movables says, and the badge's words with the badge. */
  function placeMovables() {
    const M = T.movables; if (!M) return;
    if (nodes.badge) nodes.badge.setAttribute('transform', `translate(${M.badge.x} ${M.badge.y}) scale(${M.badge.scale || 1})`);
    if (nodes.barcode) nodes.barcode.setAttribute('transform', `translate(${M.barcode.x} ${M.barcode.y})`);
    syncBadgeFields();
    syncBadgeSize();
  }

  /* The studio's badge size control: 60-125%, next to the drag. Studio only --
     a customer's badge stays automatic and draggable. A size set here is a
     placement by hand (the badge stops placing itself), grows or shrinks about
     the badge's centre, and is clamped whole inside the safe margin. */
  /* Looked up when used, not held in consts: load() runs this before the
     lines below have been reached. */
  function syncBadgeSize() {
    const badgeSizeBox = $('badgeSize'), badgeScaleIn = $('badgeScale'), badgePct = $('badgePct');
    if (MODE !== 'studio' || !badgeSizeBox) return;
    const on = !!(T && T.layout && T.movables);
    badgeSizeBox.hidden = !on;
    if (!on) return;
    const pct = Math.round((T.movables.badge.scale || 1) * 100);
    badgeScaleIn.value = String(pct); badgePct.textContent = `${pct}%`;
  }
  function setBadgeScale(scale) {
    const m = T && T.layout && T.movables && T.movables.badge;
    if (!m) return null;
    const k = m.scale || 1, cx = m.x + BADGE.w * k / 2, cy = m.y + BADGE.h * k / 2;
    const s = Math.min(BADGE.handMax, Math.max(BADGE.handMin, scale));
    Object.assign(m, clampBadge({ x: cx - BADGE.w * s / 2, y: cy - BADGE.h * s / 2, scale: s }), { auto: false });
    placeMovables();
    return m.scale;
  }
  if (MODE === 'studio' && $('badgeSize')) {
    const badgeScaleIn = $('badgeScale');
    badgeScaleIn.min = String(Math.round(BADGE.handMin * 100)); badgeScaleIn.max = String(Math.round(BADGE.handMax * 100));
    badgeScaleIn.addEventListener('input', () => setBadgeScale(Number(badgeScaleIn.value) / 100));
    badgeScaleIn.addEventListener('change', () => refresh());
    const step = (d) => () => {
      if (!T || !T.movables) return;
      setBadgeScale(Math.round(((T.movables.badge.scale || 1) + d) * 100) / 100); refresh();
    };
    $('badgeSmaller').addEventListener('click', step(-0.05));
    $('badgeBigger').addEventListener('click', step(0.05));
  }
  /** LAUNCH and the price ride the badge: their place and size follow its move and scale. */
  function syncBadgeFields() {
    const M = T.movables; if (!M) return;
    const k = M.badge.scale || 1;
    T.text.forEach((f) => {
      if (!f.badgeRef) return;
      f.fontSize = f.baseSize * k; f.boxW = f.baseW * k; f.boxH = f.baseH * k;
      f.pos = defaultPos(f);
      if (nodes['t-' + f.id]) layoutText(f);
    });
  }

  /** Drag a movable piece in Move mode. A dragged piece stops moving by itself. */
  function wireMovable(id) {
    const g = nodes[id]; if (!g) return;
    g.classList.toggle('movable', moveMode);
    let d = null;
    g.addEventListener('pointerdown', (e) => {
      if (!moveMode) return; e.stopPropagation();
      g.setPointerCapture(e.pointerId);
      const m = T.movables[id];
      d = { px: e.clientX, py: e.clientY, x: m.x, y: m.y, k: unitsPerPx() };
    });
    g.addEventListener('pointermove', (e) => {
      if (!d) return;
      const m = T.movables[id];
      m.x = d.x + (e.clientX - d.px) * d.k; m.y = d.y + (e.clientY - d.py) * d.k;
      /* The badge is kept whole inside the safe margin, whatever its size. */
      if (id === 'badge') Object.assign(m, clampBadge(m));
      m.auto = false;
      placeMovables();
    });
    const end = () => { if (d) { d = null; refresh(); } };
    g.addEventListener('pointerup', end); g.addEventListener('pointercancel', end);
  }

  /**
   * The Classic cover's automatic placement: the cut-out sized and placed
   * under the title, and the badge, caption box and barcode moved off the
   * face (cover-furniture.js planCover). Pieces somebody has dragged stay
   * where they are and are treated as obstacles.
   *
   * @param {object} [opts]
   * @param {Array}   [opts.faces]      face boxes in the image's own pixels (the studio's detector);
   *                                     without them the face is estimated from the cut-out's shape
   * @param {boolean} [opts.art=true]   place the art as well, or leave it where it is
   * @param {object}  [opts.overrides]  { badge: {x, y, scale}, caption: {x, y}, barcode: {x, y} }
   * @returns {object|null} what was decided, or null where there is nothing to place
   */
  /* What the studio's batch hook last told the placement -- the detector's
     faces and the sheet's overrides -- so a later "Take colours from photo"
     places against the same faces rather than an estimate. A new photo
     forgets them. */
  let coverHints = null;
  /** The pieces somebody has dragged: placed where they are, as obstacles. */
  function keptFurniture(overrides) {
    const keep = {}, capBox = T.boxes[0];
    if (T.movables.badge.auto === false && !overrides.badge) keep.badge = { ...T.movables.badge };
    if (T.movables.barcode.auto === false && !overrides.barcode) keep.barcode = { x: T.movables.barcode.x, y: T.movables.barcode.y };
    if (capBox && capBox.auto === false && !overrides.caption) keep.caption = { x: capBox.x + capBox.dx, y: capBox.y + capBox.dy };
    return keep;
  }
  /** Move the badge, the barcode and the caption box to where the placement put them. */
  function applyFurniture(F, overrides) {
    const capBox = T.boxes[0];
    /* Whole units, as the recipe records them: what is saved is what is shown,
       and a design reopened comes back exactly. */
    const R = Math.round, sc = (v) => +(v || 1).toFixed(3);
    if (F.badge && !F.badge.kept) Object.assign(T.movables.badge, { x: R(F.badge.x), y: R(F.badge.y), scale: sc(F.badge.scale) }, overrides.badge ? { auto: false } : {});
    if (F.barcode && !F.barcode.kept) Object.assign(T.movables.barcode, { x: R(F.barcode.x), y: R(F.barcode.y) }, overrides.barcode ? { auto: false } : {});
    if (capBox && F.caption && !F.caption.kept) {
      capBox.dx = R(F.caption.x) - capBox.x; capBox.dy = R(F.caption.y) - capBox.y;
      if (overrides.caption) capBox.auto = false;
      redrawBoxes([capBox]);
    }
    placeMovables();
    layoutAllText();
    refresh();
  }
  /** The full-bleed cover's panel, when it holds a picture somebody placed. */
  const pictureCover = (id) => !!(T && T.layout === FULLBLEED_LAYOUT) && id === T.panels[0].id;

  /**
   * The full-bleed cover's automatic placement: the picture over the whole
   * panel with the face below the title (cover-furniture.js placePicture),
   * the badge, caption box and barcode off the face, and -- unless
   * opts.colours is false -- the caption boxes coloured from the picture's
   * two vivid colours (the title follows its box). Without faces (the customer
   * builder has no detector) the picture is centred and the furniture keeps
   * to its corners.
   */
  function autoPlacePicture(opts = {}) {
    const id = T.panels[0].id, s = state.get(id), n = nodes[id];
    if (opts.faces || opts.overrides) coverHints = { faces: opts.faces || null, overrides: opts.overrides || null, slug: opts.slug || null };
    const overrides = opts.overrides || (coverHints && coverHints.overrides) || {};
    const keep = keptFurniture(overrides);
    const titlePoly = titleOutline();
    let decided;
    if (s && !s.demo && s.el && n) {
      const faces = Array.isArray(opts.faces) ? opts.faces
        : (coverHints && Array.isArray(coverHints.faces) ? coverHints.faces : []);
      const tb = titleBottomFn(titlePoly);
      const artFixed = opts.art === false ? imageRect(id) : null;
      decided = planPicture({
        art: { natW: s.natW, natH: s.natH, faces, panel: n.panel, titleBottomOver: tb.over },
        titlePoly, overrides, keep, artFixed,
      });
      if (!artFixed && decided.art) setArtRect(id, decided.art);
      if (opts.colours !== false) pictureColours(s);
    } else {
      decided = { art: null, furniture: placeFurniture({ grid: null, zones: [], titlePoly, overrides, keep }), adjusted: null };
    }
    applyFurniture(decided.furniture, overrides);
    return decided;
  }
  /**
   * The full-bleed picture's two vivid colours, as the icons pick theirs
   * (cover-colours.js pictureCaptionColours: the strongest vivid hue, then the
   * strongest at least 40 degrees from it; greys, near-whites and near-blacks
   * never vote), or a CSC palette pair by slug when it has no two. The caption
   * boxes follow them (regions A and B, as they follow the burst on the
   * Classic cover), a pale picture colour darkened (hue kept) just until
   * white caption text reaches 3:1; the title follows its box (syncTitle).
   * Returns the pair, or null when the picture cannot be read.
   */
  let lastPictureColours = null;
  function pictureColours(s) {
    if (!s || !s.el) return null;
    const k = Math.min(1, 256 / Math.max(s.natW || 1, s.natH || 1));
    const w = Math.max(1, Math.round((s.natW || 256) * k)), h = Math.max(1, Math.round((s.natH || 256) * k));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true });
    if (!g) return null;
    g.drawImage(s.el, 0, 0, w, h);
    let px; try { px = g.getImageData(0, 0, w, h).data; } catch (e) { return null; }
    const slug = (coverHints && coverHints.slug) || (T.text.find((f) => f.id === 'title') || {}).value || '';
    const got = pictureCaptionColours(px, w, h, slug);
    lastPictureColours = got;
    const pair = got.colours;
    artColours[1] = pair[0]; artColours[2] = pair[1];
    repaintArt();                    // the boxes, and the title on its box (syncTitle)
    return pair;
  }

  /* Set while a saved design is being opened: its furniture is where it was
     saved, and the artwork arriving must not place it again. */
  let holdPlacement = false;
  function autoPlaceCover(opts = {}) {
    if (!T || !T.layout || holdPlacement) return null;
    if (!T.classic) return autoPlacePicture(opts);
    const id = CUTOUT_PANEL_OF_COVER;
    const s = state.get(id);
    if (opts.faces || opts.overrides) coverHints = { faces: opts.faces || null, overrides: opts.overrides || null };
    const overrides = opts.overrides || (coverHints && coverHints.overrides) || {};
    const keep = keptFurniture(overrides);
    const titlePoly = titleOutline();
    let decided = null;
    if (s && !s.demo && bleeds(id) && s.el) {
      const el = (variantOf(s) === 'cutout' && s.cutoutEl) ? s.cutoutEl : s.el;
      /* The alpha, small: 160 columns is plenty to find a head and to score a box. */
      const cols = 160, rows = Math.max(1, Math.round(cols * s.natH / s.natW));
      const cv = document.createElement('canvas'); cv.width = cols; cv.height = rows;
      const g = cv.getContext('2d', { willReadFrequently: true });
      g.drawImage(el, 0, 0, cols, rows);
      const px = g.getImageData(0, 0, cols, rows).data;
      const alpha = new Uint8Array(cols * rows);
      for (let i = 0; i < alpha.length; i++) alpha[i] = px[i * 4 + 3];
      const bounds = scaleBounds(alphaBounds(px, cols, rows), s.natW / cols, s.natH / rows);
      let faces = Array.isArray(opts.faces) ? opts.faces
        : (coverHints && Array.isArray(coverHints.faces) ? coverHints.faces : null);
      if (!faces) {
        const est = estimateFace({ data: alpha, cols, rows });
        faces = est ? [{ x: est.x * s.natW / cols, y: est.y * s.natH / rows, w: est.w * s.natW / cols, h: est.h * s.natW / cols }] : [];
      }
      const cut = cutEdgesOf(alpha, cols, rows, s.natW);
      const bar = barPolygons();
      const tb = titleBottomFn(titlePoly);
      const hiddenBelow = (x0, x1) => {
        let lim = Infinity;
        for (let x = x0; x <= x1 + 1e-6; x += 20) lim = Math.min(lim, Math.max(bar.bottomAt(x), tb.at(x)));
        return Number.isFinite(lim) ? lim : bar.bottomAt(0);
      };
      const cell = FURNITURE_STEP, gc = Math.ceil(T.canvas.width / cell), gr = Math.ceil(T.canvas.height / cell);
      const gridFor = (r) => {
        const data = new Uint8Array(gc * gr);
        for (let Y = 0; Y < gr; Y++) {
          const v = Math.floor(((Y + 0.5) * cell - r.y) / r.h * rows);
          if (v < 0 || v >= rows) continue;
          for (let X = 0; X < gc; X++) {
            const u = Math.floor(((X + 0.5) * cell - r.x) / r.w * cols);
            if (u >= 0 && u < cols) data[Y * gc + X] = alpha[v * cols + u];
          }
        }
        return gridOf(data, cell, T.canvas);
      };
      const artFixed = opts.art === false ? imageRect(id) : null;
      decided = planCover({
        art: {
          natW: s.natW, natH: s.natH, bounds, faces,
          titleBottom: tb.over(0, T.canvas.width), titleBottomOver: tb.over, cut, hiddenBelow,
        },
        gridFor, titlePoly, overrides, keep, artFixed,
      });
      if (!artFixed && decided.art) setArtRect(id, decided.art);
    } else {
      /* No cut-out to work round (the empty template, a full picture): the
         furniture still keeps clear of the title and the masthead. */
      decided = { art: null, furniture: placeFurniture({ grid: null, zones: [], titlePoly, overrides, keep }), adjusted: null };
    }
    applyFurniture(decided.furniture, overrides);
    return decided;
  }

  /** The title's drawn outline, outer outline included, as four points in canvas units. */
  function titleOutline() {
    const f = T.text.find((x) => x.id === 'title');
    if (!f) return null;
    const fam = FONTOF('title'), size = f.resolved || f.fontSize;
    const lines = (nodes['t-title'] ? [...nodes['t-title'].children].map((t) => t.textContent) : [f.value]).filter(Boolean);
    if (!lines.length) return null;
    const w = Math.max(...lines.map((l) => textWidth(l, size, fam)));
    const pad = size * (TITLE_OUTLINE.key + TITLE_OUTLINE.outer) / 2;
    const a = anchorOf(f), lh = size * LINE_HEIGHT;
    const capEm = fam === TITLE.font ? TITLE.capEm : 0.72;
    const firstBase = a.cy - (lines.length - 1) * lh / 2 + baselineEm(fam) * size;
    const top = firstBase - capEm * size - pad, bottom = firstBase + (lines.length - 1) * lh + pad;
    const x0 = a.cx - w / 2 - pad, x1 = a.cx + w / 2 + pad;
    const r = -(f.rot || 0) * Math.PI / 180, c = Math.cos(r), sn = Math.sin(r);
    const pt = (x, y) => ({ x: a.cx + (x - a.cx) * c - (y - a.cy) * sn, y: a.cy + (x - a.cx) * sn + (y - a.cy) * c });
    return [pt(x0, top), pt(x1, top), pt(x1, bottom), pt(x0, bottom)];
  }
  /** The title outline's lower edge: at(x), and the lowest point over a span. */
  function titleBottomFn(poly) {
    if (!poly) return { at: () => -Infinity, over: () => 0 };
    const a = poly[3], b = poly[2];
    const at = (x) => (x < a.x || x > b.x ? -Infinity : a.y + (x - a.x) * (b.y - a.y) / (b.x - a.x));
    const over = (x0, x1) => {
      const lo = Math.max(x0, a.x), hi = Math.min(x1, b.x);
      return hi < lo ? 0 : Math.max(at(lo), at(hi));
    };
    return { at, over };
  }
  /** Which edges the photo cuts the subject at, and where along the top (image pixels). */
  function cutEdgesOf(alpha, cols, rows, natW) {
    const on = (x, y) => alpha[y * cols + x] >= 128;
    const share = (fn, n) => { let c = 0; for (let i = 0; i < n; i++) if (fn(i)) c++; return c / n; };
    let t0 = cols, t1 = -1;
    for (let x = 0; x < cols; x++) if (on(x, 0)) { t0 = Math.min(t0, x); t1 = Math.max(t1, x); }
    return {
      top: share((x) => on(x, 0), cols) >= 0.01,
      bottom: share((x) => on(x, rows - 1), cols) >= 0.01,
      left: share((y) => on(0, y), rows) >= 0.01,
      right: share((y) => on(cols - 1, y), rows) >= 0.01,
      topSpan: t1 >= 0 ? [t0 * natW / cols, (t1 + 1) * natW / cols] : null,
    };
  }
  /** Put the drawn image at a rect, in canvas units, through the slot's own zoom and offsets. */
  function setArtRect(id, r) {
    const s = state.get(id), n = nodes[id]; if (!s || !n) return;
    const p = n.panel, base = Math.max(p.width / s.natW, p.height / s.natH);
    s.zoom = r.w / (s.natW * base);
    s.ox = r.x - p.x - (p.width - r.w) / 2;
    s.oy = r.y - p.y - (p.height - s.natH * base * s.zoom) / 2;
    layout(id);
    if (selected === id) syncPanel();
  }

  /* ---------- logo: exact fit, no letterboxing ---------- */
  function placeLogo() {
    const L = T.logo; if (!L || !nodes.logo) return;
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      const g = c.getContext('2d', { willReadFrequently: true });
      if (!g) { sizeLogo(img.naturalWidth, img.naturalHeight, L.href, null); return; }
      g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height), px = d.data;
      let transparent = false;
      for (let i = 3; i < px.length; i += 4) { if (px[i] < 250) { transparent = true; break; } }
      const j0 = 0, corner = [px[j0], px[j0 + 1], px[j0 + 2]];

      // A transparent logo is trimmed to its ink. An opaque one keeps its own
      // background -- cropping that away would strand light artwork on white.
      let x0 = 0, y0 = 0, x1 = c.width - 1, y1 = c.height - 1;
      if (transparent) {
        x0 = c.width; y0 = c.height; x1 = 0; y1 = 0;
        for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
          if (px[(y * c.width + x) * 4 + 3] > 12) {
            if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y;
          }
        }
        if (x1 < x0 || y1 < y0) { x0 = 0; y0 = 0; x1 = c.width - 1; y1 = c.height - 1; }
      }
      const w = x1 - x0 + 1, h = y1 - y0 + 1;
      let href = L.href;
      if (transparent && (w !== c.width || h !== c.height)) {
        const t = document.createElement('canvas'); t.width = w; t.height = h;
        t.getContext('2d').drawImage(c, x0, y0, w, h, 0, 0, w, h);
        href = t.toDataURL('image/png');
      }
      L.bgColour = transparent ? null
        : '#' + corner.map((v) => v.toString(16).padStart(2, '0')).join('');
      sizeLogo(w, h, href, L.bgColour);
    };
    img.onerror = () => {};
    img.src = L.href;
  }
  function sizeLogo(w, h, href, bgColour) {
    const L = T.logo;
    const k = (L.fillPlate && L.bgColour) ? Math.max(L.width / w, L.height / h)
      : Math.min(L.width / w, L.height / h);
    const w2 = Math.round(w * k), h2 = Math.round(h * k);
    const x = Math.round(L.x + (L.width - w2) / 2), y = Math.round(L.y + (L.height - h2) / 2);
    nodes.logo.setAttribute('href', href);
    nodes.logo.setAttribute('clip-path', L.fillPlate && L.bgColour ? 'url(#logoClip)' : 'none');
    nodes.logo.setAttribute('x', x); nodes.logo.setAttribute('y', y);
    nodes.logo.setAttribute('width', w2); nodes.logo.setAttribute('height', h2);
    nodes.logoPlate.setAttribute('fill', L.fillPlate && bgColour ? bgColour : 'none');
    L.fitted = [x, y, w2, h2];
  }

  /* ---------- background removal ---------- */
  function cutout(el, tol, feather) {
    if (!document.createElement('canvas').getContext('2d')) return el.src;
    const long = Math.max(el.naturalWidth, el.naturalHeight), k = Math.min(1, 1400 / long);
    const w = Math.round(el.naturalWidth * k), h = Math.round(el.naturalHeight * k);
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.drawImage(el, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h), px = d.data;
    let r = 0, gr = 0, b = 0, n = 0;
    const edge = [];
    for (let x = 0; x < w; x++) { edge.push([x, 0], [x, h - 1]); }
    for (let y = 0; y < h; y++) { edge.push([0, y], [w - 1, y]); }
    edge.forEach(([x, y]) => { const i = (y * w + x) * 4; r += px[i]; gr += px[i + 1]; b += px[i + 2]; n++; });
    r /= n; gr /= n; b /= n;
    const lim = tol * tol * 3, seen = new Uint8Array(w * h), q = [];
    edge.forEach(([x, y]) => { const p = y * w + x; if (!seen[p]) { seen[p] = 1; q.push(p); } });
    const near = (p) => {
      const i = p * 4, dr = px[i] - r, dg = px[i + 1] - gr, db = px[i + 2] - b;
      return dr * dr + dg * dg + db * db <= lim;
    };
    const out = new Uint8Array(w * h);
    while (q.length) {
      const p = q.pop(); if (!near(p)) continue;
      out[p] = 1;
      const x = p % w, y = (p / w) | 0;
      if (x > 0 && !seen[p - 1]) { seen[p - 1] = 1; q.push(p - 1); }
      if (x < w - 1 && !seen[p + 1]) { seen[p + 1] = 1; q.push(p + 1); }
      if (y > 0 && !seen[p - w]) { seen[p - w] = 1; q.push(p - w); }
      if (y < h - 1 && !seen[p + w]) { seen[p + w] = 1; q.push(p + w); }
    }
    const alpha = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) alpha[i] = out[i] ? 0 : 255;
    for (let pass = 0; pass < feather; pass++) {
      const cp = Float32Array.from(alpha);
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        alpha[i] = (cp[i] + cp[i - 1] + cp[i + 1] + cp[i - w] + cp[i + w]) / 5;
      }
    }
    for (let i = 0; i < w * h; i++) px[i * 4 + 3] = alpha[i];
    g.putImageData(d, 0, 0);
    return cv.toDataURL('image/png');
  }
  /* One place decides which bitmap a panel shows, because three did and they
     disagreed. The server cutout outranks the manual chroma cut -- they are two
     answers to the same question, and the manual sliders are hidden wherever
     the server cutout is on offer, so in practice only one is ever set. */
  const srcFor = (s) =>
    (s.variant === 'cutout' && s.cutoutUrl) ? s.cutoutUrl
      : (s.cut && s.cutUrl) ? s.cutUrl
        : s.url;

  function applyCut(id) {
    const s = state.get(id); if (!s) return;
    const n = nodes[id];
    if (!s.cut) { n.img.setAttribute('href', srcFor(s)); return; }
    const key = s.tol + '/' + s.feather;
    if (s.cutKey !== key) { s.cutUrl = cutout(s.el, s.tol, s.feather); s.cutKey = key; }
    n.img.setAttribute('href', srcFor(s));
  }

  /* ---------- images ---------- */
  /* Where the placed image actually sits, in canvas units, INCLUDING the parts
     outside the panel's clip. layout() computes this to position the <image>;
     the handles need the same numbers to draw a box round it and to scale it
     about a fixed corner, so it is worked out in one place and used by both. */
  function imageRect(id) {
    const n = nodes[id], s = state.get(id);
    if (!n || !s) return null;
    const p = n.panel;
    const base = Math.max(p.width / s.natW, p.height / s.natH);
    const dw = s.natW * base * s.zoom, dh = s.natH * base * s.zoom;
    return { x: p.x + (p.width - dw) / 2 + s.ox, y: p.y + (p.height - dh) / 2 + s.oy, w: dw, h: dh, base };
  }

  /* Scale a slot to `zoom` while holding one point of the image still.

     ax/ay is the point to hold, in canvas units; fx/fy say where it sits in the
     image as a fraction (0,0 is the top-left corner, 1,1 the bottom-right).
     Dragging the bottom-right handle holds the top-left corner, so fx=fy=0;
     a pinch holds the midpoint between the fingers, so fx/fy are wherever that
     landed. Rearranged from layout()'s own positioning:

       x = p.x + (p.width - dw) / 2 + ox   and   ax = x + fx * dw

     Panning is still clamped by layout(), so the held point can drift when the
     image would otherwise leave a gap -- which is the older promise, and the
     more important one. */
  function zoomAbout(id, zoom, ax, ay, fx, fy) {
    const s = state.get(id), n = nodes[id];
    if (!s || !n) return;
    const p = n.panel;
    s.zoom = Math.max(minZoomFor(id), Math.min(maxZoomFor(id), zoom));
    const r = imageRect(id);
    s.ox = ax - fx * r.w - p.x - (p.width - r.w) / 2;
    s.oy = ay - fy * r.h - p.y - (p.height - r.h) / 2;
    layout(id);
    if (selected === id) syncPanel();
  }

  function layout(id) {
    const { panel: p, img } = nodes[id], s = state.get(id); if (!s) return;
    // Everything fills its panel, examples included. The example graphic keeps its
    // message small and central so even the widest panel cannot clip it.
    const base = Math.max(p.width / s.natW, p.height / s.natH);
    const dw = s.natW * base * s.zoom, dh = s.natH * base * s.zoom;
    const mx = Math.max(0, (dw - p.width) / 2), my = Math.max(0, (dh - p.height) / 2);
    if (s.demo) { s.ox = 0; s.oy = 0; }   // examples always sit centred
    else if (classicBleed(id)) {
      /* The Classic cover's cut-out sits UNDER the title, not filling the art
         window, so it is not held to cover the window. Across, it still spans
         the cover edge to edge; down, its top may come as far as half way and
         its bottom must reach at least half way -- the burst shows round it,
         which is the point of a cut-out. */
      const W = T.canvas.width, H = T.canvas.height;
      const x0 = p.x + (p.width - dw) / 2, y0 = p.y + (p.height - dh) / 2;
      if (dw >= W) s.ox = Math.max(W - dw, Math.min(0, x0 + s.ox)) - x0;
      else s.ox = Math.max(-mx, Math.min(mx, s.ox));
      const yMin = Math.min(y0 - my, H / 2 - dh), yMax = Math.max(y0 + my, H / 2);
      s.oy = Math.max(yMin, Math.min(yMax, y0 + s.oy)) - y0;
    } else { s.ox = Math.max(-mx, Math.min(mx, s.ox)); s.oy = Math.max(-my, Math.min(my, s.oy)); }
    img.setAttribute('x', p.x + (p.width - dw) / 2 + s.ox); img.setAttribute('y', p.y + (p.height - dh) / 2 + s.oy);
    img.setAttribute('width', dw); img.setAttribute('height', dh);
    /* Effective print resolution of this photo, as placed.

       geom().ppi is canvas pixels per printed inch AT THE CHOSEN FACE, which is
       what this has to be measured against. It used to use T.canvas.dpi, a
       fixed per-template constant (strip 300, cover 200), but the canvas is one
       fixed raster mapped onto whichever face the customer picks -- so that
       constant is only right where it happens to coincide with ppi. The strip
       canvas is authored at 24.5 x 16.5 in; at a 12 x 8 in face every canvas
       pixel covers half the distance, so the true resolution is roughly double
       what the old figure claimed. Customers choosing the smaller prints were
       being warned their photo would print soft when it would not.

       dw already carries the zoom, so this stays a reading of the crop as
       placed, not of the file in the abstract. recipe() reports it as
       effectiveDpi, so the brief now carries the corrected figure too. */
    s.dpi = Math.round(geom().ppi * s.natW / dw);
    if (id === selected) drawHandles();
  }
  /* ---------- upload ---------- */
  /* Functions run on Lambda with a ~6 MB request cap, so each photo goes up on
     its own and is re-encoded first. This is a transport re-encode, not a
     downscale of the artwork: 4000px on the longest side still carries a
     16 x 24 in print at well over 150dpi, and comfortably more than the
     largest face any template offers.

     It used to start at 5000px, which is where iPhone uploads were dying. A
     5000 x 3750 canvas is a 75 MB backing store, and the old code allocated a
     fresh one per rung on top of the decoded source. iOS Safari caps canvas
     area and, past the cap, drawImage does not throw -- it silently yields a
     blank canvas, which then encodes to a small, plausible-looking, entirely
     white JPEG. So: start lower, keep ONE canvas for every rung, and check
     that the draw actually produced something. */
  /* The ladder, the byte ceilings, the quality floor and the never-upscale rule
     all live in _shared/photo-input.mjs now, imported at the top of this file.
     They are not duplicated here: the catalogue CLI reads the same values, and
     the whole point is that the two cannot disagree again.

     What stays here is the part only a browser has: the canvas, the blank-draw
     guard that iOS Safari needs, and the File the upload wants back. */
  let saveId = null;                 // pendingPersonalisation._id, set by the first upload

  /* Per-slot upload lifecycle. Previously two loose flags (s.uploading and
     s.uploadError) that could disagree; one field cannot. A slot showing the
     seeded example has no state at all -- nothing of the customer's to send. */
  const PENDING = 'pending';         // queued behind another upload
  const UPLOADING = 'uploading';     // in flight
  const UPLOADED = 'uploaded';       // stored, key held in s.key
  const FAILED = 'failed';           // s.uploadError says why; tap to retry

  /* The styling lifecycle is a SECOND axis, not more values on the first: a
     photo is uploaded and then styled, and both halves can be in flight or
     have failed independently. Mirrors the server's photos[].styleStatus so a
     poll response maps straight across with no translation. */
  const STYLE_PENDING = 'pending';
  const STYLE_STYLING = 'styling';
  const STYLE_DONE = 'done';
  const STYLE_FAILED = 'failed';
  /* A FIFTH state, and the only one that is nobody's fault: the shop has hit
     its daily styling limit, so the photograph is stored and queued and will be
     styled when the counter resets. The server restarts it -- on the next
     status poll, or from the hourly sweep if this tab is long closed -- so
     there is nothing for the customer to do and nothing to retry. */
  const STYLE_PAUSED = 'paused';
  /* A SIXTH, and the one that does not clear itself. Paused is the shop's
     daily limit and comes back on its own; this is the CUSTOMER's own daily
     allowance for this kind of design, and nothing restarts it -- their
     attempts refill over the next twenty-four hours and they decide whether to
     come back or to let the artwork team take it from here. Everything they
     have built is kept either way, which is the first thing the message says.

     It is not a failure and must never be drawn as one: there is no retry,
     because asking again today would be refused again today. */
  const STYLE_LIMITED = 'limited';

  /* Both are the server's words, fetched from the status endpoint so the panel,
     the Studio row and the email that goes to us cannot drift apart. These are
     the fallbacks for a reply that predates them. */
  let busyText = "We're unusually busy — your comic style will be applied shortly";
  /* The same again for the out-of-attempts state, wording and link together. A
     fallback with no link is better than no fallback, but the server's copy is
     what is normally shown -- and it is the only one that knows the build
     reference to hand the artwork team. */
  let limitNotice = {
    text: "You've reached the maximum number of style attempts for today. Send your photo "
      + "to our artwork team and we'll put a proof together for you.",
    keeps: 'Your photos and everything you have built are saved. You can carry on tomorrow, '
      + 'or send them over now and we will take it from here.',
    ctaLabel: 'Send your photo to our artwork team',
    ctaHref: '/contact?subject=Custom+Order&topic=artwork-proof',
  };
  const CAP_TEXT = 'This design has reached its limit of photo changes — you can continue '
    + 'with the photos you have, or start a new design';

  /* What the server says this design has spent, from the last poll. The cap
     itself comes from the server too rather than being copied into this bundle,
     where it would drift the first time it changed. */
  let styleCalls = 0, styleMax = 0;
  /** At the cap, every replacement would be refused, so none is offered. */
  const designAtCap = () => MODE === 'customer' && styleMax > 0 && styleCalls >= styleMax;

  /* Polling. 3s is brisk enough that a 36s generation feels watched; after two
     minutes something is wrong and there is no point asking twelve times a
     minute about it. */
  const STYLE_POLL_MS = 3000;
  const STYLE_POLL_SLOW_MS = 10000;
  const STYLE_POLL_SLOW_AFTER_MS = 120000;

  /* Judged on the SHORTEST side, because that is what a face is measured
     across. These replace the dpi warning at the raw stage: before styling
     there is no styled image to measure, and the model's output size is fixed
     by styleSize rather than by what went in -- so the only useful question
     about the raw photo is whether there is enough of it to work from. */
  const SOFT_MIN_SOURCE_PX = 800;    // warn, still allowed
  const HARD_MIN_SOURCE_PX = 400;    // refuse the file outright

  const mine = () => [...state.values()].filter((s) => !s.demo);
  const inState = (st) => mine().filter((s) => s.uploadState === st).length;
  const inFlight = () => inState(PENDING) + inState(UPLOADING);
  /** 0-based index of the first slot whose upload failed, or -1. */
  const firstFailed = () => T.panels.findIndex((p) => {
    const s = state.get(p.id);
    return !!s && !s.demo && s.uploadState === FAILED;
  });

  /* Styling counts only slots that reached the server: an upload still in
     flight is not "waiting for style", it is waiting for itself. */
  const styleable = () => mine().filter((s) => s.uploadState === UPLOADED);
  const styleReady = () => styleable().filter((s) => s.styleState === STYLE_DONE).length;
  /* A styling job that never lands at all. The server has its own limits, but a
     background function can die without writing anything back, and then the
     panel sits on "styling" for ever with the gate shut behind it. Four minutes
     is well clear of a 4K call (~52s) plus the server's own retry. Mirrors
     CUTOUT_GIVE_UP_MS, for the same reason. */
  const STYLE_GIVE_UP_MS = 240000;

  /* Paused counts as waiting, which is what keeps Add to basket shut and the
     poll running: the photograph is coming, just not yet.

     LIMITED deliberately does NOT count as waiting. Nothing is coming: the
     poll would spin until it gave up and the customer would watch a spinner
     that could never finish. It still holds the gate shut -- see below -- but
     it does it by not being done rather than by pretending to be in flight. */
  const styleWaiting = () => styleable().filter(
    (s) => s.styleState === STYLE_PENDING || s.styleState === STYLE_STYLING
      || s.styleState === STYLE_PAUSED
  ).length;
  const stylePausedCount = () => styleable().filter((s) => s.styleState === STYLE_PAUSED).length;
  const styleLimitedCount = () => styleable().filter((s) => s.styleState === STYLE_LIMITED).length;
  /* And the cutout, which is a SECOND wait after styling finishes -- the server
     writes it once the panel is already 'done'. Counting it separately is the
     whole point: styling being over does not mean there is nothing left to
     wait for, and the poller used to think it did. */
  const cutoutWaiting = () => styleable().filter((s) => !cutoutSettled(s)).length;
  /** 0-based index of the first slot whose STYLING failed, or -1. */
  const firstStyleFailed = () => T.panels.findIndex((p) => {
    const s = state.get(p.id);
    return !!s && !s.demo && s.styleState === STYLE_FAILED;
  });

  /* The server writes a short reason: "safety: ...", "timeout", "http 404",
     "other: ...", "cap". Two of those cannot be fixed by asking again -- a
     photograph the model refuses will be refused identically, and the cap is
     spent for the whole build -- so those get Replace instead of a retry that
     would only fail the same way. */
  const isSafetyReason = (r) => /^safety/i.test(r || '');
  const isCapReason = (r) => /^cap$/i.test((r || '').trim());
  const styleRetryable = (r) => !isSafetyReason(r) && !isCapReason(r);
  /* Google itself would not serve us (401, 402, 403, 429 or 5xx) -- the server sets
     failCode 'unavailable' and refunds the call. Retryable like any other
     transport fault, but worded so the customer does not blame their photo. */
  const isUnavailable = (s) => !!s && s.failCode === 'unavailable';
  const UNAVAILABLE_TEXT = 'Comic style temporarily unavailable — please try again later';

  const loadImage = (file) => new Promise((res, rej) => {
    const url = URL.createObjectURL(file), im = new Image();
    im.onload = () => res({ im, url });
    im.onerror = () => { URL.revokeObjectURL(url); rej(new Error("That file is not an image we can read")); };
    im.src = url;
  });
  const toBlob = (cv, q, mime = "image/jpeg") =>
    new Promise((res) => cv.toBlob(res, mime, mime === "image/jpeg" ? q : undefined));

  /* Did the draw actually put anything on the canvas? Past iOS Safari's canvas
     area cap drawImage is a silent no-op, leaving transparent black. Sampling a
     grid is enough to tell that apart from a real photograph: a genuine image
     that is uniformly one colour at every one of these points, alpha included,
     is not something a customer photograph does.

     getImageData can itself throw (a tainted canvas, or the context being lost
     under memory pressure). Treating a throw as "not blank" is the safe way
     round: the worst case is that we send a photo we could not inspect, rather
     than discarding a good one. */
  function canvasDrewSomething(g, w, h) {
    try {
      const xs = [0.02, 0.25, 0.5, 0.75, 0.98], ys = xs;
      let first = null;
      for (const fx of xs) {
        for (const fy of ys) {
          const x = Math.min(w - 1, Math.max(0, Math.round(fx * w)));
          const y = Math.min(h - 1, Math.max(0, Math.round(fy * h)));
          const d = g.getImageData(x, y, 1, 1).data;
          const key = `${d[0]},${d[1]},${d[2]},${d[3]}`;
          if (first === null) first = key;
          else if (key !== first) return true;
        }
      }
      // Every sample identical. Fully transparent is the iOS no-op signature.
      return !/,0$/.test(first || '');
    } catch (e) {
      return true;
    }
  }

  async function encodeForUpload(file) {
    // Studio artwork that is already a PNG or a JPEG goes up exactly as it is:
    // byte for byte what the shop prepared, at whatever size it prepared it.
    if (MODE === 'studio' && STUDIO_SENDS_AS_IS.test(file.type || '') && file.size <= STUDIO_MAX_BYTES) return file;
    // ONE canvas for the whole ladder. Resizing it reuses the same element and
    // lets the previous backing store go, instead of holding four at once.
    const cv = document.createElement("canvas");
    const g = cv.getContext ? cv.getContext("2d") : null;
    if (!g) return file;                        // no canvas: send the original
    const { im, url } = await loadImage(file);
    try {
      const w0 = im.naturalWidth || im.width, h0 = im.naturalHeight || im.height;

      /* A cut-out photograph must not become a JPEG. JPEG has no alpha, so
         every transparent pixel encodes as BLACK -- and on a cover, where the
         cutout is allowed to bleed across the whole page, that paints the
         burst out entirely. It only bit images over the ladder's first rung,
         because a smaller one still went through here and came back flattened
         just the same; the difference is only how obvious it was.

         PNG ignores the quality half of the ladder, so a transparent source
         gives up resolution and nothing else. */
      const keepAlpha = looksCutOut(im);
      const MIME = keepAlpha ? "image/png" : "image/jpeg";
      /** Draw at this longest side; false if the canvas came back blank. */
      const drawAt = (maxSide) => {
        const box = fitWithin(w0, h0, maxSide);   // never upscales; see the module
        cv.width = box.width;
        cv.height = box.height;
        g.clearRect(0, 0, cv.width, cv.height);
        g.drawImage(im, 0, 0, cv.width, cv.height);
        return canvasDrewSomething(g, cv.width, cv.height);
      };

      /* Studio starts at the source's own size; customer mode starts at the
         transport ceiling. Both fall through the same rungs below it. */
      const ladder = ladderFor(MODE, w0, h0);
      const targetBytes = targetBytesFor(MODE);

      let blob = null, q = 0, drew = false, blankAt = null;
      for (const [side, quality] of ladder) {
        q = quality;
        // Two rungs share 4000px (same pixels, lower quality). If that size has
        // already come back blank, re-allocating it only to fail again costs
        // another large backing store on the very device that could not afford
        // the first one.
        if (blankAt === side) continue;
        if (!drawAt(side)) { blankAt = side; continue; }   // past the cap
        drew = true;
        blob = await toBlob(cv, q, MIME);
        if (!blob) return file;
        if (blob.size <= targetBytes) break;
      }

      /* Every rung came back blank, so the cap is below even the smallest of
         them. Keep halving until the device will actually draw. Resolution lost
         here is resolution the device was never going to give us, and a soft
         photo is a far better outcome than a white rectangle the customer does
         not discover until the proof. */
      if (!drew) {
        for (const side of BLANK_FALLBACK_SIDES) {
          if (!drawAt(side)) continue;
          drew = true;
          q = 0.82;
          blob = await toBlob(cv, q, MIME);
          break;
        }
      }
      // Nothing would draw at any size: send the original and let the function
      // judge it, rather than uploading a blank.
      if (!drew || !blob) return file;

      /* Pixel steps exhausted; the canvas is at the last rung it managed, so
         only quality is left to give. Stop at the floor rather than send mush.

         The step is clamped to the floor instead of just being compared with
         it. From 0.82 a plain 0.06 step goes 0.76, 0.70, 0.64, 0.58 -- it never
         lands on 0.60, so the old loop ran one step BELOW the floor it names.
         Clamping makes 0.60 the last quality actually used. */
      // Quality is a JPEG idea; there is nothing left to trade on a PNG.
      while (!keepAlpha && blob.size > targetBytes && q > QUALITY_FLOOR) {
        q = stepQuality(q);
        const encoded = await toBlob(cv, q, MIME);
        if (!encoded) break;
        blob = encoded;
      }
      const base = (file.name || "photo").replace(/\.[^.]+$/, "");
      return keepAlpha
        ? new File([blob], base + ".png", { type: "image/png" })
        : new File([blob], base + ".jpg", { type: "image/jpeg" });
    } finally {
      // Release the decoded source and the canvas backing store before the next
      // photo in the queue starts: on a phone these are the whole budget.
      URL.revokeObjectURL(url);
      try { im.src = ""; } catch (e) { /* nothing to release */ }
      cv.width = 0; cv.height = 0;
    }
  }

  function setUploadState(id, st, reason) {
    const s = state.get(id), n = nodes[id];
    if (!s) return;
    s.uploadState = st;
    s.uploadError = st === FAILED ? (reason || "Upload failed") : null;
    if (st !== FAILED) s.limited = false;
    // The styling clock starts when the server has the photo, because that is
    // when the server starts styling it.
    if (st === UPLOADED && !s.styleClockAt) s.styleClockAt = Date.now();
    // Dim while it is not yet safely stored, so "still working" is visible on
    // the artwork itself rather than only in the side panel.
    if (n && n.img) n.img.setAttribute("opacity", st === UPLOADED ? 1 : 0.45);
    drawSlotFlag(id);
    if (selected === id) syncPanel();
    refresh();
  }

  /* A failed slot has to be findable without reading the side panel: on a phone
     the panel is far below the board, which is exactly how this shipped looking
     fine. The flag is drawn last so it sits above the artwork, and carries no
     pointer events of its own so a tap still reaches the slot underneath.

     data-role marks it as screen furniture: both exporters strip it, so it can
     never reach a print file, a draft download or the basket snapshot. */
  /** @returns {boolean} whether the message changed, so callers can refresh. */
  function drawSlotFlag(id) {
    const n = nodes[id];
    if (!n) return false;
    const s = state.get(id);

    /* Four things can be worth saying over a slot, and only one at a time.
       Upload first: until the photo is stored there is nothing to style, so a
       styling message would be describing work that has not been queued. */
    let kind = null, lines = null, tip = null;
    if (!s || s.demo) { kind = null; }    // the seeded example is exempt from all of this
    else {
      if (s.uploadState === FAILED) {
        kind = 'bad';
        /* A rate limit is not a failed upload and must not say "tap to retry":
           the answer will be the same until the hour turns, and a customer
           tapping a limit message is a customer being lied to. */
        lines = s.limited ? ['Daily limit', 'reached'] : ['Upload failed', 'Tap to retry'];
        tip = s.limited ? (s.uploadError || 'Daily limit reached')
          : `Upload failed — tap to retry. ${s.uploadError || ''}`.trim();
      } else if (MODE === 'studio' && (s.uploadState === PENDING || s.uploadState === UPLOADING)) {
        /* A real percentage, not a spinner: this upload is a known number of
           chunks and the count is honest, which is exactly the thing the
           styling overlay cannot say and so does not. */
        kind = 'busy';
        lines = ['Uploading', s.uploadPct == null ? 'artwork…' : `${s.uploadPct}%`];
        tip = `Uploading the artwork… ${s.uploadPct == null ? '' : s.uploadPct + '%'}`.trim();
      } else if (s.uploadState === UPLOADED && s.styleState === STYLE_FAILED) {
        kind = 'bad';
        lines = isSafetyReason(s.styleError) ? ['Style not applied', 'Use a different photo']
          : isCapReason(s.styleError) ? ['Style not applied', 'No attempts left']
            : isUnavailable(s) ? ['Temporarily unavailable', 'Tap to try again']
              : ['Style not applied', 'Tap to try again'];
        tip = `${styleFailureText(s)} (${s.styleError || 'unknown'})`;
      } else if (s.uploadState === UPLOADED && s.styleState === STYLE_LIMITED) {
        /* 'busy', not 'bad'. Nothing has gone wrong and the flag should not
           look as though it has -- and there is no "tap to retry", because
           today there is nothing to retry with. */
        kind = 'busy';
        lines = ['No attempts', 'left today'];
        tip = limitNotice.text;
      } else if (s.uploadState === UPLOADED && s.styleState === STYLE_PAUSED) {
        /* Busy rather than bad: nothing has gone wrong, and the spinner is
           honest -- the server really is going to do this without being asked
           again. */
        kind = 'busy';
        lines = ['Unusually busy —', 'style coming soon'];
        tip = busyText;
      } else if (s.uploadState === UPLOADED && !s.styled
        && (s.styleState === STYLE_PENDING || s.styleState === STYLE_STYLING)) {
        kind = 'busy';
        lines = ['Applying', 'comic style…'];
        tip = 'Applying the comic style to this photo…';
      } else if (s.uploadState === UPLOADED && !cutoutSettled(s)) {
        /* The styled image has landed but the cover's cutout has not. Same
           overlay, same spinner: the panel would otherwise look finished for the
           twenty-odd seconds before the subject is lifted off its background,
           and a customer who thinks it is done reads the next change as the page
           undoing their work. cutoutSettled() is the same test the Add to basket
           gate uses, so the panel and the button always agree -- and it is false
           only on a customer's cover, before the key or the error arrives, and
           only within the give-up window. */
        kind = 'busy';
        lines = ['Applying', 'cutout…'];
        tip = 'Cutting the background out of this photo…';
      }
    }

    /* Rebuild only when the message actually changes. The spinner is a SMIL
       animation on a fresh element, so redrawing an unchanged overlay every
       poll would restart it two or three times a minute and make it stutter. */
    const key = kind ? `${kind}|${lines.join('|')}|${tip || ''}` : '';
    if (n.flagKey === key && !!n.flag === !!kind) return false;
    n.flagKey = key;

    if (n.flag) { n.flag.remove(); n.flag = null; }
    // the reason lives on the hit area, which is what a pointer actually meets
    if (n.hit) {
      const old = n.hit.querySelector('title');
      if (old) old.remove();
    }
    if (!kind) return true;

    const bad = kind === 'bad';
    const p = n.panel;
    const g = mk("g", { "data-role": "slot-flag", "pointer-events": "none" });
    g.appendChild(mk("rect", {
      x: p.x, y: p.y, width: p.width, height: p.height,
      fill: bad ? "rgba(214,0,28,0.34)" : "rgba(10,10,16,0.55)",
    }));
    const inset = Math.max(2, Math.min(p.width, p.height) * 0.02);
    g.appendChild(mk("rect", {
      x: p.x + inset, y: p.y + inset,
      width: Math.max(1, p.width - 2 * inset), height: Math.max(1, p.height - 2 * inset),
      fill: "none", stroke: bad ? "#D6001C" : "#FFF200", "stroke-width": inset,
      "stroke-dasharray": `${inset * 3} ${inset * 2}`,
    }));

    // Two lines: a strip panel is far narrower than it is tall, and one line of
    // this at a readable size runs straight out of it.
    const size = Math.max(12, Math.min(p.height * 0.11, p.width * 0.085));

    /* A spinner rather than a percentage. The model reports no progress, so any
       bar would be a guess dressed as information -- and a stalled fake bar
       reads as a broken page. SMIL because it animates without a paint loop,
       which matters on the phone this runs on. */
    if (!bad) {
      const r = size * 0.9;
      const cx = p.x + p.width / 2, cy = p.y + p.height / 2 - size * 1.5;
      g.appendChild(mk('circle', {
        cx, cy, r, fill: 'none', stroke: 'rgba(255,255,255,0.25)', 'stroke-width': size * 0.22,
      }));
      const arc = mk('circle', {
        cx, cy, r, fill: 'none', stroke: '#FFF200', 'stroke-width': size * 0.22,
        'stroke-linecap': 'round',
        'stroke-dasharray': `${2 * Math.PI * r * 0.28} ${2 * Math.PI * r}`,
      });
      const spin = document.createElementNS(SVGNS, 'animateTransform');
      spin.setAttribute('attributeName', 'transform');
      spin.setAttribute('type', 'rotate');
      spin.setAttribute('from', `0 ${cx} ${cy}`);
      spin.setAttribute('to', `360 ${cx} ${cy}`);
      spin.setAttribute('dur', '1.1s');
      spin.setAttribute('repeatCount', 'indefinite');
      arc.appendChild(spin);
      g.appendChild(arc);
    }

    const t = mk("text", {
      "text-anchor": "middle", "font-family": "ui-sans-serif,system-ui,sans-serif",
      "font-size": size, "font-weight": 800, fill: "#FFFFFF",
      stroke: "#000000", "stroke-width": size * 0.16, "paint-order": "stroke",
    });
    lines.forEach((line, i) => {
      const ts = mk("tspan", { x: p.x + p.width / 2, y: p.y + p.height / 2 });
      ts.setAttribute("dy", (bad ? -size * 0.15 : size * 0.9) + (i === 0 ? 0 : size * 1.3));
      ts.textContent = line;
      t.appendChild(ts);
    });
    g.appendChild(t);
    svg.appendChild(g);
    n.flag = g;

    if (n.hit && tip) {
      const title = document.createElementNS(SVGNS, "title");
      title.textContent = tip;
      n.hit.appendChild(title);
    }
    return true;
  }

  /** The sentence a customer reads when styling did not work. */
  function styleFailureText(s) {
    if (isSafetyReason(s.styleError)) {
      return "We couldn't apply the comic style to this photo — please try a different one";
    }
    if (isCapReason(s.styleError)) return CAP_TEXT;
    if (isUnavailable(s)) return UNAVAILABLE_TEXT;
    return "The comic style didn't apply — tap to try again";
  }

  /* ---------- styling ---------- */
  /* ONE poller for the whole personalisation, not one per slot. The status
     endpoint answers for every panel at once, so a poller per slot would ask
     the same question twelve times and still learn nothing extra. */
  let pollTimer = null;
  let pollStartedAt = 0;
  let pollPausedHidden = false;

  const pollDelay = () =>
    (Date.now() - pollStartedAt > STYLE_POLL_SLOW_AFTER_MS ? STYLE_POLL_SLOW_MS : STYLE_POLL_MS);

  function ensureStylePoll() {
    /* Never in admin mode. Not because polling costs anything -- it is a GET
       that triggers nothing -- but because a poll that finds a finished panel
       calls applyStyled, and applyStyled deliberately recentres the crop. It
       is right for a customer whose photograph was just reframed by the model
       and catastrophic here: it would throw away the framing we opened the
       build to preserve. */
    if (ADMIN || MODE !== 'customer' || !saveId) return;
    if (pollTimer !== null || pollPausedHidden) return;   // already running, or waiting on the tab
    if (!pollStartedAt) pollStartedAt = Date.now();
    pollTimer = setTimeout(runStylePoll, 0);
  }

  function stopStylePoll() {
    if (pollTimer !== null) { clearTimeout(pollTimer); pollTimer = null; }
    pollStartedAt = 0;
  }

  /* Slots stuck mid-style past the deadline, moved to the ordinary retryable
     failure -- the same state, wording and tap-to-retry a server-reported
     timeout produces, because to the customer it is the same event. Marking
     them failed is also what lets the gate through: a failed slot does not
     block Add to basket, a styling one does. */
  function expireStalledStyles() {
    const now = Date.now();
    let changed = false;
    for (const s of styleable()) {
      if (s.styleState !== STYLE_PENDING && s.styleState !== STYLE_STYLING) continue;
      if (!s.styleClockAt || now - s.styleClockAt <= STYLE_GIVE_UP_MS) continue;
      const slot = slotForServerPanel(s.serverPanel) || s.serverPanel;
      s.styleState = STYLE_FAILED;
      s.styleError = 'timeout';
      s.failCode = null;
      s.styleGaveUp = true;
      changed = true;
      console.warn(
        `[builder] ${saveId || '(no id)'} ${s.serverPanel}: gave up waiting for the comic style ` +
        `after ${Math.round((now - s.styleClockAt) / 1000)}s — offering a retry`
      );
      drawSlotFlag(slot);
      if (selected === slot) syncPanel();
    }
    if (changed) refresh();
  }

  async function runStylePoll() {
    pollTimer = null;
    expireStalledStyles();
    /* A hidden tab is throttled to roughly one timer a minute anyway, and
       polling it burns the customer's data for answers nobody is looking at.
       Genuinely paused rather than slowed: the visibilitychange listener below
       is what starts it again. */
    if (document.hidden) { pollPausedHidden = true; return; }

    let payload = null;
    try {
      const res = await fetch(`/api/personalisation-status/${saveId}`, { cache: 'no-store' });
      if (res.ok) payload = await res.json();
      else console.warn(`[builder] style status returned ${res.status}`);
    } catch (e) {
      // A dropped poll is not a failure -- the next one asks again.
      console.warn(`[builder] style status poll failed: ${e.message}`);
    }

    if (payload) await applyStyleStatus(payload);

    /* Keep going while ANYTHING is outstanding. This asked only about styling,
       and the cutout is written after the panel is committed 'done' -- so the
       poll stopped at the exact moment the cutout became the thing worth
       waiting for. The customer sat on "Cutting out the background…" for ever
       with the full picture in the panel, because nobody was listening when
       the cutout landed twenty seconds later. */
    if (styleWaiting() > 0 || cutoutWaiting() > 0) pollTimer = setTimeout(runStylePoll, pollDelay());
    else stopStylePoll();
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !pollPausedHidden) return;
    pollPausedHidden = false;
    if (styleWaiting() > 0 || cutoutWaiting() > 0) ensureStylePoll();
  });

  /* ---------- swapping panels ---------- */
  /** Which slot currently holds the photograph the server calls `sp`. */
  function slotForServerPanel(sp) {
    for (const p of T.panels) {
      const s = state.get(p.id);
      if (s && !s.demo && (s.serverPanel || p.id) === sp) return p.id;
    }
    return null;
  }

  let swapFrom = null;   // slot id awaiting a partner, or null

  /* Point a slot's nodes at whatever it now holds. Used by the swap, which
     moves state between slots without touching the photographs themselves --
     no upload, no style call, nothing the cap could count. */
  function rebindSlot(id) {
    const n = nodes[id], s = state.get(id);
    if (!n) return;
    if (!s) {
      n.img.setAttribute('opacity', 0); n.img.removeAttribute('href');
      if (n.num) n.num.setAttribute('opacity', 1);
      if (n.plate) n.plate.setAttribute('opacity', 1);
      n.hit.classList.remove('filled');
      drawSlotFlag(id);
      return;
    }
    /* Panels are different shapes, so a crop chosen in one is meaningless in
       another -- a face centred in a tall panel can end up out of frame in a
       wide one. Both sides start fit-centred and the customer re-crops if they
       want to, which is the same reasoning as the styled swap. */
    s.zoom = 1; s.ox = 0; s.oy = 0;
    n.img.setAttribute('href', srcFor(s));
    n.img.setAttribute('opacity', s.demo ? 1 : (s.uploadState && s.uploadState !== UPLOADED ? 0.45 : 1));
    if (n.num) n.num.setAttribute('opacity', s.demo ? 1 : 0);
    if (n.plate) n.plate.setAttribute('opacity', s.demo ? 1 : 0);
    n.hit.classList.toggle('filled', !s.demo);
    if (s.cut) { s.cutKey = null; applyCut(id); }
    layout(id);
    drawSlotFlag(id);
  }

  /* Exchange two panels' contents.

     The whole state object moves, which carries the photograph, its blob keys,
     the styled image and its dimensions, and the sha256 the server dedupes on.
     serverPanel travels with it, so the poll and the retry endpoint keep
     addressing the photograph rather than the hole it used to sit in. Nothing
     is uploaded and nothing is styled: this is a rearrangement of things the
     server already has. */
  function swapPanels(a, b) {
    if (!a || !b || a === b) return false;
    const sa = state.get(a), sb = state.get(b);
    if (!sa && !sb) return false;
    if (sb) state.set(a, sb); else state.delete(a);
    if (sa) state.set(b, sa); else state.delete(b);
    rebindSlot(a); rebindSlot(b);
    select(b);
    refresh();
    console.log(`[builder] swapped ${a} <-> ${b}`);
    return true;
  }

  function beginSwap(id) {
    const s = state.get(id);
    if (!s || s.demo) return;            // nothing to move
    swapFrom = id;
    if (nodes[id] && nodes[id].hit) nodes[id].hit.classList.add('swap-source');
    syncPanel(); refresh();
  }

  function cancelSwap() {
    if (!swapFrom) return;
    const n = nodes[swapFrom];
    if (n && n.hit) n.hit.classList.remove('swap-source');
    swapFrom = null;
    syncPanel(); refresh();
  }

  /** A tap while a swap is armed. Returns true if it consumed the tap. */
  function handleSwapTap(id) {
    if (!swapFrom) return false;
    const from = swapFrom;
    cancelSwap();
    if (id !== from) swapPanels(from, id);   // same panel = cancel, as promised
    return true;
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && swapFrom) { e.preventDefault(); cancelSwap(); }
  });

  /** Fold one status response into the slots. */
  async function applyStyleStatus(payload) {
    /* A deployment with no cutout service configured never sends one, so the
       gate must not wait for one. Only an explicit false counts -- an older
       function that does not send the field at all leaves this alone. */
    if (payload.cutoutEnabled === false) cutoutEnabled = false;
    /* The spend numbers and the wording that goes with them. Taken from the
       reply rather than assumed, so an older function that sends neither leaves
       the builder exactly as it was. */
    if (typeof payload.styleCalls === 'number') styleCalls = payload.styleCalls;
    if (typeof payload.styleMax === 'number') styleMax = payload.styleMax;
    if (typeof payload.busyMessage === 'string' && payload.busyMessage) busyText = payload.busyMessage;
    /* Wording AND link from the server, for the same reason: it is the only
       side that knows which allowance ran out and which build to quote. */
    if (payload.limitNotice && typeof payload.limitNotice.text === 'string') {
      limitNotice = { ...limitNotice, ...payload.limitNotice };
    }
    const rows = Array.isArray(payload.photos) ? payload.photos : [];
    let touched = false;
    for (const row of rows) {
      // Matched on serverPanel, not on the slot id: after a swap the photo the
      // server calls panel-01 may be sitting in panel-05.
      const slot = slotForServerPanel(row.panel);
      if (!slot) continue;
      const s = state.get(slot);
      if (!s || s.demo) continue;              // the seeded example is not ours to style
      const was = s.styleState;
      /* A slot we have given up on stays given up. The server keeps answering
         "styling" for a job that is never coming back, so taking that answer
         would undo the give-up on the very next poll -- the panel flickering
         between failed and styling for ever, the customer never seeing the
         retry, the gate never opening. A terminal answer is still worth
         having: if the styling does eventually land, we take it. */
      const reported = row.styleStatus || STYLE_PENDING;
      const stillWorking = reported === STYLE_PENDING || reported === STYLE_STYLING
        || reported === STYLE_PAUSED;
      if (s.styleGaveUp && stillWorking) continue;
      /* The give-up clock does not run while the shop is paused. It is there to
         catch a styling job that died without writing anything back, and a wait
         for the daily counter to reset is neither dead nor ours to time out --
         it can legitimately last until midnight. Pushing the clock forward on
         every paused poll also means a panel resumed at 00:01 starts its four
         minutes from the resume rather than from an upload made yesterday. */
      if (reported === STYLE_PAUSED) s.styleClockAt = Date.now();
      s.styleGaveUp = false;
      s.styleState = reported;
      /* When the cutout's clock starts. The server writes the cutout after the
         panel is already done, so this is the moment from which waiting for it
         is reasonable -- and, past CUTOUT_GIVE_UP_MS, no longer is. */
      if (s.styleState === STYLE_DONE && !s.styleDoneAt) s.styleDoneAt = Date.now();
      s.styleError = row.styleError || null;
      s.failCode = row.failCode || null;
      if (row.styledWidth) s.styledW = row.styledWidth;
      if (row.styledHeight) s.styledH = row.styledHeight;
      if (row.styledKey) s.styledKey = row.styledKey;
      /* Cover only, and arriving a little after the styled image because the
         cutout runs once the panel is already done. cutoutError with no key is
         a settled answer, not a wait: the cover prints from the styled image. */
      if (row.cutoutKey) s.cutoutKey = row.cutoutKey;
      if (row.cutoutWidth) s.cutoutW = row.cutoutWidth;
      if (row.cutoutHeight) s.cutoutH = row.cutoutHeight;
      s.cutoutError = row.cutoutError || null;

      if (s.styleState === STYLE_DONE) {
        // A dedupe hit lands here on the very first poll, already done, with no
        // 'styling' in between. Nothing special to do -- the swap is the same.
        await applyStyled(slot);
        if (s.cutoutKey && !s.cutoutUrl) { await applyCutout(slot); touched = true; }
        /* Every poll, not just on a change: this is where a cutoutError lands,
           and where the give-up deadline quietly passes with no row to notice.
           drawSlotFlag rebuilds nothing when the message is unchanged, and
           says so -- a refusal moves the hint and unlocks the gate, and
           without this neither of them heard about it. */
        if (drawSlotFlag(slot)) touched = true;
      } else if (was !== s.styleState) {
        drawSlotFlag(slot);
        touched = true;
      }
    }
    if (touched) { if (selected) syncPanel(); refresh(); }
  }

  /* Swap the styled photograph into the slot.
     The model reframes slightly, so any crop the customer set was chosen
     against a picture that no longer exists -- start centred and unzoomed and
     invite them to re-crop, rather than keeping a framing that now cuts
     somewhere they did not choose. */
  async function applyStyled(id) {
    const s = state.get(id);
    if (!s || s.demo || s.styled || s.styledLoading) return;
    s.styledLoading = true;
    try {
      const res = await fetch(`/api/personalisation-photo/${saveId}/${s.serverPanel || id}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const url = URL.createObjectURL(await res.blob());
      const probe = new Image();
      await new Promise((ok, fail) => {
        probe.onload = ok;
        probe.onerror = () => fail(new Error('the styled image would not decode'));
        probe.src = url;
      });

      const old = s.url;
      s.rawUrl = s.rawUrl || old;      // kept: the raw is what a re-style works from
      s.url = url; s.el = probe;
      s.natW = probe.naturalWidth || s.natW;
      s.natH = probe.naturalHeight || s.natH;
      s.styled = true;
      s.zoom = 1; s.ox = 0; s.oy = 0;  // fit to panel, centred

      const n = nodes[id];
      if (n && n.img) { n.img.setAttribute('href', url); n.img.setAttribute('opacity', 1); }
      if (s.cut) { s.cutKey = null; applyCut(id); }
      if (old && old !== url && old !== s.rawUrl) {
        try { URL.revokeObjectURL(old); } catch (e) { /* already gone */ }
      }
      layout(id);                      // recomputes s.dpi from the styled pixels
      wrapFromImage(probe);            // the edge colour comes from what is printed
      /* The styled picture on the full-bleed cover: placed and coloured again. */
      if (pictureCover(id) && !CUSTOMISE && !ADMIN) { coverHints = null; autoPlaceCover(); }
      drawSlotFlag(id);
      if (selected === id) syncPanel();
      refresh();
      console.log(`[builder] ${id} styled ${s.natW}x${s.natH}`);
    } catch (e) {
      // Leave it as done-but-unswapped and let the next poll try again; the
      // gate keeps the basket shut either way.
      s.styledLoading = false;
      console.warn(`[builder] could not load the styled photo for ${id}: ${e.message}`);
      return;
    }
    s.styledLoading = false;
  }

  /* ---------- cutout (standard cover only) ---------- */
  /** Is the cutout question settled for this slot -- arrived, refused, or N/A? */
  const CUTOUT_TEMPLATE = 'cover';
  const CUTOUT_PANEL_OF_COVER = 'art';
  /* Assume the service is on until the server says otherwise, and let the first
     status poll correct it. The other way round -- assume off, switch on when
     told -- opens Add to basket for the moment before the first poll lands,
     which is exactly long enough for someone to click it. */
  let cutoutEnabled = true;
  const wantsCutout = () => MODE === 'customer' && TK === CUTOUT_TEMPLATE && cutoutEnabled;
  /* How long to keep asking after the styled image lands. The service gets 90s
     server-side, so three minutes covers it with room for a retry. Past that,
     stop waiting: a background function that died without writing either a key
     or an error would otherwise hold the customer on "Cutting out the
     background…" for ever, with a disabled Add to basket and no way forward.
     Giving up costs them the toggle; not giving up costs them the order. */
  const CUTOUT_GIVE_UP_MS = 180000;

  const cutoutSettled = (s) =>
    !wantsCutout() || !!s.cutoutKey || !!s.cutoutError || s.styleState !== STYLE_DONE
    || (!!s.styleDoneAt && Date.now() - s.styleDoneAt > CUTOUT_GIVE_UP_MS);

  /* Which image a slot is currently showing.

     The two modes mean different things by "cutout" and both are right. A
     customer's cover holds TWO pictures -- the styled photograph and the PNG
     our service cut out of it -- so the variant says which of them to draw. The
     studio holds one, and the operator is telling us what it already is: a PNG
     they cut out themselves. So there the variant is a declaration rather than
     a choice between files, and it survives with nothing to point at. */
  /* shopCutout is the third case, and it belongs with the studio's rather than
     the customer's: on "Customise this design" the artwork IS the cut-out, so
     there is no second file to point at and nothing to toggle between. The
     scene declares it -- see src/scripts/customise-variant.js -- because
     asking for a cutoutUrl a customise design can never have is what made the
     preview clip to the art window while the print clipped to the page. */
  const variantOf = (s) => (MODE === 'studio'
    ? (s.variant === 'cutout' ? 'cutout' : 'styled')
    : ((s.cutoutUrl || s.shopCutout) && s.variant !== 'styled' ? 'cutout' : 'styled'));

  /** Is this template one where a cutout means anything at all? */
  const cutoutTemplate = () => TK === CUTOUT_TEMPLATE;

  /* The cut-out subject is allowed to bleed off the bottom of the page.

     A full picture is a framed photograph and belongs inside the art window.
     A cut-out person is not: standing them in a box with their limbs sliced
     off at the window's edge looks like a mistake, where running them off the
     page reads as deliberate -- it is what the printed comics this imitates
     actually do. So for the cutout only, the clip becomes the whole page
     including the wrap, on all four sides, and the subject can bleed off the
     left, the right and the bottom. The line-art overlay is appended after the
     panels and so still draws over the top of it: burst, cutout, line art,
     text, in that order.

     Nothing about the layout moves: the image is still positioned and panned
     against the same panel rect, and the same SVG goes to the proof and the
     print. Only what is allowed to show changes. */
  const BASE_MAX_ZOOM = 3;
  /* Deliberately above BASE_MAX_ZOOM: at 3x the cutout's own bottom edge can
     still sit inside the page on a tall photograph, and being unable to push
     it out is the whole thing this is for. */
  const CUTOUT_MAX_ZOOM = 4;

  /** Panels where the cutout treatment is available at all. */
  const bleedable = (id) => cutoutTemplate() && id === CUTOUT_PANEL_OF_COVER;
  const bleeds = (id) => bleedable(id) && variantOf(state.get(id) || {}) === 'cutout';
  const maxZoomFor = (id) => (bleeds(id) ? CUTOUT_MAX_ZOOM : BASE_MAX_ZOOM);
  /* The Classic cover's cut-out may go below zoom 1 -- down to exactly the
     cover's width -- because at zoom 1 a wide photograph is already taller
     than the panel and wider than the cover needs. Never narrower than the
     cover: the side the photo cuts the subject at must run past both trims. */
  const classicBleed = (id) => !!(T && T.classic) && bleeds(id);
  function minZoomFor(id) {
    const s = state.get(id), n = nodes[id];
    if (!classicBleed(id) || !s || !n) return 1;
    const p = n.panel, base = Math.max(p.width / s.natW, p.height / s.natH);
    return Math.min(1, T.canvas.width / (s.natW * base));
  }

  /**
   * How much of the wrap the cutout may use, per edge.
   *
   * The studio defaults to "face": a figure printed down the side of a frame is
   * the fault this setting exists to stop, and somebody designing a catalogue
   * piece should get the safe answer without asking for it.
   *
   * The customer builder defaults to "wrap", which is what it does today and
   * what it is meant to do -- the note above this function is about the
   * customer's cut-out running off the page on purpose. Writing it down rather
   * than leaving it implied is what makes their preview and their print agree
   * at every finish instead of by coincidence.
   */
  let cutoutClip = MODE === 'studio' ? clipAll(CLIP_TO_FACE) : clipAll(CLIP_TO_WRAP);

  /** Reflect the current setting in the control, and show/hide the whole row. */
  function syncCutoutClipUI() {
    const box = $('clipBox');
    if (!box) return;                       // customer builder has no control
    const on = bleedable(selected) && bleeds(selected);
    box.hidden = !on;
    if (!on) return;
    const all = (where) => CLIP_EDGES.every((e) => cutoutClip[e] === where);
    $('clipAllFace').setAttribute('aria-pressed', String(all(CLIP_TO_FACE)));
    $('clipAllWrap').setAttribute('aria-pressed', String(all(CLIP_TO_WRAP)));
    document.querySelectorAll('.clip-edge').forEach((b) => {
      b.setAttribute('aria-pressed', String(cutoutClip[b.dataset.edge] === CLIP_TO_FACE));
    });
    const hint = $('clipHint');
    if (hint) {
      hint.textContent = wrapIn()
        ? 'Pressed = trimmed at the face. The bright line on the canvas is where it stops.'
        : 'A poster has no wrap, so this changes nothing until a canvas finish is chosen.';
    }
  }

  const setCutoutClip = (next) => {
    cutoutClip = normaliseCutoutClip(next) || cutoutClip;
    if (bleedable(selected)) applyPanelClip(selected);
    drawFaceGuide();
    syncCutoutClipUI();
  };

  /** Point the panel's clip at either its art window or the bleeding version. */
  /** The template's art window for a panel, as the clip would use it. */
  const panelRectOf = (id) => {
    const p = nodes[id] && nodes[id].panel;
    return p ? { x: p.x, y: p.y, width: p.width, height: p.height } : null;
  };

  function applyPanelClip(id) {
    const n = nodes[id];
    if (!n || !n.clip || n.clip.tagName !== 'rect') return;   // shaped panels keep their path
    const p = n.panel;
    const g = geom();
    /* The bleeding version is the shared rule, per edge, so what is on screen
       is what reprojectScene will work out again at print time. */
    /* A customise scene saved before cutoutClip existed carries only the rect
       it was saved with, and the print path leaves that rect alone at every
       finish -- absent means "as it is". So the preview uses it unchanged too,
       rather than recomputing something the printer will not. */
    const stored = bleeds(id) ? (state.get(id) || {}).shopClipRect : null;
    const box = bleeds(id)
      ? (stored || cutoutClipRect(g.c, g, cutoutClip))
      : { x: p.x, y: p.y, width: p.width, height: p.height };
    Object.entries(box).forEach(([k, v]) => n.clip.setAttribute(k, v));
    if (bleeds(id) && !stored) {
      n.clip.setAttribute('data-role', 'cutout-clip');
      for (const edge of CLIP_EDGES) n.clip.setAttribute(`data-clip-${edge}`, cutoutClip[edge]);
    } else {
      n.clip.removeAttribute('data-role');
      for (const edge of CLIP_EDGES) n.clip.removeAttribute(`data-clip-${edge}`);
    }
  }

  /* Fetch the background-removed PNG and hold it alongside the styled JPEG.
     Both are kept: the toggle switches between them without another request,
     and the recipe records which one the customer settled on. */
  async function applyCutout(id) {
    const s = state.get(id);
    if (!s || s.demo || !s.cutoutKey || s.cutoutUrl || s.cutoutLoading) return;
    s.cutoutLoading = true;
    try {
      const res = await fetch(
        `/api/personalisation-photo/${saveId}/${s.serverPanel || id}?variant=cutout`,
        { cache: 'no-store' }
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const url = URL.createObjectURL(await res.blob());
      const probe = new Image();
      await new Promise((ok, fail) => {
        probe.onload = ok;
        probe.onerror = () => fail(new Error('the cutout would not decode'));
        probe.src = url;
      });
      s.cutoutUrl = url; s.cutoutEl = probe;
      if (s.variant !== 'styled') showVariant(id, 'cutout');   // default to the cutout
      drawSlotFlag(id);                    // the panel is finished; drop the overlay
      console.log(`[builder] ${id} cutout ${probe.naturalWidth}x${probe.naturalHeight}`);
    } catch (e) {
      // Not fatal, and not recorded as a cutoutError -- the server's verdict is
      // the one that matters; this is just a fetch that can be retried by the
      // next poll.
      console.warn(`[builder] could not load the cutout for ${id}: ${e.message}`);
    }
    s.cutoutLoading = false;
  }

  /* Swap the panel between the cut-out subject and the whole styled picture.
     The cutout sits over the template's burst, which is the entire point of it
     on a cover; the full picture covers the burst completely. */
  function showVariant(id, variant) {
    const s = state.get(id), n = nodes[id];
    if (!s || !n) return;
    /* In the studio the choice needs no second file behind it -- the placed
       image IS the cutout, and saying so is the whole of it. In customer mode
       it still takes the PNG actually being there, or the toggle would promise
       a picture we do not have. */
    const useCutout = variant === 'cutout' && (MODE === 'studio' || !!s.cutoutUrl);
    s.variant = useCutout ? 'cutout' : 'styled';
    const el = (useCutout && s.cutoutEl) ? s.cutoutEl : s.el;
    const url = srcFor(s);
    if (!el || !url) return;
    // layout() measures from natW/natH, so they have to describe what is shown
    s.natW = el.naturalWidth || s.natW;
    s.natH = el.naturalHeight || s.natH;
    s.zoom = 1; s.ox = 0; s.oy = 0;
    n.img.setAttribute('href', url);
    n.img.setAttribute('opacity', 1);
    applyPanelClip(id);
    layout(id);
    /* A cut-out arriving (or chosen again) on the Classic cover: size it under
       the title and move the furniture off the face. */
    if ((classicBleed(id) || pictureCover(id)) && !CUSTOMISE && !ADMIN) { coverHints = null; autoPlaceCover(); }
    if (selected === id) syncPanel();
    refresh();
  }

  /* Ask for one panel to be styled again. Only reached for reasons that could
     plausibly come out differently -- see styleRetryable. */
  async function retryStyle(id) {
    const s = state.get(id);
    if (!s || s.demo || !saveId) return false;
    /* A model call, which is money. The artwork on an admin edit is already
       bought and already made. */
    if (ADMIN) { console.warn('[builder] admin edit: refusing to re-style — that is paid work'); return false; }
    if (s.styleState === STYLE_PENDING || s.styleState === STYLE_STYLING) return false;
    s.styleState = STYLE_PENDING; s.styleError = null; s.failCode = null;
    s.styleClockAt = Date.now();        // a retry gets the full four minutes too
    s.styleGaveUp = false;
    drawSlotFlag(id);
    if (selected === id) syncPanel();
    refresh();
    try {
      const res = await fetch(`/api/personalisation-style/${saveId}/${s.serverPanel || id}?retry=1`, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      // A dedupe hit answers 200 with deduped:true and the panel already done;
      // the poll picks that up on its next pass like any other 'done'.
      // A paused retry also answers 200: the server has queued it behind the
      // daily limit and will finish it, so there is nothing to raise here --
      // the next poll reports the panel as paused and the panel says so.
      // data.error first: a spend refusal sends words meant for the customer,
      // where data.reason is the short machine one meant for the log.
      if (!res.ok && !data.deduped) throw new Error(data.error || data.reason || `HTTP ${res.status}`);
      ensureStylePoll();
      return true;
    } catch (e) {
      s.styleState = STYLE_FAILED;
      s.styleError = e.message || 'retry failed';
      s.failCode = null;
      console.warn(`[builder] re-style of ${id} failed: ${s.styleError}`);
      drawSlotFlag(id);
      if (selected === id) syncPanel();
      refresh();
      return false;
    }
  }

  /* Re-send one photo, leaving every other slot alone. The original file is
     still in s.file: adoptEncoded only swaps it in once a send has succeeded,
     so a failed slot still holds what the customer chose. */
  function retryUpload(id) {
    const s = state.get(id);
    if (!s || s.demo || !s.file) return false;
    if (s.uploadState === PENDING || s.uploadState === UPLOADING) return false;
    if (ADMIN) { console.warn('[builder] admin edit: refusing to upload — the photographs are already paid for'); return; }
    (MODE === 'studio' ? uploadStudio : upload)(id, s.file);
    return true;
  }

  /* Put a slot in front of the customer -- used when Add to basket names one.

     Deliberately not just scrollIntoView. That call is animated (this site sets
     scroll-behavior: smooth), and an animated scroll is silently dropped in
     more places than is comfortable: iOS Safari before 15.4 ignores the options
     object outright, a background tab never runs the animation, and
     prefers-reduced-motion can cancel it. Being shown the panel matters more
     than the glide, so try the nice version, then check it actually happened
     and place the page directly if it did not. */
  function focusSlot(id) {
    select(id);
    const n = nodes[id];
    if (!n || !n.hit || !n.hit.getBoundingClientRect) return;
    const vh = () => window.innerHeight || document.documentElement.clientHeight || 0;
    const inView = () => {
      const r = n.hit.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= vh();
    };
    if (inView()) return;

    try { n.hit.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
    catch (e) { try { n.hit.scrollIntoView(); } catch (e2) { /* nothing more to try */ } }

    setTimeout(() => {
      if (inView()) return;
      const r = n.hit.getBoundingClientRect();
      const page = window.pageYOffset || document.documentElement.scrollTop || 0;
      const top = Math.max(0, r.top + page - Math.max(0, (vh() - r.height) / 2));
      // 'instant' is the only way past the page's own scroll-behavior: smooth
      try { window.scrollTo({ top, behavior: 'instant' }); }
      catch (e) { window.scrollTo(0, top); }
    }, 700);
  }

  /* The panel must show, and be measured from, the file that was actually
     stored -- not the original the customer dropped. Otherwise they position
     one image while another is kept, and the dpi reading (and the recipe's
     sourcePx / effectiveDpi) describe a file nobody has. Zoom and offset are
     in canvas units and the aspect ratio is unchanged, so the framing the
     customer set is preserved across the swap. */
  function adoptEncoded(id, encoded) {
    return new Promise((resolve) => {
      const s = state.get(id);
      if (!s || s.demo) return resolve();
      const url = URL.createObjectURL(encoded), probe = new Image();
      probe.onload = () => {
        const old = s.url;
        s.url = url; s.el = probe; s.file = encoded;
        s.natW = probe.naturalWidth || s.natW;
        s.natH = probe.naturalHeight || s.natH;
        const n = nodes[id];
        if (n && n.img) n.img.setAttribute("href", url);
        if (s.cut) { s.cutKey = null; applyCut(id); }   // recut from the stored file
        if (old && old !== url) { try { URL.revokeObjectURL(old); } catch (e) { /* already gone */ } }
        layout(id);                                     // recomputes s.dpi from natW
        if (selected === id) syncPanel();
        refresh();
        resolve();
      };
      probe.onerror = () => resolve();                  // keep the original rather than blank the panel
      probe.src = url;
    });
  }

  /* One photo, one request -- and one at a time. The first upload creates the
     document and hands back the id every later one has to carry, so they must
     not be in flight together: a board drop of twelve would otherwise race and
     create twelve documents. Queueing also keeps the "N to go" count honest. */
  /* A phone on a weak uplink can sit on an open socket indefinitely -- fetch
     has no timeout of its own, so a stalled upload used to hang the whole
     serial queue behind it with nothing but "Uploading…" to show for it.
     45s is comfortably longer than a 4 MiB post on a poor connection and short
     enough that a customer has not given up. */
  const UPLOAD_TIMEOUT_MS = 45000;
  // Doubles as the retry sentinel and as the words the customer reads.
  const TIMED_OUT = 'The upload timed out — the connection may be slow.';

  /* The reason a request failed, in the words the server used -- and failing
     that, the status. A 413 from Netlify's edge carries no body at all, which
     is how "Could not save the product" came to be the entire explanation for
     a payload problem. */
  async function readReply(res) {
    const text = await res.text().catch(() => '');
    try { return { data: JSON.parse(text), text }; } catch (e) { return { data: {}, text }; }
  }
  function reasonFrom(res, data, text, fallback) {
    if (data && data.error) return data.error;
    if (res.status === 413) {
      return 'The request was too large for the server to accept (HTTP 413) — ' +
        'this should not happen now the artwork is uploaded separately.';
    }
    const body = (text || '').trim().replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').slice(0, 140);
    return `${fallback} (HTTP ${res.status}${body ? ': ' + body : ''})`;
  }

  /** POST once, aborting at the timeout. Throws Error(TIMED_OUT) on abort. */
  async function postPhoto(fd) {
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ac ? setTimeout(() => ac.abort(), UPLOAD_TIMEOUT_MS) : null;
    let res;
    try {
      res = await fetch('/api/personalise-save',
        { method: 'POST', body: fd, ...(ac ? { signal: ac.signal } : {}) });
    } catch (e) {
      // An abort and a dropped connection both land here; only the first is
      // ours, and it is the one worth naming to the customer.
      if (ac && ac.signal.aborted) throw new Error(TIMED_OUT);
      throw e;
    } finally {
      if (timer) clearTimeout(timer);
    }
    const data = await res.json().catch(() => ({}));
    return { res, data };
  }

  /* Worth one silent retry: a timeout, and the gateway codes that mean the
     platform gave up rather than the function refusing us. A 4xx is a decision
     -- wrong file type, too large, bad id -- and repeating it would only waste
     the customer's data allowance to arrive at the same answer. */
  const worthRetrying = (status, message) =>
    message === TIMED_OUT || status === 502 || status === 503 || status === 504;

  /* ---------- studio uploads ---------- */
  /* Studio artwork cannot travel in the save request. Netlify's edge caps a
     function request at 6 MB and enforces it BEFORE the function runs, so the
     reply is a 413 with no body -- and a full-resolution transparent PNG cutout
     is 20 MB on its own. So the artwork goes up ahead of the save, in pieces,
     and the save carries a blob key per panel instead of the bytes.

     Chunks go one at a time, in order. The first is what issues the upload id
     and every later one quotes it back, so they cannot be in flight together --
     and sequential chunks are what makes the progress figure a real count
     rather than a guess. */
  const STUDIO_CHUNK_BYTES = 4 * 1024 * 1024;

  /** Hex sha256 of a Blob, or null where SubtleCrypto is unavailable. */
  async function sha256Hex(blob) {
    try {
      const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
      return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
    } catch (e) {
      // http:// on a LAN address, or an old browser. The server still checks
      // the byte count, which catches a lost chunk; this catches a corrupt one.
      return null;
    }
  }

  /** Send one file as chunks. Resolves with the final reply (key, bytes, sha256). */
  async function putChunks(file, onProgress) {
    const total = Math.max(1, Math.ceil(file.size / STUDIO_CHUNK_BYTES));
    let uploadId = '', last = null;
    for (let i = 0; i < total; i++) {
      const headers = {
        'Content-Type': 'application/octet-stream',
        'X-CSC-Internal-Secret': studioSecret(false),
        'X-Upload-Index': String(i),
        'X-Upload-Total': String(total),
        'X-Upload-Bytes': String(file.size),
        'X-Upload-Name': file.name || 'art.png',
      };
      if (uploadId) headers['X-Upload-Id'] = uploadId;
      const res = await fetch('/api/studio-upload', {
        method: 'POST', headers,
        body: file.slice(i * STUDIO_CHUNK_BYTES, (i + 1) * STUDIO_CHUNK_BYTES),
      });
      const { data, text } = await readReply(res);
      if (res.status === 401) {
        try { sessionStorage.removeItem('csc-studio-secret'); } catch (e) { /* private mode */ }
        throw new Error('That secret was not accepted — drop the image again to re-enter it.');
      }
      if (!res.ok || !data.ok) throw new Error(reasonFrom(res, data, text, 'Upload failed'));
      uploadId = data.uploadId;
      last = data;
      if (onProgress) onProgress(Math.round(((i + 1) / total) * 100));
    }
    return last;
  }

  let studioChain = Promise.resolve();
  function uploadStudio(id, file) {
    setUploadState(id, PENDING);
    const run = async () => {
      /* The slot may have been refilled while this waited its turn. Identity is
         the file itself rather than the state's flags: a replacement sets the
         slot back to PENDING, so a flag check would let the older upload write
         its key over the newer one's. */
      if (state.get(id) !== undefined && state.get(id).file !== file) return;
      const before = state.get(id);
      if (!before || before.demo) return;
      setUploadState(id, UPLOADING);
      try {
        const sending = await encodeForUpload(file);
        if (sending.size > STUDIO_MAX_BYTES) {
          throw new Error(`That image is ${Math.round(sending.size / 1048576)} MB, and the limit is `
            + `${STUDIO_MAX_BYTES / 1048576} MB.`);
        }
        const mine = await sha256Hex(sending);
        const done = await putChunks(sending, (pct) => {
          const s = state.get(id);
          if (s && s.file === file) { s.uploadPct = pct; if (drawSlotFlag(id)) refresh(); }
        });
        /* What landed has to be what was sent. The function assembles the file
           from separate blobs, and a chunk lost between them would otherwise be
           a print master with a band missing, found by whoever opens it. */
        if (mine && done.sha256 && mine !== done.sha256) {
          throw new Error('The artwork arrived corrupted — drop the image again.');
        }
        const s = state.get(id);
        if (!s || s.file !== file) return;      // replaced while in flight
        s.key = done.key;
        s.uploadPct = 100;
        setUploadState(id, UPLOADED);
      } catch (e) {
        if (state.get(id) && state.get(id).file !== file) return;
        const reason = e.message || 'Upload failed';
        console.warn(`[studio] upload failed for ${id}: ${reason}`);
        setUploadState(id, FAILED, reason);
      }
    };
    studioChain = studioChain.then(run);   // run never rejects
    return studioChain;
  }

  let uploadChain = Promise.resolve();
  function upload(id, file) {
    setUploadState(id, PENDING);   // counted as soon as it is queued
    const run = async () => {
      // The slot may have been cleared or replaced while this waited its turn.
      const before = state.get(id);
      if (!before || before.demo || before.uploadState !== PENDING) return;
      setUploadState(id, UPLOADING);
      /* A refusal for spending, as opposed to a refusal for the file. Declared
         out here because the catch below is what puts it on the slot. */
      let limitedByServer = false;
      try {
        const sending = await encodeForUpload(file);
        const buildBody = () => {
          // A FormData that has been handed to a consumed/aborted request is
          // not safe to send again, so each attempt gets its own.
          const fd = new FormData();
          fd.append("panelId", id);
          fd.append("photo", sending, sending.name || (id + ".jpg"));
          if (saveId) fd.append("id", saveId);
          if (consentAt) fd.append("consentAt", consentAt);
          /* The template decides styleSize, and the server cannot know it from
             the first photo alone -- the recipe does not arrive until Add to
             basket. Sent on every upload, not just the first: it costs nothing,
             and the first upload is the one that creates the document, so a
             cover has to be marked 4K before any styling starts. finalise()
             sets the field authoritatively later either way. */
          fd.append("templateId", TK);
          return fd;
        };

        let res, data;
        for (let attempt = 1; ; attempt++) {
          let status = 0, message = null;
          try {
            ({ res, data } = await postPhoto(buildBody()));
            if (res.ok && data.id) break;
            status = res.status;
            if (res.status === 429 && data.limited) limitedByServer = true;
            // The function answers with a reason on every refusal. Carry it
            // through verbatim rather than flattening everything to "Upload
            // failed": "too large once encoded" and "unsupported file type"
            // need different fixes from the customer, and only the reason
            // tells them apart.
            message = data.error || `Upload failed (HTTP ${res.status})`;
          } catch (e) {
            message = e.message || 'Upload failed';
          }
          if (attempt === 1 && worthRetrying(status, message)) {
            console.warn(`[builder] upload attempt 1 for ${id} failed (${message}) — retrying once`);
            continue;
          }
          throw new Error(message);
        }

        saveId = data.id;
        const s = state.get(id);
        if (s) {
          s.key = data.key;
          /* The server starts styling the moment it has the photo, so the slot
             is already waiting by the time this returns. A dedupe hit is
             reported as done on the very first poll. */
          s.styleState = STYLE_PENDING;
          s.styleError = null;
          s.failCode = null;
        }
        // the stored file is the one the customer should be working with
        if (sending !== file) await adoptEncoded(id, sending);
        setUploadState(id, UPLOADED);
        ensureStylePoll();
      } catch (e) {
        const reason = e.message || "Upload failed";
        // Set before setUploadState, which is what redraws the slot.
        const s = state.get(id);
        if (s) s.limited = limitedByServer;
        // The slot's tooltip carries the reason too, but a tooltip is no use on
        // a phone -- which is where these failures actually happen.
        console.warn(`[builder] upload ${limitedByServer ? 'refused' : 'failed'} for ${id}: ${reason}`);
        setUploadState(id, FAILED, reason);
      }
    };
    uploadChain = uploadChain.then(run);   // run never rejects
    return uploadChain;
  }

  /* A photo the styling stage cannot work from, refused before it is placed.

     Judged here rather than at Add to basket on purpose: uploading it, styling
     it and only then saying no would spend a model call and a minute of the
     customer's time to reach the same answer. Customer mode only -- studio
     work is prepared artwork, not a phone snap, and is never styled. */
  let rejected = null;   // { id, text, overPhoto? } -- surfaced by syncPanel for that slot
  const UNREADABLE_PHOTO = "We couldn't read that photo. Please use a JPEG or PNG.";

  function tooSmall(w, h) {
    return Math.min(w || 0, h || 0) < HARD_MIN_SOURCE_PX;
  }

  /* opts.presetKey is Open existing design's, and studio-only: an upload key
     studio-save will still accept, so the stored file is not sent again. Every
     drop, pick and paste passes nothing and takes the path it always took. */
  function place(id, file, opts = {}) {
    if (CUSTOMISE) return;          // a dropped file has nowhere to go here
    if (!hasConsent()) {                // belt and braces: picker, panel drop, board drop
      // Keep only the newest file per slot, so dropping twice does not upload twice.
      pendingConsent = pendingConsent.filter((w) => w.id !== id).concat([{ id, file }]);
      return;
    }
    /* The design as it was before this photograph existed. Held here because
       the slot is filled in an onload, long after the click that chose it --
       too late for the press to still be holding a snapshot. */
    const beforePhoto = snapshot();
    const url = URL.createObjectURL(file), probe = new Image();
    probe.onload = () => {
      if (MODE === 'customer' && tooSmall(probe.naturalWidth, probe.naturalHeight)) {
        rejected = {
          id,
          text: `This photo is too small to use — it is ${probe.naturalWidth} × ${probe.naturalHeight} `
            + `and we need at least ${HARD_MIN_SOURCE_PX} pixels on the shortest side.`,
        };
        try { URL.revokeObjectURL(url); } catch (e) { /* already gone */ }
        select(id); syncPanel(); refresh();
        return;
      }
      if (rejected && rejected.id === id) rejected = null;
      state.set(id, {
        url, el: probe, name: file.name, file, natW: probe.naturalWidth, natH: probe.naturalHeight,
        zoom: 1, ox: 0, oy: 0, cut: false, tol: 34, feather: 2,
        // Studio mode never uploads, so its slots stay stateless. A customer
        // slot is uploaded the moment it is filled, so it starts queued.
        // Both modes upload the moment a slot is filled, so both start queued.
        uploadState: PENDING, uploadError: null, uploadPct: null,
        styleState: null, styleError: null, failCode: null, styled: false,
        /* The panel this photograph was UPLOADED under, which stops being the
           panel it sits in the moment anything is swapped. Every conversation
           with the server -- the status poll, fetching the styled image, asking
           for a re-style -- is about this id, because it is the one the server
           knows. The slot id is only where it currently appears on screen. */
        serverPanel: id,
      });
      /* Studio only: guess what was dropped, then let them say otherwise. The
         customer path never guesses -- there the cutout is a file the server
         made, and its arrival is what selects the variant. */
      if (MODE === 'studio' && bleedable(id)) {
        const png = file.type === 'image/png' || /\.png$/i.test(file.name || '');
        state.get(id).variant = (png && looksCutOut(probe)) ? 'cutout' : 'styled';
        applyPanelClip(id);
      }
      drawSlotFlag(id);            // a replaced photo clears the old failure
      const n = nodes[id]; n.img.setAttribute('href', url); n.img.setAttribute('opacity', 1);
      if (n.num) n.num.setAttribute('opacity', 0); n.hit.classList.add('filled');
      if (n.plate) n.plate.setAttribute('opacity', 0);
      layout(id);
      if ((MODE === 'studio' && classicBleed(id)) || (pictureCover(id) && !CUSTOMISE && !ADMIN)) { coverHints = null; autoPlaceCover(); }
      select(id); refresh(); palette(probe); wrapFromImage(probe);
      /* One step for "a photograph went in", taken against how the design
         looked before it did. */
      commit(`photo:${id}`, beforePhoto);
      /* Both modes upload as photos are dropped -- studio mode through the
         chunked endpoint, because its artwork is far too big for one request
         and waiting until Save as product is what produced a 413 with no
         explanation attached to it. */
      if (ADMIN) { console.warn('[builder] admin edit: refusing to upload — the photographs are already paid for'); return; }
      if (MODE === 'studio' && opts.presetKey) {
        state.get(id).key = opts.presetKey;
        state.get(id).uploadPct = 100;
        setUploadState(id, UPLOADED);
        return;
      }
      (MODE === 'studio' ? uploadStudio : upload)(id, file);
    };
    /* A file the browser cannot display -- a HEIC outside Safari, a damaged
       download, a PDF renamed .jpg -- never fires onload, and used to leave the
       panel exactly as it was with nothing said: the photo simply did not
       appear. Say so, on that panel. A photo already in the slot stays there;
       the message sits over it until a readable one replaces it. */
    probe.onerror = () => {
      try { URL.revokeObjectURL(url); } catch (e) { /* already gone */ }
      const had = state.get(id);
      rejected = { id, text: UNREADABLE_PHOTO, overPhoto: !!(had && !had.demo) };
      console.warn(`[builder] ${id}: the browser could not read ${file.name || 'that file'} (${file.type || 'no type'})`);
      select(id); syncPanel(); refresh();
    };
    probe.src = url;
  }
  /* ---------- resize handles ---------- */
  /* A dashed box round the whole placed image -- the parts hanging outside the
     panel included, because that is exactly what the customer cannot otherwise
     see and is the thing they are trying to judge -- with a handle at each
     corner. Dragging a corner scales about the opposite one; dragging inside
     still pans, which is what the panel already did.

     Screen affordances only. They carry data-role="handles" and both exporters
     strip them, so nothing here reaches the recipe, the proof or the print --
     the drags only move the same zoom and ox/oy the slider has always set. */
  const HANDLE_HIT_PX = 32;      // finger-sized, per the touch guidance
  const HANDLE_DRAW_PX = 11;     // what is actually drawn inside that hit area
  const CORNERS = [[0, 0], [1, 0], [0, 1], [1, 1]];   // fx, fy

  /** Canvas units -> client pixels, the inverse of reading a pointer event. */
  function clientOf(x, y) {
    const b = svg.getBoundingClientRect(), k = unitsPerPx();
    const [vx, vy] = viewBoxNums();
    return { x: b.left + (x - vx) / k, y: b.top + (y - vy) / k };
  }

  function handleLayer() {
    if (!nodes.handles) {
      const g = mk('g', { 'data-role': 'handles' });
      nodes.handles = g;
    }
    // always last, so the box sits above the artwork and the text
    if (nodes.handles.parentNode !== svg || svg.lastChild !== nodes.handles) svg.appendChild(nodes.handles);
    return nodes.handles;
  }

  function drawHandles() {
    const g = handleLayer();
    const s = selected && state.get(selected);
    const r = selected && nodes[selected] && s && !s.demo && !moveMode ? imageRect(selected) : null;
    while (g.firstChild) g.removeChild(g.firstChild);
    /* Nothing to grab while the Hand has the board: a handle on screen that
       cannot be dragged is an invitation to a gesture that will pan instead. */
    if (hand) return;
    if (!r) return;
    const k = unitsPerPx();
    const box = mk('rect', {
      x: r.x, y: r.y, width: r.w, height: r.h, fill: 'none',
      stroke: '#EC008C', 'stroke-width': 2 * k, 'stroke-dasharray': `${9 * k} ${7 * k}`,
      'pointer-events': 'none', 'data-role': 'handles',
    });
    g.appendChild(box);
    CORNERS.forEach(([fx, fy]) => {
      const cx = r.x + fx * r.w, cy = r.y + fy * r.h;
      // The drawn dot, and over it an invisible square big enough for a finger.
      g.appendChild(mk('rect', {
        x: cx - (HANDLE_DRAW_PX / 2) * k, y: cy - (HANDLE_DRAW_PX / 2) * k,
        width: HANDLE_DRAW_PX * k, height: HANDLE_DRAW_PX * k,
        fill: '#fff', stroke: '#EC008C', 'stroke-width': 2 * k,
        'pointer-events': 'none', 'data-role': 'handles',
      }));
      const grab = mk('rect', {
        x: cx - (HANDLE_HIT_PX / 2) * k, y: cy - (HANDLE_HIT_PX / 2) * k,
        width: HANDLE_HIT_PX * k, height: HANDLE_HIT_PX * k,
        fill: 'transparent', 'data-role': 'handles',
      });
      grab.style.cursor = (fx === fy) ? 'nwse-resize' : 'nesw-resize';
      grab.style.touchAction = 'none';
      wireHandle(grab, fx, fy);
      g.appendChild(grab);
    });
  }

  /** One corner. fx/fy is the corner being dragged; the opposite one is held. */
  function wireHandle(el, fx, fy) {
    let drag = null;
    el.addEventListener('pointerdown', (e) => {
      const id = selected, s = id && state.get(id);
      if (!s || s.demo) return;
      e.preventDefault(); e.stopPropagation();
      // Capture keeps the drag alive when the pointer leaves the small handle,
      // but it is not worth losing the gesture over: Safari has refused it on
      // pointers it does not consider active, and a synthetic one always does.
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* drag on without it */ }
      const r = imageRect(id);
      // The held corner and the dragged one, both in client pixels, so the
      // gesture can be measured along the diagonal between them.
      const anchor = clientOf(r.x + (1 - fx) * r.w, r.y + (1 - fy) * r.h);
      const corner = clientOf(r.x + fx * r.w, r.y + fy * r.h);
      drag = {
        id, zoom: s.zoom,
        // the corner diagonally opposite, held still for the whole gesture
        ax: r.x + (1 - fx) * r.w, ay: r.y + (1 - fy) * r.h,
        anchor, vx: corner.x - anchor.x, vy: corner.y - anchor.y,
      };
    });
    el.addEventListener('pointermove', (e) => {
      if (!drag) return;
      e.preventDefault(); e.stopPropagation();
      /* How far along the original corner-to-anchor diagonal the pointer now
         sits, as a fraction. A projection rather than a per-axis ratio: it
         scales uniformly whichever way the hand moves, and it goes NEGATIVE
         when the corner is dragged past the anchor instead of folding back
         into growth -- which an earlier abs() did, so dragging inwards made
         the photo bigger and it could never be shrunk again. */
      const vv = drag.vx * drag.vx + drag.vy * drag.vy;
      if (!vv) return;
      const px = e.clientX - drag.anchor.x, py = e.clientY - drag.anchor.y;
      const f = Math.max(0, (px * drag.vx + py * drag.vy) / vv);
      zoomAbout(drag.id, drag.zoom * f, drag.ax, drag.ay, 1 - fx, 1 - fy);
    });
    const end = () => { drag = null; };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }

  /* Transparency is the tell. A studio operator dropping a cutout is dropping a
     PNG with the background already gone, and asking them to then say so is
     asking them to repeat themselves. Sampled at 320px rather than read at full
     size: a genuine cutout has whole regions missing, so it shows at any
     resolution, and a 4096-square image is sixteen million pixels to walk.

     The 1% floor is what keeps a rounded corner or an antialiased edge from
     being mistaken for a cut-out subject. */
  function looksCutOut(el) {
    const W = Math.max(1, Math.min(320, el.naturalWidth || 1));
    const H = Math.max(1, Math.min(320, el.naturalHeight || 1));
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const g = cv.getContext('2d', { willReadFrequently: true });
    if (!g) return false;
    g.clearRect(0, 0, W, H);
    g.drawImage(el, 0, 0, W, H);
    let d;
    try { d = g.getImageData(0, 0, W, H).data; } catch (e) { return false; }
    let clear = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] < 250) clear++;
    return clear / (W * H) > 0.01;
  }

  /* A panel does two things with the pointer: a press-and-move repositions the
     photo; a press-and-release without moving opens the file chooser. The same
     gesture split as a photo app -- tap to change, drag to move. */
  const CLICK_SLOP = 6;   // px of movement before a press counts as a drag
  function wire(id) {
    const hit = nodes[id].hit; let drag = null, moved = false;
    /* Live pointers on this panel. One is a pan, two are a pinch -- and the
       pinch has to cancel the pan the first finger already started, or the
       photo lurches sideways as the second finger lands. */
    const touches = new Map();
    let pinch = null;

    /* The same basis as clientOf and every drag: one conversion, read from the
       viewBox in force. */
    const svgPoint = (e) => {
      const b = svg.getBoundingClientRect();
      const k = unitsPerPx();
      const [vx, vy] = viewBoxNums();
      return { x: vx + (e.clientX - b.left) * k, y: vy + (e.clientY - b.top) * k };
    };

    hit.addEventListener('pointerdown', (e) => {
      if (moveMode || CUSTOMISE) return;   // the artwork does not pan or pinch
      touches.set(e.pointerId, e);
      if (touches.size === 2) {
        const s = state.get(id); if (!s || s.demo) return;
        drag = null; hit.classList.remove('dragging');   // the pan is off
        const [a, b] = [...touches.values()];
        const mid = svgPoint({ clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2 });
        const r = imageRect(id);
        pinch = {
          zoom: s.zoom, dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1,
          ax: mid.x, ay: mid.y,
          // where the pinch centre sits within the image, held there throughout
          fx: r.w ? (mid.x - r.x) / r.w : 0.5, fy: r.h ? (mid.y - r.y) / r.h : 0.5,
        };
        return;
      }
      select(id); moved = false;
      const s = state.get(id); if (!s) return;
      hit.setPointerCapture(e.pointerId); hit.classList.add('dragging');
      drag = {
        px: e.clientX, py: e.clientY, ox: s.ox, oy: s.oy,
        k: unitsPerPx(),
      };
    });
    hit.addEventListener('pointermove', (e) => {
      if (touches.has(e.pointerId)) touches.set(e.pointerId, e);
      if (pinch && touches.size >= 2) {
        const [a, b] = [...touches.values()];
        const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1;
        moved = true;
        zoomAbout(id, pinch.zoom * (d / pinch.dist), pinch.ax, pinch.ay, pinch.fx, pinch.fy);
        return;
      }
      if (!drag) return;
      if (!moved && Math.hypot(e.clientX - drag.px, e.clientY - drag.py) < CLICK_SLOP) return;
      moved = true;
      const s = state.get(id);
      s.ox = drag.ox + (e.clientX - drag.px) * drag.k; s.oy = drag.oy + (e.clientY - drag.py) * drag.k; layout(id);
    });
    const end = (e) => {
      if (e && touches.has(e.pointerId)) touches.delete(e.pointerId);
      if (touches.size < 2) pinch = null;
      drag = null; hit.classList.remove('dragging');
    };
    hit.addEventListener('pointerup', end); hit.addEventListener('pointercancel', end);
    // click fires after pointerup; only treat it as "choose a photo" if the
    // pointer didn't travel -- otherwise it was a reposition
    /* Enter and Space on a focused panel do what a tap does. The panels have
       carried tabIndex 0 and role="button" since they were built, which
       promised keyboard operation that was never actually wired -- an SVG
       element does not synthesise a click from Enter the way a <button> does. */
    /* Arrows nudge the photo, Shift+arrows resize it -- the same two things the
       handles do, for anyone not using a pointer. The step is a fraction of the
       panel rather than a pixel count, so it feels the same on a 4200-wide
       cover as on a strip panel. */
    const NUDGE = 0.02;        // of the panel's width/height
    const NUDGE_ZOOM = 0.05;
    hit.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
        e.preventDefault();
        hit.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        return;
      }
      const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (!dir) return;
      const s = state.get(id); if (!s || s.demo || moveMode) return;
      e.preventDefault();
      const p = nodes[id].panel;
      if (e.shiftKey) {
        // Up/right grow, down/left shrink, about the middle of the panel so the
        // subject does not walk off while being resized.
        const grow = dir[0] + dir[1] * -1 > 0 ? 1 : -1;
        const r = imageRect(id);
        zoomAbout(id, s.zoom + grow * NUDGE_ZOOM,
          p.x + p.width / 2, p.y + p.height / 2,
          r.w ? (p.x + p.width / 2 - r.x) / r.w : 0.5,
          r.h ? (p.y + p.height / 2 - r.y) / r.h : 0.5);
      } else {
        s.ox += dir[0] * p.width * NUDGE;
        s.oy += dir[1] * p.height * NUDGE;
        layout(id);
        if (selected === id) syncPanel();
      }
    });
    hit.addEventListener('click', () => {
      // A swap in progress claims the next tap, whatever it lands on.
      if (handleSwapTap(id)) { moved = false; return; }
      if (!moveMode && !moved) {
        /* A failed slot promises "tap to retry" on its face, so a tap has to
           mean that and not the file chooser -- re-picking the same photo
           would be a puzzling thing to have to do, and would lose the framing.

           Which retry depends on which half failed: the upload, or the styling
           of a photo that uploaded fine. A refusal the model will repeat -- a
           safety block, or a spent cap -- promises no such thing on its face,
           so a tap there opens the chooser, which is the only thing that can
           actually help. */
        const s = state.get(id);
        if (s && !s.demo && s.uploadState === FAILED) retryUpload(id);
        else if (s && !s.demo && s.styleState === STYLE_FAILED && styleRetryable(s.styleError)) {
          retryStyle(id);
        } else ask(id);
      }
      moved = false;
    });
    hit.addEventListener('wheel', (e) => {
      const s = state.get(id); if (!s) return; e.preventDefault();
      s.zoom = Math.min(maxZoomFor(id), Math.max(minZoomFor(id), s.zoom * (e.deltaY < 0 ? 1.08 : 0.93)));
      layout(id); if (selected === id) syncPanel();
    }, { passive: false });
    hit.addEventListener('dragover', (e) => e.preventDefault());
    hit.addEventListener('drop', (e) => {
      e.preventDefault(); e.stopPropagation();
      const f = [...e.dataTransfer.files].find((ff) => ff.type.startsWith('image/')); if (f) place(id, f);
    });
  }
  /* ---------- consent ---------- */
  /* Must be given before the first photo goes in. The timestamp is what ends up
     on the pendingPersonalisation document as consentAt. */
  let consentAt = null;
  const consentBox = $('consent');            // customer mode only
  /* Studio mode has nothing to consent to: the photos are never uploaded, so
     they stay in the browser for the length of the session and go no further. */
  /* Admin mode has no consent box and needs none: the customer consented when
     they uploaded, and nothing here uploads anything. Without this the gates
     would all be shut against a checkbox that is not on the page. */
  const consented = () => MODE === 'studio' || ADMIN || !!(consentBox && consentBox.checked);
  const on = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };

  /* ---------- undo: the design, and nothing else ----------

     A step is a snapshot of the DESIGN SLICE -- the numbers and words a
     customer chose -- and nothing that was bought. It never touches key,
     styledKey, cutoutKey, cutoutUrl, cutoutEl, the upload or style fields,
     serverPanel, file, el or url, so undoing and redoing cannot re-trigger a
     cut-out, a Gemini call or an upload. Those live on the same state objects
     and are simply left alone.

     Not a recipe replay. recipe() is a complete description and applyRecipe()
     is not its inverse -- it restores text, boxes, background and output and
     never touches a panel -- so a round trip through it would quietly lose
     every crop. Assigning the fields back and calling the redraw the builder
     already uses is both smaller and honest about what it restores.

     The view is deliberately absent. Zoom and pan are a magnifying glass, not
     the design, and undoing a zoom is not what anybody means by undo. */

  const UNDO_LIMIT = 50;
  const undoStack = [], redoStack = [];
  /* A cleared photo keeps its state object here, so undo can put BACK THE SAME
     ONE -- with its upload keys, its styled copy and its cut-out intact. A
     fresh object would mean a fresh upload of a photograph the server already
     has. */
  const clearedPanels = new Map();
  let restoring = false;            // no snapshots while we are putting one back
  let typingTimer = null, typingLabel = null;

  const num = (v, or = 0) => (Number.isFinite(v) ? v : or);

  /** Everything a design is, as plain data. */
  function snapshot() {
    if (!T) return null;
    return {
      template: TK,
      /* Which slot is highlighted. A screen affordance, and in the snapshot
         anyway for two reasons: undo should put the customer back where they
         were, and the selected panel's outline is drawn in the accent colour
         INSIDE the exported scene -- so leaving it out would make an undone
         design differ from the original by one stroke. */
      selected,
      fmt,
      sizeKey: T.size ? T.size.key : null,
      cutoutClip: { ...cutoutClip },
      bg,
      wrapColour,
      artColours: Array.isArray(artColours) ? artColours.slice() : null,
      logo: T.logo ? {
        href: T.logo.href || null, custom: T.logo.custom || null,
        fillPlate: !!T.logo.fillPlate,
      } : null,
      text: (T.text || []).map((f) => ({
        id: f.id, value: f.value,
        colours: Array.isArray(f.colours) ? f.colours.slice() : null,
        stroke: f.stroke || null,
        strokeScale: num(f.strokeScale, 1), sizeScale: num(f.sizeScale, 1),
        rot: num(f.rot, 0),
        pos: f.pos ? { x: f.pos.x, y: f.pos.y } : null,
        linked: f.linked !== false,
        free: !!f.free,
        follow: f.follow === undefined ? undefined : f.follow,
      })),
      boxes: (T.boxes || []).map((b) => ({
        id: b.id, dx: num(b.dx), dy: num(b.dy),
        fillColour: b.fillColour || null, shadowColour: b.shadowColour || null,
        fills: boxFillsRecord(b),
        auto: b.auto !== false,
      })),
      movables: T.movables ? clone(T.movables) : null,
      /* Panels: the crop and the choice, never the files behind them. A panel
         that has been cleared is recorded as absent, and its object waits in
         clearedPanels for an undo to ask for it. */
      panels: (T.panels || []).map((p) => {
        const s = state.get(p.id);
        if (!s) return { id: p.id, empty: true };
        return {
          id: p.id, empty: false,
          zoom: num(s.zoom, 1), ox: num(s.ox), oy: num(s.oy),
          cut: !!s.cut, tol: num(s.tol, 34), feather: num(s.feather, 2),
          variant: s.variant || null,
        };
      }),
    };
  }

  /** Put one back. Only the fields above are written. */
  function restore(snap) {
    if (!snap) return;
    restoring = true;
    /* Where the caret was. A restore rebuilds the rail, so the field being
       typed into is replaced by a new element -- and somebody who presses
       Undo mid-sentence should not also lose their place in it. */
    const focused = document.activeElement;
    const caret = focused && focused.id && /^tx-/.test(focused.id)
      ? { id: focused.id, at: focused.selectionStart } : null;
    try {
      const sheetMoved = snap.template !== TK
        || snap.fmt !== fmt
        || (T.size ? T.size.key : null) !== snap.sizeKey;

      if (snap.template !== TK) load(snap.template);

      fmt = snap.fmt;
      const fs = $('fmtSel'); if (fs) fs.value = fmt;
      if (snap.sizeKey && T.sizes) {
        const i = T.sizes.findIndex((z) => z.key === snap.sizeKey);
        if (i >= 0) { T.size = T.sizes[i]; const ss = $('sizeSel'); if (ss) ss.value = String(i); }
      }
      cutoutClip = normaliseCutoutClip(snap.cutoutClip) || cutoutClip;
      if (snap.artColours) artColours = snap.artColours.slice();
      if (!wrapLocked && snap.wrapColour !== undefined) setWrapColour(snap.wrapColour);
      if (snap.logo && T.logo) {
        if (snap.logo.href) T.logo.href = snap.logo.href;
        T.logo.custom = snap.logo.custom;
        T.logo.fillPlate = snap.logo.fillPlate;
      }

      for (const t of snap.text) {
        const f = (T.text || []).find((x) => x.id === t.id); if (!f) continue;
        f.value = t.value;
        if (t.colours) f.colours = t.colours.slice();
        f.stroke = t.stroke; f.strokeScale = t.strokeScale; f.sizeScale = t.sizeScale;
        f.rot = t.rot; f.linked = t.linked; f.free = !!t.free;
        if (t.follow !== undefined) f.follow = t.follow;
        if (t.pos) f.pos = { x: t.pos.x, y: t.pos.y };
      }
      for (const b of snap.boxes) {
        const box = (T.boxes || []).find((x) => x.id === b.id); if (!box) continue;
        box.dx = b.dx; box.dy = b.dy;
        if (b.fillColour) box.fillColour = b.fillColour;
        if (b.shadowColour) box.shadowColour = b.shadowColour;
        restoreBoxFills(box, b.fills);
        if (T.layout) box.auto = b.auto !== false;
      }
      if (snap.movables && T.movables) T.movables = clone(snap.movables);

      /* Panels. An entry that was cleared comes back from the side table --
         the SAME object, so every key the server knows comes with it. */
      for (const p of snap.panels) {
        if (p.empty) {
          const live = state.get(p.id);
          if (live) { clearedPanels.set(p.id, live); state.delete(p.id); }
          continue;
        }
        let s = state.get(p.id);
        if (!s && clearedPanels.has(p.id)) { s = clearedPanels.get(p.id); state.set(p.id, s); }
        if (!s) continue;
        s.zoom = p.zoom; s.ox = p.ox; s.oy = p.oy;
        s.cut = p.cut; s.tol = p.tol; s.feather = p.feather;
        if (p.variant) s.variant = p.variant;
      }

      /* The redraw the builder already has. A sheet that changed shape goes
         the whole way round, because the panels have to be re-fitted to it. */
      if (sheetMoved) {
        rebuildKeepingImages();
      } else {
        build(); rail();
        for (const p of (T.panels || [])) {
          const s = state.get(p.id), n = nodes[p.id];
          if (!s || !n) continue;
          n.img.setAttribute('href', srcFor(s));
          n.img.setAttribute('opacity', s.uploadState && s.uploadState !== UPLOADED ? 0.45 : 1);
          if (n.num) n.num.setAttribute('opacity', 0);
          if (n.plate) n.plate.setAttribute('opacity', 0);
          n.hit.classList.add('filled');
          applyPanelClip(p.id); layout(p.id); drawSlotFlag(p.id);
        }
        applyTint(); layoutAllText(); placeLogo();
        drawGuides(); drawFaceGuide();
        nodes.handles = null; if (selected) drawHandles();
      }
      if (snap.bg) setBg(snap.bg);
      /* Unconditionally: build() has just made fresh nodes, all of them
         outlined in black, and `selected` still names the old one -- so a
         guard on "has it changed" would leave nothing highlighted. */
      if (snap.selected && nodes[snap.selected]) select(snap.selected);
      refresh(); syncPanel(); syncUndoUI();
      if (caret) {
        const again = $(caret.id) || document.getElementById(caret.id);
        if (again) {
          try {
            again.focus();
            const at = Math.min(caret.at ?? again.value.length, again.value.length);
            again.setSelectionRange(at, at);
          } catch (e) { /* not focusable here */ }
        }
      }
    } finally { restoring = false; }
  }

  /** Are the two designs the same? Cheap, and only used to drop empty steps. */
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  /**
   * Remember where we were, BEFORE the change that is about to happen.
   *
   * Called at the moment an action commits. A drag calls it once, on
   * pointerup, with the position the finger started from -- which is why the
   * snapshot is taken at the start of the gesture and only PUSHED at the end.
   */
  function commit(label, before) {
    if (restoring || !T) return;
    const prev = before || snapshot();
    const now = snapshot();
    if (!prev || !now || same(prev, now)) return false;
    undoStack.push({ label, snap: prev });
    if (undoStack.length > UNDO_LIMIT) undoStack.shift();
    redoStack.length = 0;          // a new move ends the future that was there
    syncUndoUI();
    return true;
  }

  /** A gesture: take the before now, push it when the hand comes off. */
  const beginStep = () => snapshot();
  const endStep = (label, before) => commit(label, before);

  /* The design as it was when this burst of typing began.
 
     Taken on KEYDOWN, before the character lands. Taking it on `input` -- the
     obvious place, since that is where the value is read -- is one keystroke
     too late: the first letter of the burst is already in the field, so undo
     went back to "ABCDE" + one letter instead of to "ABCDE", and the earliest
     burst could never be undone at all. Typing ABCDE, XY and two backspaces
     gave three steps that landed on ...ABCDEX, ...ABCDEX and ...EDITIONA
     rather than the three the customer made. */
  let typingBaseline = null;
  const armTyping = () => { if (!restoring && !typingBaseline) typingBaseline = snapshot(); };
  const typingBefore = () => typingBaseline || snapshot();

  /** Typing: one step per burst, not one per keystroke. */
  function commitTyping(label, before) {
    if (restoring) return;
    if (typingTimer) clearTimeout(typingTimer);
    if (!typingLabel) typingLabel = { label, before };
    typingTimer = setTimeout(() => {
      const held = typingLabel; typingLabel = null; typingTimer = null;
      typingBaseline = null;
      if (held) commit(held.label, held.before);
    }, 400);
  }
  /** Anything else committing must not leave a half-finished word behind. */
  function flushTyping() {
    if (!typingTimer) return;
    clearTimeout(typingTimer); typingTimer = null;
    const held = typingLabel; typingLabel = null;
    typingBaseline = null;
    if (held) commit(held.label, held.before);
  }

  function undo() {
    flushTyping();
    if (!undoStack.length) return;
    const step = undoStack.pop();
    redoStack.push({ label: step.label, snap: snapshot() });
    restore(step.snap);
    dropHeldBefore();
    syncUndoUI();
  }
  function redo() {
    flushTyping();
    if (!redoStack.length) return;
    const step = redoStack.pop();
    undoStack.push({ label: step.label, snap: snapshot() });
    restore(step.snap);
    dropHeldBefore();
    syncUndoUI();
  }
  /* A "before" photographed ahead of an undo or redo describes a design that
     no longer exists. Held, it was committed by the next ordinary click within
     600 ms (see armStep/holdBefore below): an interaction that arms but changes
     nothing -- a pan with the Hand tool, a tap on a panel -- leaves its before
     waiting, Undo restores an older design, and the next click then booked
     "before = the design you just undid" as a new step. That step re-applied
     the undone change on the following Undo and emptied the redo stack. */
  function dropHeldBefore() {
    pendingBefore = null;
    clearTimeout(pendingClear);
    stepScheduled = null;
    stepGeneration++;            // and a commit already queued with an old before is void
  }

  function syncUndoUI() {
    const u = $('undoBtn'); if (u) u.disabled = !undoStack.length;
    const r = $('redoBtn'); if (r) r.disabled = !redoStack.length;
  }


  /* ---------- working undo ---------- */

  /* ---------- when a step is taken ----------

     Rather than a commit() at the end of nineteen handlers -- which is
     nineteen chances to forget one, and the forgotten one is always the one
     somebody uses -- the design is photographed BEFORE an interaction and
     compared after it. commit() drops a step whose before and after are the
     same, so being generous here costs nothing: a click that changes nothing
     records nothing.

     The timing is what makes it one step rather than forty. A slider is armed
     on pointerdown and fired on pointerup, so the hundred input events in
     between are a single move. A button arms and fires on the same press. And
     the photograph is held until a commit succeeds or six hundred milliseconds
     pass with nothing happening, because a <select> does not always send a
     pointerup this element can see. */
  let pendingBefore = null, pendingClear = null;
  const holdBefore = () => {
    clearTimeout(pendingClear);
    pendingClear = setTimeout(() => { pendingBefore = null; }, 600);
  };
  /* The view controls and undo itself: pressing Undo must not record pressing
     Undo, which would bury the redo it just created. */
  const noStep = (e) => !!(e.target && e.target.closest && e.target.closest('[data-no-undo]'));

  const armStep = (e) => {
    if (restoring || noStep(e)) return;
    if (!pendingBefore) pendingBefore = snapshot();
    holdBefore();
  };
  let stepScheduled = null, stepGeneration = 0;
  const fireStep = (label) => {
    if (restoring || !pendingBefore) return;
    /* A slider sends pointerup AND change for one gesture, and a button sends
       pointerup AND click. Both would otherwise book the same move twice --
       once each, identical, so an undo would appear to do nothing. One per
       photograph taken. */
    if (stepScheduled === pendingBefore) return;
    const before = pendingBefore, generation = stepGeneration;
    stepScheduled = before;
    /* Deferred, so the handler that is about to run has run. */
    setTimeout(() => {
      if (generation !== stepGeneration) return;   // an undo or redo came in between
      stepScheduled = null;
      if (commit(label, before) && pendingBefore === before) pendingBefore = null;
    }, 0);
    holdBefore();
  };

  root.addEventListener('pointerdown', armStep, true);
  root.addEventListener('keydown', (e) => {
    /* In a text field this is the only moment BEFORE the character exists. */
    if (typingInto(e.target)) armTyping(); else armStep(e);
  }, true);
  root.addEventListener('pointerup', (e) => { if (!noStep(e)) fireStep('drag'); }, true);
  root.addEventListener('click', (e) => { if (!noStep(e)) fireStep('press'); }, true);
  root.addEventListener('change', (e) => {
    if (noStep(e)) return;
    /* A text field commits on its own timer; letting this fire as well would
       cut a sentence into two steps at the blur. */
    if (typingInto(e.target) && e.target.type !== 'checkbox' && e.target.type !== 'range'
      && e.target.type !== 'color') return;
    armStep(e); fireStep('change');
  }, true);

  on('undoBtn', 'click', () => undo());
  on('redoBtn', 'click', () => redo());

  /** Is the caret in something the browser should undo for itself? */
  const typingInto = (el) => !!(el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA'
    || el.isContentEditable));

  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const key = (e.key || '').toLowerCase();
    if (key !== 'z' && key !== 'y') return;
    /* A text field has its own undo, and taking it would be worse than not
       offering one: somebody correcting a typo would lose the whole caption. */
    if (typingInto(e.target)) return;
    e.preventDefault();
    if (key === 'y' || (key === 'z' && e.shiftKey)) redo(); else undo();
  });


  /* ---------- working the view ---------- */

  /** The zoom controls, and whether each can do anything. */
  function syncViewUI() {
    const pct = $('viewPct'); if (pct) pct.textContent = `${Math.round(view.zoom * 100)}%`;
    const out = $('viewOut'); if (out) out.disabled = view.zoom <= VIEW_MIN + 1e-6;
    const inn = $('viewIn'); if (inn) inn.disabled = view.zoom >= VIEW_MAX - 1e-6;
    const fit = $('viewFit'); if (fit) fit.disabled = !zoomed();
    const hd = $('viewHand');
    if (hd) {
      hd.setAttribute('aria-pressed', String(hand));
      /* Never disabled. It may be picked up at Fit -- a drag then does nothing,
         which is the honest answer -- and greying it out would make the mode
         look broken rather than idle. */
      hd.title = hand
        ? 'Move around — nothing in the design moves. Click to edit again.'
        : 'Move around — nothing in the design moves';
    }
    /* Something to hang a cursor off, and what the pan handler below asks. */
    if (board) {
      board.classList.toggle('view-zoomed', zoomed());
      board.classList.toggle('hand-on', hand);
    }
  }

  /** A pointer event in canvas units, through the viewBox in force. */
  function viewPoint(e) {
    const b = svg.getBoundingClientRect();
    const k = unitsPerPx();
    const [vx, vy] = viewBoxNums();
    return { x: vx + (e.clientX - b.left) * k, y: vy + (e.clientY - b.top) * k };
  }

  on('viewIn', 'click', () => setZoom(view.zoom + VIEW_STEP));
  on('viewOut', 'click', () => setZoom(view.zoom - VIEW_STEP));
  on('viewFit', 'click', () => { resetView(); applyView(); });
  on('viewHand', 'click', () => setHand(!hand));

  /* Space holds the Hand down, the way every drawing program does it, and lets
     it go again on release -- restoring what it was rather than leaving it on,
     because somebody who was editing expects to still be editing.

     Not while typing: a space in a caption is a space, and this used to be the
     kind of thing that ate one. Keyed on the code rather than the key, so a
     layout that puts something else on that key still works. */
  root.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || e.repeat || typing()) return;
    if (handBeforeSpace === null) handBeforeSpace = hand;
    /* Only once the Hand is actually wanted: preventDefault on a space that is
       going into a text field would swallow it. */
    e.preventDefault();
    setHand(true);
  });
  root.addEventListener('keyup', (e) => {
    if (e.code !== 'Space' || handBeforeSpace === null) return;
    const was = handBeforeSpace;
    handBeforeSpace = null;
    setHand(was);
  });
  /* A window that loses focus mid-hold never sees the keyup, and the Hand would
     stay down for good. */
  window.addEventListener('blur', () => {
    if (handBeforeSpace === null) return;
    const was = handBeforeSpace;
    handBeforeSpace = null;
    setHand(was);
  });

  /* Ctrl and the wheel, about the cursor -- the convention every drawing
     program uses, and the one gesture a trackpad pinch already sends. A PLAIN
     wheel is left alone: the board is in the middle of a page people scroll. */
  svg.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    const at = viewPoint(e);
    /* deltaY is per-line on some mice and per-pixel on others, so only its
       direction is trusted. */
    setZoom(view.zoom + (e.deltaY < 0 ? VIEW_STEP : -VIEW_STEP), at);
  }, { passive: false });

  /**
   * Is this pointer on something that already has a use for it?
   *
   * A photograph, a text field, a box or a resize handle each own their drag.
   * The view may only pan what is left -- the burst, the border, the paper
   * around the design -- so a zoomed board can be moved without taking a
   * gesture away from anything.
   */
  const ownsPointer = (target) => !!(target && target.closest
    && target.closest('.hit, text, [data-role="handles"], [data-role="box"]'));

  /* Panning the view. One finger on empty board when zoomed, or two fingers
     anywhere that is not a photograph -- a two-finger gesture ON a photograph
     is its pinch, and that is older than this. */
  {
    const down = new Map();
    let pan = null;

    const mid = (a, b) => ({ x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 });

    /* CAPTURE, not bubble, and that is the whole mechanism of the Hand.
       A photograph, a text field, a box and a handle all listen on themselves,
       and they are descendants of this <svg> -- so in the bubble phase they have
       already started their drag by the time anything here runs. Capturing here
       and stopping propagation is what takes the gesture off them. Without the
       Hand the behaviour is unchanged: the early returns below decline the
       gesture and it carries on down to whatever owns it. */
    svg.addEventListener('pointerdown', (e) => {
      down.set(e.pointerId, e);
      const two = down.size === 2;

      if (hand) {
        /* Every drag on the board, wherever it lands. Stopped here so nothing
           underneath can select, move, resize or pinch while the Hand is out --
           including the second finger of a pinch on a photograph. */
        e.preventDefault();
        e.stopPropagation();
        /* At Fit there is nothing to pan, and the answer to a drag is that
           nothing happens -- NOT that the design gets edited instead. The
           gesture is still swallowed above. */
        if (!zoomed()) return;
        /* One finger is enough with the Hand out, so the midpoint of two is not
           wanted: it would make a second finger landing lurch the view. */
        pan = {
          px: e.clientX, py: e.clientY,
          ox: view.panX, oy: view.panY, k: unitsPerPx(), two: false,
        };
        board.classList.add('view-panning');
        return;
      }

      if (!two && (!zoomed() || ownsPointer(e.target))) return;
      if (two && ownsPointer(e.target)) return;      // the photo's pinch
      if (!zoomed()) return;
      const p = two ? mid(...down.values()) : { x: e.clientX, y: e.clientY };
      pan = { px: p.x, py: p.y, ox: view.panX, oy: view.panY, k: unitsPerPx(), two };
      board.classList.add('view-panning');
    }, { capture: true });

    svg.addEventListener('pointermove', (e) => {
      if (down.has(e.pointerId)) down.set(e.pointerId, e);
      /* While the Hand is out nothing downstream may see a move either: a
         pointerdown it never received followed by moves it does is how a
         half-started drag happens. */
      if (hand) e.stopPropagation();
      if (!pan) return;
      const p = pan.two && down.size === 2 ? mid(...down.values()) : { x: e.clientX, y: e.clientY };
      /* MINUS: dragging right should bring what is to the left into view, the
         way a hand on paper moves the paper rather than the window. */
      view.panX = pan.ox - (p.x - pan.px) * pan.k;
      view.panY = pan.oy - (p.y - pan.py) * pan.k;
      applyView();
    }, { capture: true });

    const lift = (e) => {
      down.delete(e.pointerId);
      if (hand) e.stopPropagation();
      if (pan && down.size < (pan.two ? 2 : 1)) { pan = null; board.classList.remove('view-panning'); }
    };
    svg.addEventListener('pointerup', lift, { capture: true });
    svg.addEventListener('pointercancel', lift, { capture: true });
  }

  if (consentBox) consentBox.addEventListener('change', () => {
    if (consentBox.checked) consentAt = consentAt || new Date().toISOString();
    else consentAt = null;
    const box = $('consentBox');
    if (box) box.classList.remove('b-need');
    $('consentHint').textContent = consentBox.checked
      ? 'Thanks — you can add your photos now.'
      : 'Tick this before adding your first photo.';
    refresh();
    /* Anything dropped while it was unticked goes in now, in the order it was
       dropped. Cleared first: place() calls back into hasConsent(), and a
       queue that is still holding the file would re-queue it for ever. */
    if (consentBox.checked && pendingConsent.length) {
      const waiting = pendingConsent;
      pendingConsent = [];
      console.log(`[builder] consent given — starting ${waiting.length} held upload(s)`);
      waiting.forEach((w) => place(w.id, w.file));
    }
  });
  /* Photos dropped before the box is ticked. Held in memory rather than
     refused: the customer has already chosen their picture, and making them
     find it again to punish them for reading the page in a different order is
     not a consent flow, it is an obstacle. They go in the moment it is
     ticked. */
  let pendingConsent = [];

  function askForConsent() {
    const hint = $('consentHint');
    if (hint) hint.textContent = 'Please confirm you own the rights to your photos first';
    const box = $('consentBox');
    if (box) {
      box.classList.remove('b-need');       // restart the flash if it is already on
      void box.offsetWidth;                 // reflow, or the class re-add is coalesced away
      box.classList.add('b-need');
      try { box.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { box.scrollIntoView(); }
    }
    try { consentBox.focus({ preventScroll: true }); } catch (e) { /* not focusable yet */ }
  }

  function hasConsent() {
    if (consented()) return true;
    askForConsent();
    return false;
  }

  /* Every route to the file chooser comes through here -- the Replace button,
     a tap on a filled panel, the keyboard. So the cap is enforced here rather
     than on the button alone, and it says why instead of doing nothing. */
  function ask(id) {
    /* The picture belongs to the product. There is no route to a file chooser
       in this mode, and the panel is not a drop target either -- see place(). */
    if (CUSTOMISE) return;
    if (!hasConsent()) return;
    if (designAtCap()) {
      const up = $('uploadHint');
      if (up) { up.classList.add('b-hint-bad'); up.hidden = false; up.textContent = CAP_TEXT; }
      console.warn('[builder] replacement refused — this design has reached its style-call limit');
      return;
    }
    pickTarget = id; picker.click();
  }
  picker.addEventListener('change', () => {
    const files = [...picker.files].filter((f) => f.type.startsWith('image/'));
    if (pickTarget === '__logo__') {
      if (files[0] && T.logo && !HIDDEN.logo) {
        T.logo.href = URL.createObjectURL(files[0]);
        T.logo.custom = files[0].name;
        placeLogo();
      }
    } else fill(files, pickTarget);
    picker.value = ''; pickTarget = null;
  });
  function fill(files, startId) {
    if (!files.length) return;
    const order = T.panels.map((p) => p.id);
    // A panel showing the seeded example is still empty as far as the customer
    // is concerned, so dropping several photos onto the board fills those in
    // order rather than finding nothing to do.
    const free = (i) => { const s = state.get(i); return !s || s.demo; };
    const q = startId ? [startId, ...order.filter((i) => i !== startId && free(i))] : order.filter(free);
    files.forEach((f, i) => { if (q[i]) place(q[i], f); });
  }
  board.addEventListener('dragover', (e) => { e.preventDefault(); board.classList.add('dragover'); });
  board.addEventListener('dragleave', () => board.classList.remove('dragover'));
  board.addEventListener('drop', (e) => {
    e.preventDefault(); board.classList.remove('dragover');
    fill([...e.dataTransfer.files].filter((f) => f.type.startsWith('image/')), null);
  });

  /* ---------- rail ---------- */
  function select(id) {
    if (selected && nodes[selected] && nodes[selected].outline) nodes[selected].outline.setAttribute('stroke', '#000');
    selected = id;
    paintOutline();
    drawHandles();
    syncPanel();
  }
  /* syncPanel, then the one message that has to survive whatever it decided:
     a file the browser could not read, dropped on a panel that already holds
     a photo. The empty-panel case is the note at the top of syncPanelBody. */
  function syncPanel() {
    syncPanelBody();
    const r = rejected, s = state.get(selected), up = $('uploadHint');
    if (r && r.overPhoto && r.id === selected && s && !s.demo && up) {
      up.classList.add('b-hint-bad'); up.hidden = false; up.textContent = r.text;
    }
  }
  function syncPanelBody() {
    const n = nodes[selected], s = state.get(selected), flag = $('dpiFlag');
    const up = $('uploadHint');
    $('panelTitle').textContent = T.panels.length > 1 ? `Panel ${String(n.index + 1).padStart(2, '0')}` : 'Image';
    $('panelEmpty').hidden = !!s; $('panelControls').hidden = !s;

    /* A file refused for being too small leaves no state behind, so its reason
       has to survive here or it vanishes the moment anything re-renders.

       Checked against "no photo of theirs in this slot" rather than "no state":
       an empty slot is not empty, it holds the seeded example, so testing for
       absent state missed every slot the customer could actually drop onto. */
    const note = rejected && rejected.id === selected && (!s || s.demo) ? rejected.text : '';
    if (note) {
      flag.hidden = true;
      $('panelEmpty').hidden = false;
      $('panelControls').hidden = true;
      up.classList.add('b-hint-bad');
      up.hidden = false;
      up.textContent = note;
      return;
    }
    if (!s) {
      flag.hidden = true;
      up.classList.remove('b-hint-bad');
      up.hidden = true;
      up.textContent = '';
      return;
    }

    $('pSize').textContent = `${n.panel.width} × ${n.panel.height}`;
    $('pImg').textContent = s.demo ? 'example artwork'
      : `${s.natW} × ${s.natH}${s.styled ? ' (styled)' : ''}`;
    drawHandles();
    /* "Take colours from photo" is only offered when the photo has colours to
       give. A cut-out subject can be almost entirely transparent, and the one
       thing the button must never do is fire on that by accident -- a stray
       Enter on a focused button used to be enough to paint the whole burst
       black. Disabled, it cannot. */
    const sa = $('sampleArt');
    if (sa && !HIDDEN.sampleColours) {
      const src = s && !s.demo ? ((variantOf(s) === 'cutout' && s.cutoutEl) ? s.cutoutEl : s.el) : null;
      sa.disabled = !src || !sampleColours(src, 1);
    }
    $('zoom').max = String(maxZoomFor(selected));
    $('zoom').min = String(minZoomFor(selected));
    $('zoom').value = s.zoom;
    /* Swap is only meaningful from a panel holding one of the customer's
       photographs -- the seeded example is not theirs to move. While a swap is
       armed the button is the way out of it, from any panel. */
    /* The toggle only exists once there is something to toggle between. A
       cover whose cutout was refused shows nothing rather than a dead control
       offering a choice of one. */
    const vRow = $('variantRow');
    if (vRow) {
      /* Customer: only once the cut-out PNG has actually arrived, or the toggle
         offers a picture that does not exist yet. Studio: as soon as there is a
         photo, because the operator is describing the file they just dropped
         and needs to be able to correct us. */
      const have = MODE === 'studio' ? !s.demo : !!s.cutoutUrl;
      /* Never for a customer (December 2026): the Classic cover is the cutout.
         Only the automatic fallback shows the full picture, when the cutout
         fails -- the customer is not offered it as a choice. */
      vRow.hidden = SHOPPER || !(cutoutTemplate() && have && !s.demo);
      if (have) {
        const v = variantOf(s);
        $('variantCutout').setAttribute('aria-pressed', String(v === 'cutout'));
        $('variantStyled').setAttribute('aria-pressed', String(v === 'styled'));
        $('variantCutout').disabled = v === 'cutout';
        $('variantStyled').disabled = v === 'styled';
      }
    }
    /* The sides control follows the selection and the variant: it belongs to
       the cutout layer and means nothing anywhere else. */
    syncCutoutClipUI();
    drawFaceGuide();

    /* At the cap there is nothing a replacement could do: the new photograph
       would upload and then be refused a style, leaving the customer worse off
       than the photograph they already have. A disabled button with the reason
       on it beats a button that fails quietly. */
    if (CUSTOMISE) {
      /* One row of controls is meaningless here and a dead control is worse
         than none: the picture cannot be replaced, swapped out, removed or
         re-cropped, and the print quality of artwork the shop drew is not the
         customer's problem to read. */
      for (const id of ['replace', 'swap', 'clear', 'reset']) {
        const b = $(id);
        if (b) { b.disabled = true; b.title = 'This design’s artwork is fixed — only the wording changes.'; }
      }
      const zoom = $('zoom');
      if (zoom) zoom.disabled = true;
      $('cutBox').hidden = true;
      $('pDpi').textContent = 'set by the design';
      flag.hidden = true;
      up.hidden = true;
      const vRow = $('variantRow');
      if (vRow) vRow.hidden = true;
      return;
    }

    const replaceBtn = $('replace');
    if (replaceBtn) {
      const capped = designAtCap()
        || (s.styleState === STYLE_FAILED && isCapReason(s.styleError));
      replaceBtn.disabled = !!capped;
      replaceBtn.title = capped ? CAP_TEXT : '';
    }

    const swapBtn = $('swap');
    if (swapBtn) {
      swapBtn.textContent = swapFrom ? 'Cancel swap' : 'Swap';
      swapBtn.disabled = !swapFrom && (s.demo || T.panels.length < 2);
      swapBtn.setAttribute('aria-pressed', String(!!swapFrom));
    }
    /* Not on a customer's cover: the server does this properly there, and two
       controls that both claim to cut out the background is one too many. */
    $('cutBox').hidden = !(T.bg && T.bg.type === 'image') || wantsCutout();
    $('cutOn').checked = s.cut; $('tol').value = s.tol; $('feather').value = s.feather;

    /* Two different questions before and after styling.

       Once styled, s.natW/natH ARE the styled pixels -- applyStyled swapped
       them in -- so s.dpi is already the resolution of the thing that will
       actually be printed, measured against the size-dependent ppi. That is
       the only reading worth showing a customer.

       Before that, the dpi of the raw photo answers a question nobody asked:
       the model outputs a fixed size set by styleSize, so a bigger upload does
       not print bigger. What matters is whether there is enough detail to work
       FROM, which is a question about the shortest side. */
    if (s.demo) {
      $('pDpi').textContent = '—';
      flag.hidden = true;
    } else if (MODE !== 'customer') {
      /* Studio mode is unchanged. Nothing here is ever styled -- these are
         prepared files being turned into products -- so the dpi of the file in
         hand is exactly the right question, and the styling vocabulary would
         be describing a stage that does not exist. */
      const minDpi = MIN_DPI_BY_FORMAT[fmt] || 150;
      const surface = DPI_SURFACE[fmt] || 'as a poster';
      $('pDpi').textContent = `${s.dpi} dpi`;
      flag.hidden = s.dpi >= minDpi;
      flag.textContent = `This photo prints at ${s.dpi} dpi here. Below ${minDpi} it will look soft `
        + `${surface} — try a larger file or zoom out.`;
    } else if (s.styled) {
      const minDpi = MIN_DPI_BY_FORMAT[fmt] || 150;
      const surface = DPI_SURFACE[fmt] || 'as a poster';
      $('pDpi').textContent = `${s.dpi} dpi`;
      flag.hidden = s.dpi >= minDpi;
      flag.textContent = `This prints at ${s.dpi} dpi here. Below ${minDpi} it will look soft `
        + `${surface} — try zooming out.`;
    } else {
      const shortest = Math.min(s.natW || 0, s.natH || 0);
      $('pDpi').textContent = 'after styling';
      flag.hidden = shortest >= SOFT_MIN_SOURCE_PX;
      flag.textContent = `This photo is small — faces may come out soft. `
        + `It is ${s.natW} × ${s.natH}; ${SOFT_MIN_SOURCE_PX} pixels or more on the shortest side works best.`;
    }

    /* One line, and only one. Upload first for the same reason the slot overlay
       does it: until the photo is stored, styling has not been asked for. */
    /* An armed swap owns the hint: it is a mode, and the one thing worth saying
       is how to finish or leave it. */
    if (swapFrom) {
      flag.hidden = true;
      up.classList.remove('b-hint-bad');
      up.hidden = false;
      up.textContent = swapFrom === selected
        ? 'Now choose the panel to swap with — tap this one again, or press Escape, to cancel.'
        : 'Tap to swap with the highlighted panel, or press Escape to cancel.';
      return;
    }

    const st = s.uploadState;
    const styleFailed = st === UPLOADED && s.styleState === STYLE_FAILED;
    const paused = st === UPLOADED && s.styleState === STYLE_PAUSED;
    const outOfAttempts = st === UPLOADED && s.styleState === STYLE_LIMITED;
    const styling = st === UPLOADED && !s.styled
      && (s.styleState === STYLE_PENDING || s.styleState === STYLE_STYLING);
    const cuttingOut = st === UPLOADED && !styling && !paused && !outOfAttempts && !cutoutSettled(s);
    up.classList.toggle('b-hint-bad', st === FAILED || styleFailed);
    up.hidden = !(st === PENDING || st === UPLOADING || st === FAILED || styling || styleFailed
      || paused || outOfAttempts || cuttingOut || s.styled);

    /* The only hint that carries a link, so it is built rather than assigned --
       and it goes first, because "you are out of attempts" outranks every other
       thing this line could be saying about a photo that is already stored. */
    if (outOfAttempts) {
      setHint(up, `${limitNotice.text} ${limitNotice.keeps || ''}`.trim(),
        { href: limitNotice.ctaHref, label: limitNotice.ctaLabel });
      return;
    }

    up.textContent = st === PENDING ? 'Waiting to upload…'
      : st === UPLOADING ? 'Uploading this photo…'
        /* A limit is not a failure to retry: the server's sentence is the whole
           message, and telling them to tap the panel would be telling them to
           do something that cannot work until the hour turns. */
        : st === FAILED ? (s.limited ? (s.uploadError || '')
          : `Upload failed — tap the panel to retry. ${s.uploadError || ''}`.trim())
          : styleFailed ? styleFailureText(s)
            : paused ? busyText
            : styling ? 'Applying comic style…'
              /* The cutout is still coming, so the panel is not finished and
                 must not say it is -- the overlay over the artwork says the
                 same thing, and Add to basket is shut behind the same test. */
              : cuttingOut ? 'Applying cutout…'
                : s.styled ? 'Style applied — adjust the crop if you like'
                  : '';
  }
  /**
   * Put a sentence in a hint, optionally with a link after it.
   *
   * textContent everywhere else, and DOM nodes here rather than innerHTML: the
   * wording and the href both arrive over the network, and a hint line is not
   * a place to start trusting either. The href is checked to be a plain
   * same-origin path before it is used at all -- no scheme, no host, so there
   * is nothing a crafted value could navigate to.
   */
  function setHint(el, text, cta) {
    if (!el) return;
    el.textContent = text || '';
    if (!cta || !cta.href || !cta.label) return;
    if (!/^\/[A-Za-z0-9/?=&_.,+%-]*$/.test(cta.href)) return;
    el.appendChild(document.createTextNode(' '));
    const a = document.createElement('a');
    a.href = cta.href;
    a.textContent = cta.label;
    a.className = 'b-hint-link';
    el.appendChild(a);
  }

  function rail() {
    const tb = $('textFields'); tb.innerHTML = '';
    const editable = T.text.filter((f) => !locked(f) && !derivedField(f));
    $('textBox').hidden = !editable.length;
    editable.forEach((f) => {
      const w = document.createElement('div'); w.className = 'b-fld';
      const top = document.createElement('div'); top.className = 'b-fld-top';
      const lab = document.createElement('span'); lab.className = 'b-fld-lab'; lab.textContent = f.label || f.id;
      top.appendChild(lab);
      /* The cover title: one of the two caption boxes' colours, nothing else. */
      if (f === coverTitle()) {
        const pair = captionPair();
        ['top', 'bottom'].forEach((box, i) => {
          const b = document.createElement('button'); b.type = 'button';
          b.id = `titlebox-${box}`; b.className = 'b-colour';
          b.style.background = pair[i];
          b.setAttribute('aria-pressed', String(f.follow === box));
          b.title = `The ${box} caption box's colour`;
          b.setAttribute('aria-label', b.title);
          b.addEventListener('click', () => {
            const before = snapshot();
            f.follow = box; syncTitle(); commit(`title:${box}`, before);
          });
          top.appendChild(b);
        });
      } else f.colours.forEach((c, i) => {
        const ci = document.createElement('input'); ci.type = 'color'; ci.value = c;
        ci.className = 'b-colour';
        ci.title = i ? 'Second colour' : 'Text colour';
        const apply = () => { f.colours[i] = ci.value; layoutText(f); };
        ci.addEventListener('input', apply); ci.addEventListener('change', apply);
        top.appendChild(ci);
      });
      if (f.stroke !== null && f.stroke !== undefined && f !== coverTitle()) {
        const ks = document.createElement('input'); ks.type = 'color'; ks.value = f.stroke;
        ks.className = 'b-colour';
        ks.title = 'Key line colour';
        const kapply = () => { f.stroke = ks.value; layoutText(f); };
        ks.addEventListener('input', kapply); ks.addEventListener('change', kapply);
        top.appendChild(ks);
      }
      const row = document.createElement('div'); row.className = 'b-row';
      /* A textarea, not an input, because Enter has to mean "break the line
         here" and an <input type=text> cannot carry a newline at all -- it
         strips them on paste and submits on Enter. Everything else about it is
         kept deliberately input-shaped: one row until there is a reason for
         two, and no drag handle. */
      const inp = document.createElement('textarea');
      inp.value = f.value;
      inp.className = 'b-text';
      /* Named, so an undo that rebuilds the rail can put the caret back in the
         same field rather than dropping it on the floor mid-sentence. */
      inp.id = `tx-${f.id}`;
      inp.rows = explicitLines(f.value, MAX_TEXT_LINES);
      inp.style.resize = 'none';
      inp.style.overflow = 'hidden';
      inp.setAttribute('aria-label', `${f.label || f.id} text`);
      inp.title = `Enter starts a new line — up to ${MAX_TEXT_LINES} lines.`;
      inp.addEventListener('input', () => {
        /* The cap is enforced HERE, on the way in, rather than left to the
           layout. linesFor would quietly drop a fourth line, and text that is
           typed and then vanishes reads as the builder losing your words. */
        const capped = splitLines(inp.value, MAX_TEXT_LINES).join('\n');
        if (capped !== inp.value) {
          const at = Math.min(inp.selectionStart, capped.length);
          inp.value = capped;
          try { inp.setSelectionRange(at, at); } catch (e) { /* not focused */ }
        }
        f.value = inp.value;
        const rows = explicitLines(inp.value, MAX_TEXT_LINES);
        if (inp.rows !== rows) inp.rows = rows;
        layoutText(f);
        /* One step per burst of typing. The snapshot is taken at the FIRST
           keystroke of the burst and pushed when the hands stop, so undo goes
           back to before the word rather than before the letter. */
        commitTyping(`text:${f.id}`, typingBefore());
      });
      row.appendChild(inp);
      if (f.boxRef) {
        const lk = document.createElement('div'); lk.className = 'b-row';
        const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = f.linked;
        cb.id = 'lk-' + f.id; cb.className = 'h-[18px] w-[18px] flex-none accent-comic-red';
        const ll = document.createElement('label'); ll.htmlFor = cb.id; ll.textContent = 'Move with box';
        ll.className = 'b-lab';
        cb.addEventListener('change', () => { f.linked = cb.checked; });
        lk.append(cb, ll); w.appendChild(lk);
      }
      /* Move text is a manual override, so there has to be a way back from it.
         Without this a field nudged by a drag stayed nudged for the life of the
         build, and on the masthead that is the difference between text centred
         in its bar and text sitting against the publisher stamp. */
      const rc = document.createElement('div'); rc.className = 'b-row';
      const rb = document.createElement('button'); rb.type = 'button';
      rb.className = 'b-btn w-full';
      rb.textContent = 'Recentre';
      rb.title = 'Put this text back in the middle of its bar';
      rb.addEventListener('click', () => { recentreText(f); });
      rc.appendChild(rb); w.appendChild(rc);

      const an = document.createElement('div'); an.className = 'b-row';
      const al = document.createElement('label'); al.textContent = 'Angle'; al.className = 'b-lab';
      const ar = document.createElement('input'); ar.type = 'range'; ar.min = -30; ar.max = 30; ar.step = 0.5;
      ar.className = 'b-range';
      ar.value = f.rot || 0;
      const av = document.createElement('span');
      av.className = 'min-w-[34px] text-right font-source text-xs';
      av.textContent = (f.rot || 0).toFixed(1) + '°';
      const arApply = () => { f.rot = +ar.value; av.textContent = f.rot.toFixed(1) + '°'; layoutText(f); };
      ar.addEventListener('input', arApply); ar.addEventListener('change', arApply);
      an.append(al, ar, av); w.appendChild(an);
      const sz = document.createElement('div'); sz.className = 'b-row';
      const sl = document.createElement('label'); sl.textContent = 'Size'; sl.htmlFor = 'sz-' + f.id;
      sl.className = 'b-lab';
      const sr = document.createElement('input'); sr.type = 'range'; sr.id = 'sz-' + f.id;
      sr.className = 'b-range';
      sr.min = 0.4; sr.max = 2.5; sr.step = 0.01; sr.value = f.sizeScale;
      const sv = document.createElement('span'); sv.className = 'min-w-[34px] text-right font-source text-xs';
      sv.textContent = Math.round(f.sizeScale * 100) + '%';
      sr.addEventListener('input', () => { f.sizeScale = +sr.value; sv.textContent = Math.round(f.sizeScale * 100) + '%'; layoutText(f); });
      sz.append(sl, sr, sv);
      w.append(top, row, sz);
      if (f.stroke) {
        const kw = document.createElement('div'); kw.className = 'b-row';
        const kl = document.createElement('label'); kl.textContent = 'Key line'; kl.className = 'b-lab';
        const kr = document.createElement('input'); kr.type = 'range'; kr.min = 0; kr.max = 2.5; kr.step = 0.05;
        kr.className = 'b-range';
        kr.value = f.strokeScale;
        kr.addEventListener('input', () => { f.strokeScale = +kr.value; layoutText(f); });
        kw.append(kl, kr); w.appendChild(kw);
      }
      tb.appendChild(w);
    });
    const bb = $('boxFields'); bb.innerHTML = '';
    $('boxBox').hidden = !T.boxes.length;

    /* Two boxes or more, or there is nothing to link. That is the whole guard
       against this appearing on a cover (one caption box) or a strip (none) --
       they share this component, and the control is absent there rather than
       present and inert. */
    if (canLinkBoxes(T.boxes)) {
      const lw = document.createElement('div'); lw.className = 'b-fld';
      const lrow = document.createElement('div'); lrow.className = 'b-row';
      const lcb = document.createElement('input'); lcb.type = 'checkbox';
      lcb.id = 'box-link'; lcb.checked = boxesLinked;
      lcb.className = 'h-[18px] w-[18px] flex-none accent-comic-red';
      const llab = document.createElement('label'); llab.htmlFor = 'box-link';
      llab.className = 'b-lab';
      llab.textContent = 'Link boxes';
      lcb.title = 'Drag either box and both move together, keeping the gap between them';
      llab.title = lcb.title;
      /* Nothing moves when this changes, in either direction. Turning it off
         has to leave the boxes exactly where they are -- a toggle that shuffled
         the artwork on the way out would make people afraid to try it. */
      lcb.addEventListener('change', () => { boxesLinked = lcb.checked; });
      lrow.append(lcb, llab); lw.appendChild(lrow);

      const rrow = document.createElement('div'); rrow.className = 'b-row';
      const rbtn = document.createElement('button'); rbtn.type = 'button';
      rbtn.className = 'b-btn w-full';
      rbtn.textContent = 'Recentre boxes';
      rbtn.title = 'Put the boxes back where the template has them — as a pair while linked';
      rbtn.addEventListener('click', recentreBoxes);
      rrow.appendChild(rbtn); lw.appendChild(rrow);
      bb.appendChild(lw);
    }
    T.boxes.forEach((b) => {
      const w = document.createElement('div'); w.className = 'b-fld';
      const top = document.createElement('div'); top.className = 'b-fld-top';
      const lab = document.createElement('span'); lab.className = 'b-fld-lab'; lab.textContent = b.id + ' box';
      top.appendChild(lab);
      const regions = b.fills || [{ colour: b.fillColour }];
      regions.forEach((r, i) => {
        const ci = document.createElement('input'); ci.type = 'color'; ci.value = r.colour;
        ci.className = 'b-colour'; ci.id = `boxfill-${b.id}-${i}`;
        ci.title = regions.length > 1 ? `Region ${i + 1}` : 'Box colour';
        if (r.follow) ci.title += ' (follows the burst until you change it)';
        const go = () => {
          /* A colour chosen here wins: this region stops following the burst. */
          if (r.follow) { delete r.follow; ci.title = ci.title.replace(/ \(follows.*$/, ''); }
          r.colour = ci.value; if (!b.fills) b.fillColour = ci.value;
          nodes['b-' + b.id].fills[i].setAttribute('fill', ci.value);
          syncTitle();
        };
        ci.addEventListener('input', go); ci.addEventListener('change', go);
        top.appendChild(ci);
      });
      const f2 = document.createElement('input'); f2.type = 'color'; f2.value = b.shadowColour; f2.title = 'Box key line colour';
      f2.className = 'b-colour';
      const kgo = () => { b.shadowColour = f2.value; nodes['b-' + b.id].sh.setAttribute('fill', f2.value); };
      f2.addEventListener('input', kgo); f2.addEventListener('change', kgo);
      top.appendChild(f2); w.appendChild(top); bb.appendChild(w);
    });
    $('logoBox').hidden = HIDDEN.logo || !T.logo;   // the stamp is locked in customise mode
    if (T.logo) $('logoFill').checked = !!T.logo.fillPlate;
    drawWrapSwatches();
    const solid = T.bg && T.bg.type === 'colour', tintable = T.bg && T.bg.tintable;
    $('colourBox').hidden = !(solid || tintable);
    $('colourSolid').hidden = !solid; $('colourTint').hidden = !tintable;
    $('colourTitle').textContent = solid ? 'Border colour' : 'Border artwork';
    if (solid) drawSwatches();
    if (!solid && tintable) applyTint();
  }
  $('zoom').addEventListener('input', (e) => { const s = state.get(selected); if (!s) return; s.zoom = +e.target.value; layout(selected); syncPanel(); });
  $('reset').addEventListener('click', () => { const s = state.get(selected); s.ox = s.oy = 0; s.zoom = 1; layout(selected); syncPanel(); });
  $('replace').addEventListener('click', () => ask(selected));
  /* The studio's and the admin editor's choice only: a customer has no toggle. */
  on('variantCutout', 'click', () => { if (!SHOPPER) showVariant(selected, 'cutout'); });
  on('variantStyled', 'click', () => { if (!SHOPPER) showVariant(selected, 'styled'); });
  on('clipAllFace', 'click', () => setCutoutClip(clipAll(CLIP_TO_FACE)));
  on('clipAllWrap', 'click', () => setCutoutClip(clipAll(CLIP_TO_WRAP)));
  document.querySelectorAll('.clip-edge').forEach((b) => {
    b.addEventListener('click', () => {
      const edge = b.dataset.edge;
      setCutoutClip({
        ...cutoutClip,
        [edge]: cutoutClip[edge] === CLIP_TO_FACE ? CLIP_TO_WRAP : CLIP_TO_FACE,
      });
    });
  });
  $('swap').addEventListener('click', () => {
    if (swapFrom) cancelSwap();          // the button doubles as Cancel
    else beginSwap(selected);
  });
  $('logoPick').addEventListener('click', () => { if (HIDDEN.logo) return; pickTarget = '__logo__'; picker.click(); });
  $('logoReset').addEventListener('click', () => {
    if (!T.logo || HIDDEN.logo) return; T.logo.href = DEFAULT_LOGO; T.logo.custom = null; placeLogo();
  });
  $('logoFill').addEventListener('change', (e) => {
    if (!T.logo || HIDDEN.logo) return; T.logo.fillPlate = e.target.checked; placeLogo();
  });
  $('cutOn').addEventListener('change', (e) => {
    const s = state.get(selected); if (!s) return;
    s.cut = e.target.checked; applyCut(selected);
  });
  ['tol', 'feather'].forEach((id) => $(id).addEventListener('change', () => {
    const s = state.get(selected); if (!s) return;
    s.tol = +$('tol').value; s.feather = +$('feather').value; if (s.cut) applyCut(selected);
  }));
  $('clear').addEventListener('click', () => {
    /* Kept, not dropped. The object carries the upload key, the styled copy
       and the cut-out -- all of it paid for -- so undo hands back this very
       one rather than a fresh slot that would upload the photograph again. */
    const held = state.get(selected);
    if (held) clearedPanels.set(selected, held);
    state.delete(selected); const n = nodes[selected];
    n.img.setAttribute('opacity', 0); n.img.removeAttribute('href');
    if (n.num) n.num.setAttribute('opacity', 1);
    if (n.plate) n.plate.setAttribute('opacity', 1);
    drawSlotFlag(selected);      // the slot is empty; any failure flag goes with it
    n.hit.classList.remove('filled'); syncPanel(); refresh();
  });
  $('resetTint').addEventListener('click', () => {
    /* Back to the colours the artwork was drawn in. Those used to be whatever
       the classifier had inferred from the pixels; now they are stated once in
       cover-border.js and every reader of them agrees by construction. */
    artColours = coverPaletteList();
    repaintArt(); buildArtPickers();
  });
  $('sampleArt').addEventListener('click', () => {
    if (HIDDEN.sampleColours) return;   // no customer photo in this mode
    /* The full-bleed cover has no burst: its caption boxes and title take the
       picture's two predominant colours, and the furniture goes off the face again. */
    if (pictureCover(T.panels[0].id)) {
      const sp = state.get(T.panels[0].id);
      if (!sp || sp.demo) return;
      const pair = pictureColours(sp);
      const h = $('tintHint');
      if (h) h.textContent = !pair ? 'That picture could not be read.'
        : lastPictureColours && lastPictureColours.source === 'palette' ? 'Your photo has no strong colours, so the boxes take comic colours.'
          : 'Colours taken from your photo.';
      if (!CUSTOMISE && !ADMIN) autoPlaceCover({ art: false, colours: false });
      return;
    }
    const s = state.get(T.panels[0].id); if (!s || !nodes.borderRects) return;
    /* Sample what is actually shown, which on a cover set to Cutout is the
       cut-out PNG rather than the photograph behind it. */
    const el = (variantOf(s) === 'cutout' && s.cutoutEl) ? s.cutoutEl : s.el;
    const top = sampleColours(el, artColours.length - 1);
    const hint = $('tintHint');
    if (!top) {
      if (hint) {
        hint.textContent = 'That picture is almost entirely transparent, so its colours were left alone.';
      }
      return;                    // keep the colours we have rather than paint it black
    }
    top.forEach((hx, i) => { if (artColours[i + 1]) artColours[i + 1] = hx; });
    if (hint) hint.textContent = 'Colours taken from your photo.';
    repaintArt(); buildArtPickers();
    /* The furniture goes off the face again (the picture stays where it is). */
    if (classicBleed(T.panels[0].id) && !CUSTOMISE && !ADMIN) autoPlaceCover({ art: false });
  });

  const swatchBox = $('swatches');
  let swatchList = ['#EC008C', '#FFF200', '#00AEEF', '#000000', '#E2A7D6', '#FFFFFF'];
  function drawSwatches() {
    swatchBox.innerHTML = '';
    swatchList.slice(0, 12).forEach((hex) => {
      const b = document.createElement('button'); b.className = 'b-sw'; b.style.background = hex; b.title = hex;
      b.setAttribute('aria-pressed', hex.toLowerCase() === (bg || '').toLowerCase());
      b.addEventListener('click', () => setBg(hex)); swatchBox.appendChild(b);
    });
  }
  function setBg(hex) { bg = hex; if (nodes.bgRect) nodes.bgRect.setAttribute('fill', hex); $('custom').value = hex; drawSwatches(); }
  $('custom').addEventListener('input', (e) => setBg(e.target.value));
  /* Reading a photograph's colours, ignoring anything see-through.

     A cut-out photograph is mostly transparent, and a transparent pixel is
     (0, 0, 0, 0) -- so a sampler that reads the bytes without looking at alpha
     concludes that black is overwhelmingly the commonest colour in the picture
     and paints the artwork with it. Half opacity is the line: less than that
     and a pixel is more background than subject, with no colour worth taking.

     If almost nothing is left, the honest answer is to take nothing. Returning
     null rather than a guess lets each caller keep what it has and say so. */
  const SAMPLE_MIN_ALPHA = 128;
  const SAMPLE_MIN_OPAQUE = 0.01;      // of the sampled area
  const SAMPLE_W = 32, SAMPLE_H = 22;

  function sampleColours(el, want) {
    const c = document.createElement('canvas');
    c.width = SAMPLE_W; c.height = SAMPLE_H;
    const g = c.getContext('2d', { willReadFrequently: true });
    if (!g) return null;
    g.clearRect(0, 0, SAMPLE_W, SAMPLE_H);      // or the last frame's pixels linger
    g.drawImage(el, 0, 0, SAMPLE_W, SAMPLE_H);
    let px;
    try { px = g.getImageData(0, 0, SAMPLE_W, SAMPLE_H).data; } catch (e) { return null; }
    const bins = {};
    let opaque = 0;
    for (let i = 0; i < px.length; i += 4) {
      if (px[i + 3] < SAMPLE_MIN_ALPHA) continue;
      opaque++;
      const k = [px[i], px[i + 1], px[i + 2]].map((v) => Math.round(v / 32) * 32).join(',');
      bins[k] = (bins[k] || 0) + 1;
    }
    if (opaque / (SAMPLE_W * SAMPLE_H) < SAMPLE_MIN_OPAQUE) return null;
    return Object.entries(bins).sort((a, b) => b[1] - a[1]).slice(0, want)
      .map(([k]) => '#' + k.split(',').map((v) => (+v).toString(16).padStart(2, '0')).join(''));
  }

  /* ---------- an icon's canvas edge colour ---------- */
  function setWrapColour(hex) {
    wrapColour = hex;
    if (nodes.wrapRect) nodes.wrapRect.setAttribute('fill', hex || WRAP_FALLBACK);
    drawWrapSwatches();
  }
  /** Take the edge colours from the picture that has just landed (styled, on a customer build). */
  function wrapFromImage(imgEl) {
    if (!iconTK() || wrapLocked || !imgEl) return;
    const got = coloursFromImage(imgEl, 4);
    if (!got) return;
    wrapChoices = got;
    setWrapColour(got[0]);
  }
  function drawWrapSwatches() {
    const box = $('wrapBox'), list = $('wrapSwatches');
    if (!box || !list) return;
    const show = !!T && iconTK() && wrapIn() > 0 && !wrapLocked && !HIDDEN.wrap;
    box.hidden = !show;
    if (!show) return;
    list.innerHTML = '';
    wrapChoices.forEach((hex) => {
      const b = document.createElement('button'); b.className = 'b-sw'; b.style.background = hex; b.title = hex;
      b.setAttribute('aria-pressed', String(hex.toLowerCase() === (wrapColour || '').toLowerCase()));
      b.addEventListener('click', () => {
        const before = snapshot();
        setWrapColour(hex);
        commit('wrap-colour', before);
      });
      list.appendChild(b);
    });
    const hint = $('wrapHint');
    if (hint) hint.textContent = wrapChoices.length
      ? 'The sides of your canvas are one colour from your picture, so the whole picture stays on the front.'
      : 'Add your photo and the canvas sides take a colour from it.';
  }

  function palette(imgEl) {
    if (!(T.bg && T.bg.type === 'colour')) return;
    const top = sampleColours(imgEl, 3);
    if (!top) {
      $('paletteHint').textContent = 'That picture is mostly transparent, so there are no colours to pull from it.';
      return;
    }
    swatchList = [...new Set([...top, ...swatchList])];
    $('paletteHint').textContent = 'The first colours are pulled from your photo.';
    drawSwatches();
  }
  function refresh() {
    /* Customise mode has no template until its design arrives, and the veil is
       what the customer is looking at until then. Everything below reads T. */
    if (!T) return;
    const w = wrapIn(), sz = T.size;
    if (sz) {
      const outW = (sz.w + 2 * w), outH = (sz.h + 2 * w);
      $('outSpec').textContent = w
        ? `${sz.label} face · file ${outW} × ${outH} in incl. ${w}" wrap`
        : `${sz.label} · file ${sz.w} × ${sz.h} in`;
    }
    const real = mine().length;
    /* Absent in customise mode: the artwork is the design's and "1 of 1" is a
       count of something the customer cannot change. */
    const filledEl = $('filled');
    if (filledEl) filledEl.textContent = `${real} of ${T.panels.length}`;
    $('download').disabled = real === 0;

    // Sits beside "Images placed": placing a photo and getting it safely stored
    // are two different things, and only the second one lets you check out.
    const uploadedEl = $('uploaded');
    if (uploadedEl) uploadedEl.textContent = `${inState(UPLOADED)} of ${T.panels.length}`;

    // Every panel must hold a photo the customer actually chose. The example
    // graphic is seeded into empty panels and does not count.
    const total = T.panels.length;
    /* Out here because both gates read them: Add to basket in customer mode and
       Save as product in studio mode, and only one of those buttons exists on
       any given page. */
    const busy = inFlight();
    const failedIdx = firstFailed();
    const btn = $('addBasket');
    if (btn) {
      const styleFailedIdx = firstStyleFailed();
      const waiting = styleWaiting();
      const ready = styleReady();
      /* Deliberately still enabled with a failed slot. The button is how the
         customer asks to check out, and its answer has to be the one thing they
         can act on -- which photo, and what to do about it. Disabling it left
         them with a dead button and a sentence they had to go looking for.

         Styling is different: while it is running there is nothing to act on
         and nothing to say beyond "not yet", so the button stays shut until
         every photo is through. That is also what makes the basket thumbnail
         correct without any special handling -- the snapshot is taken from the
         live scene at Add to basket, and by then every slot holds its styled
         image, so it captures the styled artwork by construction. */
      /* On a cover the cutout is part of "ready": the customer is choosing
         between two images, and offering checkout before the second one exists
         would settle that choice for them. Settled means arrived OR refused. */
      const cutWaiting = cutoutWaiting();
      /* Nothing to upload and nothing to style, so the only thing to wait for
         is the artwork arriving from the endpoint. Consent is about the
         customer's own photographs and there are none. */
      /* An out-of-attempts panel holds the gate shut on its own account. It is
         not counted as `waiting` -- nothing is coming -- so without this the
         button would open over a photograph that never got styled and sell a
         plain snapshot as comic artwork. */
      const outOfAttempts = styleLimitedCount();
      btn.disabled = CUSTOMISE
        ? (basketBusy || !customiseReady)
        : (basketBusy || busy > 0 || waiting > 0 || cutWaiting > 0 || outOfAttempts > 0
          || !consented() || real !== total);

      const hint = $('basketHint');
      /* Ahead of everything except an upload still in flight: it is the reason
         nothing else is going to happen, and it is the only line here with
         somewhere for the customer to go. */
      if (!basketBusy && !CUSTOMISE && consented() && busy === 0 && failedIdx < 0 && outOfAttempts > 0) {
        setHint(hint, `${limitNotice.text} ${limitNotice.keeps || ''}`.trim(),
          { href: limitNotice.ctaHref, label: limitNotice.ctaLabel });
        return;
      }
      hint.textContent = basketBusy ? ''
        : CUSTOMISE ? (customiseReady ? '' : (customiseError || 'Loading the design…'))
        : !consented() ? 'Tick the consent box to get started.'
          : busy > 0 ? `Uploading — ${busy} photo${busy === 1 ? '' : 's'} to go…`
            : failedIdx >= 0 ? `Photo ${failedIdx + 1} didn't upload — tap it to retry`
              : styleFailedIdx >= 0 ? styleFailureText(state.get(T.panels[styleFailedIdx].id))
                /* Ahead of the ordinary styling line: "X of Y ready" with
                   nothing moving reads as a stall, and this is the one case
                   where the honest answer is that nothing is moving yet. */
                : stylePausedCount() > 0 ? busyText
                : waiting > 0 ? `Applying your comic style — ${ready} of ${ready + waiting} ready`
                  : cutWaiting > 0 ? 'Cutting out the background…'
                  : real === total ? ''
                    : `Add your own photo to every panel — ${total - real} to go.`;
    }

    const openReplace = $('replaceOpen');
    if (openReplace && !openReplace.dataset.wired) {
      openReplace.dataset.wired = '1';
      openReplace.addEventListener('click', () => {
        const box = $('replaceBox');
        box.hidden = !box.hidden;
        if (box.hidden) replaceReset(); else $('replaceSearch').focus();
      });
      let searchTimer = null;
      $('replaceSearch').addEventListener('input', (e) => {
        const term = e.target.value;
        replaceReset();
        clearTimeout(searchTimer);
        // Typed searches, not a request per keystroke.
        searchTimer = setTimeout(() => replaceSearch(term), 250);
      });
      $('replaceConfirm').addEventListener('click', replaceArtwork);
      $('replaceCancel').addEventListener('click', () => { $('replaceBox').hidden = true; replaceReset(); });
    }

    const save = $('saveProduct');
    if (save) {
      const titled = ($('studioTitle').value || '').trim().length > 0;
      /* Saving before the artwork has landed would post keys to blobs that do
         not exist yet, and studio-save refuses those -- correctly, but the
         button should not offer the mistake in the first place. */
      save.disabled = studioBusy || real !== total || !titled || busy > 0 || failedIdx >= 0;
      if (studioMsg) { showStudioMsg(); return; }
      $('studioHint').textContent = studioBusy ? ''
        : real !== total ? `Fill every panel — ${total - real} to go.`
          : busy > 0 ? `Uploading artwork — ${busy} to go…`
            : failedIdx >= 0 ? `Panel ${failedIdx + 1} didn't upload — tap it to retry`
              : !titled ? 'Give the product a title before saving.'
                : 'Renders the print master and creates a draft product in the Studio.';
    }
  }
  /* Both exporters work on a copy of the live scene, and that copy is built in
     an inert document rather than with svg.cloneNode().

     A detached clone still belongs to the page's document, so its <image>
     elements keep loading: cloneNode re-requested every asset, and the moment
     exportSVG() swapped them for {{TOKEN}}s the browser went and fetched those
     too -- /admin/{{LOGO}} and friends, resolved relative to the page, 404 every
     time. A document from DOMImplementation has no browsing context, so nothing
     inside it fetches anything. */
  const inertDoc = document.implementation.createHTMLDocument('scene-export');
  const sceneCopy = () => inertDoc.importNode(svg, true);
  /* The preview and the print file are the same document. Rather than rebuilding
     the scene server-side from numbers -- where any drift means the customer gets
     something they didn't approve -- the builder exports its own SVG with every
     asset replaced by a token. The renderer swaps the tokens for full-resolution
     files and rasterises the identical document. */
  /** The colour a panel outline has when nothing is selected. */
  const OUTLINE_REST = '#000';

  function exportSVG() {
    /* The selected panel's outline is drawn in the ACCENT colour, and that
       outline is a real part of the design -- the black border round a strip
       or icon panel -- so it cannot simply be dropped the way the hit areas
       and handles are. It has to go back to the colour it wears when nothing
       is selected, for the length of one clone.

       Left alone, whichever panel happened to be selected when Save was
       pressed was recorded in the scene, and the press would print that
       panel's border in cyan or magenta. It reached the recipe, the proof and
       the print master alike.

       Every outline is put back, not just the selected one: `selected` is the
       one that SHOULD be lit, and an export that trusts it would still ship a
       stray from any future path that lights an outline without going through
       select(). The restore is in a finally because the alternative is a board
       left drawn in the wrong colour if anything downstream throws. */
    const wasLit = [];
    for (const id in nodes) {
      const o = nodes[id] && nodes[id].outline;
      if (!o) continue;
      const was = o.getAttribute('stroke');
      if (was === OUTLINE_REST) continue;
      wasLit.push([o, was]);
      o.setAttribute('stroke', OUTLINE_REST);
    }
    let c;
    try { c = sceneCopy(); }
    finally { wasLit.forEach(([o, was]) => o.setAttribute('stroke', was)); }
    c.setAttribute('xmlns', SVGNS);
    c.removeAttribute('style');
    // Astro stamps a scoped-style id on the component's own <svg>. It is a screen
    // artifact, so it must not travel into the exported print document.
    [...c.attributes].forEach((a) => { if (a.name.startsWith('data-astro-cid-')) c.removeAttribute(a.name); });
    c.querySelectorAll('.hit,[data-role="guide"],[data-role="slot-flag"],[data-role="handles"]').forEach((el) => el.remove());

    /* The border is composited locally for the preview, but the SCENE must
       still say {{BACKGROUND}}: that token is the contract with the print
       renderer, which composites it again at full resolution from the same
       masks and the artColours in the recipe. Exporting the preview's own
       group would ship screen-size masks to the press and freeze the colours
       into the document, which is the bug this branch exists to remove. */
    const border = c.querySelector('g[data-role="border"]');
    if (border) {
      const r = border.querySelector('rect');
      const im = document.createElementNS(SVGNS, 'image');
      for (const a of ['x', 'y', 'width', 'height']) im.setAttribute(a, r.getAttribute(a));
      im.setAttribute('data-role', 'background');
      im.setAttribute('preserveAspectRatio', 'none');
      im.setAttribute('href', '{{BACKGROUND}}');
      border.parentNode.replaceChild(im, border);
    }
    c.querySelectorAll('image').forEach((im) => {
      const role = im.getAttribute('data-role');
      const token = role === 'panel' ? `{{IMAGE:${im.getAttribute('data-panel')}}}`
        : role === 'overlay' ? '{{OVERLAY}}'
          : role === 'background' ? '{{BACKGROUND}}'
            : role === 'logo' ? '{{LOGO}}'
              : role === 'part' ? `{{PART:${im.getAttribute('data-part')}}}` : null;
      if (token) im.setAttribute('href', token);
    });
    /* The FIT viewBox, never the one on screen.
       The live <svg> carries whatever the view zoom last put there -- a zoomed,
       panned rectangle -- and this used to clone that straight into the exported
       document and take its width and height from it. So a customer who zoomed
       in to check the spelling and then pressed Add to basket saved a scene that
       WAS the zoomed crop: a smaller sheet, offset, with the edges of their
       design outside it, and the renderer would rasterise exactly that.
       The view is a magnifying glass. It has no business in the export. */
    const fit = viewBoxNow();
    c.setAttribute('viewBox', fit);
    const vb = fit.split(' ').map(Number);
    c.setAttribute('width', Math.round(vb[2]));
    c.setAttribute('height', Math.round(vb[3]));
    return new XMLSerializer().serializeToString(c);
  }
  function recipe() {
    return {
      template: TK,
      canvas: T.canvas,
      svg: exportSVG(),
      output: T.size ? {
        format: fmt, formatLabel: FORMAT_LABEL[fmt],
        /* The KEY as well as the inches. A resumed build used to be matched back
           to its size on the two numbers below, which meant that changing what a
           size measures silently moved every saved build to another size. */
        sizeKey: T.size.key,
        faceInches: [T.size.w, T.size.h], wrapInches: wrapIn(),
        fileInches: [T.size.w + 2 * wrapIn(), T.size.h + 2 * wrapIn()],
      } : null,
      /* Recorded only where it means something: the Classic cover's cut-out.
         Its absence on every other design is what keeps those scenes on the
         path that touches nothing. */
      ...(bleeds(CUTOUT_PANEL_OF_COVER) ? { cutoutClip: { ...cutoutClip } } : {}),
      /* An icon's flat wrap colour. The scene's rect is what prints; this is
         the record of it (and what studio-save copies to product.edgeColour). */
      ...(iconTK() ? { wrapColour: wrapColour || null } : {}),
      background: T.bg && T.bg.type === 'colour' ? { colour: bg } : T.bg ? { artColours: artColours.slice() } : null,
      panels: T.panels.map((p) => {
        const s = state.get(p.id);
        return {
          id: p.id,
          image: s ? s.name : null,
          placeholder: !!(s && s.demo),
          transform: s ? { zoom: +s.zoom.toFixed(4), offsetX: Math.round(s.ox), offsetY: Math.round(s.oy) } : null,
          /* sourcePx and effectiveDpi describe the STYLED image, because that
             is what gets printed -- once applyStyled has run, s.natW/natH and
             s.dpi are all measurements of it. The raw key is kept beside them
             so a panel can be re-styled from the original without hunting for
             it, and the styled key so this record says exactly which blob the
             numbers came from. */
          sourcePx: s && !s.demo ? [s.natW, s.natH] : null,
          effectiveDpi: s && !s.demo ? s.dpi : null,
          rawKey: s && !s.demo ? (s.key || null) : null,
          styledKey: s && !s.demo ? (s.styledKey || null) : null,
          styledPx: s && !s.demo && s.styledW ? [s.styledW, s.styledH] : null,
          /* Which image the customer settled on, and the key it came from.
             The render job reads imageVariant -- it is the record of a choice
             they made and approved, so it decides, not the presence of a key. */
          imageVariant: s && !s.demo ? variantOf(s) : null,
          cutoutKey: s && !s.demo ? (s.cutoutKey || null) : null,
          cutoutPx: s && !s.demo && s.cutoutW ? [s.cutoutW, s.cutoutH] : null,
          removeBackground: s ? { on: s.cut, spread: s.tol, soften: s.feather } : null,
        };
      }),
      /* Whether the boxes move as one. A scene-level fact rather than a
         per-box one: it describes the pair, and writing it on each box would
         invite two boxes that disagree about it. The renderer never reads it --
         the positions it prints are the offsets above, already resolved -- so
         this is here purely so a design reopened for Replace artwork or
         Customise comes back in the mode it was drawn in. */
      boxesLinked: sceneLinkFlag(T.boxes, boxesLinked),
      boxes: T.boxes.map((b) => ({
        id: b.id, offset: { x: Math.round(b.dx), y: Math.round(b.dy) },
        fillColour: b.fillColour, keyLineColour: b.shadowColour,
        /* A multi-region box's colours, and which still follow the burst.
           Recorded so a design reopened for Customise or Replace artwork comes
           back with the fills it was saved with. */
        ...(b.fills ? { fills: boxFillsRecord(b) } : {}),
      })),
      logo: T.logo ? {
        custom: T.logo.custom || null, slot: [T.logo.x, T.logo.y, T.logo.width, T.logo.height],
        fitted: T.logo.fitted || null, fillPlate: !!T.logo.fillPlate, plateColour: T.logo.bgColour || null,
      } : null,
      /* The Classic layout's own pieces: which layout this is, where the badge
         and the barcode went, whether each still places itself, and what the
         barcode says. */
      ...(T.layout ? {
        layout: T.layout,
        furniture: {
          badge: { x: Math.round(T.movables.badge.x), y: Math.round(T.movables.badge.y), scale: +(T.movables.badge.scale || 1).toFixed(3), auto: T.movables.badge.auto !== false },
          barcode: { x: Math.round(T.movables.barcode.x), y: Math.round(T.movables.barcode.y), auto: T.movables.barcode.auto !== false, text: T.movables.barcode.text || null, encoded: barcodeValue(), tag: T.movables.barcode.tag || null },
          caption: T.boxes[0] ? { x: Math.round(T.boxes[0].x + T.boxes[0].dx), y: Math.round(T.boxes[0].y + T.boxes[0].dy), auto: T.boxes[0].auto !== false } : null,
        },
      } : {}),
      text: T.text.map((f) => ({
        id: f.id, value: f.value, colours: f.colours,
        /* Which caption box the cover title wears the colour of (null: its own, from a saved design). */
        ...(f === coverTitle() ? { follow: f.follow || null } : {}),
        keyLine: f.stroke || null, keyLineScale: f.strokeScale, sizeScale: f.sizeScale,
        /* "Move with box", which was never recorded and so was lost on every
           reopen. It has to survive now: linked boxes that carried their words
           while being drawn, and then came back not carrying them, would look
           like the link itself was broken. */
        movesWithBox: fieldMovesWithBox(f),
        /* A caption line somebody has dragged off its fitted place. */
        ...(f.free ? { free: true } : {}),
        offset: { x: Math.round(f.dx), y: Math.round(f.dy) },
        /* Where the field ACTUALLY sits, which offset above has not described
           since Move text started writing f.pos instead of f.dx. Recorded so a
           design can be rebuilt exactly as it was drawn -- which is what
           "Customise this design" does with it. */
        pos: f.pos ? { x: Math.round(f.pos.x), y: Math.round(f.pos.y) } : null,
        resolvedFontSize: f.resolved, lines: f.lines, font: FONTOF(f.id), rotationDeg: f.rot || 0,
      })),
    };
  }
  $('copy').addEventListener('click', async (e) => {
    const t = JSON.stringify(recipe(), null, 2);
    try { await navigator.clipboard.writeText(t); e.target.textContent = 'Recipe copied'; }
    catch { e.target.textContent = 'Copy blocked — see console'; console.log(t); }
    setTimeout(() => { e.target.textContent = 'Copy recipe'; }, 1600);
  });
  /* An SVG loaded as an image is sandboxed: it can carry data: URIs but cannot
     reach the page's blob: URLs. Dropped photos live as blobs, so they came out
     blank in the draft while the embedded placeholders survived. Convert each one
     to embedded data (downscaled -- this is a draft) before serialising.
     Since the template assets moved out to /builder/ they are ordinary URLs and
     are sandboxed out too, so those are inlined byte-for-byte as well. */
  const assetDataCache = new Map();
  /* The two faces the artwork is set in. An SVG handed to an <img> renders in
     "secure static mode": it fetches nothing at all, so the @font-face rules on
     the page do not reach it and every string falls back to a serif. Base64'd
     into the document they are not a fetch, so they load.

     The family names have to match what the text elements ask for exactly --
     and what the server-side renderer matches on -- so they are spelt here the
     same way as in the page's own @font-face block. */
  const EXPORT_FONTS = [
    { family: 'Chewy', url: '/builder/fonts/Chewy-Regular.ttf' },
    { family: 'Luckiest Guy', url: '/builder/fonts/LuckiestGuy-Regular.ttf' },
    { family: 'Bangers', url: '/builder/fonts/Bangers-Regular.ttf' },
  ];
  let exportFontCss = null;
  /** Both faces as one <style> body. Fetched and base64'd once per session. */
  function embeddedFontCss() {
    if (!exportFontCss) {
      exportFontCss = Promise.all(EXPORT_FONTS.map((f) =>
        assetAsDataURI(f.url).then((d) => (d
          ? `@font-face{font-family:'${f.family}';src:url(${d}) format('truetype');font-display:block;}`
          : ''))
      )).then((parts) => parts.filter(Boolean).join(String.fromCharCode(10)));
    }
    return exportFontCss;
  }

  async function assetAsDataURI(url) {
    if (assetDataCache.has(url)) return assetDataCache.get(url);
    /* A failure is not cached. This held the rejected promise for the life of
       the page, so a single hiccup fetching the burst meant every later export
       silently left it out -- masthead and line art intact, a hole where the
       artwork should be, and a hole is black once the PNG is flattened. */
    const p = fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.blob();
      })
      .then((b) => new Promise((res, rej) => {
        const fr = new FileReader();
        fr.onload = () => res(fr.result);
        fr.onerror = rej;
        fr.readAsDataURL(b);
      }))
      .catch((e) => {
        console.warn(`[builder] could not inline ${url} for export: ${e.message}`);
        assetDataCache.delete(url);        // let the next export try again
        return null;
      });
    assetDataCache.set(url, p);
    return p;
  }
  /* The draft is a watermarked preview, so everything in it is sized for a
     preview and nothing in it is sized for a press.

     A phone is the constraint. iOS Safari caps a canvas at about 16.7 MP and,
     past that, drawImage does not throw -- it quietly draws nothing. The draft
     used to hand it an SVG whose intrinsic size was the whole page, 3867 x 5800
     for a cover, which is 22 MP before a single pixel is composited: the
     browser has to rasterise the <img> at that size before it can be scaled
     into the destination canvas, and that is the step that failed. What came
     back was a PNG with the vector shapes on it and every raster layer and
     every glyph missing -- the parts that need that intermediate bitmap. */
  const DRAFT_MAX_SIDE = 2400;          // 2400 x 1600 = 3.8 MP, a fifth of the cap
  const DRAFT_RETRY_SIDE = 1600;        // and again at 1.7 MP if a device still says no
  const DRAFT_IMAGE_SIDE = 2000;        // longest side of an opaque photograph inside it
  /* A cutout has to stay PNG to keep its alpha, and PNG of a photograph costs
     roughly six times the bytes of the same pixels as JPEG. Measured on this
     cover: the panel alone was 4.2 MB of a 5.6 MB document at 2000px, which is
     over the budget that made the export fail in the first place. 1600 is still
     more than the draft can show -- the art panel occupies about 1400px of a
     2400px-tall preview -- so this costs no visible detail. */
  const DRAFT_CUTOUT_SIDE = 1600;
  const DRAFT_JPEG_Q = 0.85;

  /** The draft's pixel size for a given scene, longest side capped. */
  function draftSize(maxSide) {
    const vb = svg.getAttribute('viewBox').split(' ').map(Number);
    const w = Math.round(vb[2]), h = Math.round(vb[3]);
    const k = Math.min(1, maxSide / Math.max(w, h));
    return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
  }

  async function draftSVG(maxSide = DRAFT_MAX_SIDE) {
    /* The embedded photographs come down with the raster, not just the canvas.
       Two things can defeat a phone here and the retry has to answer both: the
       pixel count of the bitmap, and the sheer size of the SVG data URL it has
       to parse first. Scaling the images by the same factor takes the document
       to roughly (1600/2400)^2 of its bytes, so the second attempt is a smaller
       job in both senses rather than the same document drawn smaller. */
    const scale = Math.min(1, maxSide / DRAFT_MAX_SIDE);
    const imageSide = Math.round(DRAFT_IMAGE_SIDE * scale);
    const cutoutSide = Math.round(DRAFT_CUTOUT_SIDE * scale);
    const c = sceneCopy();
    c.setAttribute('xmlns', SVGNS);
    // Astro stamps a scoped-style id on the component's own <svg>. It is a screen
    // artifact, so it must not travel into the exported print document.
    [...c.attributes].forEach((a) => { if (a.name.startsWith('data-astro-cid-')) c.removeAttribute(a.name); });
    c.querySelectorAll('.hit,[data-role="guide"],[data-role="slot-flag"],[data-role="handles"]').forEach((el) => el.remove());
    // the selection highlight is a screen affordance, not part of the artwork
    c.querySelectorAll('path[stroke]').forEach((p) => {
      if (p.getAttribute('stroke') !== '#000' && p.getAttribute('fill') === 'none'
        && p.getAttribute('stroke-width') === '9') p.setAttribute('stroke', '#000');
    });
    /* JPEG unless asked otherwise, because most of these are photographs and
       the draft is a preview. A cutout MUST be asked otherwise: JPEG carries no
       alpha, so the transparent background it exists to have would flatten to
       black and the burst would never show through. */
    const toData = (el, maxSide = DRAFT_IMAGE_SIDE, mime = 'image/jpeg') => {
      const k = Math.min(1, maxSide / Math.max(el.naturalWidth || 1, el.naturalHeight || 1));
      const cv = document.createElement('canvas');
      cv.width = Math.max(1, Math.round((el.naturalWidth || 1) * k));
      cv.height = Math.max(1, Math.round((el.naturalHeight || 1) * k));
      const g = cv.getContext('2d'); if (!g) return null;
      g.drawImage(el, 0, 0, cv.width, cv.height);
      return mime === 'image/jpeg' ? cv.toDataURL(mime, DRAFT_JPEG_Q) : cv.toDataURL(mime);
    };
    const pending = [];
    c.querySelectorAll('image').forEach((im) => {
      const href = im.getAttribute('href') || '';
      if (href.startsWith('data:')) return;
      const role = im.getAttribute('data-role');
      if (href.startsWith('blob:')) {
        let src = null;
        if (role === 'panel') {
          const s = state.get(im.getAttribute('data-panel'));
          /* Whatever the panel is actually showing, which since the cover gained
             a Cutout | Full picture toggle is no longer always s.el. This read
             s.el unconditionally and so exported the whole styled photograph,
             background and all, over a burst the customer had chosen to see
             around their subject -- the same zoom and pan, the wrong picture.
             variantOf() is what the live panel, the recipe and the print all
             ask, so it is what the draft asks too. */
          if (s) {
            /* Whichever element the panel is drawing, and PNG whenever that
               element has transparency to lose. Keying this on s.cutoutEl was
               only ever right for a customer, where the cutout is a second
               file; in the studio the cut-out PNG IS s.el, so it fell through
               to the JPEG default and the transparency became black. */
            const el = (variantOf(s) === 'cutout' && s.cutoutEl) ? s.cutoutEl : s.el;
            if (s.cut && s.cutUrl) src = s.cutUrl;          // studio's own chroma cut
            /* Draft resolution, never the 4K master. The styled image a cover
               carries is 4096px on its longest side; inlined whole it is
               several megabytes of base64 in a document the phone then has to
               parse before it can draw anything. */
            else if (el) {
              const alpha = looksCutOut(el);
              src = toData(el, alpha ? cutoutSide : imageSide, alpha ? 'image/png' : 'image/jpeg');
            }
          }
        } else if (role === 'logo' && nodes.logo) {
          const probe = new Image(); probe.src = href;
          if (probe.complete && probe.naturalWidth) src = toData(probe, Math.round(800 * scale));
        }
        if (src) im.setAttribute('href', src);
        return;
      }
      // an ordinary URL (/builder/...): inline it losslessly or it drops out
      pending.push(assetAsDataURI(href).then((d) => { if (d) im.setAttribute('href', d); }));
    });
    await Promise.all(pending);

    const css = await embeddedFontCss();
    if (css) {
      const style = c.ownerDocument.createElementNS(SVGNS, 'style');
      style.textContent = css;
      c.insertBefore(style, c.firstChild);
    }

    /* An intrinsic size, or there is not one. Without width and height the
       browser rasterises this at its default -- 100 x 150 here -- and the
       download then scales that postage stamp up, which is why a draft once
       came back smeared.

       CAPPED, not the page size. This is the number the browser decodes the
       <img> at, so it is the one that decides whether a phone can do this at
       all. The viewBox is untouched and carries the whole board including the
       wrap, so the aspect and the composition are exactly as before -- only the
       resolution of the preview changes. */
    const size = draftSize(maxSide);
    c.setAttribute('width', size.width);
    c.setAttribute('height', size.height);
    return new XMLSerializer().serializeToString(c);
  }

  /* ---------- basket thumbnail ---------- */
  /* The basket used to show the generic product shot for every personalised
     line, so two builds of the same product were indistinguishable in the
     drawer and again on the Stripe page. This snapshots what the customer is
     actually looking at.

     draftSVG() is what makes it possible: an SVG rasterised through an <img>
     taints the canvas if it references anything cross-origin, and toBlob() on a
     tainted canvas throws SecurityError. draftSVG() has already rewritten every
     href -- the customer's blob: photos and the /builder/ assets alike -- to a
     data: URI, so there is nothing left for the canvas to be tainted by. */
  const THUMB_MAX_SIDE = 600;
  const THUMB_QUALITY = 0.8;

  async function snapshotThumb() {
    const { c, dx, dy } = geom();
    // the whole board, wrap included -- the thumbnail should be the thing they
    // approved, not a crop of it
    const extW = c.width + 2 * Math.max(0, dx), extH = c.height + 2 * Math.max(0, dy);
    const k = THUMB_MAX_SIDE / Math.max(extW, extH);
    const w = Math.max(1, Math.round(extW * k)), h = Math.max(1, Math.round(extH * k));

    const text = await draftSVG();
    const url = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml' }));
    try {
      const img = await new Promise((res, rej) => {
        const im = new Image();
        im.onload = () => res(im);
        im.onerror = () => rej(new Error('the preview would not rasterise'));
        im.src = url;
      });
      const cv = document.createElement('canvas');
      cv.width = w; cv.height = h;
      const g = cv.getContext('2d');
      if (!g) throw new Error('no 2D canvas context');
      // JPEG carries no alpha, so anything transparent would come out black.
      g.fillStyle = '#FFFFFF'; g.fillRect(0, 0, w, h);
      g.drawImage(img, 0, 0, w, h);
      const blob = await new Promise((res) => cv.toBlob(res, 'image/jpeg', THUMB_QUALITY));
      if (!blob) throw new Error('the canvas would not encode');
      return blob;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  /* Best-effort, and called only after the brief has been saved: the basket line
     is going in either way, so a snapshot that fails costs it its picture and
     nothing else. Returns the URL to show, or null to fall back. */
  async function saveThumb(id) {
    try {
      const blob = await snapshotThumb();
      const fd = new FormData();
      fd.append('id', id);
      fd.append('thumb', blob, 'thumb.jpg');
      const res = await fetch('/api/personalise-save', { method: 'POST', body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      // An absolute URL: the basket drawer renders it on any page, and checkout
      // rebuilds the same one server-side to hand to Stripe.
      return `${window.location.origin}/api/personalisation-thumb/${id}`;
    } catch (e) {
      console.warn(`[builder] basket thumbnail failed for ${id}: ${e.message || e}`);
      return null;
    }
  }

  /* ---------- draft watermark ---------- */
  /* Drawn onto the exported bitmap and nowhere else.

     This is the ONLY place it exists. It is not in the live SVG, so it cannot
     reach the recipe, the basket thumbnail, the proof or the print file --
     those all derive from the scene, and the scene never carries it. Anything
     that wants a watermark has to ask for it here, at export, on a copy.

     The old one was a single line at low opacity across the middle: on a strip
     it covered two panels out of twelve and a screenshot of any other panel was
     clean. Tiled at 45 degrees, every panel carries some of it.

     White with a dark outline rather than one flat colour, because the artwork
     underneath is both: flat black text vanishes on a dark panel and flat white
     vanishes on a pale sky. An outlined glyph has an edge against either. */
  const WATERMARK_TEXT = 'DRAFT · comicstripcanvas.co.uk';
  const WATERMARK_ALPHA = 0.22;
  const WATERMARK_ANGLE = -Math.PI / 4;      // 45 degrees, rising left to right

  function stampWatermark(g, w, h) {
    const size = Math.max(14, Math.round(Math.min(w, h) / 26));
    g.save();
    g.globalAlpha = WATERMARK_ALPHA;
    g.font = `700 ${size}px ui-sans-serif,system-ui,sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    g.miterLimit = 2;

    const runWidth = g.measureText(WATERMARK_TEXT).width;
    /* Gaps set from the text itself, not from the canvas: the tile has to stay
       legible at any output size, and a spacing that scales with the image
       would space a strip and a cover completely differently. Row spacing is
       tighter than column spacing so a narrow panel still catches a line. */
    const stepX = runWidth + size * 3;
    const stepY = size * 4.5;

    // Rotating about the centre leaves the corners uncovered, so lay the grid
    // over a square big enough to cover the canvas whatever the angle.
    const reach = Math.ceil(Math.hypot(w, h) / 2) + Math.max(stepX, stepY);
    g.translate(w / 2, h / 2);
    g.rotate(WATERMARK_ANGLE);

    let row = 0;
    for (let y = -reach; y <= reach; y += stepY, row++) {
      // Offset alternate rows so the tiling does not read as tram lines.
      const offset = (row % 2) * (stepX / 2);
      for (let x = -reach + offset; x <= reach; x += stepX) {
        g.strokeStyle = 'rgba(0,0,0,0.85)';
        g.lineWidth = Math.max(2, size * 0.22);
        g.strokeText(WATERMARK_TEXT, x, y);
        g.fillStyle = '#FFFFFF';
        g.fillText(WATERMARK_TEXT, x, y);
      }
    }
    g.restore();
  }

  /* Did anything actually land on the canvas?

     Sampled BEFORE the watermark is stamped, which matters: the watermark is
     drawn by this code and would put variation on an otherwise empty canvas,
     hiding exactly the failure this is looking for.

     Every sample identical means nothing was drawn over the white fill. It
     cannot catch a partial failure -- vector shapes present, rasters missing,
     which is what a phone actually produced -- but it catches the total one,
     and the size cap is what addresses the partial. A getImageData that throws
     is treated as "fine": refusing to hand over a draft we could not inspect
     is worse than handing over one that might be imperfect. */
  function canvasHasContent(g, w, h) {
    try {
      const fracs = [0.06, 0.28, 0.5, 0.72, 0.94];
      let first = null;
      for (const fx of fracs) {
        for (const fy of fracs) {
          const d = g.getImageData(Math.round(fx * (w - 1)), Math.round(fy * (h - 1)), 1, 1).data;
          const key = `${d[0]},${d[1]},${d[2]},${d[3]}`;
          if (first === null) first = key;
          else if (key !== first) return true;
        }
      }
      return false;
    } catch (e) {
      return true;
    }
  }

  /** One attempt at a draft PNG. Throws with a reason rather than returning a blank. */
  async function renderDraft(maxSide) {
    const text = await draftSVG(maxSide);
    const size = draftSize(maxSide);
    const url = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml' }));
    try {
      const img = await new Promise((res, rej) => {
        const im = new Image();
        im.onload = () => res(im);
        // iOS gives no reason; it simply refuses a data URL it thinks is too big.
        im.onerror = () => rej(new Error('the device would not decode the preview'));
        im.src = url;
      });
      const cv = document.createElement('canvas');
      cv.width = size.width; cv.height = size.height;
      const g = cv.getContext('2d');
      if (!g) throw new Error('no 2D canvas context');
      /* Opaque white first. Anything see-through in the scene -- a cut-out
         photograph on a template with no background behind it, most of all --
         otherwise survives into the PNG as alpha, and a PNG with holes in it
         reads as BLACK in most viewers and against any dark page. That is not
         a missing background; it is a background nobody painted. snapshotThumb
         has always done this, and the print renderer works on opaque white
         too, so this is the draft catching up with both. */
      g.fillStyle = '#FFFFFF'; g.fillRect(0, 0, cv.width, cv.height);
      g.drawImage(img, 0, 0, cv.width, cv.height);
      if (!canvasHasContent(g, cv.width, cv.height)) throw new Error('the canvas came back blank');

      /* Studio drafts are watermarked too. A studio draft is still a draft, and
         one that leaves the building unmarked is one that can come back as
         somebody's product photo. */
      stampWatermark(g, cv.width, cv.height);

      const blob = await new Promise((res) => cv.toBlob(res, 'image/png'));
      if (!blob) throw new Error('the canvas would not encode');
      return { blob, size, svgBytes: text.length };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  $('download').addEventListener('click', async () => {
    const btn = $('download'), hint = $('downloadHint');
    if (btn.disabled) return;
    const label = btn.textContent;
    btn.disabled = true; btn.textContent = 'Preparing…';
    if (hint) { hint.hidden = true; hint.textContent = ''; }
    try {
      /* Once at preview size, once smaller. A device that cannot manage 2400
         sometimes manages 1600, and the second attempt costs a few seconds
         against handing somebody a blank PNG they will not notice is blank
         until they open it. */
      let out = null, why = null;
      for (const side of [DRAFT_MAX_SIDE, DRAFT_RETRY_SIDE]) {
        try { out = await renderDraft(side); break; }
        catch (e) {
          why = why || e;
          console.warn(`[builder] draft at ${side}px failed: ${e.message}`);
        }
      }
      if (!out) throw why || new Error('unknown');

      const a = document.createElement('a');
      a.href = URL.createObjectURL(out.blob);
      a.download = `${TK}-${MODE === 'studio' ? 'studio' : 'draft'}.png`;
      a.click();
      // The old code never revoked this, so every draft leaked its bitmap.
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      console.log(`[builder] draft ${out.size.width}x${out.size.height}, `
        + `svg ${Math.round(out.svgBytes / 1024)} KB, png ${Math.round(out.blob.size / 1024)} KB`);
    } catch (e) {
      console.warn(`[builder] draft export failed: ${e.message}`);
      if (hint) {
        hint.textContent = "Couldn't create the draft on this device — try on a desktop.";
        hint.hidden = false;
      }
    } finally {
      btn.disabled = false; btn.textContent = label;
    }
  });

  /* ---------- add to basket ---------- */
  /* Saves the build first -- recipe, scene and the photos themselves -- then puts a
     line in the basket carrying the returned pendingPersonalisation id. The photos
     go to Netlify Blobs via the function; they never touch Sanity. */
  let basketBusy = false;
  let studioBusy = false;
  /* Sticky result of the last save. refresh() runs right after a save finishes
     and would otherwise overwrite the outcome with the idle hint. */
  let studioMsg = null;
  /* Admin mode's own action. Not Add to basket: there is no basket, the thing
     was bought weeks ago, and the next step is a fresh proof. */
  on('adminSave', 'click', () => { if (ADMIN) saveAdminEdit(); });

  on('addBasket', 'click', async () => {
    if (basketBusy) return;
    if (CUSTOMISE) return addCustomiseToBasket();
    const filled = T.panels
      .map((p) => [p.id, state.get(p.id)])
      .filter(([, s]) => s && !s.demo && s.file);
    if (filled.length !== T.panels.length || !consented()) return;

    const btn = $('addBasket'), hint = $('basketHint');

    /* Name the photo and put it back in front of them. On a phone the board has
       usually scrolled away by the time they reach this button, so a message on
       its own leaves them hunting for which of twelve panels went wrong. */
    const failedIdx = firstFailed();
    if (failedIdx >= 0) {
      hint.textContent = `Photo ${failedIdx + 1} didn't upload — tap it to retry`;
      focusSlot(T.panels[failedIdx].id);
      return;
    }
    // Same treatment for a photo the styling stage could not finish: name it
    // and put it back on screen rather than leaving a dead button.
    const styleFailedIdx = firstStyleFailed();
    if (styleFailedIdx >= 0) {
      const id = T.panels[styleFailedIdx].id;
      hint.textContent = `Photo ${styleFailedIdx + 1}: ${styleFailureText(state.get(id))}`;
      focusSlot(id);
      return;
    }
    if (inFlight() > 0 || styleWaiting() > 0 || !saveId) return;   // not ready to brief yet
    if (cutoutWaiting() > 0) return;

    basketBusy = true; btn.disabled = true;
    const label = btn.textContent; btn.textContent = 'Saving…';
    hint.textContent = 'Saving your artwork…';
    try {
      // the photos went up as they were dropped; this posts only the brief
      const fd = new FormData();
      fd.append('id', saveId);
      fd.append('recipe', JSON.stringify(recipe()));
      fd.append('notes', $('notes').value || '');

      const res = await fetch('/api/personalise-save', { method: 'POST', body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.id) throw new Error(data.error || 'Could not save your artwork');

      // After the brief is safely saved, so a snapshot failure can never cost
      // the customer the build itself.
      hint.textContent = 'Saving your preview…';
      const thumbUrl = await saveThumb(data.id);

      const sizeIdx = Math.max(0, (T.sizes || []).indexOf(T.size));
      const cartFormat = CART_FORMAT[fmt] || 'poster';
      const cartSize = CART_SIZE[sizeIdx] || 'large';
      // the same photo may fill several panels, so count the distinct files
      const photos = new Set(filled.map(([, s]) =>
        `${s.file.name}|${s.file.size}|${s.file.lastModified}`)).size;
      const description = [TEMPLATE_WORD[TK] || T.name, T.size ? T.size.label : '',
        FORMAT_WORD[fmt] || fmt, `${photos} photo${photos === 1 ? '' : 's'}`]
        .filter(Boolean).join(' · ');

      // the host page already publishes the product identity for its own cart button
      const pd = document.getElementById('product-data');
      const ds = (pd && pd.dataset) || {};
      const { addToCart } = await import('../stores/cart');
      addToCart({
        productId: ds.productId || TK,
        slug: ds.productSlug || TK,
        title: ds.productTitle || TEMPLATE_WORD[TK] || T.name,
        format: cartFormat,
        size: cartSize,
        quantity: 1,
        unitPrice: (PRICES[cartFormat] || {})[cartSize] + PERSONALISATION_FEE,
        accentColor: ds.productAccent || ACCENT[TK] || '#EC008C',
        imageUrl: ds.productImage || '',
        // The customer's own build. Omitted when the snapshot failed, and the
        // basket falls back to imageUrl. Never a data: URI -- the basket is
        // persisted to localStorage.
        ...(thumbUrl ? { thumbUrl } : {}),
        personalisationId: saveId,
        description,
      });
      btn.textContent = 'Added to basket';
      hint.textContent = 'Saved. You can keep building and add another.';
      setTimeout(() => { btn.textContent = label; }, 2000);
    } catch (e) {
      btn.textContent = label;
      hint.textContent = e.message || 'Something went wrong saving your artwork.';
    } finally {
      basketBusy = false;
      refresh();
    }
  });

  /**
   * Add a customised stock design to the basket.
   *
   * Shorter than the personalised path because everything that path spends its
   * time on -- uploading photographs, waiting for the styling, choosing between
   * a cutout and the full picture -- does not exist here. What is left is the
   * same three steps: save the build, snapshot it, put a line in the basket.
   *
   * The fee is the product's customiseFee, in pence, handed over by the same
   * endpoint the design came from. The server prices the line again from the
   * same field at checkout, so the number shown and the number charged cannot
   * drift apart.
   */
  async function addCustomiseToBasket() {
    const btn = $('addBasket'), hint = $('basketHint');
    if (!customiseReady || basketBusy) return;

    /* The customer's own wording, checked here so they are told now rather
       than after a round trip. The server checks again. */
    const bad = moderationFailures([
      ...T.text.filter((f) => !locked(f)).map((f) => ({ id: f.label || f.id, value: f.value })),
      { id: 'notes', value: ($('notes') && $('notes').value) || '' },
    ]);
    if (bad.length) {
      hint.textContent = `${MODERATION_MESSAGE} (${bad.join(', ')})`;
      console.warn('[builder] customise: blocked wording in ' + bad.join(', '));
      return;
    }

    basketBusy = true; btn.disabled = true;
    const label = btn.textContent; btn.textContent = 'Saving…';
    hint.textContent = 'Saving your wording…';
    try {
      const fd = new FormData();
      fd.append('kind', 'customise');
      fd.append('productId', CUSTOMISE_OF);
      fd.append('style', CUSTOMISE_STYLE);
      fd.append('recipe', JSON.stringify(recipe()));
      fd.append('notes', ($('notes') && $('notes').value) || '');

      const res = await fetch('/api/personalise-save', { method: 'POST', body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.id) throw new Error(data.error || 'Could not save your design');

      hint.textContent = 'Saving your preview…';
      const thumbUrl = await saveThumb(data.id);

      const sizeIdx = Math.max(0, (T.sizes || []).indexOf(T.size));
      const cartFormat = CART_FORMAT[fmt] || 'poster';
      const cartSize = CART_SIZE[sizeIdx] || 'large';
      const feePence = Number.isFinite(customiseScene?.customiseFee) ? customiseScene.customiseFee : 0;
      const description = ['Classic cover', T.size ? T.size.label : '', FORMAT_WORD[fmt] || fmt, 'your wording']
        .filter(Boolean).join(' · ');

      const pd = document.getElementById('product-data');
      const ds = (pd && pd.dataset) || {};
      const { addToCart } = await import('../stores/cart');
      addToCart({
        productId: ds.productId || CUSTOMISE_OF,
        slug: ds.productSlug || '',
        title: ds.productTitle || customiseScene?.title || 'Customised design',
        format: cartFormat,
        size: cartSize,
        quantity: 1,
        unitPrice: (PRICES[cartFormat] || {})[cartSize] + feePence / 100,
        accentColor: ds.productAccent || ACCENT[TK] || '#EC008C',
        imageUrl: ds.productImage || '',
        ...(thumbUrl ? { thumbUrl } : {}),
        /* The same field a personalised build uses: from the basket onwards a
           customised design IS a build, and everything downstream -- checkout,
           the webhook, the render, the proof -- already knows what to do with
           one. What it is a build OF is on the document. */
        personalisationId: data.id,
        artworkStyle: 'classic',
        description,
      });
      btn.textContent = 'Added to basket';
      hint.textContent = 'Saved. We will email you a proof to approve before we print.';
      setTimeout(() => { btn.textContent = label; }, 2000);
    } catch (e) {
      btn.textContent = label;
      hint.textContent = e.message || 'Something went wrong saving your design.';
      console.warn(`[builder] customise save failed: ${e.message}`);
    } finally {
      basketBusy = false;
      refresh();
    }
  }

  /* ---------- studio: save as product ---------- */
  /* The photos have stayed in the browser up to this point. They are sent once,
     with the recipe and the scene, and the function renders the print master and
     creates a draft product; it never stores the photos. */
  /* ---------- replace artwork on an existing product (studio only) ---------- */
  /* A redraw is not a re-listing. This sends the same scene to the same
     endpoint, but names a product, and the endpoint then touches nothing but
     the artwork. The confirmation step exists because the two images sitting
     side by side is the only way to be sure you picked the right product --
     titles in a catalogue this size are not distinctive enough to trust. */
  let replaceTarget = null;
  let replaceBusy = false;
  /* A picked product whose title differs from the design's name asks once more
     before replacing (replace-name.js). */
  let replaceNameAsk = false, replaceNameArmed = false;
  /* The slot the next replace writes to: always Classic (see ARTWORK_STYLE_LABEL). */
  const replaceStyle = 'classic';

  function replaceReset() {
    replaceTarget = null;
    replaceNameAsk = false; replaceNameArmed = false;
    const nm = $('replaceName');
    if (nm) { nm.hidden = true; nm.textContent = ''; }
    const rb = $('replaceConfirm');
    if (rb && !replaceBusy) rb.textContent = 'Replace the artwork';
    const box = $('replaceCompare');
    if (box) box.hidden = true;
    // The takeover warning belongs to one picked product, so it goes with it.
    const takeover = $('replaceTakeover');
    if (takeover) { takeover.hidden = true; takeover.textContent = ''; }
    const cat = $('replaceCategory');
    if (cat) { cat.hidden = true; cat.textContent = ''; }
    const pick = $('replacePick');
    if (pick) pick.textContent = '';
    const res = $('replaceResults');
    if (res) [...res.children].forEach((c) => c.setAttribute('aria-pressed', 'false'));
  }

  /* Which catalogue a template belongs in, and what that catalogue is called.
     The same mapping studio-save uses to file a NEW product; here it decides
     which results are likely to be what you meant. */
  const CATEGORY_OF = {
    cover: 'comic-book-covers', 'cover-fullbleed': 'comic-book-covers',
    'icon-portrait': 'comic-book-icons', 'icon-landscape': 'comic-book-icons',
    strip: 'comic-book-strips',
  };
  const CATEGORY_LABEL = {
    'comic-book-covers': 'Comic Book Covers',
    'comic-book-icons': 'Comic Book Icons',
    'comic-book-strips': 'Comic Book Strips',
    personalised: 'Personalised',
  };
  const categoryName = (c) => CATEGORY_LABEL[c] || c || 'Uncategorised';

  /* A small version of the same image the comparison pane shows. Sanity's CDN
     sizes it rather than the browser downloading a 2000px JPEG twelve times. */
  function thumbUrl(url) {
    if (!url) return null;
    return url + (url.includes('?') ? '&' : '?') + 'w=96&h=96&fit=crop&auto=format';
  }

  async function replaceSearch(term) {
    return productSearch(term, {
      list: $('replaceResults'), hint: $('replaceHint'), pickText: 'Pick the product you are replacing.',
      onPick: (p) => { replaceTarget = p; showComparison(p); },
    });
  }

  /* The product picker, shared by Replace artwork and Open existing design:
     studio-save's GET ?q= search (drafts included), rendered as one button per
     product, with the template's own category sorted first. */
  async function productSearch(term, { list, hint, pickText, onPick }) {
    if (!list) return;
    list.innerHTML = '';
    if (term.trim().length < 2) return;
    let products = [];
    try {
      const res = await fetch(`/api/studio-save?q=${encodeURIComponent(term.trim())}`, {
        headers: { 'X-CSC-Internal-Secret': studioSecret(false) },
      });
      if (res.status === 401) {
        try { sessionStorage.removeItem('csc-studio-secret'); } catch (e) { /* private mode */ }
        throw new Error('That secret was not accepted — search again to re-enter it.');
      }
      if (!res.ok) throw new Error(`search failed (${res.status})`);
      products = (await res.json()).products || [];
    } catch (e) {
      if (hint) hint.textContent = e.message;
      return;
    }
    if (!products.length) { if (hint) hint.textContent = 'Nothing matched.'; return; }
    if (hint) hint.textContent = pickText;

    /* Products for THIS template first. Not filtered out -- redrawing a cover
       design onto an icon product is unusual but legitimate, and hiding the row
       would just look like the product does not exist. Sorting says "probably
       these" without deciding for anyone, and the confirm panel says so plainly
       if the pick crosses a category. Array.sort is stable, so within each group
       the server's most-recently-updated-first order survives. */
    const want = CATEGORY_OF[TK];
    const ordered = [...products].sort(
      (x, y) => (y.category === want ? 1 : 0) - (x.category === want ? 1 : 0)
    );

    ordered.forEach((p) => {
      const b = document.createElement('button');
      b.className = 'b-btn mt-1 w-full text-left';
      b.setAttribute('aria-pressed', 'false');

      /* Title alone is not an identity: "Bruce Lee" is a Cover AND an Icon, and
         by title those are the same row twice. The picture is what the eye uses;
         the category and slug are what settles it when two pictures are similar. */
      const rowEl = document.createElement('span');
      rowEl.className = 'flex min-w-0 items-center gap-2';

      const thumb = document.createElement('img');
      thumb.className = 'h-9 w-9 flex-none border-2 border-black bg-black object-contain';
      thumb.alt = '';
      thumb.loading = 'lazy';
      if (p.image) thumb.src = thumbUrl(p.image); else thumb.style.visibility = 'hidden';

      const txt = document.createElement('span');
      txt.className = 'min-w-0 flex-1';
      const l1 = document.createElement('span');
      l1.className = 'block truncate';
      l1.textContent = `${p.title || '(untitled)'}${p.draft ? '  · draft' : ''}`;
      const l2 = document.createElement('span');
      l2.className = 'block truncate font-source text-[11px] opacity-60';
      l2.textContent = [categoryName(p.category), p.slug].filter(Boolean).join('  ·  ');
      txt.append(l1, l2);

      rowEl.append(thumb, txt);
      b.appendChild(rowEl);
      b.setAttribute('aria-label',
        `${p.title || 'untitled'}, ${categoryName(p.category)}${p.slug ? ', ' + p.slug : ''}${p.draft ? ', draft' : ''}`);

      b.addEventListener('click', () => {
        [...list.children].forEach((c) => c.setAttribute('aria-pressed', 'false'));
        b.setAttribute('aria-pressed', 'true');
        onPick(p);
      });
      list.appendChild(b);
    });
  }

  async function showComparison(p) {
    const cur = $('replaceCurrent'), next = $('replaceNext'), box = $('replaceCompare');
    if (!cur || !next || !box) return;
    /* "Now" is the product's Classic image, the one about to be replaced. */
    const nowUrl = p.image || '';
    cur.src = nowUrl;
    cur.style.visibility = nowUrl ? 'visible' : 'hidden';
    const cap = $('replaceCurrentCap');
    if (cap) {
      cap.textContent = nowUrl
        ? `Now — ${ARTWORK_STYLE_LABEL[replaceStyle]}`
        : `Now — ${ARTWORK_STYLE_LABEL[replaceStyle]}: none yet`;
    }
    try {
      const blob = await snapshotThumb();
      next.src = URL.createObjectURL(blob);
    } catch (e) {
      next.removeAttribute('src');
    }
    /* Say WHICH product, in the panel that has the Replace button on it. The
       list above can scroll and the pick can end up off screen, and "Bruce Lee"
       narrows nothing down on its own. */
    const pick = $('replacePick');
    if (pick) {
      pick.textContent = [p.title || '(untitled)', categoryName(p.category), p.slug]
        .filter(Boolean).join('  ·  ') + (p.draft ? '  ·  draft' : '');
    }

    /* Crossing a category is allowed -- the row was deliberately not hidden --
       but it is worth saying out loud, because the most likely way to get here
       is picking the wrong "Bruce Lee". */
    const cat = $('replaceCategory');
    if (cat) {
      const want = CATEGORY_OF[TK];
      const crosses = !!want && !!p.category && p.category !== want;
      cat.textContent = crosses
        ? `Different category from this template — this is ${categoryName(p.category)}, `
          + `and you are building a ${categoryName(want)} design.`
        : '';
      cat.hidden = !crosses;
    }

    /* A product with no "listing" entry is one of the hand-curated catalogue
       ones: its images[0] is a picture somebody chose, and the render takes
       that slot rather than sitting after it -- appending would leave the old
       image on the site and the new one invisible at the end of the gallery.
       That is the right behaviour and it is recoverable (the displaced asset
       is recorded on the product's artwork history), but it is a bigger change
       than "replace the artwork" sounds, so say so before the button is
       pressed rather than after. */
    const takeover = $('replaceTakeover');
    if (takeover) {
      /* Only when there is actually something to displace. A product with no
         images at all also has no listing entry, and telling somebody their
         current product image is about to be replaced when the "Now" pane is
         empty is worse than saying nothing.
      */
      const displaces = p.hasListing === false && !!p.image;
      takeover.textContent = displaces
        ? 'This will replace the current product image (the other gallery images stay). '
          + "You'll review the draft before publishing."
        : '';
      takeover.hidden = !displaces;
    }
    /* The design's own name against the product's title: Mia Wallace's design
       once went onto Cliff Booth this way, with nothing to say so. */
    const named = nameCheck(designNameFrom(T && T.text), p.title);
    replaceNameAsk = named.mismatch; replaceNameArmed = false;
    const nm = $('replaceName');
    if (nm) {
      nm.textContent = named.mismatch
        ? `This design says "${named.design}" but you are replacing "${named.product}". Check it is the right product.`
        : '';
      nm.hidden = !named.mismatch;
    }
    const rb = $('replaceConfirm');
    if (rb) rb.textContent = 'Replace the artwork';
    $('replaceWarn').textContent = p.draft
      ? 'This product is a draft. The change is written straight to it.'
      : 'This product is published. The change goes to its draft for you to review and publish.';
    box.hidden = false;
  }

  async function replaceArtwork() {
    if (replaceBusy || !replaceTarget) return;
    const filled = T.panels
      .map((p) => [p.id, state.get(p.id)])
      .filter(([, st]) => st && !st.demo && st.file && st.key);
    if (filled.length !== T.panels.length) {
      $('replaceHint').textContent = inFlight() > 0
        ? 'The artwork is still uploading — one moment.'
        : 'Every panel needs a photo that has finished uploading before this can be saved.';
      return;
    }
    const btn = $('replaceConfirm'), hint = $('replaceHint');
    if (replaceNameAsk && !replaceNameArmed) {
      replaceNameArmed = true;
      btn.textContent = `Replace ${replaceTarget.title || 'it'} anyway`;
      hint.textContent = 'The names differ. Press again if this really is the product to replace.';
      return;
    }
    replaceBusy = true; btn.disabled = true;
    const label = btn.textContent; btn.textContent = 'Replacing…';
    hint.textContent = 'Rendering the artwork…';
    try {
      const r = recipe();
      const fd = new FormData();
      fd.append('productId', replaceTarget._id);
      fd.append('style', replaceStyle);
      fd.append('sceneSvg', r.svg || '');
      const rest = Object.assign({}, r); delete rest.svg;
      fd.append('recipe', JSON.stringify(rest));
      // Keys, not bytes: the artwork went up on drop. See putChunks.
      for (const [id, st] of filled) fd.append('upload:' + id, st.key);
      const res = await fetch('/api/studio-save', {
        method: 'POST',
        headers: { 'X-CSC-Internal-Secret': studioSecret(false) },
        body: fd,
      });
      const { data, text } = await readReply(res);
      if (res.status === 401) {
        try { sessionStorage.removeItem('csc-studio-secret'); } catch (e) { /* private mode */ }
        throw new Error('That secret was not accepted — press Replace again to re-enter it.');
      }
      if (!res.ok || !data.ok) throw new Error(reasonFrom(res, data, text, 'Could not replace the artwork'));
      studioMsg = {
        text: `${ARTWORK_STYLE_LABEL[data.style] || 'Artwork'} replaced — ${data.wrote}. ` +
              `The print master and the listing image are rendering now and will attach ` +
              `themselves in a minute or two. `,
        href: data.studioUrl,
        label: `Open "${data.title}" in the Studio`,
      };
      btn.textContent = 'Replaced';
      replaceReset();
      setTimeout(() => { btn.textContent = label; }, 2500);
      refresh();
    } catch (e) {
      btn.textContent = label;
      hint.textContent = e.message || 'Could not replace the artwork';
    } finally {
      replaceBusy = false; btn.disabled = false;
    }
  }

  function studioSecret(reset) {
    let v = '';
    try { v = reset ? '' : (sessionStorage.getItem('csc-studio-secret') || ''); } catch (e) { /* private mode */ }
    if (!v) {
      v = window.prompt('Studio secret (CSC_INTERNAL_SECRET)') || '';
      try { sessionStorage.setItem('csc-studio-secret', v); } catch (e) { /* private mode */ }
    }
    return v;
  }

  /* ---------- open an existing design (studio only) ---------- */
  /**
   * Reopen a product's latest saved design for editing, then point Replace
   * artwork at the same product and style so one press writes the draft.
   *
   * The scene comes from /admin/api/studio-open (Basic Auth + the internal
   * secret), which reads the DRAFT first -- after a compose --save that is the
   * redraw, not what the site shows. It is rebuilt the way customise rebuilds
   * one -- load() then applyRecipe() -- but the artwork is NOT pinned: it goes
   * in through place(), the path a drop takes, so zoom, offsets, Cutout/Full
   * picture and the upload all behave exactly as in a fresh studio build. The
   * recipe's own zoom, offsets and variant are then put back on it.
   *
   * The stored file is uploaded again through putChunks (the slot shows the
   * progress) unless studio-open says studio-save would still take its key.
   */
  let openTarget = null, openBusy = false;
  /* Only ever the Classic design: a product's old full-bleed design is not opened. */
  const openStyle = 'classic';
  const familyOf = (key) => Object.keys(VARIANTS).find((f) => VARIANTS[f].includes(key)) || null;

  function openSay(text, bad, link) {
    const hint = $('openHint');
    if (!hint) return;
    hint.textContent = text;
    hint.classList.toggle('b-hint-bad', !!bad);
    if (link) {
      const a = document.createElement('a');
      a.href = link.href; a.textContent = link.label;
      a.style.color = '#FFF200'; a.style.textDecoration = 'underline';
      hint.append(' ', a);
    }
  }

  /** What applyRecipe() leaves alone and a studio design carries: the burst colours and the logo plate. */
  function restoreStudioExtras(r) {
    const notes = [];
    const ac = r.background && r.background.artColours;
    if (Array.isArray(ac) && ac.length && T.bg && T.bg.type === 'image') {
      artColours = ac.slice();
      repaintArt(); buildArtPickers();
    }
    if (r.logo && T.logo) {
      T.logo.fillPlate = !!r.logo.fillPlate;
      if (r.logo.plateColour) T.logo.bgColour = r.logo.plateColour;
      const fill = $('logoFill'); if (fill) fill.checked = T.logo.fillPlate;
      placeLogo();
      if (r.logo.custom) notes.push(`The custom logo (${r.logo.custom}) is not kept with the design — add it again if it is wanted.`);
    }
    return notes;
  }

  /** Fill a panel through place() and put the recipe's placement back on it. */
  function placeEditable(panelId, file, rp, presetKey) {
    return new Promise((resolve, reject) => {
      const started = Date.now();
      place(panelId, file, presetKey ? { presetKey } : {});
      const tick = () => {
        const s = state.get(panelId);
        if (s && s.file === file) {
          if (bleedable(panelId) && rp && rp.imageVariant) {
            s.variant = rp.imageVariant === 'cutout' ? 'cutout' : 'styled';
            applyPanelClip(panelId);
          }
          const t = rp && rp.transform;
          if (t) {
            s.zoom = Math.max(minZoomFor(panelId), Math.min(maxZoomFor(panelId), +t.zoom || 1));
            s.ox = +t.offsetX || 0; s.oy = +t.offsetY || 0;
          }
          const rb = rp && rp.removeBackground;
          if (rb) {
            s.tol = rb.spread ?? s.tol; s.feather = rb.soften ?? s.feather;
            if (rb.on) { s.cut = true; applyCut(panelId); }
          }
          layout(panelId);
          if (selected === panelId) syncPanel();
          refresh();
          return resolve(s);
        }
        if (Date.now() - started > 60000) return reject(new Error(`${panelId}: the artwork would not decode`));
        return setTimeout(tick, 50);
      };
      tick();
    });
  }

  /** Until every panel has uploaded, saying how far along it is. */
  function uploadsSettled() {
    return new Promise((resolve, reject) => {
      const tick = () => {
        const slots = T.panels.map((p) => state.get(p.id)).filter((s) => s && !s.demo);
        const failed = slots.find((s) => s.uploadState === FAILED);
        if (failed) return reject(new Error(`The artwork did not upload: ${failed.uploadError}`));
        if (slots.every((s) => s.uploadState === UPLOADED && s.key)) return resolve();
        const pct = slots.map((s) => s.uploadPct || 0);
        openSay(`Uploading the artwork — ${Math.round(pct.reduce((a, b) => a + b, 0) / Math.max(1, pct.length))}%…`);
        return setTimeout(tick, 200);
      };
      tick();
    });
  }

  async function openDesign(product, style) {
    if (openBusy || !product || !product._id) return;
    openBusy = true;
    const btn = $('openConfirm');
    if (btn) btn.disabled = true;
    try {
      openSay('Loading the design…');
      const res = await fetch(`/admin/api/studio-open/${encodeURIComponent(product._id)}?style=${style}`, {
        headers: { 'X-CSC-Internal-Secret': studioSecret(false) }, cache: 'no-store',
      });
      const { data, text } = await readReply(res);
      if (res.status === 401) {
        try { sessionStorage.removeItem('csc-studio-secret'); } catch (e) { /* private mode */ }
        throw new Error('That secret was not accepted — open it again to re-enter it.');
      }
      if (res.status === 404 && data.error === 'no-scene') { openSay(data.message, true); return; }
      if (!res.ok) throw new Error(reasonFrom(res, data, text, 'Could not open that design'));

      const key = data.template;
      if (!VARIANTS[INITIAL].includes(key)) {
        const fam = familyOf(key);
        openSay(`That is a ${TEMPLATE_WORD[key] || key} design, and this studio is on the ${TEMPLATE_WORD[INITIAL] || INITIAL} family.`,
          true, fam ? {
            href: `/admin/studio/?t=${fam}&open=${encodeURIComponent(product._id)}&style=${style}`,
            label: `Open it in the ${TEMPLATE_WORD[fam] || fam} studio`,
          } : null);
        return;
      }

      load(key);
      applyRecipe(data.recipe || {});
      const notes = restoreStudioExtras(data.recipe || {});
      deriveTitleFollow();

      /* The artwork goes back where it was saved and the furniture stays
         where applyRecipe put it: placing the art must not move it again. A
         design from before the layout has no furniture to keep, so it is placed. */
      holdPlacement = !!(T.layout && data.recipe && data.recipe.layout === T.layout && data.recipe.furniture);
      try {
        for (const [panelId, p] of Object.entries(data.panels || {})) {
          openSay(`Fetching the artwork for ${panelId}…`);
          const r = await fetch(p.url, { headers: { 'X-CSC-Internal-Secret': studioSecret(false) }, cache: 'no-store' });
          if (!r.ok) throw new Error(`Could not fetch the artwork for ${panelId} (HTTP ${r.status})`);
          const blob = await r.blob();
          const file = new File([blob], p.name || `${panelId}.png`, { type: blob.type || 'image/png' });
          const rp = (data.recipe.panels || []).find((x) => x && x.id === panelId);
          await placeEditable(panelId, file, rp, p.reuseKey || null);
        }
      } finally { holdPlacement = false; }
      layoutAllText();
      await uploadsSettled();

      /* Replace artwork, aimed at the same product (always its Classic design). */
      replaceTarget = data.product;
      const box = $('replaceBox'); if (box) box.hidden = false;
      await showComparison(data.product);
      const ob = $('openBox'); if (ob) ob.hidden = true;
      const title = (data.product && data.product.title) || product._id;
      openSay([`Opened "${title}" — ${ARTWORK_STYLE_LABEL[replaceStyle]}${data.rendered ? '' : ' (saved, not yet rendered)'}.`,
        'Edit it, then press Replace the artwork.', ...notes].join(' '));
      const rh = $('replaceHint');
      if (rh) rh.textContent = `Ready to replace the ${ARTWORK_STYLE_LABEL[replaceStyle]} artwork on "${title}".`;
    } catch (e) {
      openSay(e.message || 'Could not open that design', true);
    } finally {
      openBusy = false;
      if (btn) btn.disabled = false;
    }
  }

  if (MODE === 'studio' && $('openDesignOpen')) {
    on('openDesignOpen', 'click', () => {
      const box = $('openBox');
      box.hidden = !box.hidden;
      if (!box.hidden) $('openSearch').focus();
    });
    let openTimer = null;
    on('openSearch', 'input', (e) => {
      const term = e.target.value;
      openTarget = null; $('openConfirm').hidden = true;
      clearTimeout(openTimer);
      openTimer = setTimeout(() => productSearch(term, {
        list: $('openResults'), hint: $('openHint'), pickText: 'Pick the product to open.',
        onPick: (p) => {
          openTarget = p;
          const b = $('openConfirm');
          b.hidden = false;
          b.textContent = `Open "${p.title || p.slug || p._id}"${p.draft ? ' (draft)' : ''}`;
        },
      }), 250);
    });
    on('openConfirm', 'click', () => openDesign(openTarget, openStyle));
    /* A link from another family's studio, or from anywhere: ?open=<id>. */
    const qs = new URLSearchParams(location.search);
    if (qs.get('open')) {
      setTimeout(() => openDesign({ _id: qs.get('open') }, openStyle), 0);
    }
  }

  on('saveProduct', 'click', async () => {
    if (studioBusy) return;
    const title = ($('studioTitle').value || '').trim();
    const filled = T.panels
      .map((p) => [p.id, state.get(p.id)])
      .filter(([, s]) => s && !s.demo && s.file && s.key);
    if (!title || filled.length !== T.panels.length) return;

    const btn = $('saveProduct'), hint = $('studioHint');
    studioBusy = true; btn.disabled = true;
    const label = btn.textContent; btn.textContent = 'Saving…';
    hint.textContent = 'Rendering the print master…';
    try {
      const r = recipe();
      const fd = new FormData();
      fd.append('title', title);
      fd.append('sceneSvg', r.svg || '');
      const rest = Object.assign({}, r); delete rest.svg;
      fd.append('recipe', JSON.stringify(rest));
      // Keys, not bytes: the artwork went up on drop. See putChunks.
      for (const [id, st] of filled) fd.append('upload:' + id, st.key);
      const res = await fetch('/api/studio-save', {
        method: 'POST',
        headers: { 'X-CSC-Internal-Secret': studioSecret(false) },
        body: fd,
      });
      const { data, text } = await readReply(res);
      if (res.status === 401) {
        try { sessionStorage.removeItem('csc-studio-secret'); } catch (e) { /* private mode */ }
        throw new Error('That secret was not accepted — click Save again to re-enter it.');
      }
      if (!res.ok || !data.ok) throw new Error(reasonFrom(res, data, text, 'Could not save the product'));

      studioMsg = {
        text: `Saved as a draft — the print master (${data.print.width}px wide), listing and ` +
              `web master are rendering in the background and will attach themselves. `,
        href: data.studioUrl,
        label: 'Open "' + data.title + '" in the Studio',
      };
      btn.textContent = 'Saved';
      setTimeout(() => { btn.textContent = label; }, 2500);
    } catch (e) {
      btn.textContent = label;
      studioMsg = { text: e.message || 'Something went wrong saving the product.' };
    } finally {
      studioBusy = false;
      refresh();
    }
  });

  function showStudioMsg() {
    const hint = $('studioHint');
    if (!hint || !studioMsg) return;
    hint.textContent = studioMsg.text;
    if (!studioMsg.href) return;
    const a = document.createElement('a');
    a.href = studioMsg.href; a.target = '_blank'; a.rel = 'noopener';
    a.style.color = '#FFF200'; a.style.textDecoration = 'underline';
    a.textContent = studioMsg.label;
    hint.appendChild(a);
  }

  // Editing the title starts a new save, so the last result stops applying.
  on('studioTitle', 'input', () => { studioMsg = null; refresh(); });

  if (new URLSearchParams(location.search).has('dev')) $('copy').hidden = false;

  /* ---------- customise: the veil ---------- */
  /**
   * What the customer looks at until the design is in, and instead of it if it
   * never arrives.
   *
   * Rendered by the component and visible from the first paint, so there is no
   * moment where the blank builder underneath is on screen -- and none where it
   * can be clicked, because this sits over the whole island.
   */
  function veil(state, detail) {
    const box = $('customiseVeil');
    if (!box) return;
    if (state === 'gone') { box.remove(); return; }
    const title = $('customiseVeilTitle'), body = $('customiseVeilBody'), back = $('customiseVeilBack');
    if (state === 'error') {
      if (title) title.textContent = "This design can't be customised right now";
      if (body) {
        body.textContent = detail
          || 'Something went wrong opening it. Please try again, or contact us and we will sort it out.';
      }
      if (back) {
        /* Back to the product they came from, which is the one thing they can
           usefully do from here. The page publishes its own identity for the
           basket line; this reads the same block. */
        const pd = document.getElementById('product-data');
        const slug = (pd && pd.dataset && pd.dataset.productSlug) || '';
        back.href = slug ? `/store/${slug}/` : '/store/';
        back.hidden = false;
      }
      const add = $('addBasket');
      if (add) add.disabled = true;
    }
  }

  /* ---------- customise: the shop's design, reopened ---------- */  /* ---------- customise: the shop's design, reopened ---------- */
  /**
   * Rebuild a stock design in the builder so its wording can be changed.
   *
   * It does NOT display the scene the studio exported. It rebuilds the design
   * from the RECIPE, on the same template it was drawn on, and that is the
   * whole trick: a rebuilt design is a live builder document, so every control
   * already works on it -- the text fields, the colour pickers, the live
   * preview, the draft with its watermark, the basket snapshot -- and the scene
   * this builder exports at Add to basket is the same shape the renderer has
   * always been handed. Nothing about the print path is new.
   *
   * What it takes from the server is the artwork itself, at screen size, and
   * the numbers the design was drawn with. What it never takes is a blob key:
   * panels are named, and personalise-save resolves the names against the same
   * stored scene when the build is saved.
   */
  async function loadCustomise() {
    const url = `/api/customise-scene/${encodeURIComponent(CUSTOMISE_OF)}?style=${CUSTOMISE_STYLE}`;
    let data;
    try {
      const res = await fetch(url, { cache: 'no-store' });
      data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    } catch (e) {
      customiseError = 'We could not open this design — please try again, or contact us.';
      console.warn(`[builder] customise: ${url} failed: ${e.message}`);
      /* No load(), so there is no blank template to fall back to and nothing
         underneath to interact with -- only the veil, saying so. */
      veil('error');
      return;
    }
    customiseScene = data;
    /* The product's own edge colour: the one its mockups show. */
    if (/^#[0-9a-fA-F]{6}$/.test(data.edgeColour || '')) { wrapColour = data.edgeColour; wrapLocked = true; }

    const key = VARIANTS[data.template] ? data.template
      : (TEMPLATES[data.template] ? data.template : null);
    if (!key || !TEMPLATES[key]) {
      customiseError = 'We could not open this design — please contact us.';
      console.warn(`[builder] customise: unknown template "${data.template}"`);
      veil('error');
      return;
    }
    load(key);
    applyRecipe(data.recipe || {});
    await Promise.all(Object.entries(data.panels || {}).map(([panel, src]) => fillLocked(panel, src)));
    /* A product with no edge colour yet (a design newer than its colour pick):
       take one from its own artwork, so the proof at least shows a real side. */
    if (iconTK() && !wrapLocked) {
      const art = state.get(T.panels[0] && T.panels[0].id);
      if (art && art.el) wrapFromImage(art.el);
    }

    /* Now that the panels hold the shop's artwork, let the SCENE say whether
       that artwork is a cut-out and where it stops. Done after fillLocked
       because it writes onto the state those fills created, and before the
       redraw below so the first thing the customer sees is already right. */
    if (bleedable(CUTOUT_PANEL_OF_COVER)) {
      const slot = state.get(CUTOUT_PANEL_OF_COVER);
      if (slot && !slot.demo) {
        const window = panelRectOf(CUTOUT_PANEL_OF_COVER);
        const decided = customiseCutout(data, window);
        slot.shopCutout = decided.variant === 'cutout';
        slot.shopClipRect = decided.rect;
        console.log(`[builder] customise: ${CUTOUT_PANEL_OF_COVER} is ${decided.variant} — ${decided.why}`);
        applyPanelClip(CUTOUT_PANEL_OF_COVER);
      }
    }
    if (artworkFailed) {
      /* The design loaded but its picture did not, which is the same thing from
         where the customer is sitting: there is nothing to put wording on. */
      veil('error', 'We could not load the artwork for this design. Please try again, or contact us.');
      return;
    }

    customiseReady = true;
    customiseError = null;
    deriveTitleFollow();
    layoutAllText();
    if (selected) syncPanel();
    veil('gone');
    refresh();
    console.log(`[builder] customise: ${data.productId} (${data.style}) on ${key}, ` +
      `${Object.keys(data.panels || {}).length} panel(s)`);
  }

  /** Put the design's own numbers back on the loaded template. */
  function applyRecipe(r) {
    /* Output first: the size decides the canvas the rest is measured against. */
    if (r.output) {
      const want = String(r.output.format || 'poster');
      if (CART_FORMAT[want]) { fmt = want; const sel = $('fmtSel'); if (sel) sel.value = fmt; }
      /* By key where the recipe records one, then by face, then by the nearest
         size we do sell -- never by falling through to the template default,
         which is the LARGEST. See resumeSize in _shared/sizes.mjs. */
      const picked = resumeSize(r.output, T.sizes);
      if (picked) T.size = picked;
      /* A design reopens with the sides it was saved with. Absent leaves the
         mode default alone, which for the studio is "face" and for a customer
         is what their builder has always done. */
      const savedClip = normaliseCutoutClip(r.cutoutClip);
      if (savedClip) cutoutClip = savedClip;
      if (!wrapLocked && /^#[0-9a-fA-F]{6}$/.test(r.wrapColour || '')) {
        wrapColour = r.wrapColour;
        if (!wrapChoices.includes(wrapColour)) wrapChoices = [wrapColour, ...wrapChoices];
      }
      buildSizes();
      sizeBoard();
      svg.setAttribute('viewBox', viewBoxApplied());
    }

    /* A Classic design drawn on the older overlay layout carries positions
       for that layout. Its words and colours come back; its positions do not,
       so the fields sit where this layout puts them. */
    const samePlaces = !T.layout || r.layout === T.layout;
    for (const t of r.text || []) {
      const f = T.text.find((x) => x.id === t.id);
      if (!f) continue;
      if (typeof t.value === 'string') f.value = t.value;
      if (Array.isArray(t.colours) && t.colours.length) f.colours = t.colours.slice();
      if (t.keyLine !== undefined) f.stroke = t.keyLine;
      if (typeof t.keyLineScale === 'number') f.strokeScale = t.keyLineScale;
      if (typeof t.sizeScale === 'number') f.sizeScale = t.sizeScale;
      if (typeof t.rotationDeg === 'number') f.rot = t.rotationDeg;
      /* The title's box, as recorded; a design saved before titles followed a
         box is matched once its colours are all back (deriveTitleFollow). */
      if (f === coverTitle()) f.follow = 'follow' in t ? t.follow : 'derive';
      /* Only when the design recorded one. A design drawn before the recipe
         carried positions has its fields where the template puts them, which
         is where they were drawn. */
      if (samePlaces && t.pos && Number.isFinite(t.pos.x) && Number.isFinite(t.pos.y)) f.pos = { x: t.pos.x, y: t.pos.y };
      f.free = samePlaces && t.free === true;
      applyFieldMovesWithBox(f, t.movesWithBox);
    }
    if (T.layout && samePlaces && r.furniture) {
      const F = r.furniture, fin = (v) => Number.isFinite(v);
      if (F.badge && fin(F.badge.x) && fin(F.badge.y)) {
        /* Exactly as saved: a saved badge is inside the safe margin already,
           and clampBadge leaves one that is where it was. */
        Object.assign(T.movables.badge, clampBadge({ x: F.badge.x, y: F.badge.y, scale: fin(F.badge.scale) ? F.badge.scale : 1 }), { auto: F.badge.auto !== false });
      }
      if (F.barcode && fin(F.barcode.x) && fin(F.barcode.y)) {
        Object.assign(T.movables.barcode, { x: F.barcode.x, y: F.barcode.y, auto: F.barcode.auto !== false });
      }
      if (F.barcode && typeof F.barcode.text === 'string') T.movables.barcode.text = F.barcode.text;
      /* The design's own short code comes back with it, so its barcode does not change on reopen. */
      if (F.barcode && isBarcodeTag(F.barcode.tag)) T.movables.barcode.tag = F.barcode.tag;
      /* The barcode it was saved with stays until what it was built from changes. */
      T.movables.barcode.saved = F.barcode && typeof F.barcode.encoded === 'string' && F.barcode.encoded ? { encoded: F.barcode.encoded, basis: basisKey(barcodeBasis()) } : null;
      if (T.boxes[0] && F.caption) T.boxes[0].auto = F.caption.auto !== false;
    }

    for (const b of r.boxes || []) {
      const box = T.boxes.find((x) => x.id === b.id);
      if (!box) continue;
      if (b.offset && samePlaces) { box.dx = b.offset.x || 0; box.dy = b.offset.y || 0; }
      if (b.fillColour) box.fillColour = b.fillColour;
      if (b.keyLineColour) box.shadowColour = b.keyLineColour;
      /* A design saved before box fills were recorded was saved with the
         template's own fills, which never followed anything: pin them, so
         reopening it cannot repaint its caption box to match its burst. */
      if (box.fills && !Array.isArray(b.fills)) box.fills.forEach((f) => { delete f.follow; });
      restoreBoxFills(box, b.fills);
    }
    /* Absent on every design drawn before this existed, which reads as
       unlinked -- the behaviour those designs were made with. */
    boxesLinked = linkFromScene(T.boxes, r);

    /* The burst colour, through the same setter the picker uses, so the swatch
       row and the custom input agree with the artwork. setBg needs the scene
       built first, because it paints a node. */
    rail();
    build();
    if (r.background && r.background.colour && T.bg && T.bg.type === 'colour') {
      setBg(r.background.colour);
    }
  }

  /** One panel, filled with the product's artwork and pinned there. */
  function fillLocked(panelId, src) {
    return new Promise((resolve) => {
      const p = T.panels.find((x) => x.id === panelId);
      if (!p) return resolve();
      const im = new Image();
      /* Same origin -- it is served by /api/customise-scene -- so the canvas
         the palette sampler and the draft exporter read stays untainted. */
      im.onload = () => {
        const shot = (customiseScene?.recipe?.panels || []).find((x) => x.id === panelId);
        const tr = shot && shot.transform;
        state.set(panelId, {
          url: src, el: im, name: `${customiseScene?.title || 'design'} artwork`, file: null,
          natW: im.naturalWidth, natH: im.naturalHeight,
          zoom: tr && Number.isFinite(tr.zoom) ? tr.zoom : 1,
          ox: tr && Number.isFinite(tr.offsetX) ? tr.offsetX : 0,
          oy: tr && Number.isFinite(tr.offsetY) ? tr.offsetY : 0,
          cut: false, tol: 34, feather: 2,
          /* Already on the server and already final: there is nothing to
             upload and nothing to style, and saying so is what keeps every
             gate and every counter in this file honest without a special
             case in each of them. */
          uploadState: UPLOADED, uploadError: null, uploadPct: 100,
          styleState: STYLE_DONE, styleError: null, styled: true,
          serverPanel: panelId, locked: true,
        });
        const n = nodes[panelId];
        if (n) {
          if (n.img) { n.img.setAttribute('href', src); n.img.setAttribute('opacity', 1); }
          if (n.num) n.num.setAttribute('opacity', 0);
          if (n.plate) n.plate.setAttribute('opacity', 0);
          if (n.hit) n.hit.classList.add('filled');
        }
        layout(panelId);
        drawSlotFlag(panelId);
        resolve();
      };
      im.onerror = () => {
        customiseError = 'Part of this design would not load — please try again.';
        console.warn(`[builder] customise: artwork for ${panelId} would not load`);
        artworkFailed = true;
        resolve();
      };
      im.src = src;
    });
  }


  /* ---------- admin: a customer's paid build, reopened to be tidied ---------- */
  /**
   * Rebuild a paid personalisation in the builder so we can put it right.
   *
   * The same trick customise mode uses -- rebuild from the RECIPE on the
   * template it was drawn on, so every control already works on it -- with one
   * difference that is the whole reason this function exists rather than reusing
   * fillLocked: nothing here is locked, and the paid work has to survive.
   *
   * WHAT MUST SURVIVE, and what would quietly destroy it:
   *
   *   the crop        applyStyled recentres it, on purpose, because a customer's
   *                   framing was chosen against a photograph the model then
   *                   reframed. Here the styled image IS what they framed, so
   *                   the transform is restored from the recipe and applyStyled
   *                   is never called.
   *   the keys        recipe() re-emits styledKey, cutoutKey, rawKey and
   *                   imageVariant from panel state. A panel filled without them
   *                   would save a recipe saying this build has no styled
   *                   artwork, and the renderer would have nothing to print.
   *                   They are carried across from the recipe we loaded.
   *   the variant     which image the customer settled on is a decision they
   *                   made, not a consequence of which files exist. Taken from
   *                   imageVariant, never inferred.
   *
   * Nothing in here uploads, styles or cuts out: the images come from
   * /api/personalisation-photo, which serves blobs that already exist.
   */
  async function loadAdmin() {
    const url = `/admin/api/personalisation-scene/${encodeURIComponent(ADMIN_OF)}`;
    let data;
    try {
      const res = await fetch(url, { cache: 'no-store' });
      data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    } catch (e) {
      console.warn(`[builder] admin: ${url} failed: ${e.message}`);
      veil('error', 'This build could not be opened. It may have been re-rendered since — reload the page.');
      return;
    }
    if (!data.editable) {
      veil('error', data.whyNotEditable || 'This build cannot be edited.');
      return;
    }
    adminScene = data;
    /* The revision the save will be held to. Read here, sent back on save, and
       the save refuses if the document moved -- the renderer patches these same
       documents. */
    adminRev = data.rev || null;
    saveId = data.id;

    const key = VARIANTS[data.template] ? data.template
      : (TEMPLATES[data.template] ? data.template : null);
    if (!key || !TEMPLATES[key]) {
      console.warn(`[builder] admin: unknown template "${data.template}"`);
      veil('error', `This build is a "${data.template}", which this editor does not know how to open.`);
      return;
    }

    load(key);
    applyRecipe(data.recipe || {});

    /* Then the panels, which applyRecipe does not touch -- it restores text,
       boxes, background and output and nothing else. This is the half that
       would be silently lost by a recipe round trip. */
    const shots = (data.recipe && data.recipe.panels) || [];
    await Promise.all(shots.map((shot) => fillPaidPanel(shot, data.panels[shot.id])));
    deriveTitleFollow();

    if (data.missingPanels && data.missingPanels.length) {
      console.warn(`[builder] admin: no finished artwork for ${data.missingPanels.join(', ')}`);
    }
    /* NO build() HERE, and this is the bug that reached Alan.
       build() opens with `svg.textContent = ''; nodes = {}` -- it throws the
       board away and draws it again from the template. fillPaidPanel has just
       put the customer's photograph into nodes[id].img and laid it out, so a
       build() after it destroys every one of those images and leaves the panel
       empty at opacity 0.
       It survived 48 assertions because they all read recipe(), which reads
       `state`, and the state was perfectly intact -- only the board was blank.
       applyRecipe already ends with rail() and build(), which is why
       loadCustomise fills its panels AFTER it and never calls either again. */
    resetView();
    syncViewUI();
    refresh();
    if (selected) syncPanel();
    veil('gone');
    console.log(`[builder] admin: opened ${data.id} (${data.template}, `
      + `${Object.keys(data.panels || {}).length} panel(s), edit ${(data.editCount || 0) + 1})`);
  }

  /**
   * One panel of a paid build, with everything that was bought carried across.
   *
   * The image is whichever one the recipe says was chosen; the other is loaded
   * too when it exists, so the cut-out toggle works without a request and
   * without inventing an answer the customer never gave.
   */
  function fillPaidPanel(shot, urls) {
    return new Promise((resolve) => {
      if (!shot || !shot.id) return resolve();
      const p = T.panels.find((x) => x.id === shot.id);
      if (!p) return resolve();
      /* A panel the customer never filled stays a placeholder, exactly as it
         was saved. Filling it here would invent artwork. */
      if (shot.placeholder || !urls || !urls.styled) return resolve();

      const tr = shot.transform || {};
      const load1 = (src) => new Promise((ok) => {
        if (!src) return ok(null);
        const im = new Image();
        im.onload = () => ok(im);
        im.onerror = () => { console.warn(`[builder] admin: ${shot.id} image would not load (${src})`); ok(null); };
        im.src = src;
      });

      const wantCutout = shot.imageVariant === 'cutout' && !!urls.cutout;
      Promise.all([load1(urls.styled), load1(wantCutout ? urls.cutout : null)])
        .then((pair) => {
          const styledEl = pair[0], cutoutEl = pair[1];
          if (!styledEl) {
            /* Names the panel: a reviewer reading this needs to know WHICH
               photograph is missing, and on a twelve-panel strip "part of this
               build" is not an answer. */
            adminError = `The photograph for ${shot.id} would not load. Nothing has been `
              + 'saved — reload this page before editing, because saving now would print '
              + 'their design with an empty panel.';
            return resolve();
          }
          const rb = shot.removeBackground || {};
          state.set(shot.id, {
            url: urls.styled, el: styledEl, name: shot.image || `panel ${shot.id}`, file: null,
            natW: styledEl.naturalWidth, natH: styledEl.naturalHeight,
            /* The customer's framing, restored rather than recomputed. */
            zoom: Number.isFinite(tr.zoom) ? tr.zoom : 1,
            ox: Number.isFinite(tr.offsetX) ? tr.offsetX : 0,
            oy: Number.isFinite(tr.offsetY) ? tr.offsetY : 0,
            cut: !!rb.on,
            tol: Number.isFinite(rb.spread) ? rb.spread : 34,
            feather: Number.isFinite(rb.soften) ? rb.soften : 2,
            /* Already stored, already styled. Saying so is what keeps every gate
               and counter in this file honest with no special case in each. */
            uploadState: UPLOADED, uploadError: null, uploadPct: 100,
            styleState: STYLE_DONE, styleError: null, styled: true,
            serverPanel: shot.id,
            /* The paid work, carried through untouched so recipe() re-emits it. */
            key: shot.rawKey || null,
            styledKey: shot.styledKey || null,
            styledW: Array.isArray(shot.styledPx) ? shot.styledPx[0] : null,
            styledH: Array.isArray(shot.styledPx) ? shot.styledPx[1] : null,
            cutoutKey: shot.cutoutKey || null,
            cutoutW: Array.isArray(shot.cutoutPx) ? shot.cutoutPx[0] : null,
            cutoutH: Array.isArray(shot.cutoutPx) ? shot.cutoutPx[1] : null,
            cutoutUrl: cutoutEl ? urls.cutout : null,
            cutoutEl: cutoutEl || null,
            /* The decision, from the record of it. */
            variant: shot.imageVariant === 'cutout' ? 'cutout' : 'styled',
            locked: false,
          });
          const n = nodes[shot.id];
          const shown = (shot.imageVariant === 'cutout' && cutoutEl) ? urls.cutout : urls.styled;
          if (n) {
            if (n.img) { n.img.setAttribute('href', shown); n.img.setAttribute('opacity', 1); }
            if (n.num) n.num.setAttribute('opacity', 0);
            if (n.plate) n.plate.setAttribute('opacity', 0);
            if (n.hit) n.hit.classList.add('filled');
          }
          applyPanelClip(shot.id);
          layout(shot.id);
          drawSlotFlag(shot.id);
          resolve();
        });
    });
  }

  /**
   * Send the edited design back, then let the render job redraw the proof.
   *
   * recipe() is the same function the customer's Add to basket uses, so what
   * lands on the document is the same shape the renderer has always been given.
   */
  /**
   * Why this edit must NOT be saved, or null.
   *
   * The editor writes over a design somebody paid for, so a load that went
   * wrong has to be caught here rather than at the endpoint: by the time the
   * recipe is built the damage is already described in it, and the endpoint
   * cannot tell "the customer has no photograph in this panel" from "the
   * photograph did not arrive this morning".
   *
   * Two things are checked, and both come from a real failure:
   *
   *   an empty panel   loadAdmin used to call build() after filling the panels,
   *                    which threw the images away. The state survived, so the
   *                    recipe looked perfect while the board was blank -- and a
   *                    save would have stored a scene with the panel at
   *                    opacity 0 and no geometry. The press would have printed a
   *                    cover with no photograph on it.
   *   the wrong sheet  the finish and size the customer BOUGHT, against the ones
   *                    the editor is working in. Checked only when the order line
   *                    can be identified without guessing; the endpoint says so.
   */
  function adminSaveRefusal() {
    if (!adminScene) return 'This build is not loaded yet.';
    if (adminError) return adminError;

    /* Every panel the STORED recipe had a photograph in must still have one. */
    const was = ((adminScene.recipe && adminScene.recipe.panels) || [])
      .filter((p) => p && p.id && !p.placeholder && (p.styledKey || p.rawKey));
    const empty = [];
    for (const shot of was) {
      const st = state.get(shot.id);
      const node = nodes[shot.id];
      const drawn = node && node.img && node.img.getAttribute('href');
      if (!st || st.demo || !st.el || !drawn) empty.push(shot.id);
    }
    if (empty.length) {
      return `The customer’s photograph is missing from ${empty.join(', ')}. `
        + 'Nothing has been saved. Reload this page — saving now would print '
        + 'their design with an empty panel.';
    }

    /* And the sheet. adminScene.orderedFormat is the recipe's own vocabulary,
       resolved by the endpoint from the order line's formatKey. */
    const wantFmt = adminScene.orderedFormat || null;
    if (wantFmt && wantFmt !== fmt) {
      return `This order is a ${FORMAT_LABEL[wantFmt] || wantFmt}, and the editor is `
        + `on ${FORMAT_LABEL[fmt] || fmt}. Nothing has been saved — switch the output `
        + 'to the one they bought, or reload.';
    }
    const wantSize = adminScene.orderedSizeKey || null;
    if (wantSize && T.size && T.size.key && wantSize !== T.size.key) {
      return `This order is size "${wantSize}" and the editor is on "${T.size.key}". `
        + 'Nothing has been saved — put it back to the size they bought, or reload.';
    }
    return null;
  }

  async function saveAdminEdit() {
    const btn = $('adminSave');
    const note = $('adminSaveNote');
    const say = (msg, bad) => {
      if (!note) return;
      note.textContent = msg;
      note.className = bad ? 'b-hint text-comic-red' : 'b-hint';
    };
    /* Before anything is sent, and before the button is even disabled: a refusal
       must leave the reviewer able to read it and fix it. */
    const refusal = adminSaveRefusal();
    if (refusal) { say(refusal, true); return; }
    if (btn) btn.disabled = true;
    say('Saving…');
    try {
      const res = await fetch('/admin/api/personalisation-edit-save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: ADMIN_OF, rev: adminRev, recipe: recipe() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || `Save failed (${res.status})`);
      say(`Saved. Re-rendering${data.tokenRevoked ? ' — the old approve link has been revoked' : ''}.`);
      /* Back to the build's page, which is where the proof and the Approve
         button are: the reviewer's next step is to look at what came out. */
      setTimeout(() => { location.href = `/admin/personalisation/${encodeURIComponent(ADMIN_OF)}`; }, 1200);
    } catch (e) {
      say(e.message, true);
      if (btn) btn.disabled = false;
    }
  }

  /* ---------- ?probe ---------- */
  /* A readout of where a text field actually ENDED UP, for the case where a
     device disagrees with every other device and there is no debugger on it.

     The builder computes text position without asking the browser anything:
     the anchor is a constant from the template data and the fit is measured
     against the advance tables in METRICS, not against a loaded font. So when
     a phone puts the masthead somewhere else, the question is whether the
     BUILDER produced a different number or the RENDERER drew the same number
     differently -- and those need different fixes.

     anchor is what we asked for. ink is the centre of what was drawn,
     from getBBox. If they agree, the builder and the renderer agree and
     anything off-centre is the artwork or the data. If they disagree, the
     renderer is not honouring text-anchor the way the others do, and the
     difference between them is the error. font says which face was actually
     used, which separates "the webfont never arrived" from either. */
  /* Query OR hash. A query is easy to lose -- a redirect, a shared link, a
     keyboard that helpfully strips it -- and #probe survives all of them. */
  if (new URLSearchParams(location.search).has('probe') || /(^|[#&])probe/.test(location.hash)) {
    const box = document.createElement('pre');
    box.id = 'csc-probe';
    box.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:99999;margin:0;'
      + 'max-height:45vh;overflow:auto;background:#000;color:#0f0;font:11px/1.35 ui-monospace,monospace;'
      + 'padding:8px;white-space:pre-wrap;-webkit-user-select:text;user-select:text';
    /* On the BODY, not the builder root. position:fixed is resolved against the
       nearest ancestor with a transform, filter or will-change rather than the
       viewport, and the builder's board has one -- so appended inside the root
       this pinned itself to the artwork and scrolled away with it, which is
       why it never appeared on the phone it was written for. */
    (document.body || root).appendChild(box);
    const probe = () => {
      const rows = (T.text || []).map((f) => {
        const el = nodes['t-' + f.id];
        if (!el) return `${f.id}: no element`;
        const ts = el.querySelector('tspan');
        const anchor = ts ? +ts.getAttribute('x') : NaN;
        let ink = NaN, w = NaN;
        try { const b = el.getBBox(); ink = b.x + b.width / 2; w = b.width; } catch (e) { /* not rendered */ }
        const fam = (window.getComputedStyle ? getComputedStyle(el).fontFamily : '') || '';
        const d = ink - anchor;
        return `${f.id.padEnd(13)} anchor ${anchor.toFixed(1).padStart(8)}  ink ${Number.isFinite(ink) ? ink.toFixed(1).padStart(8) : '       -'}`
          + `  Δ ${Number.isFinite(d) ? d.toFixed(1).padStart(7) : '      -'}  w ${Number.isFinite(w) ? w.toFixed(0).padStart(6) : '     -'}`
          + `  size ${el.getAttribute('font-size')}  font ${fam.slice(0, 28)}`;
      });
      box.textContent = [
        `template ${TK}  mode ${MODE}  viewBox ${svg.getAttribute('viewBox')}`,
        `dpr ${window.devicePixelRatio}  board ${Math.round(svg.getBoundingClientRect().width)}px  ua ${navigator.userAgent.slice(0, 60)}`,
        `fonts.status ${document.fonts ? document.fonts.status : 'n/a'}`,
        '',
        ...rows,
      ].join(String.fromCharCode(10));
    };
    probe();
    // Again once the fonts settle and once more after layout has certainly run.
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(probe).catch(() => {});
    setTimeout(probe, 1500);
    svg.addEventListener('click', probe);
  }
  /* Customise mode loads the template the DESIGN was drawn on, which is not
     known until the scene arrives -- so it loads nothing until then. Loading
     the default first, as this did, is what put a fully interactive blank
     cover on screen whenever a design failed to open. */
  if (ADMIN) loadAdmin(); else if (CUSTOMISE) loadCustomise(); else load(INITIAL);
  try { if (!localStorage.getItem('csc-guide-seen')) showGuide(); } catch (e) { showGuide(); }

  /* ---------- studio: the batch hook ---------- */
  /**
   * window.__cscStudio, for tools/builder/compose.mjs.
   *
   * The batch tool lays catalogue covers out through THIS page in a headless
   * browser rather than reimplementing any of it, because the proof and the
   * print are the same SVG and layout is never recalculated anywhere else.
   * So every member is a thin wrapper round a path the studio's own controls
   * already take: the template switch's button, place() (what a panel drop
   * calls), the text field's own textarea, the "Take colours from photo"
   * button, the burst colour pickers, exportSVG() and recipe(). The one new
   * thing is fitSubject's default placement, which only decides the zoom and
   * offset a drag and the zoom slider would otherwise set.
   *
   * Studio only. The customer and customise builders never define it, and
   * nothing they do reads it.
   */
  if (MODE === 'studio') {
    const HOOK_WAIT_MS = 180000;
    const fire = (el, type) => el.dispatchEvent(new Event(type, { bubbles: true }));
    const panelOf = (id) => {
      if (!T || !T.panels.some((p) => p.id === id)) throw new Error(`No panel "${id}" on template ${TK}`);
      return id;
    };
    const given = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
    const HEX = /^#[0-9a-f]{6}$/i;
    /* A field's text box, grown by half its key line, through the rotation
       layout() gave it -- in canvas units, read off the live scene. */
    /* The caption box, the same way: its drawn shape through its transform. */
    const boxOutline = () => {
      const b = T.boxes && T.boxes[0], n = b && nodes['b-' + b.id];
      return n ? outlineEl(n.g, 0) : null;
    };
    /* How far fitSubject last moved the title, so a second call starts from
       where the title was rather than stacking one nudge on another. */
    let hookNudge = 0;
    const nudgeTitle = (dy) => {
      const f = T.text.find((x) => x.id === 'title');
      if (!f || !dy) return;
      /* What a drag in Move text does on every pointermove (wireMove):
         shift f.pos, lay the field out again. */
      f.pos.y += dy;
      layoutText(f);
    };
    const outlineEl = (el, pad) => {
      const b = el.getBBox();
      const t = el.transform && el.transform.baseVal && el.transform.baseVal.consolidate();
      const m = t ? t.matrix : null;
      const pt = (x, y) => (m ? { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f } : { x, y });
      return [
        pt(b.x - pad, b.y - pad), pt(b.x + b.width + pad, b.y - pad),
        pt(b.x + b.width + pad, b.y + b.height + pad), pt(b.x - pad, b.y + b.height + pad),
      ];
    };
    /* The INK of a field, not its text box. getBBox answers with the font's
       full line box, ascent and descent included, and an all-capitals title
       like KA-POW! has nothing in the descent at all -- rotated, that empty
       strip hangs its lower corner within a few units of the caption box and
       leaves the title no room to move. So each line is measured on a canvas
       in its own face and size (actualBoundingBox*, the ink), at its own
       anchor and baseline as layoutText placed it, grown by half the key
       line and taken through the field's rotation. Falls back to the box if
       the face has not loaded, rather than measure a substitute. */
    const inkOutlineOf = (id) => {
      const el = nodes['t-' + id];
      const size = parseFloat(el.getAttribute('font-size'));
      const fam = el.getAttribute('font-family');
      const font = `${size}px "${fam}"`;
      if (!(document.fonts && document.fonts.check(font))) return null;
      const g = document.createElement('canvas').getContext('2d');
      if (!g || typeof g.measureText !== 'function') return null;
      g.font = font; g.textAlign = el.getAttribute('text-anchor') === 'middle' ? 'center' : 'left';
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const ts of el.children) {
        const text = ts.textContent || '';
        if (!text.trim()) continue;
        const m = g.measureText(text);
        if (!Number.isFinite(m.actualBoundingBoxAscent)) return null;
        const ax = parseFloat(ts.getAttribute('x')), by = parseFloat(ts.getAttribute('y'));
        x0 = Math.min(x0, ax - m.actualBoundingBoxLeft); x1 = Math.max(x1, ax + m.actualBoundingBoxRight);
        y0 = Math.min(y0, by - m.actualBoundingBoxAscent); y1 = Math.max(y1, by + m.actualBoundingBoxDescent);
      }
      if (!Number.isFinite(x0)) return null;
      const pad = (parseFloat(el.style.strokeWidth) || 0) / 2;
      const t = el.transform && el.transform.baseVal && el.transform.baseVal.consolidate();
      const mx = t ? t.matrix : null;
      const pt = (x, y) => (mx ? { x: mx.a * x + mx.c * y + mx.e, y: mx.b * x + mx.d * y + mx.f } : { x, y });
      return [pt(x0 - pad, y0 - pad), pt(x1 + pad, y0 - pad), pt(x1 + pad, y1 + pad), pt(x0 - pad, y1 + pad)];
    };
    const outlineOf = (id) => {
      const el = nodes['t-' + id];
      if (!el) throw new Error(`No text field "${id}" on ${TK}`);
      const ink = inkOutlineOf(id);
      if (ink) return ink;
      const b = el.getBBox();
      const pad = (parseFloat(el.style.strokeWidth) || 0) / 2;
      const t = el.transform && el.transform.baseVal && el.transform.baseVal.consolidate();
      const m = t ? t.matrix : null;
      const pt = (x, y) => (m ? { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f } : { x, y });
      return [
        pt(b.x - pad, b.y - pad), pt(b.x + b.width + pad, b.y - pad),
        pt(b.x + b.width + pad, b.y + b.height + pad), pt(b.x - pad, b.y + b.height + pad),
      ];
    };

    window.__cscStudio = Object.freeze({
      /** Switch template by pressing the switch's own button. */
      template(key) {
        const b = [...sw.children].find((x) => x.dataset.k === key);
        /* A family with one template (the cover, December 2026) has no switch. */
        if (!b && VARIANTS[INITIAL].length === 1 && VARIANTS[INITIAL][0] === key) {
          if (TK !== key) load(key);
          return TK;
        }
        if (!b) {
          throw new Error(`Template "${key}" is not offered on this page `
            + `(it offers ${[...sw.children].map((x) => x.dataset.k).join(', ')})`);
        }
        b.click();
        return TK;
      },

      /**
       * Fill a panel exactly as a drop does -- place() -- and resolve once the
       * upload has landed and the panel holds the image. place() is what makes
       * the cut-out guess (>1% transparent), applies the clip and starts the
       * chunked studio upload, so none of that is repeated here.
       */
      placeFile(panelId, file) {
        panelOf(panelId);
        return new Promise((resolve, reject) => {
          const started = Date.now();
          place(panelId, file);
          const tick = () => {
            const s = state.get(panelId);
            if (s && s.file === file) {
              if (s.uploadState === UPLOADED && s.key) {
                return resolve({
                  panelId, name: s.name, natW: s.natW, natH: s.natH, variant: variantOf(s), key: s.key,
                });
              }
              if (s.uploadState === FAILED) return reject(new Error(s.uploadError || 'Upload failed'));
            }
            if (Date.now() - started > HOOK_WAIT_MS) {
              return reject(new Error(`${panelId}: the image did not decode and upload within ${HOOK_WAIT_MS / 1000}s`));
            }
            return setTimeout(tick, 100);
          };
          tick();
        });
      },

      /**
       * A field's outline in canvas units, as drawn: its text's box, grown by
       * half the key line, through the rotation layout() gave it. Read off
       * the scene, so it is wherever the title actually is.
       */
      fieldOutline(id) { return outlineOf(id); },

      /**
       * Default placement for a cut-out on the Classic cover, or the operator's
       * own numbers. opts.zoom / offsetX / offsetY each win over the fit where
       * given; with a zoom alone the offsets are fitted for that zoom. layout()
       * clamps the result exactly as it clamps a drag.
       *
       * With opts.face present -- a box from tools/builder/face.py in the
       * image's own pixels, or null when none was found -- the face decides
       * (subject-fit.js placeCover, against the title's real outline).
       * Without it, the original top-to-bottom rule.
       */
      fitSubject(panelId, opts = {}) {
        panelOf(panelId);
        const s = state.get(panelId), n = nodes[panelId];
        if (!s || s.demo) throw new Error(`${panelId} holds no artwork to fit`);
        const zoomIn = given(opts.zoom), oxIn = given(opts.offsetX), oyIn = given(opts.offsetY);
        const overridden = zoomIn !== null || oxIn !== null || oyIn !== null;
        /* The Classic layout: the art under the title and the furniture off
           the face, decided together (cover-furniture.js planCover) against
           every face the detector found. Zoom/offset overrides still win for
           the art; the furniture is then placed round wherever it ended up. */
        if (T.classic && bleeds(panelId) && ('faces' in opts || 'face' in opts)) {
          const faces = Array.isArray(opts.faces) ? opts.faces : (opts.face ? [opts.face] : []);
          let decided;
          if (overridden) {
            const base = Math.max(n.panel.width / s.natW, n.panel.height / s.natH);
            s.zoom = Math.max(minZoomFor(panelId), Math.min(maxZoomFor(panelId), zoomIn ?? 1));
            const dw = s.natW * base * s.zoom;
            s.ox = oxIn ?? (T.canvas.width - dw) / 2 - n.panel.x - (n.panel.width - dw) / 2;
            s.oy = oyIn ?? 0;
            layout(panelId);
            decided = autoPlaceCover({ faces, overrides: opts.furniture || {}, art: false });
          } else {
            decided = autoPlaceCover({ faces, overrides: opts.furniture || {} });
          }
          const art = decided && decided.art;
          return {
            zoom: s.zoom, offsetX: s.ox, offsetY: s.oy,
            status: overridden ? 'override' : (art && art.ok === false ? 'needs-placement' : 'auto'),
            reason: art && art.ok === false ? art.reason : null,
            faces: art ? art.faces : faces.length,
            artScale: art && art.scale ? +art.scale.toFixed(3) : null,
            artGrownFrom: art && art.grownFrom ? art.grownFrom : null,
            adjusted: decided ? decided.adjusted : null,
            furniture: this.coverLayout().furniture,
            needsPlacement: decided ? decided.furniture.needsPlacement : [],
            placementReasons: decided ? decided.furniture.reasons : {},
            warnings: decided ? decided.furniture.warnings : [],
            panel: panelRectOf(panelId), image: imageRect(panelId),
          };
        }
        /* The full-bleed cover: the picture over the whole panel with the face
           below the title, the furniture off the face, the caption boxes and
           the caption boxes from the picture (cover-furniture.js planPicture). */
        if (T.layout === FULLBLEED_LAYOUT && ('faces' in opts || 'face' in opts)) {
          const faces = Array.isArray(opts.faces) ? opts.faces : (opts.face ? [opts.face] : []);
          if (overridden) {
            s.zoom = Math.max(1, Math.min(maxZoomFor(panelId), zoomIn ?? 1));
            s.ox = oxIn ?? 0; s.oy = oyIn ?? 0;
            layout(panelId);
          }
          const decided = autoPlaceCover({ faces, overrides: opts.furniture || {}, slug: opts.slug || null, ...(overridden ? { art: false } : {}) });
          const art = decided && decided.art;
          return {
            zoom: s.zoom, offsetX: s.ox, offsetY: s.oy,
            status: overridden ? 'override' : (art && art.ok === false ? 'needs-placement' : 'auto'),
            reason: art && art.ok === false ? art.reason : null,
            faces: art && art.faces != null ? art.faces : faces.length,
            artScale: art && art.scale ? +art.scale.toFixed(3) : null,
            adjusted: null,
            furniture: this.coverLayout().furniture,
            needsPlacement: decided ? decided.furniture.needsPlacement : [],
            placementReasons: decided ? decided.furniture.reasons : {},
            warnings: decided ? decided.furniture.warnings : [],
            colours: artColours.slice(1, 3),
            colourSource: lastPictureColours ? lastPictureColours.source : null,
            colourNames: lastPictureColours ? lastPictureColours.names || null : null,
            colourDarkened: lastPictureColours ? lastPictureColours.darkened || null : null,
            panel: panelRectOf(panelId), image: imageRect(panelId),
          };
        }
        let fit = null, bounds = null, decision = null;
        if (bleeds(panelId)) {
          /* Measured on a copy no more than 1200px on its long side: plenty
             for a box, and a 5000px cut-out read whole is 100 MB of pixels. */
          const el = s.el, k = Math.max(1, Math.max(el.naturalWidth, el.naturalHeight) / 1200);
          const w = Math.max(1, Math.round(el.naturalWidth / k)), h = Math.max(1, Math.round(el.naturalHeight / k));
          const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
          const g = cv.getContext('2d', { willReadFrequently: true });
          g.drawImage(el, 0, 0, w, h);
          bounds = scaleBounds(alphaBounds(g.getImageData(0, 0, w, h).data, w, h), s.natW / w, s.natH / h);
          if (bounds && 'face' in opts && !overridden) {
            if (hookNudge) { nudgeTitle(-hookNudge); hookNudge = 0; }
            decision = placeCover({
              natW: s.natW, natH: s.natH, panel: n.panel, bounds, face: opts.face || null,
              titlePoly: nodes['t-title'] ? outlineOf('title') : null, boxPoly: boxOutline(),
              pageBottom: T.canvas.height, maxZoom: maxZoomFor(panelId),
            });
            fit = { zoom: decision.zoom, ox: decision.ox, oy: decision.oy };
            if (decision.nudge) { nudgeTitle(decision.nudge); hookNudge = decision.nudge; }
          } else if (bounds) {
            fit = fitCutout({
              natW: s.natW, natH: s.natH, panel: n.panel, bounds, zoom: zoomIn, maxZoom: maxZoomFor(panelId),
            });
          }
        }
        if (!fit && (zoomIn === null || oxIn === null || oyIn === null)) {
          throw new Error(`${panelId}: the automatic fit is for a cut-out on the Classic cover — `
            + 'give zoom, offsetX and offsetY instead');
        }
        s.zoom = Math.max(1, Math.min(maxZoomFor(panelId), zoomIn ?? fit.zoom));
        s.ox = oxIn ?? fit.ox;
        s.oy = oyIn ?? fit.oy;
        layout(panelId);
        if (selected === panelId) syncPanel();
        refresh();
        return {
          zoom: s.zoom, offsetX: s.ox, offsetY: s.oy, bounds, fit,
          status: overridden ? 'override' : (decision ? decision.status : 'auto'),
          reason: decision ? decision.reason || null : null,
          face: decision && decision.face ? decision.face : null,
          titleNudge: decision ? decision.nudge || 0 : 0,
          maxNudge: decision && decision.maxNudge != null ? decision.maxNudge : null,
          mouthClear: decision && decision.face ? !!decision.face.mouthClear : null,
          boxOutline: boxOutline(),
          panel: panelRectOf(panelId), image: imageRect(panelId),
        };
      },

      /**
       * A field's colours through its own colour pickers -- the swatches beside
       * its textarea -- so recipe().text[id].colours and keyLine record them
       * exactly as a manual edit would.
       */
      textColours(id, { colours = null, keyLine = null } = {}) {
        const f = T.text.find((x) => x.id === id), inp = $(`tx-${id}`);
        if (!f || !inp) throw new Error(`No editable text field ${id} on ${TK}`);
        /* The cover title takes one of the caption boxes' colours, through its
           own two buttons; its key line stays black. */
        if (f === coverTitle()) {
          const want = String((colours || [])[0] || '').toLowerCase();
          const [top, bottom] = captionPair().map((c) => String(c).toLowerCase());
          const box = want === bottom ? 'bottom' : want === top ? 'top' : null;
          if (!box) throw new Error(`The title takes one of the caption colours (top ${top}, bottom ${bottom}), not ${want || 'nothing'}`);
          $(`titlebox-${box}`).click();
          return { colours: f.colours.slice(), keyLine: f.stroke || null, follow: f.follow };
        }
        const all = [...inp.closest('.b-fld').querySelector('.b-fld-top').querySelectorAll('input[type="color"]')];
        const fills = all.slice(0, f.colours.length);
        const key = f.stroke !== null && f.stroke !== undefined ? all[f.colours.length] : null;
        const want = [...(colours || []), ...(keyLine ? [keyLine] : [])];
        if (!want.every((h) => HEX.test(String(h)))) throw new Error(`Not a #rrggbb colour: ${want.join(' / ')}`);
        (colours || []).forEach((h, i) => {
          if (!fills[i]) throw new Error(`${id} has ${fills.length} colour(s), not ${colours.length}`);
          fills[i].value = h; fire(fills[i], 'input');
        });
        if (keyLine) {
          if (!key) throw new Error(`${id} has no key line`);
          key.value = keyLine; fire(key, 'input');
        }
        return { colours: f.colours.slice(), keyLine: f.stroke || null };
      },

      /** Type into each field's own textarea. An empty string empties it. */
      setText(values) {
        /* The day box is not typed: it shows the issue date's day. A sheet that
           still carries an issue number has it ignored, not refused. */
        const entries = Object.entries(values || {})
          .filter(([id]) => !T.text.some((f) => f.id === id && derivedField(f)));
        const absent = entries.map(([id]) => id).filter((id) => !$(`tx-${id}`));
        if (absent.length) throw new Error(`No editable text field ${absent.join(', ')} on ${TK}`);
        for (const [id, value] of entries) {
          const inp = $(`tx-${id}`);
          inp.value = String(value ?? '');
          fire(inp, 'input');
        }
        return Object.fromEntries(T.text.map((f) => [f.id, f.value]));
      },

      /** Press "Take colours from photo". */
      sampleColours() {
        const before = artColours.join();
        $('sampleArt').click();
        return { colours: artColours.slice(), changed: artColours.join() !== before };
      },

      /**
       * A burst colour. On a solid-colour template that is setBg(). On the
       * Classic cover the burst is the border's two regions, so a hex -- or a
       * [left, right] pair, as seen on the cover -- goes through the Left and
       * Right pickers (region B is drawn on the left, region A on the right).
       */
      setBg(hex) {
        const pair = Array.isArray(hex) ? hex : [hex, hex];
        if (!pair.every((h) => HEX.test(String(h)))) throw new Error(`Not a #rrggbb colour: ${pair.join(' / ')}`);
        if (T.bg && T.bg.type === 'colour') { setBg(pair[0]); return { colour: bg }; }
        const box = $('artColours') || root;
        const picker = (region) => box.querySelector(`input[type="color"][data-region="${region}"]`);
        const left = picker('regionB'), right = picker('regionA');
        if (!(T.bg && T.bg.tintable) || !left || !right) throw new Error(`Template ${TK} has no burst colour to set`);
        [[left, pair[0]], [right, pair[1]]].forEach(([el, h]) => { el.value = h; fire(el, 'input'); });
        return { colours: artColours.slice() };
      },

      /**
       * The Classic cover's movable pieces as placed: rects in canvas units,
       * whether each still places itself, and what the barcode says.
       */
      coverLayout() {
        if (!T.layout) throw new Error(`Template ${TK} has no cover layout`);
        const M = T.movables, b = T.boxes[0];
        return {
          furniture: {
            badge: { x: Math.round(M.badge.x), y: Math.round(M.badge.y), scale: +(M.badge.scale || 1).toFixed(3),
              w: Math.round(BADGE.w * (M.badge.scale || 1)), h: Math.round(BADGE.h * (M.badge.scale || 1)), auto: M.badge.auto !== false },
            caption: b ? { x: Math.round(b.x + b.dx), y: Math.round(b.y + b.dy), w: Math.round(b.width * (b.scale || 1)), h: Math.round(b.height * (b.scale || 1)), auto: b.auto !== false } : null,
            barcode: { x: Math.round(M.barcode.x), y: Math.round(M.barcode.y), w: BARCODE.w, h: BARCODE.h, auto: M.barcode.auto !== false },
          },
          barcode: barcodeValue(),
          captionColours: { top: captionPair()[0], bottom: captionPair()[1] },
          titleFollows: coverTitle() ? coverTitle().follow || null : null,
          title: titleOutline(),
          image: imageRect(CUTOUT_PANEL_OF_COVER),
        };
      },

      /** Place the furniture again, overrides first ({badge: {x, y, scale}, caption: {x, y}, barcode: {x, y}}). */
      placeFurniture(overrides = {}) {
        const d = autoPlaceCover({ overrides, art: false, colours: false });
        if (!d) throw new Error(`Template ${TK} has no cover layout`);
        return { ...this.coverLayout(), needsPlacement: d.furniture.needsPlacement, placementReasons: d.furniture.reasons, warnings: d.furniture.warnings };
      },

      /** What the barcode encodes; empty or null goes back to CSC-<title>-<issue date>. */
      setBarcode(text) {
        if (!T.layout) throw new Error(`Template ${TK} has no cover layout`);
        T.movables.barcode.text = text ? cleanB(text) : null;
        drawBarcode();
        return barcodeValue();
      },

      /** What Save as product and Replace artwork send. */
      exportDesign() {
        return { svg: exportSVG(), recipe: recipe() };
      },

      /* ---- the icon templates (tools/builder/compose.mjs --kind icons) ---- */

      /**
       * The speech boxes and their words as drawn: each box's outline (shadow
       * included, through its transform) as a rect in canvas units, its
       * offset and fill; each field's base size and the size it was fitted
       * to. Read off the live scene.
       */
      iconLayout() {
        const rectOf = (pts) => {
          const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
          return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
        };
        return {
          template: TK, canvas: { ...T.canvas }, linked: boxesLinked,
          boxes: (T.boxes || []).map((b) => ({
            id: b.id, rect: rectOf(outlineEl(nodes['b-' + b.id].g, 0)), offset: { x: b.dx, y: b.dy }, fill: b.fillColour,
          })),
          text: T.text.map((f) => ({ id: f.id, base: f.fontSize, resolved: f.resolved, lines: f.lines })),
          /* Where the boxes may go (print-geometry iconSafeRect), and any box
             that reaches past it, measured on the outline as drawn. */
          safe: iconSafe(),
          outside: iconSafe() ? (T.boxes || []).flatMap((b) => {
            const r = rectOf(outlineEl(nodes['b-' + b.id].g, 0)), s = iconSafe();
            return boxesOutside([{ id: b.id, x: r.x, y: r.y, width: r.w, height: r.h }], s);
          }) : [],
        };
      },

      /**
       * Move every box together by (dx, dy), exactly as a linked drag does:
       * "Link boxes" ticked through its own checkbox, then the same mover a
       * pointermove calls (dragBoxes), so each box's offset -- and every field
       * set to move with its box -- carries the move, and recipe() records it
       * as a manual drag with boxesLinked true.
       */
      moveBoxes(dx, dy) {
        if (!canLinkBoxes(T.boxes)) throw new Error(`Template ${TK} has no boxes to move together`);
        const lcb = $('box-link');
        if (lcb && !lcb.checked) { lcb.checked = true; fire(lcb, 'change'); }
        if (!lcb) boxesLinked = true;
        const sx = Number(dx) || 0, sy = Number(dy) || 0;
        redrawBoxes(dragBoxes(T.boxes, T.text, T.boxes[0], sx, sy, true));
        layoutAllText();
        return this.iconLayout();
      },

      /** Each box's fill through its own colour input in the Boxes panel. */
      boxColours(fills = {}) {
        const rows = [...(($('boxFields') || root).querySelectorAll('.b-fld'))];
        for (const [id, hex] of Object.entries(fills)) {
          if (!HEX.test(String(hex))) throw new Error(`Not a #rrggbb colour: ${hex}`);
          const row = rows.find((r) => (r.querySelector('.b-fld-lab') || {}).textContent === `${id} box`);
          const input = row && row.querySelector('input[type="color"]');
          if (!input) throw new Error(`No box "${id}" on ${TK}`);
          input.value = hex; fire(input, 'input');
        }
        return Object.fromEntries((T.boxes || []).map((b) => [b.id, b.fillColour]));
      },

      /**
       * A full-picture panel's zoom and offset, set and laid out exactly as
       * the zoom slider and a drag leave them -- layout() clamps the offset to
       * what the image allows. Returns where the image now sits.
       */
      placeArt(panelId, { zoom = 1, offsetX = 0, offsetY = 0 } = {}) {
        panelOf(panelId);
        const s = state.get(panelId);
        if (!s || s.demo) throw new Error(`${panelId} holds no artwork to place`);
        s.zoom = Math.max(minZoomFor(panelId), Math.min(maxZoomFor(panelId), Number(zoom) || 1));
        s.ox = Number(offsetX) || 0; s.oy = Number(offsetY) || 0;
        layout(panelId);
        if (selected === panelId) syncPanel();
        refresh();
        return { zoom: s.zoom, offsetX: s.ox, offsetY: s.oy, image: imageRect(panelId), panel: panelRectOf(panelId),
          natW: s.natW, natH: s.natH, variant: variantOf(s) };
      },
    });
  }

  return { MODE };
}
