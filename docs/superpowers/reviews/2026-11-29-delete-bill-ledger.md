# Delete a bill: build log (rulings and deferred minors)

Copied from the git-ignored SDD ledger on 2026-11-29.

- Task 1: dispatched implementer (opus), BASE bd592f3
- Task 1: implementer DONE_WITH_CONCERNS 3b7e4a9 (contract.spec changed to send real methods; DELETE replies {ticket}; timing flake bills.spec search speed once)
- Task 1: review — both seats Approved (0 Critical/Important). Controller checked seat 2's warning: filled is terminal (edit refuses except billFix; move refuses filled->approved) — safe.
- Ruling: a typed final must also refuse a number in own_bill_deletions (seat 1 warning) — spec "never issued again" + the note's purpose — cost if wrong: a real InvoMax number equal to a deleted one of ours can't be typed (can't happen: ours are above InvoMax's).
- Task 1: fix round 1 sent (typed final refuses deleted numbers; remove() asserts filled; refuse a NULL-total final instead of a $0 note; table test for bad DELETE bodies)
- Task 1: minor (deferred): openapi DELETE example version 7 coupled to contract run order; control chars checked before trim (trailing newline -> 400); C1/bidi chars pass (Task 2 must render reason as text); damaged ticket row -> bill can't be deleted (404); GET /deleted unbounded.
- Task 1: fix round 1 DONE b2f902c
- Task 1: fix round 1/5 (4 addressed, 0 open; commits 3b7e4a9..b2f902c)
- Task 1: complete (commits bd592f3..b2f902c, review clean after 1 fix round)
- Task 2: dispatched implementer (opus), BASE b2f902c
- Task 2: implementer DONE 76245a7 (Reprint now checks the bill first; React fetches ticket version on open; e2e 69/69)
- Task 2: review — seat1 Approved (minors only); seat2 Needs fixes: (1) unit tests click Delete before it's enabled (race); (2) React double tap can send two DELETEs; (3) Escape/Cancel live during in-flight DELETE.
- Task 2: fix round 1 sent: the 3 Important + minors both seats raised: React Delete gated on own billing (404 when off must not say "deleted"); confirm total never $0 when after missing (hide it); hide Reprint/Fix/Delete when gone; desk double-tap guard on Delete bill open.
- Task 2: minor (deferred): Reprint opens tab before check (matches Approve&print); S.bills not cleared if desk left ticket mid-DELETE (harmless); billGone message lost when re-billed elsewhere; React focus after success/404; alertdialog aria-describedby; history flash not cleared on later searches; hidden-section test weak; .confirm #a11 hard-coded; desk Escape/Enter and error-path e2e missing.
- Task 2: fix round 1 DONE 14cfc56
- Task 2: fix round 1/5 (7 addressed, 0 open; commits 76245a7..14cfc56)
- Task 2: complete (commits b2f902c..14cfc56, review clean after 1 fix round)
- Final review: dispatched (opus), range bd592f3..14cfc56
- Final review: Yes — 0 Critical, 0 Important, 3 Minor (M1 desk says deleted for any 404; M2 leading-zero typed final passes deletion check, cosmetic; M3 By shows admin#id)
