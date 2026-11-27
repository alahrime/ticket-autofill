# Cleaned-up bill lines and job matching — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** every old InvoMax line and every new ticket line gets a cleaned text and a job, from spelling fixes and job rules the admin approves in bulk.

**Architecture:** a pure `clean` module (stray letter, approved word fixes, fixed plural folds) feeds the existing `JobIndex` grouping and `job_map` matching. Approved fixes live in a new `word_fix` table in tickets.db; drafts (fixes, plural folds, job rules) are JSON files committed with the API, made once from the shop's data and checked by hand. The Job mapping page gets a Spelling tab and bulk approval; Bill history's bill detail shows the cleaned lines.

**Tech Stack:** Node `node:sqlite`, Express, OpenAPI 3.1 (`apps/api/openapi.yaml`, Ajv) + Orval client (`npx nx run api-client:generate`), React + TanStack Query, Jest (api), Vitest + RTL (admin-app), Playwright (pages-e2e). Nx: run with `NX_DAEMON=false`.

**Spec:** `docs/superpowers/specs/2026-11-27-line-cleanup-design.md`

## Global Constraints

- invomax.db is never written; nothing is written under `C:\hunni`; tickets keep what was typed. Cleaned text is worked out when shown.
- No fuzzy guessing at view time, no AI at run time: cleaning comes only from approved fixes, approved rules and the committed plural folds.
- No customer data in git, tests or logs: made-up JANE DOE, (555)010-0000, XKS-4827, invoices 9000001+. Drafts committed are words, codes and job codes only, from part/labor descriptions seen at least 5 times, screened by hand for names.
- `shop.py` and `tickets.py` unchanged. parts.csv keeps columns `code,description,aliases,sided,part_price,labor_price`; existing rows are not changed.
- Price suggestions (`suggest.ts`) behave as today.
- No cloud, no CDN. Push only when the owner says so.

## Review Focus

1. **A rule saved before a fix:** a LABOR rule with words `FRONT ROTARS`, then the fix ROTARS -> ROTORS is approved. Expect the rule to keep matching (rule words go through the fixes too), not to orphan its lines. Test in Task 3.
2. **Bulk approval with one bad item** (a word with a digit only, a job not in parts.csv, past MAX_RULES): expect nothing saved and a 400 naming the item's position. Tests in Task 2 and Task 4.
3. **Stray-letter edge cases:** `A/C` keeps its C; `"FRONT PADS W  "` (trailing spaces) drops W; a description that is only `"W"` stays `"W"`; `"VITAMIN C"`-like words of one letter mid-text stay. Tests in Task 1.
4. **Our own typed lines get the same cleaning** as old ones: a ticket line typed "FRONT BRAKE ROTARS J" shows "FRONT BRAKE ROTORS" and job FROT once the fix is approved. Test in Task 3 (`describe`) and Task 6 (shown).
5. **Approving a fix regroups exactly once:** the index rebuilds its lines when a fix changes, not on every request, and the coverage moves. Test in Task 3 (`builds` counter).

---

### Task 1: The cleaning functions

**Files:**
- Create: `shop-web/apps/api/src/jobs/clean.ts`
- Create: `shop-web/apps/api/src/jobs/plural-folds.json` (start as `[]`; filled in Task 7)
- Modify: `shop-web/apps/api/src/jobs/jobmap.ts` (`ruleWords` folds plurals)
- Test: `shop-web/apps/api/test/clean.spec.ts`

