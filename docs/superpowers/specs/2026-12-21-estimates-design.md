# Estimates: design

**Status:** approved by the owner 2026-12-21, with the printed wording "This is an estimate".

## Why
Give a customer a written price before any work. Until they agree it is not income, so it must stay out of
Bill history, search and the Monthly Tax Gross Income report. When they agree it becomes one of our bills.

## What the owner decided
- A "+ Estimate" button beside the other top menu items; the form is essentially the bill's.
- Estimates print. They are left out of search and the monthly report until approved and turned into a bill.
- Items can be added when it is turned into a bill.
- A yes from the customer makes it a bill directly (not a job on the board), with a note that it was an estimate.

## What the desk sees
- **"+ Estimate"** (desk and admin app headers) opens the blank form at once (owner, 2026-12-21).
- **Saved estimates** (a link on that form, and in the menu): the open ones, newest first: number, date, customer,
  phone, vehicle, total. A box filters by name, phone, plate or number.
- **The form:** the ticket's customer, vehicle and line fields. Technician optional. No deposits yet.
  Buttons: Save, Save & print, Customer approved, Delete. It can be changed and printed again any time.
- **The number** is E- and the ticket's own id (E-1042). It uses up no invoice number.
- **Printout:** the bill's layout, two copies, same supplies and tax math. Headed ESTIMATE, "This is an estimate" (the owner's wording),
  its date (the day it was made), the total, and a line for the customer to sign that they approve the work.
  The bill's acceptance of charges, storage fee and balance due are not on it.
- **Customer approved:** the same form then also asks for the technician and takes deposits and more lines.
  Nothing is saved as billed until "Approve & print"; "Back to estimate" leaves it one.
- **Approve & print** makes a normal bill: the next invoice number, dated that day, in Bill history and that
  month's tax report from then on. Later items go through Fix bill, as today.
- **The note:** "Previously estimate E-1042, 12/21/26" on the printed bill, and in Bill history's detail.
  Reprints and fixes keep it.
- **Customer says no:** Delete. It goes to Deleted, can be restored, and is removed for good after 14 days,
  as unfinished tickets are. An estimate left alone never expires.

## Rules
- Desk only: technicians' phones never list or open an estimate. It is never on the board.
- An estimate reaches a bill only through Approve & print, in one step with taking the number: a failure leaves
  it an estimate. Pressing it twice gives one bill.
- Deleting a bill that came from an estimate puts it in Approved on the board, as for every deleted bill.

## Not included
Emailing or texting estimates, expiry dates, online signatures, keeping each printed version of an estimate.

## Approaches
1. **An estimate is a ticket with its own status, "estimate" (used):** reuses the form, line rules, printing and
   billing. Bill history and the tax report read only filled tickets, so it is left out by construction.
2. A separate estimates table: fully apart, but the form, rules and printing would exist twice.
3. A bill marked "estimate": would use up invoice numbers, and every report would have to remember to skip it.

On a yes: **straight to a bill (picked by the owner)**, or onto the board first (income counted only once the work
is done). Trade-off accepted: it counts in the month it is billed, even if the work is done later.

## Builder's calls
- `estimate` joins the ticket statuses; the only way out is billing or delete. Approve accepts it besides the others.
- The note is stored on the ticket and in the bill's snapshot; bills issued before this are unchanged.
- Tests: the API (statuses, phones, search, tax report, billing, delete/restore, purge) and a browser run of
  make, print, approve with an added line, and find the bill in Bill history and the tax report.
