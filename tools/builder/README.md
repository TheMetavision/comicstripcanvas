# tools/builder

Everything from the product builder work, laid out so Claude Code can find it.
Nothing in here is wired into the site yet — that's Steps 4 onward in
`builder-launch-sequence.md`.

| Path | What it is |
|---|---|
| `product-builder.html` | The working prototype. Source of truth for behaviour. Open it in a browser. |
| `data/` | The JSON the prototype embeds: strip panel paths, cover text fields, cover caption box, icon speech boxes, font metrics. Step 5 moves these to `src/data/builder/`. |
| `templates/` | Full-resolution template artwork per product, the two licensed fonts, placeholders and logo. Step 5 moves these to `public/builder/`. |
| `templates/comic-strip/` | Strip manifest, vector panel paths, masks and overlay, plus the original `compose.mjs` (superseded by the renderer — kept for reference). |
| `renderer/` | The print renderer and its proof harness. `npm install` then `npm run capture && npm run prove` must report 20/20. |
| `ingest.py` | Turns any new blank template PNG into a manifest, masks and paths. |
| `comicfx.py` | Prototype comic-style filter — the shape of the effect, not the final style. |
| `fix-csc-copy.mjs` | Sanity copy corrections. Already applied (Step 2). |
| `viewbox-audit.mjs` | Checks every stored scene's root viewBox against the fit recomputed from its own recipe, so a scene that kept a view zoom instead of the whole sheet is caught whenever it was saved: `node --env-file=.env tools/builder/viewbox-audit.mjs`. |
| `compose.mjs` | Batch layout of catalogue covers from the Cover Refresh Sheet CSV through the REAL studio builder (headless Chromium on `dist/admin/studio`, driven through `window.__cscStudio`). Preview by default, no network writes: `npm run build`, then `node tools/builder/compose.mjs --csv <sheet.csv> [--only a,b]`. `--save` replaces Classic artwork on approved rows only, one at a time, drafts only; a row with a **blank Product ID creates a new draft product** (as the studio's "Save as product" does), after a duplicate check on title and slug (drafts included; `-cover` slug when another category has the name), records the new id in `<csv-name>.ids.csv` beside the sheet so it is never created twice, and once the render lands sets the copy studio-save leaves out (sheet Description / SEO title / SEO description, else the covers' templates). `--save --dry-run` prints CREATE or REPLACE, title, slug, category, the duplicate check and exactly what would be sent. **`--kind icons`** lays out Comic Icons from the Icons tab (default `Comic Icons\icons-refresh.csv`, folder = Subject): orientation picks `icon-portrait` / `icon-landscape`, one full picture per row, a blank Quote or Attribution is refused, the speech boxes go to the bottom as measured from the 244 retained icon scenes, then a pan or a linked move of both boxes keeps the detected face clear (NEEDS PLACEMENT otherwise); box colours `auto` (two vivid colours from the icon's own artwork, 40° apart, as the 244 live icons were coloured) / `template` (#3941A4 / #71BCDB) / `palette` / hex, white text on a black key line in both boxes. See `ICON_DEFAULTS` in `compose-lib.mjs`. **`--kind strips`** (default `Comic Strips\strips-refresh.csv`, folder = Strip folder): `--pick` proposes 12 stills per strip with a blank Panels cell (drops stills under 700 px and near-duplicates, prefers sharp, well-exposed frames with faces, keeps story order except where a panel's shape needs otherwise) into `<csv>.picks.csv` plus a numbered pick sheet, and prints the style command for just those 12: `node tools/builder/style.mjs --in "<Strip folder>" --out "<Strip folder>\styled" --only <their slugs>` (2K; compose never styles). A layout needs all 12 styled (`styled\<stem>.png` or style.mjs's `styled\<slug>\styled-2k.jpg`; batches styled before that are `styled-2k.png` and still accepted), or `--raw` for a preview watermarked UNSTYLED. Each panel is cover-fit and cropped around its faces (cut faces flagged) or its saliency centre; background `auto` = a cover-palette colour 30°+ from the strip's dominant hue, by slug hash. Title from Product title; a new strip's slug (`-strip` when the name is shared) must match the Slug column. See `compose-strips.mjs`. Tests: `node tools/builder/compose-tests.mjs`. Default placement targets are measured from the hand-made covers. See `src/scripts/subject-fit.js`. |
| `style.mjs` | Batch comic styling, the site's own model and prompt. Writes `<out>\<slug>\styled-2k.jpg` (or `styled-4k.jpg` with `--4k`) and `meta.json`, the extension matching what the model returned (JPEG). Earlier batches are `styled-2k.png` with JPEG inside: resume, `cutout.mjs` and `compose.mjs` accept both. |
| `studio-open-tests.mjs` | "Open existing design" in `/admin/studio`: the admin-only `/admin/api/studio-open` function and `studio-open-art` edge function (Basic Auth + internal secret, latest/draft scene, no-scene message), and the open → export round trip on the built page. `npm run build && node tools/builder/studio-open-tests.mjs`. |
| `site-wording-audit.md` | Page-by-page copy changes for Step 13. |
| `builder-launch-sequence.md` | The plan and the prompts. |

Two rules for anyone touching this:

- **The proof and the print are the same SVG.** Don't recalculate layout server-side.
- **Font family names must match the font files** — `Chewy` and `Luckiest Guy` (with the space).
