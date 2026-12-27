import type { PeopleList } from '@shop/api-client';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Answer, callsTo, mockFetch, renderWithClient } from '../test-utils';
import { People } from './People';

/** A made-up shop's people, as GET /api/people gives them. */
const LIST: PeopleList = {
  members: [
    { id: 1, name: 'Pat Desk', email: 'pat@example.test', role: 'admin', active: true, passkeys: 2 },
    { id: 2, name: 'Al Fixit', email: 'al@example.test', role: 'mechanic', active: true, passkeys: 0 },
    { id: 3, name: 'Gone Person', email: 'gone@example.test', role: 'admin', active: false, passkeys: 1 },
  ],
  invites: [{ id: 7, email: 'newcomer@example.test', role: 'admin', expires: '2027-01-03T09:00:00' }],
  techSignIn: true,
};
const ME = { role: 'admin', name: 'Pat Desk', id: 1, shop: { slug: 'madeup', name: 'MADEUP MOTORS' } };

function api(opts: { list?: PeopleList; other?: (method: string, url: string, body: unknown) => Answer } = {}) {
  return mockFetch((method, url, body) => {
    if (url === '/api/people' && method === 'GET') return [200, opts.list ?? LIST];
    if (url === '/api/me') return [200, ME];
    return opts.other?.(method, url, body);
  });
}

const show = () => renderWithClient(<People />);
const row = (name: string) => screen.getByRole('row', { name: new RegExp(name) });
const sure = () => screen.getByRole('alertdialog', { name: 'Are you sure?' });

beforeEach(() => window.history.replaceState(null, '', '/people'));
afterEach(() => vi.unstubAllGlobals());

describe('People', () => {
  it('lists the active members with their passkeys, and the invites', async () => {
    api();
    show();
    const members = await screen.findByRole('table', { name: 'Members' });
    const rows = within(members).getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell').slice(0, 4).map((c) => c.textContent));
    expect(rows).toEqual([
      ['Pat Desk (you)', 'pat@example.test', 'Admin', '2'],
      ['Al Fixit', 'al@example.test', 'Technician', '0'],
    ]); // a removed member isn't listed
    const invites = screen.getByRole('table', { name: 'Invites' });
    expect(within(invites).getAllByRole('cell').slice(0, 3).map((c) => c.textContent)).toEqual(['newcomer@example.test', 'Admin', '2027-01-03 09:00']);
    expect(within(row('Al Fixit')).getByRole('button', { name: 'Reset passkeys' })).toBeDisabled(); // none to reset
  });

  it('invites by email and role', async () => {
    const user = userEvent.setup();
    const calls = api({
      other: (method, url, body) =>
        method === 'POST' && url === '/api/people/invites' ? [201, { id: 8, ...(body as object), expires: '2027-01-03T09:00:00' }] : undefined,
    });
    show();
    await user.type(await screen.findByLabelText('Their Google email'), 'bea@example.test');
    await user.selectOptions(screen.getByLabelText('Role'), 'Technician');
    await user.click(screen.getByRole('button', { name: 'Invite' }));
    expect(await screen.findByText('Invited bea@example.test as Technician. The invite lasts 7 days.')).toBeInTheDocument();
    expect(callsTo(calls, 'POST', '/api/people/invites').map((c) => c.body)).toEqual([{ email: 'bea@example.test', role: 'mechanic' }]);
    expect(screen.getByLabelText('Their Google email')).toHaveValue('');
    await waitFor(() => expect(callsTo(calls, 'GET', '/api/people')).toHaveLength(2)); // the list again
  });

  it("offers no Technician while technicians can't sign in", async () => {
    api({ list: { ...LIST, techSignIn: false } });
    show();
    const role = await screen.findByLabelText('Role');
    expect(within(role).getByRole('option', { name: 'Technician' })).toBeDisabled();
    expect(role).toHaveAccessibleDescription("Technicians don't sign in yet.");
    expect(within(row('Pat Desk')).getByRole('button', { name: 'Make technician' })).toBeDisabled();
  });

  it('each change asks "Are you sure?" with the name first; Cancel sends nothing', async () => {
    const user = userEvent.setup();
    const calls = api({ other: (method) => (method === 'GET' ? undefined : [204, null]) });
    show();
    await user.click(within(await screen.findByRole('row', { name: /Al Fixit/ })).getByRole('button', { name: 'Remove' }));
    expect(sure()).toHaveTextContent("Remove Al Fixit from the shop? They are signed out at once and can't sign in again unless invited.");
    expect(within(sure()).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.click(within(sure()).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await user.click(within(row('Al Fixit')).getByRole('button', { name: 'Make admin' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(calls.filter((c) => c.method !== 'GET')).toEqual([]);

    const cases: Array<[string, string, string, string, string, unknown]> = [
      ['Al Fixit', 'Make admin', 'Make Al Fixit an admin? They are signed out at once.', 'PUT', '/api/people/2/role', { role: 'admin' }],
      ['Pat Desk', 'Reset passkeys', "Reset Pat Desk's passkeys?", 'DELETE', '/api/people/1/passkeys', undefined],
      ['Al Fixit', 'Remove', 'Remove Al Fixit from the shop?', 'DELETE', '/api/people/2', undefined],
      ['newcomer@example.test', 'Withdraw', 'Withdraw the invite for newcomer@example.test?', 'DELETE', '/api/people/invites/7', undefined],
    ];
    for (const [who, button, text, method, url, body] of cases) {
      await user.click(within(row(who)).getByRole('button', { name: button }));
      expect(sure()).toHaveTextContent(text);
      await user.click(within(sure()).getByRole('button', { name: button }));
      await waitFor(() => expect(callsTo(calls, method, url).map((c) => c.body)).toEqual([body]));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    }
    expect(screen.getByRole('status')).toHaveTextContent('Withdrew the invite for newcomer@example.test.');
  });

  it("says why a change wasn't made", async () => {
    const user = userEvent.setup();
    api({ other: (method) => (method === 'DELETE' ? [400, { error: 'A shop needs at least one admin.' }] : undefined) });
    show();
    await user.click(within(await screen.findByRole('row', { name: /Pat Desk/ })).getByRole('button', { name: 'Remove' }));
    await user.click(within(sure()).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('A shop needs at least one admin.');
  });
});
