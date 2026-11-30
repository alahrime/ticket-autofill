# SDD ledger — plan: /c/Users/Owner/Downloads/ticket-autofill/.claude/worktrees/line-kinds/docs/superpowers/plans/2026-11-29-line-kinds-mobile.md
Task 1: dispatched implementer (opus), BASE 58f37d4
Task 1: implementer DONE 8cf4908 (75/75 e2e)
Ruling: splitting an old combined line drops a side that is 0 (price 0 + labor 50 -> Labor line only; price 10 + labor 0 -> Part line only); split only when both > 0 — spec intent is readable lines with totals unchanged; a $0.00 extra line is noise — cost if wrong: a $0 part line the admin wanted listed disappears (they can add it back).
Task 1: review — both seats Needs fixes: (1) $0 side split not per Ruling (also: a $0 labor row later prints its desc as an InvoMax-draft note; draft path retired, but apply the Ruling); (2) Labor-row "Update suggested prices" untested, old assertions cut; (3) reapply after 409 can duplicate the labor row when two desks split the same combined line.
Ruling: a Labor row keeps a stored qty other than 1 (labor isn't multiplied, so money is unchanged) — avoid silent data change — cost: none.
Task 1: fix round 1 sent ($0 rule + tests; Labor-row update-suggested test; reapply dedupe of split siblings + test; keep stored qty on Labor rows; aria-live on the lines error)
Task 1: minor (deferred): note-only (both null) lines now block Save until a charge is typed; no e2e for poll/Reload with split rows; screen-reader labels don't name kind/line number; unused k- class; damaged-line shapes untested.
Note: InvoMax draft path (tickets.py covers / app.py:259 override) is retired with own billing — wording change there is moot.
Task 1: fix round 1 DONE 1a38f68 (82/82 e2e)
Task 1: fix round 1/5 (5 addressed; commits 8cf4908..1a38f68). Re-review found 1 new Important-low: sibling match can drop a genuinely new same-desc same-amount labor line when the other device did NOT split the parent. Fix round 2 sent (drop only when the parent line in S.cur now has labor null).
Task 1: minor (deferred): stored labor qty 0 round-trips as 0.
Task 1: fix round 2 DONE 1a36be5 (83/83 e2e); Task 2 dispatched in parallel with the round-2 re-review (different file), BASE 1a36be5
Task 1: fix round 2/5 (1 addressed; commits 1a38f68..1a36be5)
Task 1: complete (commits 58f37d4..1a36be5, review clean after 2 fix rounds)
Task 1: minor (deferred): changed line id -> fail-safe extra Labor row after reapply.
Task 2: implemented 0c0fea3 (BASE 1a36be5); reviews dispatched
Task 2 reviews: spec ✅ approved; robust ✅ approved. 0 Critical, 0 Important.
Task 2 minors parked for final review: (a) splitLines drops a NaN/negative price when labor>0 (also in admin.html copy) — keep unsplit if price not a number; (b) stored Labor qty <=0/non-numeric resent with Qty hidden -> 400 trap, coerce to 1; (c) stale guard checked at tap time not inside queued build; (d) id-less stored line gets parent 0 -> Edit appends duplicate (damaged data only); (e) no e2e for the stale guard / phone+desk concurrent edit; (f) line deleted elsewhere is re-added on edit (pre-existing).
Task 2: complete (commits 1a36be5..0c0fea3, review clean)
Task 3: BASE 0c0fea3, implementer dispatched
Task 3: implemented 6932ac1 (BASE 0c0fea3), DONE_WITH_CONCERNS (InvoMax text -> Task 4; year datalist kept; list opens on focus; Chromium only). Reviews dispatched.
Task 3 reviews: spec ✅ approved w/ 1 Important (list opens on focus and overlays Model box; tapping Model can silently set Make); robust ✅ approved, minors only.
Task 3 fix round 1: Important + cheap minors (CARS null guard, overscroll-behavior:contain, isComposing, distinct listbox aria-labels, don't open on focus/programmatic focus). Resumed implementer.
Task 3 fix round 1: fe9478d, 99/99 e2e. Scoped re-review dispatched.
Task 3 re-review 1: all 5 fixes verified, 0 Critical/Important. Minors parked: no test reopens an already-focused Make; list always opens downward (iOS keyboard); no test for vehicles.json failure / finger scroll.
Task 3: complete (commits 0c0fea3..fe9478d, review clean after 1 fix round)
Ruling: Task 4 page-count tests run WITHOUT a logo file — owner said "forget the logo" and removed it; the logo spot must not force a 2nd sheet either way — cost if wrong: re-check when owner adds a logo.
Task 4: BASE fe9478d, implementer dispatched
Owner (2026-11-29, in chat): print must be centered/symmetric on every page; a past 2-page print jammed. Added to Task 4 via message to the implementer; test pins equal left/right gaps, no overflow, Letter pages.
Task 4: implemented cb4761e (BASE fe9478d), DONE_WITH_CONCERNS (cause: sheets padded to 10.1in; totals 12px past right margin; API error strings still name InvoMax; wording choices; blank rows gone). Reviews dispatched.
Task 4 reviews: spec ✅ (2 Important: API InvoMax strings reach UI; "Ready to bill list" flash vs shopwin.py's own label); robust ✅ needs fixes (3 Important: big amounts widen totals with 0.02in slack; 24-line only 0.21in spare; CPL char-count wrap underestimates wide capitals).
Ruling: shopwin.py stays out of scope (shop PC program, not the pages); reword the flash so it doesn't name a list — cost if wrong: one string.
Ruling: 24-line bill must keep >=0.3in spare under worst-case content (wide-capital descriptions wrapping, $99,999.99 amounts, long header) — shrink row/bottom block as needed, keep 24-row capacity and aligned rows — cost if wrong: slightly smaller text.
Task 4 fix round 1: resumed implementer.
Owner (in chat): '24 line bill will never happen, cut 4 of the lines off for extra space' -> sheet capacity 20 rows; 21+ overflow; 20-line worst case >=0.5in spare. Sent to implementer.
Task 4 fix round 1: afc9a99, 122/122 e2e; capacity 20; worst-case 20-line 9.19in (1.01in spare); one unreproduced api flake in bills.spec.ts. Scoped re-review dispatched.
Task 4 re-review 1: all fixes verified, 0 Critical/Important; api flake not reproducible (3x 88/88). Minors parked: undercount test only checks page count; BOTTOM_IN unpinned; one overflow test lacks fonts.ready; no test pins new desk/tech wording; prettier noise in paginate.ts. Out of scope: shopwin.py/tickets.py old wording.
Task 4: complete (commits fe9478d..afc9a99, review clean after 1 fix round)
Final review: next
Final review: ready to go live, 0 Critical/Important (final-review.md)
