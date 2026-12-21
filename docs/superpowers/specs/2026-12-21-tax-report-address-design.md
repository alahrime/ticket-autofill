# Monthly Tax Gross Income report, and customer address — design

**Approved by the owner 2026-12-21** ("go ahead with these screenshots": InvoMax's Sales Journal, November 2026).

## Why
The shop files tax each month from InvoMax's Sales Journal. Our app needs its own, one row per bill.

## Report
- A third big header button, "+ Monthly Tax Gross Income", on the desk and the admin app -> `/tax-report` (admins only).
- From / To date pickers; the preview follows as they change (no Show button). Opens on this month; This month / Last month
  shortcuts; any range. The range lives in the URL. From after To, or a half-typed year, says so and loads nothing.
- A white sheet, as printed: totals (gross with tax, gross before tax, taxable, non-taxable, parts, labor, shop supplies,
  sales tax), a parts/labor/supplies/tax bar, month subtotals when the range touches 2+ months, then one row per bill:
  Date, Invoice, Customer, Gross, Non-taxable, Taxable, Sales tax, Parts, Supplies, Labor; every other row shaded.
- Colours: parts teal, labor amber (as on tickets), supplies violet, tax rose. Letter portrait; headings repeat per page.
- Not included (InvoMax has them): cash drawer, cards, payables, cost and profit. We keep no data for them.

## Data
- InvoMax bills still in InvoMax, our bills (amounts from `invoice_finals`, date and customer from the latest snapshot),
  and typed finals whose number is not an InvoMax bill already counted. Cents are summed; the page adds up what it shows.
- **Taxable** = parts + supplies. When the tax charged is more than 2 cents off that, it is tax / rate instead (part of the
  bill was not taxed, e.g. 8003038). No tax: 0. Non-taxable = gross before tax - taxable.
- **Possible duplicates:** an InvoMax bill with the plate of one of ours dated within 7 days is flagged, with a "Leave
  out" checkbox. Nothing is left out by default; what is left out is kept in the URL (`out`) and printed on the sheet.
- InvoMax reused numbers we issued, so rows are keyed `im<no>` / `t<ticket>`, and InvoMax rows are marked.

## Address
- Optional street, city, state, zip on the desk ticket (capitals), never required. Admin only: phones don't get it.
- Printed under the customer's name when there is one; nothing when blank. Kept in the bill's snapshot, so issued bills
  don't change until "Save & reprint". "New bill for this customer" fills it when InvoMax's address splits cleanly.

## Approaches
1. **One endpoint with rows, totals added on the page (picked):** leaving a bill out is instant, one source for both.
2. Server totals plus rows: two sums to keep equal.
3. Merge the unmerged `sales-report` branch: totals only, no rows. Its date handling and November check are reused.
