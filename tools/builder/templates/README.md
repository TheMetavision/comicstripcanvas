# Personalised product templates

Three products, one engine. Each template folder holds everything needed to
render both a browser proof and a print master.

| File | Role |
|---|---|
| `template.json` | Canvas, art window, layer order, live text fields, record of what was re-rendered |
| `background.png` | Product artwork that sits **under** the customer photo (cover only) |
| `overlay.png` | Furniture that sits **over** the photo, including all fixed text |
| `_fonts/` | The licensed faces (Chewy, Luckiest Guy, Bangers) |
| `comic-cover/parts/` | The Classic cover's fixed pieces, cut from `overlay.png` (see below) |
| `csc-logo-stamp.png` | The CSC logo for the cover's publisher stamp |

Layer order is in `template.json` under `layerOrder`. Both covers now use the
layout below (the full-bleed cover has no background plate: its picture is the
background). For the icon there is no background plate; the photo is full-bleed.

## The Classic cover (December 2026 layout)

The Classic cover no longer draws `overlay.png`. Its layout is written down in
`src/scripts/cover-layout.js` and drawn by the builder as:

background → art (the cut-out) → masthead bar (vector) → 92 panel extension
(vector) → 92 panel → stamp → stamp logo → LAUNCH badge → barcode → caption
box → live text.

- The masthead block of the old overlay is scaled by 1.278 and moved to the
  top. Its blue bar is redrawn as vector from the overlay's measured edges and
  runs past both trims into the widest wrap. Its two black key lines (top and
  bottom) are an even 36 units thick the whole length, square to the blue's
  edges (the old artwork's top line tapered to nothing). The 92 panel and the stamp keep
  the scale and height and sit 100 units inside the printed page (the trim is
  x 167..4033 at every portrait size; the mock-up treated the canvas edge as
  the trim).
- `comic-cover/parts/` holds `panel`, `stamp`, `badge` and `barcode-label`,
  cut from `overlay-print.png` by `tools/builder/build-cover-parts.mjs`
  (`--check` confirms the files match). The builder loads
  `public/builder/templates/comic-cover/parts/<name>.png` (0.3 scale) and its
  scene says `{{PART:<name>}}`; the renderer swaps in `<name>-print.png`.
- The stamp's logo is `csc-logo-stamp.png` (66:51, black padded, at least 600 px
  wide), fixed: customers cannot replace it.
- The title is Bangers (OFL, `_fonts/Bangers-OFL.txt`), under the bar at 2°.
- The LAUNCH badge, the caption box and the barcode move: they are placed off
  the face automatically (`src/scripts/cover-furniture.js`) and can be dragged.
  The barcode is a real Code 128 drawn as vector (`src/scripts/barcode128.js`).
  Placement prefers empty burst, then body or clothes below the chin, then hair
  or headwear, and never the face (an ellipse from the eye line round the chin,
  plus 3% of the width).
- The 92 panel's red and black borders run up past the top trim into the wrap
  as vector (`PANEL_EXTENSION`), measured off the part's top row.
- EXCLUSIVE COLLECTORS EDITION is fitted between the panel and the stamp on its
  ink and key line, and sits 27 below the bar's centre line.
- The date boxes show the issue date: the day in the first box, the month above
  the year in the second, all at one size (121, smaller only to keep 25 clear of
  the black lines). The old fixed `31` is gone; the customer types only the date.
- The caption lines are white with a black key line (11% of the size), fitted to
  the caption box's inner shapes on the glyph outlines (`src/scripts/cover-text.js`,
  ink boxes from `tools/builder/font-ink.mjs` into metrics.json). The quote may
  take two lines; the name is one line, always written "– Name –".
- KA-POW! always wears one of the two caption boxes' colours: the bottom box's
  (on the Classic cover, the left burst colour) unless someone picks the top
  box; it follows every colour change. Its white outline and black key line
  carry the contrast. A sheet hex that is neither caption colour is reported
  and replaced.

## The full-bleed cover (December 2026)

The full-bleed cover takes the same furniture -- bar, panel extension, stamp
with the CSC logo, KA-POW! in Bangers, date boxes, caption and barcode -- over
a picture that covers the canvas and the wrap with the face below the title
(`placePicture` / `planPicture` in `cover-furniture.js`). Its caption boxes take
the picture's two vivid colours (the icons' rule: the strongest vivid hue, then
the strongest 40° or more away; greys, near-whites and near-blacks ignored), or
a CSC palette pair by slug when it has none. A pale picture colour is darkened,
hue kept, just until white caption text reaches 3:1 (as on the icons); a
palette pair, a hex and the Classic burst are never changed and the title the palette colour that
stands out from both (`src/scripts/cover-colours.js`). Its recipe layout is
`fullbleed-2`.

`overlay.png`, `overlay-print.png` and the `{{OVERLAY}}` / `{{LOGO}}` tokens
stay for every scene saved before these layouts: a saved scene is drawn as it
was saved.

## Fonts

| Was | Now | Licence |
|---|---|---|
| Grinched | Chewy | Apache 2.0 |
| DamnNoisyKids | Luckiest Guy | Apache 2.0 |
| (Classic cover title, Dec 2026) | Bangers | SIL OFL 1.1 |

All three permit commercial use, product embedding and webfont delivery. The
originals permitted none of those without a paid licence.

Every Grinched and DamnNoisyKids pixel has been replaced. The eight fixed text
layers on the cover (masthead, page count, issue, date, price, launch number,
publisher, title) were re-rendered in the new faces and baked back into
`overlay.png` — baking the old fonts as pixels would not have solved the
licensing, only hidden it.

## Sizes

| Product | Canvas | DPI | Print size | Art window |
|---|---|---|---|---|
| Comic cover | 4200 × 5800 | 200 | 21 × 29 in | 3411 × 5000 inset at (397, 378) |
| Comic icon (portrait) | 3600 × 5400 | 150 | 24 × 36 in | full bleed |
| Comic strip | 7350 × 4950 | 300 | 24 × 16 in + bleed | 12 shaped panels |

Three different standards, and only the strip carries bleed. Worth unifying.

## Text handling

Live fields carry `fontSize`, `rotationDeg`, `fill`, `strokeColour` and
`strokeRatio` (outline width as a fraction of font size — 0.065). The PSDs did
this two different ways, a layer effect on the icon and a text stroke on the
cover; one ratio now covers both.

Fit the text in the browser, then write the resolved size and line breaks into
the recipe. The renderer draws at a known size and cannot disagree with the
proof.

## Open items

- Landscape icon template still to ingest.
