import type { TaxBill } from '@shop/api-client';
import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callsTo, mockFetch, renderWithClient } from '../test-utils';
import { TaxReport } from './TaxReport';
import { monthRange, rangeProblem, sum } from './taxTotals';

const bill = (key: string, date: string, over: Partial<TaxBill> = {}): TaxBill => ({
  key, source: 'ours', invoice_no: key.slice(1), date, name: 'JANE DOE',
  gross: 163.95, nontaxable: 50, taxable: 107.5, tax: 6.45, parts: 100, labor: 50, supplies: 7.5, maybe_same: [], ...over,
});
const OLD = bill('im9000001', '2026-11-20', {
  source: 'invomax', invoice_no: '9000001', maybe_same: [{ invoice_no: '9000010', date: '2026-11-19', gross: 163.95 }],
});
const api = (bills: TaxBill[]) =>
  mockFetch((_m, url) => {
    const q = new URL(url, 'http://x').searchParams;
    return [200, { shop: 'TEST SHOP', from: q.get('from'), to: q.get('to'), bills }];
  });
const PATH = '/api/reports/tax';
const row = (name: RegExp) => screen.getByRole('row', { name });

beforeEach(() => window.history.replaceState(null, '', '/tax-report?from=2026-11-01&to=2026-11-30'));
afterEach(() => vi.unstubAllGlobals());

describe('tax totals', () => {
  it('adds in whole cents', () => {
    const bills = Array.from({ length: 3 }, (_, i) => bill(`t${i}`, '2026-11-01', { tax: 0.1, gross: 0.7 }));
    expect([sum(bills).tax, sum(bills).gross]).toEqual([0.3, 2.1]);
  });
  it('knows a month, across a year and in a leap February', () => {
    expect(monthRange(new Date(2027, 0, 31), 1)).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(monthRange(new Date(2028, 1, 10))).toEqual({ from: '2028-02-01', to: '2028-02-29' });
  });
  it('refuses a half-typed or backwards range', () => {
    expect(rangeProblem('2026-11-01', '2026-11-01')).toBe('');
    expect(rangeProblem('0002-11-01', '2026-11-01')).toMatch(/pick/i);
    expect(rangeProblem('2026-12-01', '2026-11-01')).toMatch(/after/i);
  });
});

describe('TaxReport', () => {
  it('shows every bill and the totals of the range', async () => {
    api([bill('t1', '2026-11-02'), bill('t2', '2026-11-03')]);
    renderWithClient(<TaxReport />);
    const sheet = await screen.findByRole('article', { name: 'Monthly Tax Gross Income Report' });
    expect(within(sheet).getByText('11/01/2026 – 11/30/2026')).toBeInTheDocument();
    expect(row(/^11\/02\/2026 1 JANE DOE 163.95 50.00 107.50 6.45 100.00 7.50 50.00$/)).toBeInTheDocument();
    expect(row(/^Total, 2 bills 327.90 100.00 215.00 12.90 200.00 15.00 100.00$/)).toBeInTheDocument();
    expect(screen.queryByText('By month')).not.toBeInTheDocument();
    expect(screen.queryByText('Possible double billing')).not.toBeInTheDocument();
  });

  it('follows the dates as they change, with no button; a longer range adds month subtotals', async () => {
    const calls = api([bill('t1', '2026-09-02'), bill('t2', '2026-11-03')]);
    renderWithClient(<TaxReport />);
    await screen.findByRole('article');
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-08-15' } });
    expect(await screen.findByText('08/15/2026 – 11/30/2026')).toBeInTheDocument();
    expect(callsTo(calls, 'GET', PATH).at(-1)?.url).toBe(`${PATH}?from=2026-08-15&to=2026-11-30`);
    expect(row(/^September 2026 1 163.95/)).toBeInTheDocument();
    expect(row(/^November 2026 1 163.95/)).toBeInTheDocument();
  });

  it('a start after the end says so, and asks the server nothing', async () => {
    window.history.replaceState(null, '', '/tax-report?from=2026-12-01&to=2026-11-30');
    const calls = api([]);
    renderWithClient(<TaxReport />);
    expect(screen.getByRole('status')).toHaveTextContent('The start date is after the end date.');
    expect(screen.getByRole('button', { name: 'Print report' })).toBeDisabled();
    expect(calls).toEqual([]);
  });

  it('counts a possible double until it is left out, then says which was', async () => {
    api([bill('t9000010', '2026-11-19'), OLD]);
    renderWithClient(<TaxReport />);
    const box = await screen.findByRole('checkbox', { name: /old bill #9000001 .*This app billed #9000010/ });
    expect(row(/^Total, 2 bills 327.90/)).toBeInTheDocument();
    await userEvent.click(box);
    expect(row(/^Total, 1 bill 163.95/)).toBeInTheDocument();
    expect(screen.getByText(/^Left out as double billed: #9000001/)).toBeInTheDocument();
    expect(window.location.search).toContain('out=im9000001');
    await userEvent.click(box);
    expect(row(/^Total, 2 bills 327.90/)).toBeInTheDocument();
  });

  it('an empty range, and a refusal', async () => {
    api([]);
    const { unmount } = renderWithClient(<TaxReport />);
    expect(await screen.findByText('No bills in these dates.')).toBeInTheDocument();
    unmount();
    mockFetch(() => [400, { error: 'from must be a date' }]);
    renderWithClient(<TaxReport />);
    expect(await screen.findByRole('alert')).toHaveTextContent('from must be a date');
  });
});
