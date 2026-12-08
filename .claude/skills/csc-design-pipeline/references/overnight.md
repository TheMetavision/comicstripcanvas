# Overnight (unattended) runs

Started by Windows Task Scheduler with `claude -p "/csc-design-pipeline overnight"`.
Nobody can answer a question, and the permission settings deny anything not on
the allow list. So: never ask, never wait, take the safe choice, write it in the
report, move to the next subject.

## Config: `C:\Users\chris\Documents\Comic Strip Canvas\Agents\csc-pipeline.json`

```json
{
  "styleBudgetGBP": 5,
  "styleSize": "2k",
  "overnightMaxSubjects": 10,
  "overnightSaveDrafts": false
}
```
If the file is missing, use exactly these values. Alan changes them; never edit
the config yourself.

- **styleBudgetGBP** — total styling spend for one run. Before each style call,
  add its cost (£0.10 per 2K picture, £0.22 per 4K) to what's been spent. If it
  would go over, stop styling and do what's possible without it.
- **overnightMaxSubjects** — the most new subjects to take on in one night,
  oldest folders first.
- **overnightSaveDrafts** —
  - `false` (default): stop after step 7. Rows are written with Approved = FALSE,
    previews and contact sheets are ready, and the report tells Alan what to tick.
  - `true`: for each row that passes every condition below, set Approved = TRUE,
    write in its notes `Auto-approved for DRAFT by overnight run <date>. Review
    before publishing`, then save it (step 8) and make its mockups (step 9,
    `--apply`). Conditions:
    1. a **new** product: Product ID blank, and the row created in this run;
    2. no NEEDS PLACEMENT, no FACE CUT on a main subject, no compose warning
       left unresolved;
    3. the quote has a named source (not just "widely attributed");
    4. the duplicate check found no live product on the same subject, or
       showed it is clearly a different design;
    5. you looked at the full render and it passed the self-check.
    Anything else stays at Approved = FALSE for Alan. **Never Replace** a product
    that has a Product ID, whatever the setting.

## What Alan sets up once

### 1. The launcher script

Save as `C:\Users\chris\Documents\Comic Strip Canvas\Agents\csc-overnight.ps1`:

```powershell
$repo    = 'C:\Users\chris\Projects\comicstripcanvas'
$docs    = 'C:\Users\chris\Documents\Comic Strip Canvas'
$logDir  = Join-Path $docs 'Agents\reports'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log     = Join-Path $logDir ("overnight-{0}.log" -f (Get-Date -Format 'yyyy-MM-dd-HHmm'))

$allowed = 'Read,Write,Edit,Glob,Grep,WebSearch,WebFetch,' +
  'Bash(node tools/builder/style.mjs *),' +
  'Bash(node tools/builder/cutout.mjs *),' +
  'Bash(node tools/builder/compose.mjs *),' +
  'Bash(node --env-file=.env tools/builder/mockups.mjs *),' +
  'Bash(curl -s https://lwbwahym.apicdn.sanity.io/*),' +
  'Bash(curl -s -o * https://cdn.sanity.io/images/lwbwahym/*)'

Set-Location $repo
claude -p "/csc-design-pipeline overnight" `
  --add-dir "$docs" `
  --permission-mode dontAsk `
  --permission-prompts none `
  --allowedTools $allowed `
  --output-format text *> $log
```

- `dontAsk` plus `--permission-prompts none`: anything not allowed is denied,
  never left waiting. Needs Claude Code v2.1.259 or later (`claude update`).
- Not on the list, so denied: git push/merge, npm run build, publishing, deleting
  files, any other network call. That's deliberate.
- Don't add `--bare`: it skips skill discovery and needs an API key instead of
  Alan's subscription login.

Live Sanity reads in a run use exactly these two forms (one URL-encoded
`query=` parameter, no quotes, no `&`):
`curl -s https://lwbwahym.apicdn.sanity.io/v2023-10-01/data/query/production?query=<urlencoded GROQ>`
`curl -s -o <file> https://cdn.sanity.io/images/lwbwahym/production/<asset>?h=400`

### 2. The scheduled task

In Task Scheduler, Create Task (not Basic):
- **General:** name `CSC overnight designs`; Run only when user is logged on
  (simplest: Claude's login, the GPU and Chromium all belong to Alan's session).
- **Triggers:** Daily, 01:00.
- **Actions:** Program `powershell.exe`, arguments
  `-NoProfile -ExecutionPolicy Bypass -File "C:\Users\chris\Documents\Comic Strip Canvas\Agents\csc-overnight.ps1"`
- **Conditions:** tick *Wake the computer to run this task*. Untick *Start only
  if on AC power* on a laptop. Windows Power Options must allow wake timers.
- **Settings:** *Run task as soon as possible after a scheduled start is
  missed*; *Stop the task if it runs longer than* 4 hours.

Test it once by right-clicking the task and choosing **Run**, with a single new
subject folder in place, and read the log and report.

## The run itself

Same steps as SKILL.md, with these changes:
- Preflight failures (no `dist/`, no `.env`, not on main, config unreadable)
  → write the report saying exactly what's wrong and stop. Don't try to fix the repo.
- No `--dry-run` pause: still run it, read it, and only save if it shows CREATE
  with the expected title, slug and category.
- One subject going wrong never stops the others. Record it and go on.
- End with the report in `Agents\reports\`. The first section is **Alan to do**.

## Alan's morning

1. Open the newest report in `Agents\reports\`.
2. Look at the contact sheets it lists.
3. Tick Approved on the rows he likes, then in Claude Code run
   `/csc-design-pipeline` and say "save the approved rows" (or run compose
   `--save` himself).
4. Review the drafts in Sanity Studio and publish.
