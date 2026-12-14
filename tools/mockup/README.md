# Mockup pipeline

Puts a product's artwork into a photographed scene and writes the result onto
the product in Sanity.

> **House rule:** never write files in this repo with PowerShell
> `Set-Content` / `Out-File`. Both can add a UTF-8 BOM and, on a
> read-modify-write, re-encode non-ASCII characters through the ANSI codepage —
> which silently corrupted `verify-faces.py` once. Use an editor, or Node/Python
> writing UTF-8 without a BOM.

## What ships

**Posters only.** One mockup per product, from the poster scene matching the
artwork's orientation:

| artwork | scene |
|---|---|
| portrait (1333×2000) | `poster-portrait` |
| landscape (2000×1333) | `poster-landscape` |

The **room and studio scenes** (canvas on a brick wall, seen at an angle;
two canvases on a studio table, labelled 18mm and 38mm) are made by
`canvas.py`, from the product's **print file**, not its listing image:

- the front face is the print's face, lit by the scene's shading (low-passed,
  so the placeholder picture the shading was measured from never shows);
- each visible side is the band of the print's wrap next to the fold, as deep
  as the bar (`DEPTH_MM` in print-geometry: 18 mm Standard, 38 mm Premium
  Gallery), on the panel `sides.py` builds -- whose inner edge IS the face's
  edge -- lit by the value of the keyed pink there, never recoloured;
- every polygon is drawn at the 2000 px output size with 8x supersampled
  coverage, and keyed pink left over is filled only if it is a sliver against
  what was drawn.

Every render is checked and fails rather than ships: `junctions` (side meets
face exactly), `outside` (nothing outside the canvas changed), `aa` (every
drawn edge crosses 50% where the geometry says), `covered` (no keyed pink
left beyond a sliver). `tools/builder/mockups.mjs` makes the print files
(`mockup-print.mjs`: renderFromScene through wrap-preview, or fitFlatMaster)
and runs it. Tests: `python tools/mockup/test_canvas.py`.

The September attempt and why it was retired are kept at the local tag
`archive/mockup-room-studio-attempt`.

The shipped poster renders are the ones Alan signed off, byte for byte. The
commits that changed them were reverted rather than reset, so the history of
why is still readable.

## Commands

Render every comic icon's poster:

    python tools/mockup/render.py --category comic-book-icons --scenes poster

`--scenes` chooses **which** scenes (`poster`, `room`, `studio`, comma
separated; default `poster`). The **directory** the scene photographs live in
is `--scenes-dir`. That split is unique to `render.py` — the other tools in
this folder take a directory as `--scenes`, because none of them choose between
scenes. Passing a path to `render.py --scenes` fails loudly rather than
rendering the wrong set.

Add `--force` to redo products that already have output, `--dry-run` to list
what would happen, `--slug <slug>` (repeatable) instead of `--category`.

Check the renders:

    python tools/mockup/verify-faces.py --scenes poster
    python tools/mockup/verify-edges.py --scenes poster

Both default to `poster`. Both run `scene_guard` across the **whole** of
`scenes.json` regardless of what is being checked, because a scene swapped
under corners nobody is looking at today is still a stale `scenes.json`
tomorrow.

Plan the upload, then do it:

    node tools/mockup/upload.mjs --category comic-book-icons --scenes poster --dry-run
    node tools/mockup/upload.mjs --category comic-book-icons --scenes poster

Stage a real upload in batches, or target individual products:

    node tools/mockup/upload.mjs --category comic-book-icons --scenes poster --limit 5
    node tools/mockup/upload.mjs --slug walter-white-icon --slug zz-top --scenes poster

`--limit` takes the first *n* by slug, so the same *n* come back on a repeat.
`--slug` is repeatable and takes precedence over `--category`.

Publish the drafts the upload made — plan first:

    node tools/mockup/publish.mjs --category comic-book-icons --dry-run
    node tools/mockup/publish.mjs --category comic-book-icons --limit 5

