# Labor or Part lines, phone entry, make/model search, one-page bills: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every bill line is entered as Labor or Part. The pages are easy to use on a phone, with searchable make and model. Each printed copy fits on one page whenever its lines allow. The pages don't mention InvoMax.

**Architecture:** The pages change, the data doesn't. A line stays `{desc, qty, price, labor, code, id}`, and its kind is read from the nulls: Labor means `price` is null, Part means `labor` is null. The desk (`web/admin.html`) and the phone (`web/tech.html`) enter lines by kind. Each page splits a stored combined line into a Part row and a Labor row when it shows the ticket. The bill print pagination (`apps/admin-app/src/print/`) drops spare blank rows before it adds a sheet.

**Tech Stack:**
- Plain JS pages: `web/admin.html` and `web/tech.html`.
- React 19 admin app.
- Jest (the flag is `--testPathPatterns`).
- Playwright with `NX_DAEMON=false npx nx e2e pages-e2e`.

**Spec:** `docs/superpowers/specs/2026-11-29-line-kinds-mobile-design.md`

## Global Constraints
- A line's kind:
  - Labor: `price === null`, a labor charge set, `qty` 1.
  - Part: `labor === null`, a price set (0 allowed), a quantity.
  - Never save a line with both price and labor null.
- Splitting a combined line (price and labor both set) gives a Part row `{desc, qty, price, labor:null, code}` followed by a Labor row `{desc, qty:1, price:null, labor, code:''}`. The new row has id 0. Totals (parts = Σ qty×price, labor = Σ labor) must be identical before and after.
- The money rules are unchanged: supplies = min(2000, round half-up(5% × (parts + labor))), and tax = round half-up(6% × (parts + supplies)).
- Inputs on both pages:
  - font-size ≥ 16px;
  - height ≥ 44px;
  - under 600px wide, a line's fields stack at full width;
  - money uses `inputmode="decimal"`, quantity uses `inputmode="decimal"` too, because qty can be fractional.
- No visible "InvoMax" text anywhere in `web/admin.html`, `web/tech.html` or `apps/admin-app/src`. Old bills are labeled **"Old bills"**. Identifiers, settings keys, API paths and comments may keep the name.
- `shop.py` and `tickets.py` are unchanged.
- No CDN or new runtime dependency.
- No customer data in git or tests. Use JANE DOE, (555)010-0000, XKS-4827 and invoices 9000001+.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never push. Never commit `.superpowers` files.
- Each task ends green in `shop-web/`: `NX_DAEMON=false npx nx run-many -t test lint typecheck` and `NX_DAEMON=false npx nx e2e pages-e2e`.

## Review Focus
1. **An open ticket with old combined lines is opened, then saved.** The totals, the tax at Approve & print and the bill amounts are unchanged, and no line is lost or doubled. This includes a mechanic's phone and the desk editing the same ticket (Tasks 1 and 2).
2. **A suggestion picked on a Labor line** fills only the labor charge. On a Part line it fills only the price, never both (Tasks 1 and 2).
3. **An iPhone-size viewport (375×812).** Tapping any box doesn't zoom: font ≥ 16px. Nothing overflows sideways (Task 3 e2e).
4. **Make and model on a phone.** The list can be filtered by touch, keyboard Enter picks a model, and a make not on the list is kept (Task 3).
5. **A 24-line bill with the real-length shop header and the logo** prints 2 sheets in total for its 2 copies, never 3 or 4. A 1-line bill also prints 2 sheets (Task 4).

---

### Task 1: Desk page lines are Labor or Part

**Files:** modify `web/admin.html`; test in `apps/pages-e2e/src/` (a new `lines.spec.ts`, or the existing admin specs).

**Interfaces:**
- Produces two pure helpers in admin.html, which Task 2 copies into tech.html:
  - `lineKind(ln) -> "labor" | "part"`;
  - `splitLines(lines) -> lines`, which splits combined lines as the Global Constraints say.

