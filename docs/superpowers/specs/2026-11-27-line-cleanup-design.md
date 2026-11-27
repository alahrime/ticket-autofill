# Cleaned-up bill lines and job matching — design

**Date:** 2026-11-27. **Piece 1 of 3** (the owner's order): 1. cleanup and matching (this), 2. "Past work on this car" for
mechanics and admin plus one admin menu (Live jobs / Bill history / Job mapping), 3. the Bill history dashboard.

## Why

Admins and mechanics need to read a car's past work clearly ("when were the front rotors last done?", "what did we
charge?"). The 245,687 old InvoMax lines are free text typed over decades: misspellings (ROTARS, BOLBS, WHEEEL,
SNYTHETIC), one job written many ways ("FRONT BRAKES ROTORS", "REMOVE & INSTALL: FRONT BRAKE ROTORS"), stray letters
at the end ("FRONT BRAKE PADS W"). 66,474 different descriptions sit under 4,116 codes. The job list (parts.csv) has
47 jobs and job_map has 0 rules, so nothing is matched yet.

## Goals

- Every old line and every new ticket line gets a **cleaned version**: readable text, and the job it is (when known).
- Cleaning is **predictable**: it comes only from rules the admin approved, applied the same way every time.
- The admin approves drafted rules **in bulk** on the Job mapping page, not one at a time.
- The job list grows to cover common old work that has no job yet.
- Coverage target: about 90% of old part and labor lines (by count and by dollars) matched to a job or ignored.

## Non-goals

- No change to how tickets are entered: descriptions stay free text on the admin page and the mechanic's phone
  (they already are; the parts list only suggests).
- The history views themselves (piece 2) and the dashboard (piece 3). Piece 1 shows cleaned lines only in Bill
  history's bill detail, so the result can be seen.
- No editing of the job list from inside the app (a one-time batch now; can come later).

## Anti-goals (a failure even if it works)

- **Changing the originals.** invomax.db is refreshed from InvoMax and is never written by this; nothing is ever
  written under `C:\hunni`. Tickets keep exactly what was typed. The cleaned version is worked out from rules when
  shown.
- **A clean-up nobody approved.** No fuzzy guessing at view time and no AI at run time: a wrong "last done" that a
  mechanic trusts is worse than an unmatched line.
- **Losing anything.** A line no rule matches shows its original text; the original is always one tap away.

## Constraints

- No customer data in git, tests or logs (made-up JANE DOE, (555)010-0000, XKS-4827, invoices 9000001+). The
  drafted spelling list is words only, from part and labor descriptions seen at least 5 times, and is checked by hand
  for names before it is committed.
- `shop.py` and `tickets.py` unchanged. parts.csv keeps its columns (`code,description,aliases,sided,part_price,
  labor_price`); shop.py reads it too, and new rows must work there.
- No cloud, no CDN. Push only when the owner says so.

## Approaches

- **A. Drafted rules, approved in bulk (chosen by the owner).** Spelling fixes and job rules are drafted from the
  data; the admin approves them in batches; cleaning is then automatic and exact.
- B. Automatic fuzzy matching at view time, no review. Rejected: it guesses (ROTOR vs ROTATION), and wrong guesses
  go unnoticed.
- C. The shop PC's local AI (Ollama) reads each description. Rejected: slow over 66k descriptions, answers vary from
  run to run, and its output would need review anyway.

## Design

### 1. Cleaning a description (one function, used everywhere)

`clean(description) -> { text, words }`:

1. Upper-case, trim, collapse spaces.
2. **Drop a stray letter at the end:** one letter preceded by a space ("FRONT BRAKE PADS W" -> "FRONT BRAKE PADS").
   Not when joined by punctuation ("A/C" keeps its C). The owner: these letters mean nothing. Any letter, L and R
   included: in the data sides are written as words ("ROTORS-LEFT", "AXLE-RIGHT SIDE", "-LS"); the end letters are
   mostly W, J, D, O and often the first letter of a word cut off at the line's width ("…CUSTOMER DROVE W"). L and R
   end only ~400 lines and don't mark a side there. (Joining a description cut over two InvoMax lines is not part
   of this.)
3. **Apply approved spelling fixes**, whole words only (ROTARS -> ROTORS).
4. `text` is the result; `words` is it normalised for matching as today (`normalDesc`: non-alphanumerics as spaces,
   digit-only tokens dropped) **with plurals folded** by a fixed list: `plural-folds.json`, `{plural, singular}`
   pairs made once from the data with the drafts (both forms seen; checked by hand, so GLASS or BRAKES-type words
   are right) and committed. An import never changes it; DOORS = DOOR, BRAKES = BRAKE. Folding is for matching only;
   the shown text keeps DOORS. (Our call: a fixed list keeps matching predictable, as the goals require.)

