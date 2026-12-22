import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EstimateRow } from '@shop/api-client';
import { App } from '../App';
import { mockFetch, renderWithClient } from '../test-utils';

const JANE: EstimateRow = { id: 42, no: 'E-42', date: '2026-12-21', name: 'JANE DOE', phone: '5550100000', vehicle: '2015 HONDA CIVIC', plate: 'XKS-4827', total: 163.95 };
const JOHN: EstimateRow = { id: 41, no: 'E-41', date: '2026-12-20', name: 'JOHN TESTCASE', phone: '5550100009', vehicle: '2019 CADILLAC XT5', plate: 'TST-0001', total: null };

const show = (answer: [number, unknown]) => {
  mockFetch((_m, url) => (url === '/api/estimates' ? answer : undefined));
  renderWithClient(<App />);
};
const names = () => screen.queryAllByRole('link', { name: /^Open estimate/ }).map((a) => a.textContent);

beforeEach(() => window.history.replaceState(null, '', '/estimates'));
afterEach(() => vi.unstubAllGlobals());

describe('Estimates', () => {
  it('lists the open estimates, each opening on the desk and printing in a new tab', async () => {
    show([200, { estimates: [JANE, JOHN] }]);
    const table = await screen.findByRole('table', { name: 'Open estimates' });
    expect(names()).toEqual(['E-42', 'E-41']);
    expect(within(table).getByText('$163.95')).toBeInTheDocument();
    expect(within(table).getByText('(555) 010-0000')).toBeInTheDocument();
    expect(within(table).getByText('Check its lines')).toBeInTheDocument(); // no total: never $0.00
    expect(screen.getByRole('link', { name: 'Open estimate E-42' })).toHaveAttribute('href', '/admin#estimate=42');
    expect(screen.getByRole('link', { name: 'Print estimate E-42' })).toHaveAttribute('href', '/estimates/42/print');
    expect(screen.getByRole('link', { name: 'Edit estimate E-42' })).toHaveAttribute('href', '/admin#estimate=42');
    expect(within(screen.getByRole('banner')).getByRole('link', { name: 'Estimate' })).toHaveAttribute('href', '/admin#new-estimate');
  });

  it.each([
    ['jane', ['E-42']],
    ['(555) 010-0009', ['E-41']],
    ['xks4827', ['E-42']],
    ['e-41', ['E-41']],
    ['nobody', []],
  ])('typing %s narrows the list', async (typed, left) => {
    show([200, { estimates: [JANE, JOHN] }]);
    await screen.findByRole('table');
    await userEvent.type(screen.getByRole('searchbox', { name: 'Find' }), typed);
    expect(names()).toEqual(left);
    if (!left.length) expect(screen.getByRole('status')).toHaveTextContent('No estimate matches.');
  });

  it('says when there are none, and when they could not be loaded', async () => {
    show([200, { estimates: [] }]);
    expect(await screen.findByText('No open estimates.')).toBeInTheDocument();
  });

  it('shows an error when they could not be loaded', async () => {
    show([500, { error: 'it broke' }]);
    expect(await screen.findByRole('alert')).toHaveTextContent('it broke');
  });
});
