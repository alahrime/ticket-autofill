# One-page bills, and deposits sooner: design and plan

**Date:** 2026-12-21. **Status:** approved by the owner in chat, 2026-12-21; no line limit (the owner's later message).

## Why
Bill 8003250 was one sheet a copy (13 printed lines). Its fix made it 15 lines and two sheets a copy, with blank paper on both. A deposit could only be added to a saved ticket, and never on a bill being fixed.

## One page
- Every bill, first print or reprint, stays on one sheet a copy as long as its lines can be read.
- The blank space goes first: 15 full-size lines beside the shop's header (was 13), in the same 8.9in sheet the iPhone already prints whole.
- After that only the lines get smaller, just enough: 9pt down to 6pt (`MIN_LINE_SCALE`). Header, column headings, totals and signature keep their size. About 22 lines fit; long descriptions wrap less as the text shrinks.
- Past that the bill takes more sheets at full size. The print page says so and waits for **Print anyway** instead of opening the print window.
- Bills already on one sheet look the same.

## Deposits (desk only)
- **New ticket:** the deposit box is there at once. Its deposits are saved with the ticket.
- **Fix bill:** deposits can be added and removed. They count from **Save & reprint**, in a new revision; earlier revisions are unchanged.
- A typed deposit that was not added stops saving, billing and Save & reprint, with a message.
- A saved ticket's deposits still save at once. Technicians never see deposits.

## Approaches
- **Fit the lines by estimate, only the lines smaller (picked):** same result on every device, and nothing legal or about money shrinks.
- Shrink the whole page: the header and signature terms shrink too, for no reason.
- Measure in the browser: the iPhone's print layout is not its screen layout.

## Plan
1. `paginate.ts`: `fitScale(room, linesAt)`, `linesRoom(title, header, scale)`; `BillPrint.tsx` lays the bill out once and passes `scale` for the lines as `--k`; `print.css` sizes rows and text by it.
2. `BillPrint.tsx`: the notice and **Print anyway** for a bill of 2 or more sheets.
3. `web/admin.html`: staged deposits (`S.staged = {add, gone}`) on a new ticket and in a fix. The server already takes `deposits` on create and fix; a test pins it.

## Checked by tests
- 13, 15, 16, 20 and 22 lines are one sheet a copy at Chrome's and the iPhone's margins; wrapped lines too.
- A bill far too long still prints all of it.
- A fix conflict on another device keeps the deposit just typed; opening another ticket never carries it over.
