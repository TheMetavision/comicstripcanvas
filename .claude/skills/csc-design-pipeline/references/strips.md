# Comic strips

Sheet: `C:\Users\chris\Documents\Comic Strip Canvas\Comic Strips\strips-refresh.csv`
Template: `strip` (landscape, 12 wide panels of different shapes, aspect about
1.56 to 3.43).

## Columns

| Column | What goes in it |
|---|---|
| Strip folder | The folder name |
| Product title | Clean title (a misspelt folder name gets a corrected title, e.g. `Ferris Bueller's Day Off`) |
| Status | `Refresh (live)` · `New` · `Panels picked` · `Styled` · `Done` |
| Approved | FALSE when you write it. Alan ticks |
| Usable stills | Count of stills 700 px or larger |
| Panels (12, in order) | Twelve filenames separated by `; `, in story order |
| Background colour | `auto` (a cover-palette colour 30° or more from the strip's main hue, picked by slug) |
| Notes | What you picked and why, anything doubtful |
| Slug | Add `-strip` if a cover or icon already has the name |
| Product ID | Blank = create. Filled = Replace (the 8 original live strips have IDs) |

## Steps

1. **Pick:** `node tools/builder/compose.mjs --kind strips --pick --only <slug>`
   proposes 12 stills for rows with blank Panels, into `strips-refresh.picks.csv`
   plus a numbered pick sheet. Read the pick sheet and improve it:
   - 12 **different** moments (several shots of the same scene count as one),
     story order from opening to finale;
   - a mix of close-ups and wide shots; the iconic moments of the film in;
   - drop old filtered or graded copies when a clean frame of the same moment
     exists;
   - a still whose shape suits the panel it will land in.
   Write the final 12 into the Panels column.
2. **Style only those 12:** the pick step prints the exact
   `style.mjs --in "<Strip folder>" --out "<Strip folder>\styled" --only <slugs>`
   command. 12 × £0.10 at 2K.
3. **Lay out:** `node tools/builder/compose.mjs --kind strips --only <slug>`. Each
   panel is fitted to cover and cropped around its faces, or around the most
   eye-catching area when there's no face.
   (`--raw` previews from unstyled stills, watermarked UNSTYLED: useful to
   check picks before paying for styling.)
4. Save as usual (`--save --dry-run`, then `--save`).

## Reading the warnings

- **FACE CUT: n** — a face touches a panel edge. That's fine for a background
  face in a group or crowd shot (Taxi Driver panels 5 and 6 were). It's not fine
  if it's the main character in a close shot: pick another still or swap panels.
- An unresolved image, a duplicate file or a white panel → compose refuses the
  row. Fix the filenames; don't work around the check.

## What to look at

All 12 panels filled and styled consistently. No two panels that look alike.
The eye drawn across the rows in order. The main face in each panel well inside
its curved edge. The background colour framing the strip without clashing.