- [ ] **Step 1: Write the failing e2e tests.**
  - **Add labor** and **Add part** buttons exist, and "Add line" does not.
  - A Labor row shows Description and Labor boxes, with no Qty or Price box, and a visible `LABOR` tag.
  - A Part row shows Description, Qty and Price boxes and a line total, with no Labor box, and a `PART` tag.
  - Picking a parts-list suggestion on a Labor row fills only the labor charge. On a Part row it fills only the price.
  - Combined lines are split: a ticket created through the API with `{desc:"TEST PADS", qty:1, price:"100.00", labor:"50.00"}` shows as a Part row and a Labor row. The Parts, Labor and Total figures match the server's totals before and after Save. After Save, the stored ticket has two lines.
  - A row left with an empty charge shows the existing field error, and nothing is saved.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement it in admin.html.**
  - Use the existing `lineRow`, `recalc`, `lineCents` and suggestion code, and keep the existing save path.
  - `recalc` must still round each line the way the server does.
- [ ] **Step 4: Run them and see them pass,** together with the full suites.
- [ ] **Step 5: Commit** with the message `feat(admin): lines are Labor or Part, chosen first`.

### Task 2: Phone page matches

**Files:** modify `web/tech.html`; test in the pages-e2e tech specs.

**Interfaces:** consumes Task 1's `lineKind` and `splitLines`. Copy them into tech.html; the pages share no module.

- [ ] **Step 1: Write the failing tests.**
  - The Add part form has no Labor box.
  - The Add labor form has no Qty or Price box.
  - A suggestion fills only the matching price.
  - A ticket with a combined line shows two lines, Part then Labor.
  - Editing one of those lines and saving stores two lines, and the totals are unchanged.
  - A mechanic still never sees deposits or bill buttons.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement it.**
- [ ] **Step 4: Run them and see them pass,** with the full suites.
- [ ] **Step 5: Commit** with the message `feat(tech): part and labor forms match the desk`.

### Task 3: Phone-friendly boxes, and make/model search

**Files:** modify `web/admin.html` and `web/tech.html` (CSS and the make/model fields); test in pages-e2e with a mobile viewport project or `page.setViewportSize({width:375,height:812})`.

- [ ] **Step 1: Write the failing tests.**
  - At 375×812, every visible `input`, `select` and `textarea` on the desk ticket form and the phone line form has a computed font-size ≥ 16px and a height ≥ 44px. `document.documentElement.scrollWidth <= 375`.
  - Make is a combobox (`role="combobox"`, `aria-expanded`, a `role="listbox"` of options). Typing "hon" lists HONDA. Tapping HONDA sets it.
  - Model then lists only HONDA's models. With year 1995 it lists only models built that year.
  - ArrowDown and Enter pick a model.
  - Escape closes the list.
  - A typed make that isn't listed ("TESTMAKE") is kept on Save.
  - Axe finds no serious violations on the open combobox.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement it.**
  - Write one small combobox in each page, using the existing `vehicles.json` loading (`CARS`) and no library.
  - Remove the `<datalist>`s.
- [ ] **Step 4: Run them and see them pass,** with the full suites.
- [ ] **Step 5: Commit** with the message `feat(pages): phone-size boxes; searchable make and model`.

### Task 4: One page per copy, and no InvoMax wording

**Files:**
- `apps/admin-app/src/print/paginate.ts`, `BillPrint.tsx` and `print.css`, with their tests.
- The print e2e (the PDF page count).
- The visible strings in `web/admin.html`, `web/tech.html` and `apps/admin-app/src/**` (bills, jobs), with the tests that assert them.

- [ ] **Step 1: Write the failing tests.**
  - **Page count.** The print-page PDF of a bill with 1, 10, 20 and 24 lines is exactly 2 pages: 2 copies × 1 sheet. Use the real-length shop strings from the design (JAPANESE AUTO SERVICE; 3413 WILSON BLVD / ARLINGTON, VA 22201; (703) 522-3100; M-F 8.00 AM TO 6.00 PM) and a logo file present.
  - **Overflow.** A bill whose lines need more than one sheet uses 2 sheets per copy, with the totals on the last page.
  - **Find the cause first.** If any of these already pass, find out how a short bill reaches 2 sheets today: spare blank rows, a header at full scale, the logo, margins or the browser's print scaling. Pin that case in a test before you change anything.
  - **Wording.** A test scans the built pages' visible text, or the source strings, for /invomax/i outside identifiers and comments, and expects none. Old bills are labeled "Old bills" in Bill history.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement it.**
  - Spare blank rows are dropped or shrunk before a page is added.
  - Keep the 24-line capacity and the aligned rows.
  - Reword the visible strings.
- [ ] **Step 4: Run them and see them pass,** with the full suites.
- [ ] **Step 5: Commit** with the message `fix(print): one sheet per copy when it fits; pages don't name the old program`.
