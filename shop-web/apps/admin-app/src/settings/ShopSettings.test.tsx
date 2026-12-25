import type { ShopSettings as Settings } from '@shop/api-client';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Answer, callsTo, mockFetch, renderWithClient } from '../test-utils';
import { ruleText, ShopSettings } from './ShopSettings';

/** A made-up shop's settings, as GET /api/settings gives them. */
const SETTINGS: Settings = {
  name: 'Made-Up Motors',
  address: ['12 TEST LANE', 'NOWHERE, VA 00000'],
  phone: '(555)010-0042',
  hours: 'M-F 8-6',
  technicianNames: ['TEST TECH ONE', 'TEST TECH TWO'],
  billNotice: 'MADE-UP NOTICE',
  oilChange: [
    { kind: 'labor', desc: 'OIL CHANGE', qty: 1, price: null, labor: null },
    { kind: 'part', desc: 'OIL FILTER', qty: 1, price: 19.99, labor: null },
  ],
  firstInvoiceNo: 1000000,
  rule: { taxRateBp: 600, taxLabor: false, taxSupplies: true, suppliesBp: 500, suppliesCapCents: 2000 },
  version: 3,
  hasLogo: false,
};
/** What the page saves of SETTINGS: the admin's fields and the version. */
const EDIT = {
  name: SETTINGS.name,
  address: SETTINGS.address,
  phone: SETTINGS.phone,
  hours: SETTINGS.hours,
  technicianNames: SETTINGS.technicianNames,
  billNotice: SETTINGS.billNotice,
  oilChange: SETTINGS.oilChange,
  version: 3,
};

type Put = (body: Record<string, unknown>) => Answer;
function api(opts: { settings?: Settings; put?: Put; other?: (method: string, url: string, body: unknown) => Answer } = {}) {
  return mockFetch((method, url, body) => {
    if (url === '/api/settings' && method === 'GET') return [200, opts.settings ?? SETTINGS];
    if (url === '/api/settings' && method === 'PUT') {
      const b = body as Record<string, unknown>;
      return opts.put ? opts.put(b) : [200, { ...SETTINGS, ...b, version: (b['version'] as number) + 1 }];
    }
    return opts.other?.(method, url, body);
  });
}

const show = () => renderWithClient(<ShopSettings />);
/** A form control by its label (a section is labelled by its heading too). */
const field = (name: string) => screen.getByLabelText(name, { selector: 'input, textarea, select' }) as HTMLInputElement;
const save = () => screen.getByRole('button', { name: 'Save settings' });

beforeEach(() => window.history.replaceState(null, '', '/settings'));
afterEach(() => vi.unstubAllGlobals());

describe('ruleText', () => {
  it("words shop 1's rule as the page shows it", () => {
    expect(ruleText(SETTINGS.rule)).toBe('Tax 6% on parts and supplies; labor not taxed. Supplies 5% of parts and labor, at most $20.00.');
  });
  it('words other rules', () => {
    expect(ruleText({ taxRateBp: 530, taxLabor: true, taxSupplies: true, suppliesBp: 250, suppliesCapCents: null })).toBe(
      'Tax 5.3% on parts, labor and supplies. Supplies 2.5% of parts and labor.',
    );
    expect(ruleText({ taxRateBp: 725, taxLabor: false, taxSupplies: false, suppliesBp: 0, suppliesCapCents: 2000 })).toBe(
      'Tax 7.25% on parts; labor not taxed. No shop supplies.',
    ); // no supplies: they are in neither list
    expect(ruleText({ taxRateBp: 600, taxLabor: false, taxSupplies: true, suppliesBp: 0, suppliesCapCents: 2000 })).toBe(
      'Tax 6% on parts; labor not taxed. No shop supplies.',
    );
    expect(ruleText({ taxRateBp: 600, taxLabor: true, taxSupplies: true, suppliesBp: 0, suppliesCapCents: null })).toBe(
      'Tax 6% on parts and labor. No shop supplies.',
    );
    expect(ruleText({ taxRateBp: 0, taxLabor: true, taxSupplies: false, suppliesBp: 500, suppliesCapCents: 150050 })).toBe(
      'No sales tax. Supplies 5% of parts and labor, at most $1,500.50.',
    );
  });
});

