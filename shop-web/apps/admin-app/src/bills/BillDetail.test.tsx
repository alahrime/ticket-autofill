import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Bill } from '@shop/api-client';
import { BILL, type Call, callsTo, mockFetch, renderWithClient } from '../test-utils';
import { BillDetail } from './BillDetail';

afterEach(() => vi.unstubAllGlobals());

/** The API holding `bill` at its key (and at t<ticket>); POSTs answer with `after` (else 409 when it says so). */
function api(bill: Bill, post: (url: string, body: unknown) => [number, unknown] = () => [200, bill]): Call[] {
  return mockFetch((method, url, body) => {
    if (method === 'GET' && (url === `/api/invoices/${bill.key}` || url === `/api/invoices/t${bill.before?.ticket_id}`))
      return [200, bill];
    if (method === 'POST') return post(url, body);
    return undefined;
  });
}

const show = (bill: Bill, onKeyChange = vi.fn()) => renderWithClient(<BillDetail billKey={bill.key} onKeyChange={onKeyChange} />);

const TICKET_ONLY: Bill = {
  ...BILL,
  key: 't14',
  before: { ...(BILL.before as NonNullable<Bill['before']>), ticket_id: 14 },
  after: null,
  link: null,
  difference: null,
};

const OURS: Bill = {
  ...BILL,
  key: 't12',
  after: { ...(BILL.after as NonNullable<Bill['after']>), invoice_no: '9000010', source: 'ours' },
  link: { source: 'ours', linked_by: 'admin#1', linked_at: '2026-11-23T14:22:05', version: 2 },
  difference: 0,
  own: { invoice_no: '9000010', revisions: 1, revised_at: null, revised_by: null, history: [], estimate: null },
};

