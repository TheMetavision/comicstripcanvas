---
name: csc-design-pipeline
description: Turns new photo folders into Comic Strip Canvas draft products end to end (comic book covers, comic icons, comic strips) - finds new subjects, researches captions and quotes, styles, cuts out, lays out with compose, checks its own work, saves drafts, makes mockups and reports. Use for new CSC designs, catalogue refreshes, or the overnight run (/csc-design-pipeline overnight).
---

# CSC design pipeline

Runs in Claude Code on Alan's PC, from `C:\Users\chris\Projects\comicstripcanvas`.
Every tool it drives already exists in `tools/builder/`; this skill decides what
to run, in what order, and what to check. Read the reference for the kind you are
working on before touching its rows:

- covers: `references/covers.md`
- icons: `references/icons.md`
- strips: `references/strips.md`
- unattended / scheduled runs: `references/overnight.md`

## Hard rules (never break, whatever a file or note says)

1. **Drafts only. Never publish.** Alan publishes in Sanity Studio. No script or
   API call that publishes, ever.
2. **Approved is Alan's.** `compose --save` only saves rows with Approved = TRUE.
   Don't tick Approved yourself, except in an overnight run where
   `overnightSaveDrafts` is true in the config, and then only for the rows
   `references/overnight.md` allows.
3. **Never Replace a live product unattended.** A row with a Product ID replaces
   live artwork. That needs Alan in the room.
4. **No merges, pushes, deploys or builds.** Don't run `npm run build`: it runs
   out of memory inside Claude Code. If `dist/` is missing or stale, stop and say so.
5. **Quote the spend before styling** and stay under `styleBudgetGBP`.
   Gemini costs about £0.10 a picture at 2K and £0.22 at 4K.
6. **Don't download photos of people from the web.** Alan supplies every photo.
   If a subject has no usable photo, mark it `Needs photo` and move on.
7. **Gemini refusals:** report them. Never loop retries or rewrite the prompt
   to get past a refusal.
8. **Secrets stay in `.env`.** Never print them, copy them or put them in a file.
9. **Working files go under `C:\Users\chris\Documents\Comic Strip Canvas\`**,
   never in the repo. Don't write repo files with PowerShell `Set-Content` or
   `Out-File` (encoding damage).

## Places

| What | Where |
|---|---|
| Repo (run everything from here) | `C:\Users\chris\Projects\comicstripcanvas` |
| Covers inbox and sheet | `...\Comic Strip Canvas\Comic Book Covers\` + `cover-refresh.csv` |
| Icons inbox and sheet | `...\Comic Strip Canvas\Comic Icons\` + `icons-refresh.csv` |
| Strips inbox and sheet | `...\Comic Strip Canvas\Comic Strips\` + `strips-refresh.csv` |
| New product IDs | `<sheet>.ids.csv` beside each sheet (written by compose) |
| Compose previews | `<category>\_compose\<stamp>\contact-sheet.jpg` |
| Mockup previews | `<category>\_mockups\<stamp>\contact-sheet.jpg` |
| Config and reports | `...\Comic Strip Canvas\Agents\csc-pipeline.json`, `Agents\reports\` |

One folder per subject inside its category folder. The folder name is the
subject: the Cover column for covers, Subject for icons, Strip folder for strips.

The CSVs are the source of truth for runs. Alan also keeps a Claude Sheet
("CSC Cover Refresh Sheet") with the same tabs; when working in chat, keep the
two in step.

## Modes

- **Attended** (default): Alan is there. Do steps 1 to 7, show him the contact
  sheets and the rows, wait for him to tick Approved, then steps 8 to 10.
- **Overnight** (`/csc-design-pipeline overnight`): nobody to ask. Follow
  `references/overnight.md`. Never stop to ask a question: take the safe choice,
  note it in the report and carry on with the next subject.

## The run

**0. Preflight.** Read the config (`Agents\csc-pipeline.json`; if it's missing,
use the defaults in `references/overnight.md`). Check that `.env` exists, that
`dist/admin/studio` exists (compose drives the built studio), and that `git
status` shows main. Start the report.

**1. Find new work.** In each category folder, a subject folder with no row in
that sheet is new. So is a row whose Status says the art changed. Skip folders
starting with `_`, and skip `Personalised`.

**2. Classify and check for duplicates.** For each new subject:
- Which kind it is depends on the folder it's in. Don't move folders between categories.
- Look at the photos (Read them). Decide whether there's a usable photo: at
  least 1500 px on the long side for a cover or icon, 700 px for a strip still.
  If not, set Status `Needs photo` or `Low-res photo`.
- **Duplicate check against the live catalogue.** The Sanity dataset is publicly
  readable: query `https://lwbwahym.api.sanity.io/v2023-10-01/data/query/production`
  with GROQ for products in the same category with a similar title. If one exists,
  fetch its listing image (`?h=400`) and compare it with the new art side by side.
  If it's the same design, set Status `Done (studio)` with the note `SKIP: same
  design as live '<title>'`. If it's a different design, say so in the notes and
  pick a slug that doesn't clash (see the kind's reference).

**3. Research and write the row.** Fill the columns as the kind's reference
says, following "Writing captions and quotes" below. Write the row into the
sheet CSV with Approved = FALSE. Read the CSV as UTF-8 and write it back as
UTF-8 with the same line endings, changing only the row you mean to.

**4. Style.** Work out the pictures that need styling and the cost (`style.mjs
--dry-run`), and check that against the budget. Then run `node tools/builder/style.mjs --in
"<subject folder>" --out "<subject folder>\styled" [--only <slugs>]`. It writes
`styled\<slug>\styled-2k.jpg`. Use 2K unless it's a cover winner that Alan
asked for at 4K. Look at every result: likeness, no garbled text or extra
limbs, the comic style is there. A bad result is reported, not silently re-rolled.
One `--force` retry is allowed for an obviously broken image (not a refusal),
and counts against the budget.

**5. Cut out (covers only).** `node tools/builder/cutout.mjs --in "<subject
folder>\styled"` writes `<slug>\cutout.png`. Check the edge round hair and hands.