describe('ShopSettings', () => {
  it('loads the settings into its sections, the rule and first number read-only', async () => {
    api();
    show();
    expect(await screen.findByDisplayValue('Made-Up Motors')).toBe(field('Shop name'));
    expect(field('Address line 1').value).toBe('12 TEST LANE');
    expect(field('Address line 2').value).toBe('NOWHERE, VA 00000');
    expect(field('Address line 5').value).toBe('');
    expect(field('Phone').value).toBe('(555)010-0042');
    expect(field('Hours').value).toBe('M-F 8-6');
    expect(field('Technician names').value).toBe('TEST TECH ONE\nTEST TECH TWO');
    expect(field('Storage notice').value).toBe('MADE-UP NOTICE');
    expect(field('Oil Change line 2 description').value).toBe('OIL FILTER');
    expect(field('Oil Change line 2 price').value).toBe('19.99');
    expect(field('Oil Change line 1 labor').value).toBe('');
    for (const h of ['Bill header', 'Logo', 'Technician names', 'Storage notice', 'Oil Change lines', 'Parts list', 'Tax and supplies'])
      expect(screen.getByRole('heading', { name: h, level: 2 })).toBeInTheDocument();
    const tax = screen.getByRole('region', { name: 'Tax and supplies' });
    expect(within(tax).getByText('Tax 6% on parts and supplies; labor not taxed. Supplies 5% of parts and labor, at most $20.00.')).toBeInTheDocument();
    expect(within(tax).getByText('Set by Myopic support.')).toBeInTheDocument();
    expect(within(tax).getByText('First invoice number: 1000000')).toBeInTheDocument();
    expect(within(tax).queryAllByRole('textbox')).toEqual([]);
    expect(screen.getByRole('link', { name: 'Download parts.csv' })).toHaveAttribute('href', '/api/catalog/csv');
    expect(screen.queryByRole('img', { name: 'The shop logo' })).toBeNull();
  });

  it('saves what was typed with the version read; header fields keep their case, Oil Change lines are capitals', async () => {
    const user = userEvent.setup();
    const calls = api();
    show();
    await screen.findByDisplayValue('Made-Up Motors');
    await user.clear(field('Shop name'));
    await user.type(field('Shop name'), 'Jo’s Garage');
    await user.type(field('Address line 3'), 'Suite b');
    await user.clear(field('Technician names'));
    await user.type(field('Technician names'), 'TEST TECH ONE{Enter}{Enter}  New Tech  ');
    await user.clear(field('Oil Change line 2 description'));
    await user.type(field('Oil Change line 2 description'), 'oil filter xl');
    await user.clear(field('Oil Change line 1 labor'));
    await user.type(field('Oil Change line 1 labor'), '45');
    await user.click(screen.getByRole('button', { name: 'Add an Oil Change line' }));
    await user.selectOptions(field('Oil Change line 3 kind'), 'part');
    await user.type(field('Oil Change line 3 description'), 'synthetic oil');
    await user.clear(field('Oil Change line 3 qty'));
    await user.type(field('Oil Change line 3 qty'), '5');
    await user.type(field('Oil Change line 3 price'), '12.99');
    expect(field('Oil Change line 3 description').value).toBe('SYNTHETIC OIL');
    await user.click(save());
    expect(await screen.findByText('Saved.')).toBeInTheDocument();
    expect(callsTo(calls, 'PUT', '/api/settings').map((c) => c.body)).toEqual([
      {
        ...EDIT,
        name: 'Jo’s Garage',
        address: ['12 TEST LANE', 'NOWHERE, VA 00000', 'Suite b'],
        technicianNames: ['TEST TECH ONE', 'New Tech'],
        oilChange: [
          { kind: 'labor', desc: 'OIL CHANGE', qty: 1, price: null, labor: 45 },
          { kind: 'part', desc: 'OIL FILTER XL', qty: 1, price: 19.99, labor: null },
          { kind: 'part', desc: 'SYNTHETIC OIL', qty: 5, price: 12.99, labor: null },
        ],
      },
    ]);
    // the next save sends the version just saved
    await user.click(save());
    await waitFor(() => expect(callsTo(calls, 'PUT', '/api/settings')).toHaveLength(2));
    expect((callsTo(calls, 'PUT', '/api/settings')[1]?.body as { version: number }).version).toBe(4);
  });

  it('removes an Oil Change line, and an empty list saves as none', async () => {
    const user = userEvent.setup();
    const calls = api();
    show();
    await screen.findByDisplayValue('Made-Up Motors');
    await user.click(screen.getByRole('button', { name: 'Remove Oil Change line 2' }));
    await user.click(screen.getByRole('button', { name: 'Remove Oil Change line 1' }));
    expect(screen.getByText('No Oil Change lines: the desk shows no Oil Change button.')).toBeInTheDocument();
    await user.click(save());
    await screen.findByText('Saved.');
    expect((callsTo(calls, 'PUT', '/api/settings')[0]?.body as { oilChange: unknown[] }).oilChange).toEqual([]);
  });

  it("a price that isn't money is refused before saving, naming the line", async () => {
    const user = userEvent.setup();
    const calls = api();
    show();
    await screen.findByDisplayValue('Made-Up Motors');
    await user.clear(field('Oil Change line 2 price'));
    await user.type(field('Oil Change line 2 price'), '12.345');
    await user.click(save());
    expect(await screen.findByRole('alert')).toHaveTextContent('Oil Change line 2: the price must be dollars and cents, or blank.');
    expect(callsTo(calls, 'PUT', '/api/settings')).toEqual([]);
  });

  it("shows the server's refusal, which names the field", async () => {
    const user = userEvent.setup();
    api({ put: () => [400, { error: 'billNotice must be text of up to 300 characters on one line' }] });
    show();
    await screen.findByDisplayValue('Made-Up Motors');
    await user.click(save());
    expect(await screen.findByRole('alert')).toHaveTextContent('billNotice must be text of up to 300 characters on one line');
    expect(field('Storage notice').value).toBe('MADE-UP NOTICE'); // what was typed stays
  });

  it('409: says someone else saved, shows theirs, and the next save is from their version', async () => {
    const user = userEvent.setup();
    const theirs = { ...SETTINGS, name: 'Their Name', billNotice: 'THEIR NOTICE', version: 5 };
    let n = 0;
    const calls = api({ put: (b) => (n++ === 0 ? [409, { error: 'someone else saved the settings first', current: theirs }] : [200, { ...theirs, ...b, version: 6 }]) });
    show();
    await screen.findByDisplayValue('Made-Up Motors');
    await user.clear(field('Shop name'));
    await user.type(field('Shop name'), 'Mine');
    await user.click(save());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Someone else saved these settings. Showing theirs now; make your changes again.',
    );
    expect(field('Shop name').value).toBe('Their Name');
    expect(field('Storage notice').value).toBe('THEIR NOTICE');
    await user.click(save());
    await screen.findByText('Saved.');
    expect((callsTo(calls, 'PUT', '/api/settings')[1]?.body as { version: number }).version).toBe(5);
  });

  it('uploads a logo, shows it, and removes it', async () => {
    const user = userEvent.setup();
    const calls = api({ other: (method, url) => (url === '/api/settings/logo' ? [204, null] : undefined) });
    show();
    await screen.findByDisplayValue('Made-Up Motors');
    const file = new File(['<svg xmlns="http://www.w3.org/2000/svg"/>'], 'logo.svg', { type: 'image/svg+xml' });
    await user.upload(field('Upload a logo'), file);
    expect(await screen.findByText('Logo saved.')).toBeInTheDocument();
    const [put] = callsTo(calls, 'PUT', '/api/settings/logo');
    expect([put?.body, put?.type]).toEqual([file, 'image/svg+xml']);
    expect(screen.getByRole('img', { name: 'The shop logo' }).getAttribute('src')).toMatch(/^\/shop-logo\?v=\d+$/);
    await user.click(screen.getByRole('button', { name: 'Remove the logo' }));
    expect(await screen.findByText('Logo removed.')).toBeInTheDocument();
    expect(callsTo(calls, 'DELETE', '/api/settings/logo')).toHaveLength(1);
    expect(screen.queryByRole('img', { name: 'The shop logo' })).toBeNull();
  });

  it('409: the Logo section follows the reloaded settings too', async () => {
    const user = userEvent.setup();
    const theirs = { ...SETTINGS, name: 'Their Name', version: 5, hasLogo: true };
    api({ put: () => [409, { error: 'someone else saved the settings first', current: theirs }] });
    show();
    await screen.findByDisplayValue('Made-Up Motors');
    expect(screen.queryByRole('img', { name: 'The shop logo' })).toBeNull();
    await user.click(save());
    await screen.findByRole('alert');
    expect(screen.getByRole('img', { name: 'The shop logo' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove the logo' })).toBeInTheDocument();
  });

  it("a refused logo says why", async () => {
    const user = userEvent.setup();
    api({ other: (_m, url) => (url === '/api/settings/logo' ? [413, { error: 'The logo must be at most 256 KiB.' }] : undefined) });
    show();
    await screen.findByDisplayValue('Made-Up Motors');
    await user.upload(field('Upload a logo'), new File(['x'], 'logo.png', { type: 'image/png' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The logo must be at most 256 KiB.');
  });

  it('uploads a parts list: shows the count, or the error naming its row', async () => {
    const user = userEvent.setup();
    let reply: Answer = [200, { count: 3 }];
    const calls = api({ other: (_m, url) => (url === '/api/catalog/csv' ? reply : undefined) });
    show();
    await screen.findByDisplayValue('Made-Up Motors');
    const csv = new File(['code,description,aliases,sided,part_price,labor_price\n'], 'parts.csv', { type: 'text/csv' });
    await user.upload(field('Upload a parts list (CSV)'), csv);
    expect(await screen.findByText('Parts list saved: 3 parts.')).toBeInTheDocument();
    const [put] = callsTo(calls, 'PUT', '/api/catalog/csv');
    expect([put?.body, put?.type]).toEqual([csv, 'text/csv']);
    reply = [400, { error: 'row 3: part_price must be a price from 0 to 99999.99' }];
    fireEvent.change(field('Upload a parts list (CSV)'), { target: { files: [csv] } });
    expect(await screen.findByRole('alert')).toHaveTextContent('row 3: part_price must be a price from 0 to 99999.99');
    expect(screen.getByText(/nothing changed/i)).toBeInTheDocument();
  });

  it('says so when the settings cannot be loaded', async () => {
    mockFetch(() => [500, { error: 'server error' }]);
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('server error');
  });
});
