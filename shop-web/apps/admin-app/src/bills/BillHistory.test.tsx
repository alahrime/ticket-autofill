import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BILL, type Call, callsTo, mockFetch, renderWithClient, ROW } from '../test-utils';
import type { Bill, BillRow } from '@shop/api-client';
import { BillHistory } from './BillHistory';

const list = (rows = [ROW], total = rows.length, page = 1) => ({ rows, total, page, per_page: 50 });

let calls: Call[];
let rows = [ROW];
let total = 1;

beforeEach(() => {
  window.history.replaceState(null, '', '/bills');
  rows = [ROW];
  total = 1;
  calls = mockFetch((method, url) => {
    if (method !== 'GET') return undefined;
    if (url.startsWith('/api/invoices?') || url === '/api/invoices') {
      const page = Number(new URLSearchParams(url.split('?')[1] ?? '').get('page') ?? '1');
      return [200, list(rows, total, page)];
    }
    if (url === '/api/invoices/im9000001') return [200, BILL];
    if (url === '/api/needs-bill') return [200, { tickets: [] }];
    return undefined;
  });
});
afterEach(() => vi.unstubAllGlobals());

const invoiceCalls = (): string[] => callsTo(calls, 'GET', '/api/invoices').map((c) => c.url);

describe('BillHistory', () => {
  it('shows the results table with real headers', async () => {
    renderWithClient(<BillHistory />);
    const table = await screen.findByRole('table', { name: /bills/i });
    const headers = within(table).getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers).toEqual(['Date', 'Invoice', 'Name', 'Vehicle', 'Plate', 'Total']);
    const row = await within(table).findByRole('row', { name: /9000001/ });
    expect(row).toHaveTextContent('2026-11-20');
    expect(row).toHaveTextContent('JANE TESTCASE');
    expect(row).toHaveTextContent('2019 CADILLAC XT5');
    expect(row).toHaveTextContent('XKS-4827');
    expect(row).toHaveTextContent('$228.33');
  });

  it('puts the filters in the URL and in the request', async () => {
    const user = userEvent.setup();
    renderWithClient(<BillHistory />);
    await screen.findByRole('row', { name: /9000001/ });
    await user.type(screen.getByLabelText('Tag'), 'XKS-4827');
    await user.type(screen.getByLabelText('Name'), 'jane');
    await user.type(screen.getByLabelText('Phone'), '555');
    await user.type(screen.getByLabelText('VIN'), '1TEST');
    await user.type(screen.getByLabelText('From'), '2026-11-01');
    await user.type(screen.getByLabelText('To'), '2026-11-30');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    const want = 'tag=XKS-4827&name=jane&phone=555&vin=1TEST&from=2026-11-01&to=2026-11-30';
    await waitFor(() => expect(window.location.search).toBe(`?${want}`));
    await waitFor(() => expect(invoiceCalls()).toContain(`/api/invoices?${want}`));
  });

  it('the invoice number bar searches on its own: it drops the other filters, and their Search drops it', async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, '', '/bills?tag=xks&page=2');
    renderWithClient(<BillHistory />);
    await screen.findByRole('row', { name: /9000001/ });
    const box = screen.getByRole('searchbox', { name: 'Invoice #' });
    await user.type(box, ' 9000001 ');
    await user.click(screen.getByRole('button', { name: 'Find' }));
    await waitFor(() => expect(window.location.search).toBe('?invoice=9000001'));
    await waitFor(() => expect(invoiceCalls()).toContain('/api/invoices?invoice=9000001'));
    expect(screen.getByLabelText('Tag')).toHaveValue('');

    await user.type(screen.getByLabelText('Name'), 'jane');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(window.location.search).toBe('?name=jane'));
    expect(box).toHaveValue('');
  });

  it('starts from the invoice number in the URL; Enter finds; Clear empties it', async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, '', '/bills?invoice=900');
    renderWithClient(<BillHistory />);
    const box = screen.getByRole('searchbox', { name: 'Invoice #' });
    expect(box).toHaveValue('900');
    await waitFor(() => expect(invoiceCalls()).toContain('/api/invoices?invoice=900'));
    await user.clear(box);
    await user.type(box, '9000002{Enter}');
    await waitFor(() => expect(window.location.search).toBe('?invoice=9000002'));
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(box).toHaveValue('');
  });

  it('starts from the filters in the URL', async () => {
    window.history.replaceState(null, '', '/bills?tag=xks&page=2');
    renderWithClient(<BillHistory />);
    expect(screen.getByLabelText('Tag')).toHaveValue('xks');
    await waitFor(() => expect(invoiceCalls()).toContain('/api/invoices?tag=xks&page=2'));
  });

  it('says the VIN filter searches our tickets only', () => {
    renderWithClient(<BillHistory />);
    expect(screen.getByLabelText('VIN')).toHaveAccessibleDescription(/our tickets only/i);
  });

  it('clears the filters', async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, '', '/bills?tag=xks&name=jane');
    renderWithClient(<BillHistory />);
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(screen.getByLabelText('Tag')).toHaveValue('');
  });

  it('shows "No bills match" for an empty result', async () => {
    rows = [];
    total = 0;
    renderWithClient(<BillHistory />);
    expect(await screen.findByText(/No bills match/)).toBeInTheDocument();
  });

  it('pages with Previous and Next, keeping the filters', async () => {
    const user = userEvent.setup();
    total = 120;
    window.history.replaceState(null, '', '/bills?tag=xks');
    renderWithClient(<BillHistory />);
    await screen.findByText(/Page 1 of 3/);
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(window.location.search).toBe('?tag=xks&page=2'));
    await screen.findByText(/Page 2 of 3/);
    expect(invoiceCalls()).toContain('/api/invoices?tag=xks&page=2');
    await user.click(screen.getByRole('button', { name: 'Previous' }));
    await waitFor(() => expect(window.location.search).toBe('?tag=xks'));
  });

  it('a new search goes back to page 1', async () => {
    const user = userEvent.setup();
    total = 120;
    window.history.replaceState(null, '', '/bills?page=3');
    renderWithClient(<BillHistory />);
    await user.type(screen.getByLabelText('Name'), 'jane');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(window.location.search).toBe('?name=jane'));
  });

  it('opens a row in the detail, by click or keyboard, and keeps it in the URL', async () => {
    const user = userEvent.setup();
    renderWithClient(<BillHistory />);
    const open = await screen.findByRole('button', { name: 'Open bill 9000001' });
    open.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(window.location.search).toBe('?open=im9000001'));
    const detail = await screen.findByRole('region', { name: /Old bill #9000001/ });
    expect(within(detail).getByRole('heading', { name: 'Our ticket' })).toBeInTheDocument();
    expect(callsTo(calls, 'GET', '/api/invoices/im9000001')).toHaveLength(1);
  });

  it('a whole row opens on click too', async () => {
    const user = userEvent.setup();
    renderWithClient(<BillHistory />);
    await user.click(await screen.findByText('JANE TESTCASE'));
    await screen.findByRole('region', { name: /Old bill #9000001/ });
  });

  it('shows the needs-bill section at the top', async () => {
    renderWithClient(<BillHistory />);
    expect(await screen.findByRole('region', { name: /need their bill/i })).toHaveAttribute('id', 'needs');
  });

  it('shows the server refusing a filter', async () => {
    calls = mockFetch((method, url) => {
      if (url.startsWith('/api/invoices?')) return [400, { error: 'phone must have a digit' }];
      if (url === '/api/needs-bill') return [200, { tickets: [] }];
      if (url === '/api/invoices') return [200, list()];
      return undefined;
    });
    window.history.replaceState(null, '', '/bills?phone=x');
    renderWithClient(<BillHistory />);
    expect(await screen.findByRole('alert')).toHaveTextContent('phone must have a digit');
  });
  describe('Deleted bills', () => {
    const NOTE = {
      invoice_no: '9000007',
      ticket_id: 12,
      deleted_at: '2026-11-28T15:04:09',
      deleted_by: 'admin#1',
      total: 163.95,
      reason: '<b>no sale</b>',
    };
    const withNotes = (deletions: unknown[] | null) => {
      calls = mockFetch((method, url) => {
        if (url === '/api/own-bills/deleted') return deletions ? [200, { deletions }] : undefined;
        if (url === '/api/needs-bill') return [200, { tickets: [] }];
        if (url.startsWith('/api/invoices')) return [200, list()];
        return undefined;
      });
    };

    it('lists the notes: number, date, who, total and the reason (as text)', async () => {
      withNotes([NOTE, { ...NOTE, invoice_no: '9000006', reason: '' }]);
      renderWithClient(<BillHistory />);
      const section = await screen.findByRole('region', { name: 'Deleted bills' });
      const table = within(section).getByRole('table');
      expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Bill', 'Deleted', 'By', 'Total', 'Reason']);
      const rows = within(table).getAllByRole('row').slice(1);
      expect(rows.map((r) => [...r.querySelectorAll('td')].map((td) => td.textContent))).toEqual([
        ['9000007', '2026-11-28 15:04', 'admin#1', '$163.95', '<b>no sale</b>'],
        ['9000006', '2026-11-28 15:04', 'admin#1', '$163.95', ''],
      ]);
      expect(table.querySelector('b')).toBeNull(); // the reason is text, never markup
    });

    it('is hidden when there are none, or own billing is off (404)', async () => {
      withNotes([]);
      const { unmount } = renderWithClient(<BillHistory />);
      await screen.findByRole('row', { name: /9000001/ });
      await waitFor(() => expect(callsTo(calls, 'GET', '/api/own-bills/deleted')).toHaveLength(1));
      expect(screen.queryByRole('region', { name: 'Deleted bills' })).not.toBeInTheDocument();
      unmount();
      withNotes(null);
      renderWithClient(<BillHistory />);
      await screen.findByRole('row', { name: /9000001/ });
      await waitFor(() => expect(callsTo(calls, 'GET', '/api/own-bills/deleted')).toHaveLength(1));
      expect(screen.queryByRole('region', { name: 'Deleted bills' })).not.toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  it('deleting the open bill goes back to the list, with "Bill #N deleted"', async () => {
    const user = userEvent.setup();
    const ours: Bill = {
      ...BILL,
      key: 't12',
      after: { ...(BILL.after as NonNullable<Bill['after']>), invoice_no: '9000010', source: 'ours' },
      link: { source: 'ours', linked_by: 'admin#1', linked_at: '2026-11-23T14:22:05', version: 2 },
      own: { invoice_no: '9000010', revisions: 1, revised_at: null, revised_by: null, history: [], estimate: null },
    };
    calls = mockFetch((method, url) => {
      if (method === 'DELETE' && url === '/api/own-bills/9000010') return [200, { ticket: { id: 12, status: 'approved', version: 6 } }];
      if (url === '/api/needs-bill') return [200, { tickets: [] }];
      if (url === '/api/invoices/t12') return [200, ours];
      if (url === '/api/tickets/12') return [200, { id: 12, status: 'filled', version: 5 }];
      if (url === '/api/upkeep/status') return [200, { ownBilling: true }];
      if (url.startsWith('/api/invoices')) return [200, list()];
      return undefined;
    });
    window.history.replaceState(null, '', '/bills?tag=xks&open=t12');
    renderWithClient(<BillHistory />);
    await user.click(await screen.findByRole('button', { name: 'Delete bill' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('Bill #9000010 deleted. Its ticket is back in Approved.')).toHaveAttribute('role', 'status');
    expect(window.location.pathname).toBe('/bills');
    expect(window.location.search).toBe('?tag=xks');
    expect(screen.queryByRole('region', { name: /Ticket #12/ })).not.toBeInTheDocument();
  });

  it('opening another bill resets the detail: no form, values or alert carried over from the last one', async () => {
    const user = userEvent.setup();
    const ticketRow = (id: number): BillRow => ({ ...ROW, key: `t${id}`, invoice_no: null, ticket_id: id, total: null });
    const ticketBill = (id: number): Bill => ({
      ...BILL,
      key: `t${id}`,
      before: { ...(BILL.before as NonNullable<Bill['before']>), ticket_id: id },
      after: null,
      link: null,
      difference: null,
      own: null,
    });
    calls = mockFetch((method, url) => {
      if (method === 'POST') return [409, { error: 'changed on another device' }];
      if (url === '/api/needs-bill') return [200, { tickets: [] }];
      if (url === '/api/invoices/t21') return [200, ticketBill(21)];
      if (url === '/api/invoices/t22') return [200, ticketBill(22)];
      if (url.startsWith('/api/invoices')) return [200, list([ticketRow(21), ticketRow(22)])];
      return undefined;
    });
    renderWithClient(<BillHistory />);
    // B once first, so it is cached and shows at once when opened again (nothing loading in between)
    await user.click(await screen.findByRole('button', { name: 'Open ticket #22' }));
    await screen.findByLabelText('Link by bill number');
    await user.click(screen.getByRole('button', { name: 'Open ticket #21' }));
    await screen.findByRole('region', { name: 'Ticket #21' });
    await waitFor(() => expect(callsTo(calls, 'GET', '/api/invoices/t21')).toHaveLength(1));
    await screen.findByLabelText('Link by bill number');
    // bill A: a refused link (the 409 alert), then the typed form with a value
    await user.type(screen.getByLabelText('Link by bill number'), '9000009');
    await user.click(screen.getByRole('button', { name: 'Link bill' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('changed on another device');
    await user.click(screen.getByRole('button', { name: 'Type the final bill' }));
    await user.type(screen.getByLabelText('Parts'), '5');

    await user.click(screen.getByRole('button', { name: 'Open ticket #22' }));
    await screen.findByRole('region', { name: 'Ticket #22' });
    expect(screen.queryByRole('form', { name: 'Type the final bill' })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Link by bill number')).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Type the final bill' }));
    expect(screen.getByLabelText('Parts')).toHaveValue('');
    expect(callsTo(calls, 'POST', '/api/invoices/t22/final')).toHaveLength(0);
  });
});
