// The passkey confirmation through the app's fetch (lib/confirm.ts) on a real page (Shop settings): a 401 `confirm`
// opens the dialog, the passkey confirms and the request goes again, once; Cancel leaves the page as it was. A 403
// `enrol` goes to /passkey. The browser's passkey step is a stand-in; the made-up shop is Made-Up Motors.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sendThrough, type ShopSettings as Settings } from '@shop/api-client';
import { confirmedFetch } from '../lib/confirm';
import { ShopSettings } from '../settings/ShopSettings';
import { type Answer, callsTo, mockFetch, renderWithClient } from '../test-utils';
import { ConfirmPasskey } from './ConfirmPasskey';

const browser = vi.hoisted(() => ({
  startAuthentication: vi.fn(async () => ({ id: 'made-up-credential', type: 'public-key' })),
  startRegistration: vi.fn(),
}));
vi.mock('@simplewebauthn/browser', () => browser);

const SETTINGS: Settings = {
  name: 'Made-Up Motors',
  address: ['12 TEST LANE'],
  phone: '(555)010-0042',
  hours: 'M-F 8-6',
  technicianNames: [],
  billNotice: '',
  oilChange: [],
  firstInvoiceNo: 1000000,
  rule: { taxRateBp: 600, taxLabor: false, taxSupplies: true, suppliesBp: 500, suppliesCapCents: 2000 },
  version: 3,
  hasLogo: false,
};
const OPTIONS = { challenge: 'made-up-challenge', rpId: 'app.example.test', allowCredentials: [] };
const CONFIRM: Answer = [401, { error: 'confirm' }];

/** The settings page's API; `put` answers each save in turn (the last one again after that). */
function api(put: Answer[], confirm: Answer = [204, undefined]) {
  let n = 0;
  return mockFetch((method, url, body) => {
    if (url === '/api/settings' && method === 'GET') return [200, SETTINGS];
    if (url === '/api/settings' && method === 'PUT') {
      const answer = put[Math.min(n++, put.length - 1)];
      return answer?.[0] === 200 ? [200, { ...SETTINGS, ...(body as object), version: 4 }] : answer;
    }
    if (url === '/api/passkeys/confirm/options' && method === 'POST') return [200, OPTIONS];
    if (url === '/api/passkeys/confirm' && method === 'POST') return confirm;
    return undefined;
  });
}

const show = () =>
  renderWithClient(
    <>
      <ShopSettings />
      <ConfirmPasskey />
    </>,
  );
const nameBox = () => screen.getByLabelText('Shop name', { selector: 'input' }) as HTMLInputElement;
const save = () => screen.getByRole('button', { name: 'Save settings' });
const dialog = () => screen.queryByRole('alertdialog', { name: "Confirm it's you" });

beforeEach(() => {
  window.history.replaceState(null, '', '/settings');
  sendThrough(confirmedFetch);
  browser.startAuthentication.mockClear();
});
afterEach(() => {
  sendThrough((url, init) => fetch(url, init));
  vi.unstubAllGlobals();
});

describe('ConfirmPasskey', () => {
  it('opens on a 401 confirm, confirms with the passkey and sends the request again', async () => {
    const user = userEvent.setup();
    const calls = api([CONFIRM, [200, undefined]]);
    show();
    await screen.findByDisplayValue('Made-Up Motors');
    await user.clear(nameBox());
    await user.type(nameBox(), 'Jo’s Garage');
    await user.click(save());
    const box = await screen.findByRole('alertdialog', { name: "Confirm it's you" });
    expect(callsTo(calls, 'PUT', '/api/settings')).toHaveLength(1);
    await user.click(within(box).getByRole('button', { name: 'Use passkey' }));
    expect(await screen.findByText('Saved.')).toBeInTheDocument();
    expect(dialog()).toBeNull();
    expect(browser.startAuthentication).toHaveBeenCalledWith({ optionsJSON: OPTIONS });
    expect(callsTo(calls, 'POST', '/api/passkeys/confirm').map((c) => c.body)).toEqual([
      { response: { id: 'made-up-credential', type: 'public-key' } },
    ]);
    const puts = callsTo(calls, 'PUT', '/api/settings');
    expect(puts).toHaveLength(2);
    expect(puts[1]?.body).toEqual(puts[0]?.body); // the same request, again
    expect((puts[1]?.body as { name: string }).name).toBe('Jo’s Garage');
  });

  it('sends it again only once', async () => {
    const user = userEvent.setup();
    const calls = api([CONFIRM]); // still asking after the confirmation
    show();
    await screen.findByDisplayValue('Made-Up Motors');
    await user.click(save());
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Use passkey' }));
    expect(await screen.findByText('Not saved: this change needs your passkey.')).toBeInTheDocument();
    expect(callsTo(calls, 'PUT', '/api/settings')).toHaveLength(2);
    expect(dialog()).toBeNull();
  });

  it('a refused passkey says so and the dialog stays open', async () => {
    const user = userEvent.setup();
    const calls = api([CONFIRM, [200, undefined]], [400, { error: "That passkey didn't work. Try again." }]);
    show();
    await screen.findByDisplayValue('Made-Up Motors');
    await user.click(save());
    const box = await screen.findByRole('alertdialog');
    await user.click(within(box).getByRole('button', { name: 'Use passkey' }));
    expect(await within(box).findByRole('alert')).toHaveTextContent("That passkey didn't work. Try again.");
    expect(dialog()).not.toBeNull();
    expect(callsTo(calls, 'PUT', '/api/settings')).toHaveLength(1);
  });

  it('cancelling leaves the page as it was', async () => {
    const user = userEvent.setup();
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    const calls = api([CONFIRM, [200, undefined]]);
    show();
    await screen.findByDisplayValue('Made-Up Motors');
    await user.clear(nameBox());
    await user.type(nameBox(), 'Jo’s Garage');
    await user.click(save());
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(await screen.findByText('Not saved: this change needs your passkey.')).toBeInTheDocument();
    expect(nameBox().value).toBe('Jo’s Garage'); // what was typed is still there, to save again
    expect(callsTo(calls, 'PUT', '/api/settings')).toHaveLength(1);
    expect(callsTo(calls, 'POST', '/api/passkeys/confirm/options')).toEqual([]);
    expect(browser.startAuthentication).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });

  it('a 403 enrol goes to /passkey', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    mockFetch(() => [403, { error: 'enrol' }]);
    const res = await confirmedFetch('/api/settings');
    expect(res.status).toBe(403);
    expect(assign).toHaveBeenCalledWith('/passkey');
  });
});