describe('BillDetail', () => {
  it('shows both sides, each with its lines and totals', async () => {
    api(BILL);
    show(BILL);
    const ours = await screen.findByRole('region', { name: 'Our ticket' });
    expect(ours).toHaveTextContent('Ticket #12');
    expect(ours).toHaveTextContent('BRAKE PADS');
    expect(within(ours).getByText('Subtotal').nextElementSibling).toHaveTextContent('$150.00');
    const theirs = screen.getByRole('region', { name: 'Old bills' });
    expect(theirs).toHaveTextContent('REPLACE FRONT PADS');
    expect(theirs).toHaveTextContent('Bill #9000001');
    expect(within(theirs).getByText('Supplies').nextElementSibling).toHaveTextContent('$10.50');
    expect(within(theirs).getByText('Tax').nextElementSibling).toHaveTextContent('$7.83');
    expect(within(theirs).getByText('Total').nextElementSibling).toHaveTextContent('$228.33');
    expect(screen.getByText(/Jane Testcase/)).toBeInTheDocument();
    expect(screen.getByText(/Linked automatically/)).toBeInTheDocument();
  });

  it('says how far our subtotal is off, and nothing when it matches', async () => {
    api(BILL);
    const { unmount } = show(BILL);
    expect(await screen.findByText(/Our subtotal differs by \$60\.00/)).toBeInTheDocument();
    unmount();
    const same = { ...BILL, difference: 0 };
    api(same);
    show(same);
    await screen.findByRole('region', { name: 'Our ticket' });
    expect(screen.queryByText(/differs by/)).not.toBeInTheDocument();
  });

  it('"No old bill yet" without a bill, "No ticket" without a ticket', async () => {
    api(TICKET_ONLY);
    const { unmount } = show(TICKET_ONLY);
    expect(await screen.findByText('No old bill yet')).toBeInTheDocument();
    unmount();
    const billOnly: Bill = { ...BILL, before: null, link: null, difference: null };
    api(billOnly);
    show(billOnly);
    expect(await screen.findByText('No ticket')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Unlink' })).not.toBeInTheDocument(); // nothing of ours to change
  });

  it('"New bill for this customer" opens the desk with the row key, for an InvoMax bill and a ticket alike', async () => {
    api(BILL);
    const { unmount } = show(BILL);
    expect(await screen.findByRole('link', { name: 'New bill for this customer' })).toHaveAttribute('href', '/admin#new-from=im9000001');
    unmount();
    api(TICKET_ONLY);
    show(TICKET_ONLY);
    expect(await screen.findByRole('link', { name: 'New bill for this customer' })).toHaveAttribute('href', '/admin#new-from=t14');
  });

  it('our bill: Reprint and Fix bill links, no link changes, no revised note with one revision', async () => {
    api(OURS);
    show(OURS);
    const reprint = await screen.findByRole('link', { name: 'Reprint' });
    expect(reprint).toHaveAttribute('href', '/bills/9000010/print');
    expect(screen.getByRole('link', { name: 'Fix bill' })).toHaveAttribute('href', '/admin#fix=9000010');
    expect(screen.getByRole('region', { name: 'Our bill' })).toHaveTextContent('Bill #9000010');
    expect(screen.queryByText(/Revised/)).not.toBeInTheDocument();
    for (const name of ['Unlink', 'Type the final bill']) expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Link by bill number')).not.toBeInTheDocument();
  });

  it('our bill with no saved copy says so: no Reprint, no link controls', async () => {
    const lost: Bill = { ...OURS, own: { invoice_no: '9000010', revisions: 0, revised_at: null, revised_by: null, history: [], estimate: null } };
    api(lost);
    show(lost);
    expect(await screen.findByText("This bill's saved copy is missing; it can't be reprinted.")).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Reprint' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Unlink' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Link by bill number')).not.toBeInTheDocument();
    // even if own were missing, an ours final never offers the link controls
    const bare: Bill = { ...lost, own: null };
    api(bare);
    show(bare);
    await screen.findAllByRole('region', { name: 'Our bill' });
    expect(screen.queryByRole('button', { name: 'Type the final bill' })).not.toBeInTheDocument();
  });

  it('our bill fixed: says when and by whom, and lists the earlier revisions to view or print', async () => {
    const history = [
      { revision: 1, at: '2026-11-23T14:22:05', by: 'admin#1' },
      { revision: 2, at: '2026-11-24T09:05:00', by: 'admin#2' },
      { revision: 3, at: '2026-11-25T10:30:00', by: 'admin#1' },
    ];
    const fixed: Bill = {
      ...OURS,
      own: { invoice_no: '9000010', revisions: 3, revised_at: '2026-11-25T10:30:00', revised_by: 'admin#1', history, estimate: null },
    };
    api(fixed);
    show(fixed);
    expect(await screen.findByText('Revised 2026-11-25 by admin#1')).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'Earlier revisions' });
    const items = within(list).getAllByRole('listitem');
    expect(items.map((li) => li.firstChild?.textContent)).toEqual([
      'Revision 1: 2026-11-23 14:22 by admin#1 (the original)',
      'Revision 2: 2026-11-24 09:05 by admin#2',
    ]);
    const first = within(items[0] as HTMLElement);
    expect(first.getByRole('link', { name: 'View revision 1' })).toHaveAttribute('href', '/bills/9000010/print?rev=1&noprint=1');
    expect(first.getByRole('link', { name: 'Print revision 1' })).toHaveAttribute('href', '/bills/9000010/print?rev=1');
    expect(screen.getByRole('link', { name: 'Reprint' })).toHaveAttribute('href', '/bills/9000010/print'); // the latest
  });

  it('our bill never fixed lists no earlier revisions', async () => {
    const once: Bill = { ...OURS, own: { ...(OURS.own as NonNullable<Bill['own']>), history: [{ revision: 1, at: '2026-11-23T14:22:05', by: 'admin#1' }] } };
    api(once);
    show(once);
    await screen.findByRole('link', { name: 'Reprint' });
    expect(screen.queryByRole('list', { name: 'Earlier revisions' })).not.toBeInTheDocument();
  });

  it('an old bill has no Reprint or Fix bill', async () => {
    api(BILL);
    show(BILL);
    await screen.findByRole('region', { name: 'Our ticket' });
    expect(screen.queryByRole('link', { name: 'Reprint' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Fix bill' })).not.toBeInTheDocument();
  });

  describe('Delete bill', () => {
    type Opts = {
      /** The DELETE's answer (a promise: answered when it settles). */
      del?: () => [number, unknown] | Promise<[number, unknown]>;
      /** GET /api/tickets/12's answer, likewise. */
      ticket?: () => [number, unknown] | Promise<[number, unknown]>;
      /** The upkeep status's ownBilling, asked on each GET. */
      own?: () => boolean;
      bill?: Bill;
    };
    /** `bill` (OURS) in the API, its ticket (#12) at version 5, own billing on, and the DELETE answered with `del`. */
    function oursApi({
      del = () => [200, { ticket: { id: 12, status: 'approved', version: 6 } }],
      ticket = () => [200, { id: 12, status: 'filled', version: 5 }],
      own = () => true,
      bill = OURS,
    }: Opts = {}): Call[] {
      return mockFetch((method, url) => {
        if (method === 'GET' && url === '/api/invoices/t12') return [200, bill];
        if (method === 'GET' && url === '/api/tickets/12') return ticket();
        if (method === 'GET' && url === '/api/upkeep/status') return [200, { ownBilling: own() }];
        if (method === 'DELETE' && url === '/api/own-bills/9000010') return del();
        return undefined;
      });
    }
    const deletes = (calls: Call[]) => callsTo(calls, 'DELETE', '/api/own-bills/9000010');
    /** An answer held until release() is called. */
    function held(answer: [number, unknown]): { wait: () => Promise<[number, unknown]>; release(): void } {
      let release = (): void => undefined;
      const p = new Promise<[number, unknown]>((ok) => (release = () => ok(answer)));
      return { wait: () => p, release: () => release() };
    }
    /** Opens the box and waits for Delete to be enabled (the ticket's version is in). */
    async function openBox(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
      await user.click(await screen.findByRole('button', { name: 'Delete bill' }));
      const box = screen.getByRole('alertdialog');
      await waitFor(() => expect(within(box).getByRole('button', { name: 'Delete' })).toBeEnabled());
      return box;
    }

    it('our bill has Delete bill; an old bill has none', async () => {
      oursApi();
      const { unmount } = show(OURS);
      expect(await screen.findByRole('button', { name: 'Delete bill' })).toBeInTheDocument();
      unmount();
      api(BILL);
      show(BILL);
      await screen.findByRole('region', { name: 'Our ticket' });
      expect(screen.queryByRole('button', { name: 'Delete bill' })).not.toBeInTheDocument();
    });

    it('no Delete bill while own billing is off', async () => {
      const calls = oursApi({ own: () => false });
      show(OURS);
      await screen.findByRole('link', { name: 'Reprint' });
      await waitFor(() => expect(callsTo(calls, 'GET', '/api/upkeep/status')).toHaveLength(1));
      expect(screen.queryByRole('button', { name: 'Delete bill' })).not.toBeInTheDocument();
    });

    it('asks first: the number, the customer, the total and a reason of at most 200; Cancel does nothing', async () => {
      const user = userEvent.setup();
      const calls = oursApi();
      show(OURS);
      const box = await openBox(user);
      expect(box).toHaveAccessibleName('Delete bill #9000010?');
      expect(box).toHaveTextContent('Jane Testcase');
      expect(box).toHaveTextContent('$228.33');
      expect(within(box).getByLabelText('Reason (optional)')).toHaveAttribute('maxLength', '200');
      expect(within(box).getByRole('button', { name: 'Cancel' })).toHaveFocus();
      await user.click(within(box).getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      expect(deletes(calls)).toHaveLength(0);
      expect(screen.getByRole('button', { name: 'Delete bill' })).toHaveFocus();
      await user.click(screen.getByRole('button', { name: 'Delete bill' }));
      await user.keyboard('{Escape}'); // Escape is Cancel too
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      expect(deletes(calls)).toHaveLength(0);
    });

    it('no bill total known: no total in the box (never $0.00)', async () => {
      const user = userEvent.setup();
      oursApi({ bill: { ...OURS, after: null } });
      show({ ...OURS, after: null });
      await user.click(await screen.findByRole('button', { name: 'Delete bill' }));
      const box = screen.getByRole('alertdialog');
      expect(box).toHaveTextContent('Jane Testcase.');
      expect(box).not.toHaveTextContent('$');
    });

    it('Delete is disabled until the ticket version is in', async () => {
      const user = userEvent.setup();
      const ticket = held([200, { id: 12, status: 'filled', version: 5 }]);
      const calls = oursApi({ ticket: ticket.wait });
      show(OURS);
      await user.click(await screen.findByRole('button', { name: 'Delete bill' }));
      await waitFor(() => expect(callsTo(calls, 'GET', '/api/tickets/12')).toHaveLength(1));
      const del = within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' });
      expect(del).toBeDisabled();
      await user.click(del);
      expect(deletes(calls)).toHaveLength(0);
      ticket.release();
      await waitFor(() => expect(del).toBeEnabled());
    });

    it("Delete sends the ticket's version and the trimmed reason, then says it is deleted", async () => {
      const user = userEvent.setup();
      const onDeleted = vi.fn();
      const calls = oursApi();
      renderWithClient(<BillDetail billKey="t12" onDeleted={onDeleted} />);
      const box = await openBox(user);
      await user.type(within(box).getByLabelText('Reason (optional)'), '  no sale  ');
      await user.click(within(box).getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(deletes(calls)).toHaveLength(1));
      expect(deletes(calls)[0]?.body).toEqual({ version: 5, reason: 'no sale' });
      await waitFor(() => expect(onDeleted).toHaveBeenCalledWith('9000010'));
    });

    it('no reason: none is sent', async () => {
      const user = userEvent.setup();
      const calls = oursApi();
      show(OURS);
      const box = await openBox(user);
      await user.type(within(box).getByLabelText('Reason (optional)'), '   ');
      await user.click(within(box).getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(deletes(calls)).toHaveLength(1));
      expect(deletes(calls)[0]?.body).toEqual({ version: 5 });
    });

    it('a double tap sends one DELETE', async () => {
      const user = userEvent.setup();
      const answer = held([200, { ticket: { id: 12, status: 'approved', version: 6 } }]);
      const calls = oursApi({ del: answer.wait });
      show(OURS);
      const box = await openBox(user);
      const del = within(box).getByRole('button', { name: 'Delete' });
      act(() => {
        // two taps before React draws again: isPending isn't set yet
        del.click();
        del.click();
      });
      answer.release();
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      expect(deletes(calls)).toHaveLength(1);
    });

    it('while the DELETE is on its way, Cancel is off and Escape does nothing', async () => {
      const user = userEvent.setup();
      const answer = held([409, { error: 'changed on another device', ticket: { id: 12, version: 7 } }]);
      const calls = oursApi({ del: answer.wait });
      show(OURS);
      const box = await openBox(user);
      await user.click(within(box).getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(deletes(calls)).toHaveLength(1));
      expect(within(box).getByRole('button', { name: 'Cancel' })).toBeDisabled();
      await user.keyboard('{Escape}');
      expect(screen.getByRole('alertdialog')).toBeInTheDocument();
      answer.release();
      expect(await within(box).findByRole('alert')).toHaveTextContent('changed on another device');
      await waitFor(() => expect(within(box).getByRole('button', { name: 'Cancel' })).toBeEnabled());
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });

    it('a bill already deleted (404) says so; the box closes and the bill buttons go', async () => {
      const user = userEvent.setup();
      const onDeleted = vi.fn();
      oursApi({ del: () => [404, { error: 'no such bill' }] });
      renderWithClient(<BillDetail billKey="t12" onDeleted={onDeleted} />);
      const box = await openBox(user);
      await user.click(within(box).getByRole('button', { name: 'Delete' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('This bill was deleted.');
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      for (const name of ['Reprint', 'Fix bill']) expect(screen.queryByRole('link', { name })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Delete bill' })).not.toBeInTheDocument();
      expect(onDeleted).not.toHaveBeenCalled();
    });

    it('a 404 because own billing went off: not "deleted", and Delete bill goes', async () => {
      const user = userEvent.setup();
      let on = true;
      oursApi({ del: () => ((on = false), [404, { error: 'not found' }]), own: () => on });
      show(OURS);
      const box = await openBox(user);
      await user.click(within(box).getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Delete bill' })).not.toBeInTheDocument());
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      expect(screen.queryByText('This bill was deleted.')).not.toBeInTheDocument();
    });

    it('a stale version (409) says so in the box', async () => {
      const user = userEvent.setup();
      oursApi({ del: () => [409, { error: 'changed on another device', ticket: { id: 12, version: 7 } }] });
      show(OURS);
      const box = await openBox(user);
      await user.click(within(box).getByRole('button', { name: 'Delete' }));
      expect(await within(box).findByRole('alert')).toHaveTextContent('changed on another device');
    });
  });

  it('marks an old bill that is no longer there', async () => {
    const gone: Bill = { ...BILL, after: { ...(BILL.after as NonNullable<Bill['after']>), gone: true } };
    api(gone);
    show(gone);
    expect(await screen.findByText('Removed from the old bills')).toBeInTheDocument();
  });

  it('Unlink sends the link version and shows the bill that comes back', async () => {
    const user = userEvent.setup();
    const onKeyChange = vi.fn();
    const calls = api(BILL, () => [200, TICKET_ONLY]);
    show(BILL, onKeyChange);
    await user.click(await screen.findByRole('button', { name: 'Unlink' }));
    await waitFor(() => expect(callsTo(calls, 'POST', '/api/invoices/t12/unlink')).toHaveLength(1));
    expect(callsTo(calls, 'POST', '/api/invoices/t12/unlink')[0]?.body).toEqual({ version: 3 });
    await waitFor(() => expect(onKeyChange).toHaveBeenCalledWith('t14'));
  });

  it('a 409 shows "changed on another device" and fetches the bill again', async () => {
    const user = userEvent.setup();
    const calls = api(BILL, () => [409, { error: 'changed on another device' }]);
    show(BILL);
    await user.click(await screen.findByRole('button', { name: 'Unlink' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('changed on another device');
    await waitFor(() => expect(callsTo(calls, 'GET', '/api/invoices/im9000001').length).toBeGreaterThan(1));
  });

  it('links a ticket by bill number, with null for no link yet', async () => {
    const user = userEvent.setup();
    const calls = api(TICKET_ONLY);
    show(TICKET_ONLY);
    const box = await screen.findByLabelText('Link by bill number');
    await user.type(box, '9000009');
    await user.click(screen.getByRole('button', { name: 'Link bill' }));
    await waitFor(() => expect(callsTo(calls, 'POST', '/api/invoices/t14/link')).toHaveLength(1));
    expect(callsTo(calls, 'POST', '/api/invoices/t14/link')[0]?.body).toEqual({ invoice_no: '9000009', version: null });
  });

  it('refuses a bill number that is not 1 to 7 digits, without asking the server', async () => {
    const user = userEvent.setup();
    const calls = api(TICKET_ONLY);
    show(TICKET_ONLY);
    await user.type(await screen.findByLabelText('Link by bill number'), '12a');
    await user.click(screen.getByRole('button', { name: 'Link bill' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('1 to 7 digits');
    expect(callsTo(calls, 'POST', '/api/invoices/t14/link')).toHaveLength(0);
  });

  it('types the final bill and posts it to /final', async () => {
    const user = userEvent.setup();
    const calls = api(TICKET_ONLY);
    show(TICKET_ONLY);
    await user.click(await screen.findByRole('button', { name: 'Type the final bill' }));
    const form = screen.getByRole('form', { name: 'Type the final bill' });
    await user.type(within(form).getByLabelText(/Bill number/), '9000010');
    await user.type(within(form).getByLabelText('Parts'), '120');
    await user.type(within(form).getByLabelText('Labor'), '90');
    await user.type(within(form).getByLabelText('Supplies'), '10.50');
    await user.type(within(form).getByLabelText('Tax'), '7.83');
    await user.type(within(form).getByLabelText('Total'), '228.33');
    await user.click(within(form).getByRole('button', { name: 'Save final bill' }));
    await waitFor(() => expect(callsTo(calls, 'POST', '/api/invoices/t14/final')).toHaveLength(1));
    expect(callsTo(calls, 'POST', '/api/invoices/t14/final')[0]?.body).toEqual({
      invoice_no: '9000010',
      parts: 120,
      labor: 90,
      supplies: 10.5,
      tax: 7.83,
      total: 228.33,
      version: null,
    });
  });

  it('a typed total that is not the sum is refused before posting', async () => {
    const user = userEvent.setup();
    const calls = api(TICKET_ONLY);
    show(TICKET_ONLY);
    await user.click(await screen.findByRole('button', { name: 'Type the final bill' }));
    const form = screen.getByRole('form', { name: 'Type the final bill' });
    for (const [label, v] of [['Parts', '1'], ['Labor', '2'], ['Supplies', '0'], ['Tax', '0'], ['Total', '4']])
      await user.type(within(form).getByLabelText(label as string), v as string);
    await user.click(within(form).getByRole('button', { name: 'Save final bill' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent('Total must be parts + labor + supplies + tax ($3.00)');
    expect(callsTo(calls, 'POST', '/api/invoices/t14/final')).toHaveLength(0);
  });
});