The "REMOVE & INSTALL:" prefix stays in `text` (it says the line is labor); the job name shown next to it carries
the meaning.

### 2. Spelling fixes

- New table in tickets.db, `word_fix (word TEXT PRIMARY KEY, fix TEXT NOT NULL, made_by, made_at)`. `fix = ''` means
  "keep this word as it is" (a rejected draft, so it is not offered again).
- **Who drafts:** Claude, on the shop PC (it may read invomax.db there; nothing of it but the words lists is
  committed), runs the drafting once and does the hand checks below, including screening for names. The owner then
  approves or rejects each draft in the app. Order: spelling drafts and plural folds first, then the job rules are
  proposed with them, then the new jobs are drafted from what is still unmatched (section 4).
- **Drafts:** a list committed with the code (`word-fix-drafts.json`: `{word, fix}` pairs). It is made once from the
  data (words within one typo of a word seen at least 10 times more often) and then **checked by hand**: real words
  are removed (OVER, GOOD, REMOTE, PORT stay as they are), wrong targets corrected (BRAKET -> BRACKET), and plurals
  left out (folded anyway). Each draft not yet decided is offered with its line count and up to 3 example
  descriptions.
- Fixes apply everywhere at once (display and matching). Changing or removing a fix is allowed.

### 3. Job rules

- The existing `job_map` rules and matching (by InvoMax code; for the generic codes LABOR and INSTALL- by
  description words; the longest matching word set wins; `ignore` for lines that are not work, like NOTE or DEPOSIT)
  stay. Matching now uses the cleaned words (section 1), so one rule catches the misspelt and plural forms.
- Proposals keep being worked out on each request (`propose.ts`), against the grown job list.
- **New ticket lines** (ours, typed free text): a line with a parts.csv code is that job. Without one, its cleaned
  words are matched against the generic-code rules (LABOR / INSTALL-), then against the job list's phrases (code,
  description, aliases) the way proposals are; only one clear winner counts, else no job.

### 4. A bigger job list

Once, as part of this work: the largest unmatched groups (after the drafted rules) are read, and new parts.csv rows
are drafted for common work that has no job (expected: brake shoes, A/C compressor, calibration, wheel bearing kinds,
and so on). Starting prices are the median of what those lines charged, as part and labor. The owner sees the list
of new jobs (code, name, starting prices) before it is committed. Existing rows are not changed.

### 5. The Job mapping page: bulk approval

Two tabs on the existing page, with the coverage bar on top of both:

```
Job mapping                         Mapped: 87% of lines, 91% of dollars [=========  ]
[ Spelling fixes (312 to review) ]  [ Jobs (1,140 groups to review) ]

[x] Select all on this page                     [ Approve selected ]  [ Keep as typed ]
[x] ROTARS  -> ROTORS     212 lines   "FRONT BRAKE PADS AND ROTARS", "REAR ... ROTARS"
[x] BOLBS   -> BULBS       17 lines   "2 LIGHT BOLBS REPLACED"
[ ] WINSHIED -> WINDSHIELD 34 lines   ...                                  [Change]
```

- Jobs tab: today's list (groups biggest first, each with its proposed job) gains the same checkboxes, "Select all on
  this page" and "Approve selected" (accepts each selected group's proposal; groups without a proposal can't be
  selected). Change and Ignore per row stay as they are. "Show mapped" stays.
- Bulk approval is one request: all or nothing, each item checked as the single-rule request checks it today, within
  MAX_RULES and MAX_RULES_PER_CODE.
- Admin only, as today.

### 6. Where the cleaned version shows (piece 1)

Bill history's bill detail, **both sides** (the InvoMax bill and our ticket): each line shows the job name and the
cleaned text; the original text is one tap away (and shown alone when they are the same). Piece 2 uses the same
`clean` and matching for "Past work on this car".

Price suggestions (`suggest.ts`) are **unchanged in piece 1** (our call): they keep counting old lines by their
rules and our lines by their explicit code. Feeding them our free-text lines matched by words would make every
approved rule or fix move mechanics' suggested prices; that can come with piece 2 or 3 if wanted.

### 7. When things are worked out again

The JobIndex groups lines by their cleaned words, so it regroups when an import lands **or** a spelling fix is
approved, changed or removed (its version is part of the index key, like the rules'). Plural folds never change at
run time.

## Left to the builder

- Table and API shapes beyond what is pinned above, the API contract additions, and the page's exact wording.
- How the drafts' example descriptions are picked (most frequent is fine).
- Performance: cleaning must keep the JobIndex rebuild within its current time budget; cache per distinct description.