`publish.mjs` publishes a draft only when the **only** difference from the
published document is the images array gaining `mockup-*` entries. Anything
else — a retitle, a price correction, an image added by hand, a mockup that is
already live being *changed* rather than added — is held and listed by name,
because a draft is shared state and the Studio writes to it too. Publishing one
because it happens to contain a mockup would push somebody's half-finished edit
live alongside it.

`_id`, `_rev`, `_createdAt` and `_updatedAt` are ignored; they differ by
definition. Everything else is compared deeply with key order normalised.

**A dry run makes reads and nothing else.** It contacts `/data/query/` and no
other endpoint; the actions it would send are printed, not sent.

An earlier version POSTed the first batch to the actions endpoint with
`dryRun: true`, to check the endpoint, API version and action shape against
Sanity — a real check the rest of the tool cannot do offline. It is gone
anyway: a dry run that POSTs to the write endpoint is one flag away from a dry
run that publishes, and the safety of it rested on Sanity honouring a boolean
in the body. `test-publish-dryrun.mjs` stubs the client and fails if a dry run
touches any write endpoint, with a negative control proving the check can fail.

Takes `--slug`, `--limit` and `--batch` (default 10). Every run writes
`publish-backup-<timestamp>.json` with the **published** documents as they were
before anything was sent — that is what a publish overwrites.

Tests:

    python tools/mockup/test_aspect_gate.py
    python tools/mockup/test_nudge.py
    python tools/mockup/picker-tests.py
    node   tools/mockup/test-upload-slots.mjs
    node   tools/mockup/test-publish.mjs
    node   tools/mockup/test-publish-dryrun.mjs

## Refreshing mockups from a draft (after `compose --save`)

`compose --save` gives a cover's **draft** a new `images[_key=="listing"]`,
but its `mockup-poster` and `mockup-room` still show the old artwork.

    node tools/mockup/refresh-draft.mjs --slug del-boy --dry-run
    node tools/mockup/refresh-draft.mjs --slug del-boy --slug amy-winehouse

- `mockup-poster` is rendered by `render.py --from-draft --scenes poster`
  (the same poster scene that made every poster mockup; `--from-draft` reads
  `drafts.<id>` with the read token, takes `--slug` only, and uses the listing
  key only, never `images[0]`).
- `mockup-room` is rebuilt by `room.py`. The room mockups were **not** made
  by anything in this repo: all 308 were uploaded in one batch on 2026-10-27 as
  `<slug>-room.jpg`, 2528×1696, one room photograph with the artwork laid flat
  into a fixed rectangle per orientation. `room.py` takes the product's own
  current room mockup as the plate (wall, furniture and shadow kept exactly),
  repaints the few pixels where the old art blended into the wall, and places
  the new artwork in the measured rectangle. It refuses an artwork whose
  orientation differs from the plate's.

`refresh-draft.mjs` writes only to drafts that already exist, only to keys the
draft already has (nothing inserted), with `ifRevisionID` on the patch, after
re-checking the listing it rendered from. It never creates or publishes a
document. `--dry-run` renders into `out/draft-refresh/` and sends nothing.
Every run writes an `upload-backup-<timestamp>.json` of the drafts' images.

Tests: `node tools/mockup/test-refresh-draft.mjs`, `python tools/mockup/test_room.py`.

## Slots

Each mockup has a fixed `_key` on the product's `images[]`:

| scene | key |
|---|---|
| poster | `mockup-poster` |
| room | `mockup-room` |
| studio | `mockup-studio` |

Order is **listing first, then poster, room, studio**, whichever exist.

Fixed keys make the upload an upsert: present, and the entry is replaced in
place; absent, and it is inserted. Running twice does what running once does.
Before this, keys were random hex, so a re-upload appended a second copy and
the script had to refuse to run on any product that already had one — which
meant a strip-then-upload, with the product pages carrying no mockup in
between.

Every mutation names a mockup key or inserts after one. The images array is
never rewritten wholesale, so the `listing` entry is not merely preserved, it
is never addressed.

New entries anchor on `images[_key=="listing"]`, **never on an index**.
`images[0]` is a position, and a position is only the listing entry until
something moves — a Studio reorder, an image added by hand — after which
"after images[0]" means "after whatever is first now" and the mockup lands in
front of the product image on the store grid. A product with no `listing` key
is skipped and named, rather than anchored somewhere plausible.

