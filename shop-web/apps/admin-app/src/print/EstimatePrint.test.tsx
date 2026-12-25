// The printed estimate, and the note on a bill that was one. (The rest of the page is BillPrint.test.tsx's.)
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BillSnapshot } from '@shop/api-client';
import { App } from '../App';
import { mockFetch, renderWithClient } from '../test-utils';

const BILL: BillSnapshot = {
  invoice_no: 'E-42',
  revision: 1,
  date: '2026-12-21',
  time: '14:22',
  customer: { first: 'Jane', last: 'Doe', phone: '(555)010-0000' },
  vehicle: { year: '2015', make: 'Make', model: 'Model', plate: 'XKS-4827', vin: '', odometer: '' },
  mechanic: '',
  labor: [{ desc: 'DIAGNOSTIC', amount: 55 }],
  parts: [{ desc: 'BRAKE PADS', qty: 1, price: 100, total: 100 }],
  amounts: { parts: 100, labor: 55, supplies: 7.75, tax: 6.47, total: 169.22, deposit: 0, balance: 169.22 },
  shop: { name: 'TEST SHOP', address: ['1 TEST ST'], phone: '(555)010-0001', hours: 'M-F 8-5' },
};
const print = vi.fn();
class NoLogo {
  src = '';
  onerror: (() => void) | null = null;
  constructor() {
    setTimeout(() => this.onerror?.(), 0);
  }
}
beforeEach(() => {
  print.mockReset();
  vi.stubGlobal('Image', NoLogo);
  vi.stubGlobal('print', print);
});
afterEach(() => vi.unstubAllGlobals());

const show = (path: string, api: string, answer: [number, unknown]) => {
  mockFetch((_m, url) => (url === api ? answer : undefined));
  window.history.replaceState(null, '', path);
  renderWithClient(<App />);
};

describe('a printed estimate', () => {
  it('says it is an estimate, has a line to sign, and opens the print window once', async () => {
    show('/estimates/42/print', '/api/estimates/42', [200, { bill: BILL, ticket_id: 42 }]);
    const copies = await screen.findAllByRole('region', { name: /^Estimate copy/ });
    expect(copies).toHaveLength(2);
    for (const copy of copies) {
      const c = within(copy);
      expect(c.getByText('ESTIMATE : E-42')).toBeInTheDocument();
      expect(c.getAllByText('This is an estimate')).toHaveLength(2); // the bar and the foot
      expect(c.getByText('Date 12/21/26')).toBeInTheDocument();
      expect(c.getByText('I approve the work on this estimate.')).toBeInTheDocument();
      expect(c.getByRole('row', { name: 'ESTIMATED TOTAL 169.22' })).toBeInTheDocument();
      expect(c.queryByText(/INVOICE|BALANCE DUE|Deposit|STORAGE|accept the charges|not a bill/i)).not.toBeInTheDocument();
    }
    expect(document.title).toContain('Estimate E-42');
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  });

  it("prints its shop's header but never a notice: an estimate charges nothing (the shop's, v1's or none)", async () => {
    show('/estimates/42/print', '/api/estimates/42', [200, { bill: { ...BILL, shop: { ...BILL.shop, notice: 'ZZ NOTICE' } }, ticket_id: 42 }]);
    const [copy] = await screen.findAllByRole('region', { name: /^Estimate copy/ });
    expect(within(copy).getByText('TEST SHOP')).toBeInTheDocument();
    expect(within(copy).queryByText(/ZZ NOTICE|STORAGE/)).not.toBeInTheDocument();
  });

  it('one billed or deleted meanwhile: says so, prints nothing', async () => {
    show('/estimates/42/print', '/api/estimates/42', [404, { error: 'no estimate 42' }]);
    expect(await screen.findByRole('alert')).toHaveTextContent('Estimate E-42 could not be loaded. no estimate 42');
    expect(print).not.toHaveBeenCalled();
  });
});

describe('a bill made from an estimate', () => {
  const bill = { ...BILL, invoice_no: '9000010' };
  const answer = (b: BillSnapshot): [number, unknown] => [200, { bill: b, revisions: [], ticket_id: 42 }];

  it('prints the note on both copies', async () => {
    show('/bills/9000010/print', '/api/own-bills/9000010', answer({ ...bill, estimate: { no: 'E-42', date: '2026-12-21' } }));
    expect(await screen.findAllByText('Previously estimate E-42, 12/21/26')).toHaveLength(2);
    expect(screen.queryByText('This is an estimate')).not.toBeInTheDocument();
  });

  it('any other bill says nothing about one', async () => {
    show('/bills/9000010/print', '/api/own-bills/9000010', answer(bill));
    await screen.findAllByText('INVOICE : 9000010');
    expect(screen.queryByText(/estimate E-/i)).not.toBeInTheDocument();
  });
});