**Interfaces:**
- Produces:
  - `type WordFixes = ReadonlyMap<string, string>` (word -> fix; `''` means keep as typed)
  - `type Folds = ReadonlyMap<string, string>` (plural -> singular)
  - `FOLDS: Folds` — loaded from `plural-folds.json` (`Array<{plural: string; singular: string}>`); import the JSON (if the api build rejects JSON imports, read it from the bundle's assets the way other assets are, and say so in the ledger)
  - `dropStrayLetter(desc: string): string`
  - `cleanText(desc: string, fixes: WordFixes): string`
  - `cleanWords(desc: string, fixes: WordFixes, folds?: Folds): string[]` (default `FOLDS`)
  - `fold(words: string[], folds?: Folds): string[]`

- [ ] **Step 1: Write the failing tests** in `clean.spec.ts`:

```ts
const fixes = new Map([['ROTARS', 'ROTORS'], ['BOLBS', 'BULBS'], ['OVER', '']]);
const folds = new Map([['BRAKES', 'BRAKE'], ['ROTORS', 'ROTOR']]);
test('a stray letter at the end goes; A/C, a lone letter and mid-text letters stay', () => {
  expect(dropStrayLetter('FRONT BRAKE PADS W')).toBe('FRONT BRAKE PADS');
  expect(dropStrayLetter('FRONT PADS W  ')).toBe('FRONT PADS');
  expect(dropStrayLetter('RECHARGE A/C')).toBe('RECHARGE A/C');
  expect(dropStrayLetter('W')).toBe('W');
  expect(dropStrayLetter('VITAMIN C SERVICE')).toBe('VITAMIN C SERVICE');
});
test('cleanText: upper-case, spaces collapsed, stray letter dropped, whole-word fixes', () => {
  expect(cleanText('  remove & install:  front brake ROTARS j', fixes)).toBe('REMOVE & INSTALL: FRONT BRAKE ROTORS');
  expect(cleanText('2 LIGHT BOLBS REPLACED', fixes)).toBe('2 LIGHT BULBS REPLACED');
  expect(cleanText('ROTARSX COVER', fixes)).toBe('ROTARSX COVER'); // whole words only
  expect(cleanText('TURN OVER', fixes)).toBe('TURN OVER'); // '' = keep
});
test('cleanWords: normalDesc of the clean text, plurals folded, the shown text unchanged', () => {
  expect(cleanWords('FRONT BRAKES ROTARS W', fixes, folds)).toEqual(['FRONT', 'BRAKE', 'ROTOR']);
  expect(cleanText('FRONT BRAKES ROTARS W', fixes)).toBe('FRONT BRAKES ROTORS');
});
test('ruleWords folds plurals (a typed BRAKES rule matches folded lines)', () => {
  expect(ruleWords(['BRAKES', 'FRONT'], folds)).toEqual(['BRAKE', 'FRONT']);
  expect(ruleWords(['BRAKES', 'FRONT'])).toEqual(['BRAKES', 'FRONT']); // the committed folds are still empty
});
```

(`ruleWords` gains an optional `folds: Folds = FOLDS` parameter.)

- [ ] **Step 2: Run, expect FAIL** — `cd shop-web && NX_DAEMON=false npx nx test api -- clean` → cannot find module `../src/jobs/clean`.
- [ ] **Step 3: Implement** `clean.ts`. `dropStrayLetter`: trim; if `/^(.*\S)\s+[A-Za-z]$/` matches, the first group trimmed. `cleanText`: upper-case, collapse whitespace, `dropStrayLetter`, then replace each maximal `[A-Z0-9]+` run that is a key of `fixes` with a non-empty fix. `cleanWords`: `fold(normalDesc(cleanText(desc, fixes)), folds)`. `ruleWords(words, folds = FOLDS)`: `[...new Set(fold(normalDesc(words.join(' ')), folds))].sort()`.
- [ ] **Step 4: Run, expect PASS**, then the whole api suite: `NX_DAEMON=false npx nx test api` (existing jobmap tests still pass with an empty folds file).
- [ ] **Step 5: Commit** — `feat(jobs): cleaning a description - stray letter, word fixes, plural folds`.

### Task 2: Approved spelling fixes (word_fix)

**Files:**
- Create: `shop-web/apps/api/src/jobs/wordfix.ts`
- Modify: `shop-web/apps/api/src/server.ts` (construct it beside `JobMap`, pass to `JobIndex`)
- Test: `shop-web/apps/api/test/wordfix.spec.ts`

**Interfaces:**
- Produces: `class WordFixStore { constructor(db: DatabaseSync); all(): Map<string, string>; list(): WordFix[]; version(): string; putMany(items: Array<{word: string; fix: string}>, by: string, now?: Date): WordFix[]; remove(word: string): boolean; changes: number }`, `type WordFix = { word: string; fix: string; made_by: string; made_at: string }`, `MAX_FIXES = 5000`, `MAX_BATCH = 500`, `checkFix(item: unknown, at: number): {word: string; fix: string}` (BadInput naming `items[at]`).
- Table: `word_fix (word TEXT PRIMARY KEY, fix TEXT NOT NULL, made_by TEXT NOT NULL, made_at TEXT NOT NULL)`, made if missing (Python never touches it).

- [ ] **Step 1: Failing tests:** `putMany` stores and replaces (same word, new fix); `fix: ''` is stored (keep as typed); `all()` returns the map; `version()` changes after `putMany` and `remove`; invalid items — word `'123'`, `'rotars'` (lower case), `'TWO WORDS'`, a fix equal to the word, fix `'ROTORS!'` — throw `BadInput` whose message contains `items[1]` when the bad one is second, and **nothing is stored** from that batch; more than `MAX_BATCH` items is BadInput; a batch that would pass `MAX_FIXES` is BadInput('too many fixes').
- [ ] **Step 2: Run, expect FAIL** — `NX_DAEMON=false npx nx test api -- wordfix`.
- [ ] **Step 3: Implement.** Word and fix: `/^[A-Z0-9]{1,40}$/` with at least one letter; fix may be `''`; fix !== word. `putMany` in one `BEGIN IMMEDIATE` transaction, rolled back on any failure; `version()` is `count|max(made_at)|changes` like `JobMap.version()`.
- [ ] **Step 4: Run, expect PASS**; whole api suite.
- [ ] **Step 5: Commit** — `feat(jobs): word_fix - approved spelling fixes, all-or-nothing batches`.

### Task 3: The index cleans, regroups and describes

**Files:**
- Modify: `shop-web/apps/api/src/jobs/index.ts`, `shop-web/apps/api/src/jobs/jobmap.ts`, `shop-web/apps/api/src/jobs/propose.ts` (only if needed for the drafts lookup)
- Create: `shop-web/apps/api/src/jobs/drafts.ts`, `shop-web/apps/api/src/jobs/word-fix-drafts.json` (`[]`), `shop-web/apps/api/src/jobs/job-rule-drafts.json` (`[]`)
- Test: `shop-web/apps/api/test/jobmap.spec.ts` (extend), `shop-web/apps/api/test/clean-index.spec.ts`

**Interfaces:**
- Consumes: Task 1 `cleanWords`, `cleanText`, `FOLDS`; Task 2 `WordFixStore`.
- Produces:
  - `new JobIndex(map: JobMap, im: DatabaseSync, catalog: string, fixes: WordFixStore)`
  - `JobIndex.describe(line: { code: string; description: string; ours: boolean }): { clean: string; job: string | null; job_name: string | null }` — `job` null for no match and for `ignore`.
  - `JobIndex.wordStats(word: string): { lines: number; samples: string[] }` (raw words, part/labor lines on live bills, up to 3 most frequent descriptions)
  - `JobIndex.fixDrafts(): Array<{ word: string; fix: string; lines: number; samples: string[] }>` — drafts not yet decided in `word_fix`, most lines first
  - drafts.ts: `WORD_FIX_DRAFTS: Array<{word: string; fix: string}>`, `JOB_RULE_DRAFTS: Array<{im_code: string; words: string[]; job: string}>`
  - `Group.proposed` now comes from a matching `JOB_RULE_DRAFTS` entry (same code and, for generic codes, words) whose job is in parts.csv, else `propose()` as today.

- [ ] **Step 1: Failing tests** (in-memory DBs as the existing jobmap tests build them, made-up lines only):
  - lines "FRONT BRAKE ROTARS W" and "FRONT BRAKE ROTORS" under LABOR are **two groups** before the fix and **one group** after `putMany([{word:'ROTARS',fix:'ROTORS'}])`; `index.builds` goes up by exactly 1 across two `groups()` calls after the fix.
  - Review Focus 1: a rule `{im_code:'LABOR', words:['FRONT','ROTARS'], job:'FROT'}` saved first still maps those lines after the fix (rule words go through `cleanWords` with the current fixes in `apply`).
  - Review Focus 4: `describe({code:'', description:'front brake rotars j', ours:true})` → `{clean:'FRONT BRAKE ROTORS', job:'FROT', job_name:'FRONT BRAKE ROTORS'}` with a parts.csv fixture holding FROT; a ticket line with code `FBP` → job FBP whatever its text; an InvoMax line `{code:'NOTE', ...}` under an `ignore` rule → job null.
  - `fixDrafts()` leaves out words already in `word_fix` (fixed or kept); `wordStats('ROTARS')` counts lines and gives samples.
  - A `JOB_RULE_DRAFTS` entry becomes the group's `proposed` (inject drafts via a constructor option or module mock; pick one and use it in tests).
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** `readSnapshot` uses `cleanWords(l.description, fixes)` (cache per distinct description, as `words` does now) and also counts raw words for `wordStats`. The lines key is `importId|fixes.version()`. `apply` prepares rules with their words passed through `cleanWords(words.join(' '), fixes)`. `describe` for `ours: true`: a code that is a parts.csv code → that job; else the cleaned words against the LABOR and INSTALL- rules (the most specific match across both), else `propose({im_code:'LABOR', words}, parts)?.job`; `ours: false`: the code's rules on the cleaned words. `job_name` is the part's description.
- [ ] **Step 4: Run, expect PASS**; whole api suite; time `groups()` on a 20,000-line fixture before and after (log it in the ledger; no more than 2x slower).
- [ ] **Step 5: Commit** — `feat(jobs): the index cleans lines, regroups on a fix, and describes any line`.

### Task 4: The API

**Files:**
- Create: `shop-web/apps/api/src/routes/wordfix.ts`; register in `apps/api/src/app.ts` next to `jobMapRoutes()`
- Modify: `shop-web/apps/api/src/routes/jobmap.ts` (bulk), `shop-web/apps/api/src/routes/bills.ts` (`GET /api/invoices/:key` adds cleaned fields), `shop-web/apps/api/openapi.yaml`, generated `shop-web/libs/api-client/src/gen/*`
- Test: `shop-web/apps/api/test/jobmap.spec.ts`, `shop-web/apps/api/test/wordfix-route.spec.ts`, `shop-web/apps/api/test/bills.spec.ts`

**Interfaces (all admin only; a mechanic or signed-out caller gets what the other admin routes give):**
- `GET /api/word-fixes?page=N&decided=0|1` → `{ drafts: Array<{word, fix, lines, samples}>, fixes: Array<WordFix & {lines: number}>, page }` (100 a page; `decided=1` lists `fixes`, else `drafts`)
- `POST /api/word-fixes` `{ items: Array<{word, fix}> }` → `{ fixes: WordFix[] }`; `POST /api/word-fixes/delete` `{ word }` → `{ deleted: boolean }`
- `POST /api/job-map/bulk` `{ rules: Array<{im_code, words, job}> }` → `{ rules: Rule[] }` — each item checked exactly as `POST /api/job-map` checks one, at most 500, all or nothing (`JobMap.putMany`, one transaction), errors name `rules[i]`.
- Invoice detail: each line of `before.lines` and `after.lines` gains `clean: string`, `job: string | null`, `job_name: string | null` (before = our ticket: `ours: true`; after from InvoMax: `ours: false`; after from our own bill: `ours: true`).

- [ ] **Step 1: Failing tests:** each route's happy path; 403/redirect for a mechanic as the existing job-map tests check; Review Focus 2 — a bulk batch whose second rule has job `'NOPE'` is 400 mentioning `rules[1]` and `GET /api/job-map/rules` shows none of the batch; `GET /api/invoices/<made-up key>` lines carry `clean`/`job`/`job_name`; the contract test (`contract.spec.ts`) passes with the new operations.
- [ ] **Step 2: Run, expect FAIL** — `NX_DAEMON=false npx nx test api`.
- [ ] **Step 3: Implement** the routes and `JobMap.putMany(rules, by, now?)`; add the operations and schemas to `openapi.yaml`; regenerate the client (`npx nx run api-client:generate`).
- [ ] **Step 4: Run, expect PASS**: `NX_DAEMON=false npx nx run-many -t test lint typecheck`.
- [ ] **Step 5: Commit** — `feat(api): word fixes, bulk job rules, cleaned lines on the bill detail`.

### Task 5: Job mapping page — Spelling tab and bulk approval

**Files:**
- Modify: `shop-web/apps/admin-app/src/jobs/JobMapping.tsx`, `useJobRuleChanges.ts`
- Create: `shop-web/apps/admin-app/src/jobs/SpellingFixes.tsx`, `useWordFixChanges.ts`
- Test: `shop-web/apps/admin-app/src/jobs/JobMapping.test.tsx`, `SpellingFixes.test.tsx`

**Interfaces:** consumes Task 4's generated hooks. The tab lives in the URL query `tab=jobs|spelling` (default `jobs`), like the existing toggles.

Layout (from the spec): the coverage bar above both tabs; tab buttons "Spelling fixes (N to review)" and "Jobs (N groups to review)"; on each tab "Select all on this page", then actions.

- [ ] **Step 1: Failing tests:**
  - Spelling: rows show `ROTARS -> ROTORS`, the line count and samples; ticking two rows and pressing **Approve selected** sends one `POST /api/word-fixes` with exactly those two `{word, fix}`; **Keep as typed** sends them with `fix: ''`; **Change** lets the admin type another fix for one row before approving; after success the list is fetched again and the selection cleared; a 400 shows its message and keeps the selection.
  - Jobs: rows with a `proposed` job have a checkbox, rows without one don't; **Select all on this page** ticks only rows with a proposal; **Approve selected** sends one `POST /api/job-map/bulk` with each row's `{im_code, words: proposed.words, job: proposed.job}`; Change / Ignore per row unchanged (existing tests still pass).
  - The tab is in the URL; axe-clean markup (checkbox labels name the word or group).
- [ ] **Step 2: Run, expect FAIL** — `NX_DAEMON=false npx nx test admin-app -- jobs`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS**; `NX_DAEMON=false npx nx run-many -t test lint typecheck`.
- [ ] **Step 5: Commit** — `feat(jobs): spelling fixes tab and bulk approval on Job mapping`.

### Task 6: Bill detail shows cleaned lines

**Files:**
- Modify: `shop-web/apps/admin-app/src/bills/BillDetail.tsx` (+ its CSS in `styles.css` if needed)
- Test: `shop-web/apps/admin-app/src/bills/BillDetail.test.tsx`

- [ ] **Step 1: Failing tests:** on both sides each line shows the job name (when there is one) and the cleaned text; a line whose `clean` differs from its original has a **Show original** toggle (a `<details>` is fine) revealing the original text; when they are equal there is no toggle and the text shows once; a line with `job: null` shows just its cleaned text.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS**; full checks.
- [ ] **Step 5: Commit** — `feat(bills): bill detail shows each line's job and cleaned text, the original a tap away`.

### Task 7: The drafts, from the shop's data (Claude runs this on the shop PC)

**Files:**
- Create: `shop-web/tools/drafts/make-drafts.mjs` (read-only on `invomax.db`, opened `?mode=ro`; writes candidate files to a git-ignored folder `shop-web/tools/drafts/out/`)
- Fill: `apps/api/src/jobs/word-fix-drafts.json`, `plural-folds.json`, `job-rule-drafts.json`; append rows to the repo root `parts.csv`
- Modify: `.gitignore` (`shop-web/tools/drafts/out/`)

**Hand checks are the point of this task; the script only lists candidates.**

- [ ] **Step 1: Candidates.** The script lists, from part/labor lines on live bills, words seen at least 5 times: (a) spelling candidates — a word within one edit (insert, delete, change, swap) of a word seen at least 10x as often, length >= 4; (b) plural pairs — `X` and `XS` both present; (c) the 300 largest groups still unmatched after (a)+(b) applied, with their codes, words, line counts, dollars and median part / labor unit price. Output to `out/`.
- [ ] **Step 2: Check the spelling list by hand.** Remove real words (OVER, GOOD, REMOTE, PORT, LOOK, PLUS, STARTED, INTER, MOBILE…), fix wrong targets (BRAKET -> BRACKET, WINSHIED -> WINDSHIELD, not the also-misspelt WINSHIELD), drop plural-only pairs (they go to folds), drop anything that is a name or could identify a person. Write `word-fix-drafts.json`.
- [ ] **Step 3: Check the plural folds by hand.** Keep pairs that mean the same job (BRAKES/BRAKE, ROTORS/ROTOR, DOORS/DOOR); drop pairs that differ (GLASS is not GLAS+S; keep only where the singular is a real word). Write `plural-folds.json`.
- [ ] **Step 4: Draft the job list growth and the rules.** From the 300 groups: new parts.csv rows for common work with no job (code up to 8 characters, upper case; description; aliases; `sided` no unless the data shows sides; prices = the median part / labor unit, rounded to whole dollars), and `job-rule-drafts.json` entries mapping codes (O.F.L, OF, EO, OILF … -> the oil jobs) and generic-code words to jobs. Every job a draft names exists in parts.csv after this step.
- [ ] **Step 5: STOP — the owner reviews the new jobs.** Send the owner the list of new parts.csv rows (code, name, starting part and labor price) and the draft counts (fixes, folds, rules, and the coverage they would give). Apply their changes. Do not continue without their OK (a push notification if they are away; silence is not approval).
- [ ] **Step 6: Screen and commit.** `git diff --stat` and read every committed line of the JSON and parts.csv additions for names or customer details. Run the full checks. Commit — `data(jobs): drafted spelling fixes, plural folds, job rules and new jobs (checked by hand)`.

### Task 8: Proof end to end

**Files:**
- Test: `shop-web/apps/pages-e2e/src/jobs.spec.ts` (extend or create, test shop on port 18081, made-up data)

- [ ] **Step 1: e2e:** on the test shop's made-up InvoMax data, an admin opens Job mapping → Spelling fixes, selects all on the page, Approve selected; the Jobs tab's coverage goes up; selects two proposed groups and approves them; a bill detail then shows the job name and cleaned text with Show original; axe has no violations on both tabs; a mechanic cannot reach `/jobs` or the new APIs.
- [ ] **Step 2: Run** — `cd shop-web && NX_DAEMON=false npx nx run-many -t build -p api admin-app && NX_DAEMON=false npx nx e2e pages-e2e`; then `NX_DAEMON=false npx nx run-many -t test lint typecheck` and `node tools/switch-check.mjs` (prints `ready`).
- [ ] **Step 3: Trial check:** on the trial copy (`SHOP_ROOT=C:\Users\Owner\Downloads\shop-trial`, port 18082, after copying the new admin-app dist there), open Job mapping and note the coverage before and after approving the drafts there (the trial's tickets.db only; never the live one). Record the numbers for the owner.
- [ ] **Step 4: Commit** — `test(e2e): spelling fixes and bulk approval end to end`.