Everything is written to `drafts.<id>`, so nothing reaches a customer until
somebody opens the Studio and presses Publish. Where no draft exists it is
created from the published document with `createIfNotExists`, **in the same
transaction as the patch** — sent separately, a patch could arrive against a
document that was never created (the create failing, or the draft being
discarded in the Studio in between), which is an error partway through a batch.
Where a draft already exists the create is a no-op and whatever is in that
draft survives untouched.

Every run — dry runs included — writes `upload-backup-<timestamp>.json` with
each touched document's `images[]` as it was, before anything is sent.

### The alt text is a contract

    "<title> lifestyle mockup — Comic Strip Canvas"

`strip-mockups.mjs` finds these entries by matching `/lifestyle mockup/i` and
nothing else. Change the wording and the mockups become unremovable by the tool
built to remove them.

## The shape gate

An icon is skipped, not stretched, if its aspect is more than 15% from the
shape its poster scene was signed off carrying (2:3 portrait, 3:2 landscape). A
square icon is 50% off portrait and 33% off landscape, so it fails without
needing a rule of its own.

The comparison is against the catalogue shape rather than the face's own
measured proportions. The poster faces now match the catalogue exactly (see
"The poster sheet" below); room and studio faces are judged by their own
checks.

All 244 comic icons are within 0.03% of 2:3 or 3:2, so the gate currently never
fires. That is why `test_aspect_gate.py` exists: a gate that never fires on the
available data is a gate nobody has checked.

## Scene geometry

`scenes.json` holds, per scene, the image size its corners were measured in and
per-face:

- `corners` — what Alan clicked. Never written by a tool.
- `cornersRefined` — `refine-corners.py` snapping each side onto the gradient
  that is really there. Never overwrites `corners`.
- `nudge` — optional per-side offsets in pixels, positive outward, applied in
  `quad_of()`. Currently all zero.
- `mesh` — poster faces only: twelve points, derived from the corners by
  `fit-mesh.py`, because a poster on a table bows and four corners cannot say
  so.
- `acceptedAspect` — room and studio faces only: the face's signed-off image
  shape. A face that moves more than 2% from it warns loudly. The poster faces
  no longer carry one: they carry a `sheet` instead (below).
- `sheet` — poster faces only, written by `poster_sheet.py --build`: the
  corners of the sheet the artwork goes on, the focal they were built at, and
  the cleaned plate and light map they are drawn onto.

## The poster sheet

The September poster faces were 5% (portrait) and 23% (landscape) off the
artwork's true shape, measured on the table plane, so every poster was
squashed. The table photographs themselves carry a sheet of that wrong shape,
so re-clicking the corners could never fix it. `poster_sheet.py --build`
instead builds a sheet of the right shape on the table:

- the plate's own near edge and side lines are fitted from its gradients;
- the far edge is placed so the rectangle is exactly 2:3 or 3:2 in perspective,
  at an assumed 50 mm full-frame focal (2133 px on these 1536 px plates).
  The focal is assumed because the plates' own vanishing points give anything
  from 52 to 72 mm with two pixels of corner jitter;
- the part of the old sheet the new one does not cover is cleaned from the
  surrounding table (`poster-<o>-sheet.png` in Mockup Scenes), and nothing
  else in the plate changes;
- the table's light across the sheet is kept as `poster-<o>-sheet-light.png`
  and applied to the artwork (it only ever darkens), with a soft contact
  shadow outside the sheet.

`render.py` refuses a poster scene whose sheet is more than 2% from the
artwork's shape, or whose corners imply a different focal from the one
recorded. Artwork more than 2% off its catalogue shape is centre-cropped to the
sheet, never squashed. Rebuild with:

    python tools/mockup/poster_sheet.py --build

Tests: `python tools/mockup/test_poster_sheet.py`.

`scene_guard.py` refuses to run any tool when a scene on disk is not the size
its corners were measured in. That check exists because the scenes were once
regenerated at 3504×2336 and then restored at 1536×1024, and every tool carried
on silently against corners that pointed at the wrong part of a different
picture.
