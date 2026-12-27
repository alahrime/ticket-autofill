import type { AuditEntry } from '@shop/api-client';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { callsTo, mockFetch, renderWithClient } from '../test-utils';
import { AuditLog, describe as words } from './AuditLog';

const PEOPLE = {
  members: [
    { id: 1, name: 'Pat Desk', email: 'pat@example.test', role: 'admin', active: true, passkeys: 1 },
    { id: 2, name: 'Al Fixit', email: 'al@example.test', role: 'mechanic', active: false, passkeys: 0 },
  ],
  invites: [],
  techSignIn: true,
};

const entry = (id: number, action: string, target = '', detail: AuditEntry['detail'] = {}, actor = 'Pat Desk'): AuditEntry => ({
  id,
  at: '2026-12-27T09:05:41',
  actor,
  action,
  target,
  ip: '192.0.2.10',
  detail,
});

afterEach(() => vi.unstubAllGlobals());

describe('the audit log page', () => {
  it('words each action', () => {
    const names = new Map([[2, 'Al Fixit']]);
    const cases: Array<[AuditEntry, string]> = [
      [entry(1, 'bill.approve', 'bill#1000123', { ticket: 12 }), 'Approved bill 1000123'],
      [entry(1, 'bill.fix', 'bill#1000123'), 'Fixed bill 1000123'],
      [entry(1, 'bill.delete', 'bill#1000123'), 'Deleted bill 1000123'],
      [entry(1, 'ticket.create', 'ticket#12'), 'Created ticket 12'],
      [entry(1, 'ticket.change', 'ticket#12', { fields: 'notes,phone' }), 'Changed ticket 12: notes, phone'],
      [entry(1, 'ticket.delete', 'ticket#12'), 'Deleted ticket 12'],
      [entry(1, 'ticket.restore', 'ticket#12'), 'Restored ticket 12'],
      [entry(1, 'deposit.add', 'ticket#12', { count: 1 }), 'Added a deposit to ticket 12'],
      [entry(1, 'deposit.change', 'ticket#12', { count: 1 }), 'Changed the deposits on ticket 12'],
      [entry(1, 'member.remove', 'membership#2'), 'Removed Al Fixit'],
      [entry(1, 'member.role', 'membership#2', { role: 'admin' }), 'Made Al Fixit an admin'],
      [entry(1, 'passkey.reset', 'membership#2', { count: 1 }), "Reset Al Fixit's passkeys"],
      [entry(1, 'invite.create', 'invite#5', { role: 'mechanic' }), 'Invited someone as a technician'],
      [entry(1, 'invite.withdraw', 'invite#5'), 'Withdrew an invite'],
      [entry(1, 'settings.change', 'settings', { keys: 'hours,phone' }), 'Changed the shop settings: hours, phone'],
      [entry(1, 'logo.change', 'logo', { bytes: 120 }), 'Changed the logo'],
      [entry(1, 'logo.change', 'logo', { bytes: 0 }), 'Removed the logo'],
      [entry(1, 'catalog.upload', 'catalog', { count: 812 }), 'Uploaded the parts list (812 parts)'],
      [entry(1, 'signin.ok', 'membership#1'), 'Signed in'],
      [entry(1, 'something.new'), 'something.new'],
    ];
    for (const [e, text] of cases) expect([e.action, words(e, names)]).toEqual([e.action, text]);
  });

  it('shows the newest 50, then the next 50 with Older', async () => {
    const user = userEvent.setup();
    const first = Array.from({ length: 50 }, (_, i) => entry(200 - i, 'bill.approve', `bill#${1000200 - i}`));
    const older = [entry(150, 'member.remove', 'membership#2', {}, 'cli')];
    const calls = mockFetch((_m, url) => {
      if (url === '/api/people') return [200, PEOPLE];
      if (url === '/api/audit?limit=50') return [200, { entries: first }];
      if (url === '/api/audit?before=151&limit=50') return [200, { entries: older }];
      return undefined;
    });
    renderWithClient(<AuditLog />);
    const table = await screen.findByRole('table', { name: 'Audit log' });
    const rows = () => within(table).getAllByRole('row').slice(1);
    expect(rows()).toHaveLength(50);
    expect(within(rows()[0] as HTMLElement).getAllByRole('cell').map((c) => c.textContent)).toEqual([
      '2026-12-27 09:05',
      'Pat Desk',
      'Approved bill 1000200',
      '192.0.2.10',
    ]);
    await user.click(screen.getByRole('button', { name: 'Older' }));
    await waitFor(() => expect(rows()).toHaveLength(51));
    expect(within(rows()[50] as HTMLElement).getAllByRole('cell').map((c) => c.textContent).slice(1, 3)).toEqual(['Command line', 'Removed Al Fixit']);
    expect(screen.queryByRole('button', { name: 'Older' })).toBeNull(); // that was the last page
    expect(callsTo(calls, 'GET', '/api/audit').map((c) => c.url)).toEqual(['/api/audit?limit=50', '/api/audit?before=151&limit=50']);
  });

  it('says so when there is nothing yet, or the server refuses', async () => {
    mockFetch((_m, url) => (url === '/api/people' ? [200, PEOPLE] : [200, { entries: [] }]));
    const { unmount } = renderWithClient(<AuditLog />);
    expect(await screen.findByText('Nothing yet.')).toBeInTheDocument();
    unmount();
    vi.unstubAllGlobals();
    mockFetch((_m, url) => (url === '/api/people' ? [200, PEOPLE] : [403, { error: 'not allowed' }]));
    renderWithClient(<AuditLog />);
    expect(await screen.findByRole('alert')).toHaveTextContent('not allowed');
  });
});
