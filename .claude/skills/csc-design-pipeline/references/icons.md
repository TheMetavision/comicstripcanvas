# Comic icons

Sheet: `C:\Users\chris\Documents\Comic Strip Canvas\Comic Icons\icons-refresh.csv`
Templates: `icon-portrait` / `icon-landscape`. One full picture per icon, with
two speech boxes at the bottom: the quote and the attribution.

## Columns

| Column | What goes in it |
|---|---|
| Subject | The folder name |
| Status | `Art ready` · `Style from photo` · `Low-res photo` · `Needs photo` · `Done (studio)` |
| Approved | FALSE when you write it. Alan ticks |
| Orientation | `portrait` or `landscape`, from the art's shape |
| Quote | Short and sourced (about 40 characters or fewer). Blank = compose refuses the row |
| Attribution | `— Name` (character name for film lines; the film and year for taglines) |
| Source / notes | Where the quote comes from, any shortening, duplicate-check result, slug reason |
| Artwork in folder | The picture file relative to the subject folder, with its size: `ben-stokes.png (2391×3600)` or `styled\ben-stokes\styled-2k.jpg (…)` |
| Quote box colour / Attribution box colour | `auto` (two vivid colours from the artwork, 40° or more apart, darkened until white text reaches at least 3:1). `template`, `palette` or a hex only if Alan asks |
| Zoom / OffsetX / OffsetY | Blank = defaults. Fill only to override |
| Slug | Add `-icon` if a cover or strip already has the name (e.g. `ghostbusters-icon`, `freddy-krueger-icon`) |
| Product ID | Blank = create. Filled = Replace |

## Duplicates matter most here

There are about 250 live icons and many have an obvious twin. Rocky on the
steps is the live "Rocky"; Freddie at Live Aid is the live "Queen - Live Aid";
Popeye Doyle is the live "The French Connection". Always compare the art with
the listing image of any live icon on the same subject, even when the titles
differ. The same design → skip. A different moment or picture → new icon, with
a quote that is different from the live one's.

## Defaults compose applies

- Zoom 1. Boxes at the bottom (portrait 0.333 left / 0.803 down; landscape
  0.544 / 0.722, measured from the 244 retained icons).
- The boxes pan, or move together, to keep the detected face clear. If they
  can't, compose prints NEEDS PLACEMENT.
- White text with a black keyline in both boxes.
- It warns when the quote renders below 70% of its base size. Shorten it.

## Commands

```
node tools/builder/compose.mjs --kind icons --only <slug,slug>
node tools/builder/compose.mjs --kind icons --only <slugs> --save --dry-run
node tools/builder/compose.mjs --kind icons --only <slugs> --save
```
(`--csv` defaults to the icons sheet.)

## What to look at

The face clear of both boxes. The quote on as few lines as possible and
readable at thumbnail size. The box colours belonging to the artwork, not
fighting it. No white or blank patches in the art that look unfinished (Alan
accepted Ben Stokes' scoreboard, so it's fine when it's part of the scene).
