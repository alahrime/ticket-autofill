# Final whole-branch review: line-kinds (58f37d4..afc9a99, 8 commits)

Reviewer: final seat. Read-only, done in one pass by me with no subagents. No full suites were run: the ledger records 122/122 e2e and a green run-many at afc9a99. I ran no targeted test either, because reading the code settled every doubt.

Read in full: the spec, the plan (Global Constraints, Review Focus), the ledger, and the diffs of web/admin.html, web/tech.html, print/paginate.ts, BillPrint.tsx, print.css, rules.ts and the API string changes. Also read: print.spec.ts (new tests) and the lines.spec test list and its main split test.

Checked against unchanged code:
- domain clean.ts (cleanLine / money): what the server accepts.
- domain bill.ts (billRows / amounts): what the bill prints and charges.
- tickets.py: its qty and negative checks.
- tech.html runSave / enqueue: the phone's stale-version handling.
- admin.html approvePrint / save / reapply.

Binding owner changes I checked: 20-row sheet capacity; centered printing with symmetric margins; no logo file; "Old bills" label; shopwin.py and tickets.py left unchanged (git diff confirms neither is touched).

## Strengths
- **The money is safe by construction.** splitLines moves qty×price to the Part row and the labor charge to the Labor row. Labor was never multiplied by qty (rules.ts and bill.ts), so parts and labor are the same sums. Supplies and tax are computed from those sums only (bill.ts:27-32), so tax at Approve & print and the bill total cannot change. The $0-side rule (Ruling, Task 1) keeps a $0 part or $0 labor row from appearing. lines.spec:127 pins the stored totals before and after Save, including a half-up line (1.5 × 3.33).
- **The server is untouched apart from wording.** It still accepts combined lines from any stale tab left open on go-live day. Old tickets and bills stay readable. billRows still prints "Remove & Install" for combined lines that are still stored.
- **Concurrent editing is handled carefully:**
  - Desk: reapply drops only the Labor half the other device created from the same parent (parent id, labor now null, same desc and amount). A genuinely new Labor line the other device added beside a combined line it kept is still kept (lines.spec:278 and :308).
  - Phone: every lines save is version-checked. A stale lines save is refused rather than retried onto different lines (runSave/sameLines). A phone working from an old copy therefore cannot double a line.
- **"Never save a line with neither price nor labor"** is enforced on the desk before every send: save, deposits-with-edits and Fix bill (linesCharged). On the phone it is enforced per form.
- **The combobox is accessible and fits the page:**
  - It has combobox/listbox/option roles, aria-activedescendant, Escape, Alt+ArrowDown, and an IME guard.
  - mousedown preventDefault keeps focus in the box, so a tap picks the option.
  - Focus alone doesn't open it (this fixes the Make/Model tap trap), and anything typed that isn't listed is kept.
  - The options use textContent, so there is no XSS.
- **Print:**
  - The real cause was found and pinned: min-height 10.1in plus blank rows.
  - Sheets are now only as tall as their lines and each keeps 0.5in spare.
  - Tests cover: 1/10/20 lines with and without a logo, a 1in unprintable foot, the 20-line worst case (W/M capitals, $99,999.99), 21 and 25 lines on 2 sheets per copy with totals on the last, and symmetric 0.4in @page margins with left gap = right gap and nothing past either edge on every sheet.
  - break-before:page between sheets keeps the 2 copies on separate paper.
- **Security, dependencies and data:**
  - No new dependency and no CDN.
  - No changed route lost its auth: upkeep import still has `admin`, and the other API changes are message strings only.
  - Tests use JANE DOE, XKS-4827 and 9000001+ numbers. The shop header strings in print.spec are the shop's own, which the design specifies.

## Issues

### Critical
None.

### Important
None that must block go-live.

### Minor

**1. Description-only ("note") lines on open tickets block the desk's Save and Approve & print.** (Known Task 1 deferral, re-graded here.)
- Where: web/admin.html linesCharged (~1137); lineKind (~334).
- Old pages could save a line with both price and labor null: the old "Add line" had blank boxes, and clean.ts money("") returns null. So open tickets in the live shop may carry them.
- On the new desk such a line shows as a LABOR row with an empty charge. The first Save or a dirty Approve & print stops with "Line N: type the labor charge."
- Nothing is lost and the message is clear: type 0 or ✕ the line. But typing 0 now prints a "$0.00" labor row where bill.ts printed nothing before.
- The phone resends such lines unchanged (splitLines passes both-null through), so they survive phone edits.
- Fine to leave. Tell the owner once.

**2. A split line loses its "Remove & Install:" prefix on the printed bill.**
- Where: bill.ts:53 (unchanged); a spec consequence.
- After any save, an old combined line prints as a plain labor row plus a part row, without "Remove & Install:". A combined ticket billed without a save first still prints the prefix.
- Amounts are identical. The spec intends this ("keeps R&I handling for any combined line still stored").
- Leave. The owner may notice the wording.

