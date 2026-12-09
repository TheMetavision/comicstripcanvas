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

Layer order is in `template.json` under `layerOrder`. For the full-bleed cover
it's art → overlay → live text; for the Classic cover see below. For the icon
there is no background plate; the photo is full-bleed.

## The Classic cover (December 2026 layout)

The Classic cover no longer draws `overlay.png`. Its layout is written down in
`src/scripts/cover-layout.js` and drawn by the builder as:

background → art (the cut-out) → masthead bar (vector) → 92 panel → stamp →
stamp logo → LAUNCH badge → barcode → caption box → live text.

- The masthead block of the old overlay is scaled by 1.278 and moved to the
  top. Its blue bar is redrawn as vector from the overlay's measured edges and
  runs past both trims into the widest wrap. The 92 panel and the stamp keep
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

`overlay.png`, `overlay-print.png` and the `{{OVERLAY}}` / `{{LOGO}}` tokens
stay, for the full-bleed cover and for every scene saved before this layout.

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

- The issue-number block (`31`) has an unusually narrow ink box in the PSD, so
  its re-rendered size is the one element worth eyeballing against the original.
- Fixed cover text is baked. Promoting any of it to a customer field (issue
  number, date, price) is a small change — the geometry is already recorded.
- Landscape icon template still to ingest.