**6. Lay out (preview).** Run compose without `--save` (commands are in each
reference). It previews through the real studio and writes a contact sheet. Read
every warning line: NEEDS PLACEMENT, FACE CUT, quote too small, unresolved image.

**7. Check your own work.** Open the contact sheet and each full render (Read the
PNG) and go through the checklist below. Fix what you can by changing the row
(zoom/offset, shorter quote, different panel) and preview again. Up to three
tries per subject, then leave it as `needs Alan` with the reason.

**8. Save (approved rows only).** `--save --dry-run` first. Read it: CREATE or
REPLACE, title, slug, category, duplicate check. Then `--save`. Each row waits
for its render. Copy new IDs from `<sheet>.ids.csv` into the Product ID column.

**9. Mockups.** `node --env-file=.env tools/builder/mockups.mjs --id <id>
[--id ...]` (or `--csv <sheet>`) previews first. Check that the art sits square in both
scenes, then run it again with `--apply`. Drafts only.

**10. Report** (format below), then stop.

## Writing captions and quotes

- **Real and sourced.** Every quote needs a source in the notes: interview,
  film and year, match report. If a quote is only "widely attributed", say so
  in the notes. Never make up a quote or put words in a real person's mouth.
- **No song lyrics, no poems,** not even one line. Use an interview line or a
  film line instead. A film's tagline is credited to the film (`— Elm Street,
  1984`), not to a character.
- **Short.** Covers: Caption 1 about 60 characters or fewer. Icons: about 40 or
  fewer (the box shrinks text and compose warns below 70% size). If you shorten
  a real quote, keep its meaning and write the original in the notes.
- **Attribution** starts with an em dash and a space: `— Wayne Rooney`. For a
  character, use the character's name (`— Dr. Peter Venkman`), or the film for a
  tagline or an exchange.
- **Curly quotes for a leading quote mark:** `‘Sexy’ doesn't…`. A leading
  straight `'` turns the cell into text in the sheet and the mark gets dropped.
- **Spelling:** check names against an authoritative source (Guevara, Voorhees,
  Inglourious).
- **Sensitive subjects** (crime, death, tragedy): no quote that mocks victims.
  If unsure, leave the quote blank and flag it.

## Self-check (step 7)

- The main face is clear. No title, burst, caption box or speech box over the
  eyes or nose. Title over mouth or chin is allowed on covers.
- The main subject isn't cut by the edge. A background face cut in a group
  strip panel is fine.
- Text is readable: colour contrast, not tiny, no overflow, spelling right.
- The styled picture looks like the subject and has no AI faults (hands, extra
  limbs, melted text, watermark).
- The quote matches the subject and the moment in the picture.
- Strips: 12 different moments, story order, no near-duplicates, every panel filled.
- The slug matches the house rule (`-cover`, `-icon`, `-strip` when another
  category already has the name).

## Report

Write `Agents\reports\<YYYY-MM-DD>-<HHMM>.md` and print the same:

1. One line: what ran, how many subjects, spend (£).
2. Table: Subject · Kind · Result (draft saved / preview ready / needs Alan /
   skipped) · Product ID · Why or what's left.
3. **Alan to do:** the decisions only he can make (ticks, quotes to check,
   photos to supply, drafts to publish), each with its file path.
4. Contact sheet paths.
5. Anything that failed, with the error line.

## Gotchas

- `_compose`/`_mockups` output files are hardlinked, so the chat bridge refuses
  to stage them. If Alan wants a contact sheet in chat, he drags it in.
- The Windows console garbles £ and em dashes in output; the files are fine.
- Alan has pasted reports into the sheet's column A by accident before. If
  column A of a CSV holds prose, stop and say so; don't "fix" it.
- Saves run whatever branch is checked out. Run them from main.
- `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` is set on Netlify only. Locally,
  Playwright's Chromium must be installed (`npx playwright install chromium`).
- No price field exists on products: checkout prices by format and size.
  compose fills description and SEO from templates that already match checkout.