**3. The make/model combobox is verified in Chromium only.**
- Where: admin.html combo (~455); tech.html combo (~1150).
- Touch picking relies on mousedown preventDefault keeping focus. I expect it to work on iOS Safari, but nothing has run there.
- The list always opens downward, which can sit under the iOS keyboard (parked Task 3 minor).
- Leave. The owner should try one ticket on their own phone before relying on it.

**4. Phone: the stale guard is checked when Save is tapped, not inside the queued build.** (Parked Task 2 (c).)
- Where: tech.html lineform submit (~956) and removeLine (~978).
- The bad case: the mechanic saves the Part half of a combined line, then, before that reply arrives, opens the Labor half (still id 0, from the old list), types and saves.
- The queued build then runs on the newer copy, where the Labor half already has an id. rowAt returns -1, so the edit is appended and labor is doubled. A queued Remove of that half would do nothing.
- This needs a multi-second save plus a fast Cancel → Edit → type → Save. The doubled labor shows on both the phone and the desk totals before billing.
- Leave. Cheap hardening for later: re-check `rowAt(t.lines, 0, parent) < 0` inside build and refuse.

**5. Remaining parked items: fine to leave (wording, tests and tidiness).**
- Task 4: undercount test only checks page count; BOTTOM_IN unpinned; one overflow test lacks fonts.ready; no test pins the new desk/tech wording; prettier reflow noise in paginate.ts.
- Task 3: no test reopens an already-focused Make; no test for a vehicles.json failure or finger-scrolling.
- Task 1: no screen-reader label naming the kind or line number; unused `k-` class; no e2e for poll/Reload with split rows.

## Triage of parked minors

| Parked minor | Reachable from real data? | Ruling |
|---|---|---|
| **2(a) splitLines drops a NaN/negative price when labor>0 (both pages)** | **No.** The server stores price/labor as numbers ≥ 0 or null: clean.ts money() throws on "can't be negative" and "must be a number", and tickets.py:136 does the same. A stored number always renders through String(n) to a form hundredths() parses, and prices are cents-rounded so there is no exponent form. Only typed-but-unsaved text could be odd, and typed rows never pass through splitLines: reapply uses ch.lines directly and only splits the other device's stored `added` lines. | **Leave** |
| 2(b) stored Labor qty ≤0 / non-numeric → hidden-qty 400 trap | No: qty must be > 0 (clean.ts cleanLine; tickets.py:152) and is stored as a number | Leave |
| 2(c) stale guard at tap time, not in queued build | Yes, narrowly (see Minor 4); visible in totals | Leave (harden later) |
| 2(d) id-less stored line → parent 0 → Edit appends | No: the server renumbers every line to an id > 0 | Leave |
| 2(e) no e2e for stale guard / phone+desk concurrent edit | Test gap; the desk side is covered by lines.spec:278/:308 | Leave |
| 2(f) line deleted elsewhere re-added on edit | Pre-existing; the version check blocks it except for the phone's own queue | Leave |
| T1: note-only lines block Save | Yes (see Minor 1) | Leave; tell the owner |
| T1: stored labor qty 0 round-trips | No (qty > 0 enforced) | Leave |
| T1: changed line id → fail-safe extra Labor row after reapply | Damaged or renumbered data only; it errs toward showing a line, never losing one | Leave |
| T1: no poll/Reload e2e with split rows; SR labels; unused k- class; damaged shapes untested | Polish and test gaps | Leave |
| T3: no reopen-focused-Make test; downward list vs iOS keyboard; no vehicles.json-failure / finger-scroll test | Real-phone check advised (Minor 3) | Leave |
| T4: undercount test only page count; BOTTOM_IN unpinned; overflow test w/o fonts.ready; no new-wording test; prettier noise | Test and tidiness | Leave |

No parked minor must be fixed before go-live.

## Declined to judge
- shopwin.py / tickets.py still say "InvoMax" (e.g. "sending to InvoMax" in tickets.py:324-326 vs "billing" in rules.ts). The owner ruled them out of scope, and the TS server is the one the pages talk to. Some parity test could compare these messages one day.
- Whether the real shop printer's unprintable margin is above 0.9in at the foot. The tests cover up to a 1in foot; anything beyond needs the real printer.
- iOS Safari and Android behaviour beyond Chromium emulation (Minor 3): I can't run them here.

## Assessment
**Ready to merge / go live: Yes.**

The money rules cannot change through the split: totals and tax are functions of the unchanged sums. Concurrent desk and phone saves are version-checked and deduplicated, with no realistic path that loses a line. A short bill can no longer spill onto a second sheet, and printing is centered with symmetric margins. Everything left is minor; the owner should hear about Minors 1 to 3 and do one real-phone and real-printer check on go-live day.
