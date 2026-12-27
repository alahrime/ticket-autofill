// /passkey: the first sign-in's enrolment (name the passkey, make it, on to the board) and an admin's list of their
// passkeys. The browser's passkey step is a stand-in.
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callsTo, mockFetch, renderWithClient } from '../test-utils';
import { EnrolPasskey } from './EnrolPasskey';

const browser = vi.hoisted(() => ({
  startAuthentication: vi.fn(),
  startRegistration: vi.fn(async () => ({ id: 'made-up-credential', type: 'public-key' })),
}));
vi.mock('@simplewebauthn/browser', () => browser);

const OPTIONS = { challenge: 'made-up-challenge', rp: { id: 'app.example.test', name: 'Myopic' } };

let assign: ReturnType<typeof vi.fn>;
beforeEach(() => {
  window.history.replaceState(null, '', '/passkey');
  assign = vi.fn();
  vi.stubGlobal('location', { ...window.location, assign });
});
afterEach(() => vi.unstubAllGlobals());

const api = (passkeys: unknown[], register: [number, unknown] = [201, { label: 'Desk PC' }]) =>
  mockFetch((method, url) => {
    if (url === '/api/passkeys' && method === 'GET') return [200, { passkeys }];
    if (url === '/api/passkeys/register/options' && method === 'POST') return [200, OPTIONS];
    if (url === '/api/passkeys/register' && method === 'POST') return register;
    return undefined;
  });

describe('EnrolPasskey', () => {
  it('a first passkey: named, made, then on to the board', async () => {
    const user = userEvent.setup();
    const calls = api([]);
    renderWithClient(<EnrolPasskey />);
    expect(await screen.findByRole('heading', { name: 'Set up your passkey' })).toBeInTheDocument();
    const name = screen.getByLabelText('Name for this passkey') as HTMLInputElement;
    expect(name.value).toBe('This device');
    await user.clear(name);
    await user.type(name, 'Desk PC');
    await user.click(screen.getByRole('button', { name: 'Add passkey' }));
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('/admin'));
    expect(browser.startRegistration).toHaveBeenCalledWith({ optionsJSON: OPTIONS });
    expect(callsTo(calls, 'POST', '/api/passkeys/register').map((c) => c.body)).toEqual([
      { response: { id: 'made-up-credential', type: 'public-key' }, label: 'Desk PC' },
    ]);
  });

  it("a refused passkey says so and stays", async () => {
    const user = userEvent.setup();
    api([], [400, { error: "That passkey didn't work. Try again." }]);
    renderWithClient(<EnrolPasskey />);
    await user.click(await screen.findByRole('button', { name: 'Add passkey' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("That passkey didn't work. Try again.");
    expect(assign).not.toHaveBeenCalled();
  });

  it('lists the passkeys an admin has, and adds another', async () => {
    const user = userEvent.setup();
    const calls = api([{ label: 'Desk PC', created: '2026-12-26T09:00:00', lastUsed: '2026-12-27T10:30:00' }]);
    renderWithClient(<EnrolPasskey />);
    expect(await screen.findByRole('heading', { name: 'Your passkeys' })).toBeInTheDocument();
    expect(screen.getByRole('listitem')).toHaveTextContent('Desk PC — added 2026-12-26 09:00, last used 2026-12-27 10:30');
    await user.click(screen.getByRole('button', { name: 'Add another passkey' }));
    expect(await screen.findByText('Passkey added.')).toBeInTheDocument();
    expect(callsTo(calls, 'GET', '/api/passkeys').length).toBeGreaterThan(1); // the list again
    expect(assign).not.toHaveBeenCalled();
  });
});
