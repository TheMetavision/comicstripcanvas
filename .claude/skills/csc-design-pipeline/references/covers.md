# Comic book covers

Sheet: `C:\Users\chris\Documents\Comic Strip Canvas\Comic Book Covers\cover-refresh.csv`
Template: `cover` (portrait). Full bleed covers (`cover-fullbleed`) are made by
hand in the studio. Don't compose them; note them for Alan.

## Columns

| Column | What goes in it |
|---|---|
| Cover | Subject name = the folder name |
| Status | `Art ready` · `Style from photo` · `Low-res photo` · `Needs photo` · `Done (studio)` |
| Approved | FALSE when you write it. Alan ticks |
| Caption 1 | The quote (short, sourced) |
| Caption 2 | Attribution, `— Name` |
| Issue date | A date that means something for the subject, `D MMM YYYY` upper case: `8 SEP 1981` (Del Boy's first broadcast), `29 APR 2017` (Joshua v Klitschko). A debut, a famous night, or a birth date if nothing better |
| Notes / to check | The quote's source, anything uncertain, anything you chose for Alan |
| Artwork in folder | `<styled file> + <cutout file>`, e.g. `styled-art (9).jpg + cutout-art (18).png` or `styled\del-boy\styled-2k.jpg + styled\del-boy\cutout.png`, relative to the subject folder. `none in folder` if there's none |
| Title | `KA-POW!` (house default) |
| Masthead | `EXCLUSIVE COLLECTORS EDITION` |
| Issue no. | `31` |
| Page count | `PAGE SPECIAL` |
| Launch | `LAUNCH` |
| Price | `4.99` |
| Burst colour | `auto` (palette pair chosen against the subject's colours). `sample`, a hex or `#left/#right` only if Alan asks |
| Title colour | `auto` (strongest contrast at least 3:1, black or white with a keyline allowed) |
| Zoom / OffsetX / OffsetY | Blank = automatic face fit. Fill only to override a placement |
| Slug | Lower-case, hyphens. Add `-cover` if an icon or strip already has the same name |
| Product ID | Blank = create a new draft product. Filled = Replace that product's artwork |

Copy the house defaults from an existing approved row (Del Boy) rather than
typing them.

## Art

Covers need the styled picture **and** its cutout: the cutout sits in front of
the burst. Style the best photo (face clear, looking roughly at camera, head
and shoulders with some body below the chin), then run
`cutout.mjs --in "<folder>\styled"`. If the styled art is under about 3600 px
on its long side, add `--upscale` (Real-ESRGAN on this PC's GPU) so the 24×36
print stays sharp.

## Placement (automatic, then check)

compose finds the face (YuNet) and fits it to the house target, measured from
the hand-made covers (face about 2265 units tall, centred near x 2127).

- **Protected zone:** eyes to nose tip, plus 0.08 × face height. The title and
  burst must stay off it. The title may overlap the mouth and chin.
- The title moves down if needed, keeping at least 60 units above the caption box.
- The top of the face must sit at y 514 or lower.
- If no zoom from the least-bleeding fit upward satisfies those rules, compose
  prints **NEEDS PLACEMENT**. Try Zoom / OffsetX / OffsetY by hand (recent
  overrides for reference: Anthony Joshua 1.2902 / 2 / 694, Che Guevara 1.1495 /
  618 / 121, Ghostface 1.2062 / 351 / -103) and preview again. After three tries,
  leave it for Alan with a note.

## Commands

```
node tools/builder/compose.mjs --csv "C:\Users\chris\Documents\Comic Strip Canvas\Comic Book Covers\cover-refresh.csv" --only <slug,slug>
node tools/builder/compose.mjs --csv "<same>" --only <slugs> --save --dry-run
node tools/builder/compose.mjs --csv "<same>" --only <slugs> --save
```

## What to look at

The KA-POW! title clear of the eyes and nose. Caption box text readable and
not overflowing. The burst colours not clashing with the subject or repeating
the neighbouring covers. The cutout edge clean (no halo, no missing hair or
ears). The barcode, price and issue number in their usual places.
