# Labor or Part lines, phone-friendly entry, make/model search, one-page bills: design

**Date:** 2026-11-29. **Status:** approved by the owner, 2026-11-29.

## Why
- **Lines:** each line row on the desk page has both a Part price box and a Labor box, so it's unclear what a line is. Tax applies only to parts (and supplies), so the kind matters. The owner wants to pick **Labor** or **Part** first, then type the description.
- **InvoMax:** the shop no longer uses InvoMax for new bills, and its name shouldn't appear in the pages.
- **Phones:** the small text boxes are hard to use on a phone.
- **Make/model:** the browser's built-in suggestion lists (`<datalist>`) are poor on phones.
- **Paper:** two copies are printed of every bill, so a copy that spills onto a second page wastes paper. Spare blank rows must never push a copy onto a second page.

## Decisions (owner, 2026-11-29)
1. **Every line is Labor or Part, chosen before typing (option B).** Nothing is added automatically: picking a part never adds its install labor.
   - **Labor line:** a description and a charge. It has no quantity (qty is 1) and `price` is null. It is not taxed.
   - **Part line:** a description, a quantity, a price each and the line total. `labor` is null. It is taxed.
   - Description suggestions come from the parts list and fill only the matching price: `part_price` on a Part line, `labor_price` on a Labor line.
   - Each row shows its kind clearly (a `LABOR` or `PART` tag, with its own color).
   - **The desk page** (`web/admin.html`): two buttons, **Add labor** and **Add part**, replace "Add line". In each row the box that doesn't apply is gone, not just empty.
   - **The mechanic page** (`web/tech.html`) already has Add part / Add labor, but its Part form also has a Labor box. Remove that box, so the two pages match. This is the designer's call, made so both pages work the same way.
   - **Old combined lines:** an open ticket with a line that has both a price and a labor charge is shown as two lines on the desk and phone pages, a Part line and then a Labor line with the same description. It is saved that way the next time the ticket is saved. Totals and tax don't change: parts are qty × price and labor is the labor, as before.
   - The server keeps accepting combined lines from older pages, and old tickets and bills stay readable. The bill print keeps its existing "Remove & Install" handling for any combined line still stored.
2. **No InvoMax wording** on the desk page, the mechanic page or the admin app (Bill history, Needs bill, typing a final, Job mapping).
   - The source label for old bills becomes **"Old bills"**, and other text is reworded to describe the action without naming the old program.
   - Code, settings keys (`invomaxDir`), API paths and the import keep their names. This is about visible text only.
3. **Phone-friendly boxes**, on the desk and mechanic pages:
   - text 16px or larger in every input, select and textarea, so iPhones don't zoom in;
   - boxes at least 44px tall;
   - on narrow screens (under about 600px), a line's boxes stack under each other at full width;
   - money boxes use `inputmode="decimal"` and quantity boxes the numeric keyboard.
4. **Searchable make and model dropdowns** replace the datalists on the desk page (and on the mechanic page, if it has the fields).
   - Typing filters the list. Model shows only the chosen make's models, and only that year's when a year is entered; the data is `vehicles.json`, as today.
   - It works with the keyboard and with touch, and has proper combobox accessibility.
   - It accepts a value that isn't on the list.
   - The list is made in the page, with no library from a CDN.
5. **One page per copy, whenever the lines fit.**
   - Spare blank rows shrink or are dropped before anything spills onto a second sheet.
   - A copy goes onto page 2 only when its lines really don't fit on one.
   - Test this with the real-length shop strings from settings (name, two address lines, phone and hours), the logo spot, and bills of 1, 10, 20, 24 and 25+ lines. Each copy must be exactly 1 sheet until the lines need more.

## Not changing
The money rules (supplies, 6% tax on parts + supplies, no tax on labor), invoice numbers, Approve & print, Fix bill, Delete bill and the data stored for bills already issued.

## Anti-goals
- A total or tax that changes for an existing ticket because of the split.
- A line saved with neither a price nor a labor charge.
- iPhone zoom-in when a box is tapped.
- A short bill printing a second sheet per copy.

## Constraints
- `shop.py` and `tickets.py` are unchanged; the parity guard stays green.
- No customer data in git or tests. Use JANE DOE, (555)010-0000, XKS-4827 and invoices 9000001+.
- No CDN.
- One implementer and two reviewers per task, then a final review.
- The live shop runs `main`, so build on a branch. It goes live only on the owner's yes.

## Approaches
- **The kind is chosen before typing, and the existing line shape is kept** (price xor labor) — picked. There's no data migration, old data stays readable, and the server needs no change to its money rules.
- **A new `kind` field on every line.** It is clearer in the data, but it touches `tickets.py` parity, the bill snapshots and the import. Declined: the price/labor nulls already say the kind.
