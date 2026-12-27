import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { mockFetch, renderWithClient } from './test-utils';

afterEach(() => vi.unstubAllGlobals());

describe('App', () => {
  it('routes /bills to Bill history, with Back to board, New ticket and Bill history in the header', async () => {
    mockFetch(() => [200, { rows: [], total: 0, page: 1, per_page: 50 }]);
    window.history.replaceState(null, '', '/bills');
    renderWithClient(<App />);
    expect(screen.getByRole('heading', { level: 1, name: 'Bill history' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to board' })).toHaveAttribute('href', '/admin');
    expect(screen.getByRole('link', { name: 'New ticket' })).toHaveAttribute('href', '/admin#new');
    expect(screen.getByRole('link', { name: 'Bill history' })).toHaveAttribute('aria-current', 'page');
    expect(document.title).toBe('Bill history - Shop admin');
  });

  it('the menu holds the rest: opens and closes with its button, Escape or a click outside', async () => {
    const user = userEvent.setup();
    mockFetch(() => [200, { rows: [], total: 0, page: 1, per_page: 50 }]);
    window.history.replaceState(null, '', '/bills');
    renderWithClient(<App />);
    const button = screen.getByRole('button', { name: 'Menu' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('link', { name: 'Deleted' })).not.toBeInTheDocument();
    await user.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    const panel = document.getElementById(button.getAttribute('aria-controls') ?? '') as HTMLElement;
    const links = within(panel).getAllByRole('link').map((a) => [a.textContent, a.getAttribute('href')]);
    expect(links).toEqual([
      ['Saved estimates', '/estimates'],
      ['Shop settings', '/settings'],
      ['People', '/people'],
      ['Audit log', '/audit'],
      ['Deleted', '/admin#deleted'],
    ]);
    expect(within(panel).getByRole('button', { name: 'Sign out' }).closest('form')).toHaveAttribute('action', '/logout');
    await user.keyboard('{Escape}');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveFocus();
    await user.click(button);
    await user.click(screen.getByRole('heading', { level: 1 }));
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });

  it('routes /jobs to the job mapping placeholder', () => {
    mockFetch(() => undefined);
    window.history.replaceState(null, '', '/jobs');
    renderWithClient(<App />);
    expect(screen.getByRole('heading', { level: 1, name: 'Job mapping' })).toBeInTheDocument();
  });

  it('routes /bills/<no>/print to the bare print page: no header', async () => {
    mockFetch(() => undefined);
    vi.stubGlobal('print', vi.fn());
    window.history.replaceState(null, '', '/bills/9000010/print?noprint=1');
    renderWithClient(<App />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not be loaded/i);
    expect(screen.queryByRole('link', { name: 'Back to board' })).not.toBeInTheDocument();
    expect(screen.queryByRole('banner')).not.toBeInTheDocument();
  });

  it('routes /tax-report to the report, its button marked in the header', () => {
    mockFetch(() => undefined);
    window.history.replaceState(null, '', '/tax-report');
    renderWithClient(<App />);
    expect(screen.getByRole('heading', { level: 1, name: 'Monthly Tax Gross Income' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Monthly Tax Gross Income' })).toHaveAttribute('aria-current', 'page');
  });

  it('routes /settings to Shop settings, marked in the menu', async () => {
    const user = userEvent.setup();
    mockFetch(() => undefined);
    window.history.replaceState(null, '', '/settings');
    renderWithClient(<App />);
    expect(screen.getByRole('heading', { level: 1, name: 'Shop settings' })).toBeInTheDocument();
    expect(document.title).toBe('Shop settings - Shop admin');
    await user.click(screen.getByRole('button', { name: 'Menu' }));
    expect(screen.getByRole('link', { name: 'Shop settings' })).toHaveAttribute('aria-current', 'page');
  });

  it('routes /people and /audit to their pages, marked in the menu', async () => {
    const user = userEvent.setup();
    mockFetch(() => undefined);
    for (const [path, title] of [['/people', 'People'], ['/audit', 'Audit log']]) {
      window.history.replaceState(null, '', path);
      const { unmount } = renderWithClient(<App />);
      expect(screen.getByRole('heading', { level: 1, name: title })).toBeInTheDocument();
      expect(document.title).toBe(`${title} - Shop admin`);
      await user.click(screen.getByRole('button', { name: 'Menu' }));
      expect(screen.getByRole('link', { name: title })).toHaveAttribute('aria-current', 'page');
      unmount();
    }
  });

  it('anything else says so', () => {
    mockFetch(() => undefined);
    window.history.replaceState(null, '', '/app/x');
    renderWithClient(<App />);
    expect(screen.getByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument();
  });

  it('the header names the shop and every title ends with it, once /api/me answers', async () => {
    const me = { role: 'admin', name: 'Pat Desk', id: 1, shop: { slug: 'madeup', name: 'MADEUP MOTORS' } };
    mockFetch((_m, url) => (url === '/api/me' ? [200, me] : [200, { rows: [], total: 0, page: 1, per_page: 50 }]));
    window.history.replaceState(null, '', '/bills');
    renderWithClient(<App />);
    expect(await within(screen.getByRole('banner')).findByText('MADEUP MOTORS')).toBeInTheDocument();
    expect(document.title).toBe('Bill history - Shop admin · MADEUP MOTORS');
  });

  it('a print page title ends with the shop name too', async () => {
    const me = { role: 'admin', name: 'Pat Desk', id: 1, shop: { slug: 'madeup', name: 'MADEUP MOTORS' } };
    mockFetch((_m, url) => (url === '/api/me' ? [200, me] : undefined));
    vi.stubGlobal('print', vi.fn());
    window.history.replaceState(null, '', '/bills/9000010/print?noprint=1');
    renderWithClient(<App />);
    await screen.findByRole('alert');
    await vi.waitFor(() => expect(document.title).toBe('Bill 9000010 - Shop admin · MADEUP MOTORS'));
  });

  it('after Shop settings saves a new name (or reloads one after a 409), the header and title follow it', async () => {
    const user = userEvent.setup();
    const settings = {
      name: 'OLD MOTORS', address: [], phone: '', hours: '', technicianNames: [], billNotice: '', oilChange: [],
      firstInvoiceNo: 1000000, rule: { taxRateBp: 600, taxLabor: false, taxSupplies: true, suppliesBp: 500, suppliesCapCents: 2000 },
      version: 1, hasLogo: false,
    };
    let stored = settings;
    let conflict = false;
    mockFetch((method, url, body) => {
      if (url === '/api/me') return [200, { role: 'admin', name: 'Pat Desk', id: 1, shop: { slug: 'madeup', name: stored.name } }];
      if (url === '/api/settings' && method === 'GET') return [200, stored];
      if (url === '/api/settings' && method === 'PUT') {
        if (conflict) {
          stored = { ...stored, name: 'THEIR MOTORS', version: stored.version + 1 };
          return [409, { error: 'someone else saved the settings first', current: stored }];
        }
        stored = { ...stored, ...(body as object), version: stored.version + 1 };
        return [200, stored];
      }
      return undefined;
    });
    window.history.replaceState(null, '', '/settings');
    renderWithClient(<App />);
    const banner = screen.getByRole('banner');
    expect(await within(banner).findByText('OLD MOTORS')).toBeInTheDocument();
    const name = await screen.findByLabelText('Shop name', { selector: 'input' });
    await user.clear(name);
    await user.type(name, 'NEW MOTORS');
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await within(banner).findByText('NEW MOTORS')).toBeInTheDocument();
    await vi.waitFor(() => expect(document.title).toBe('Shop settings - Shop admin · NEW MOTORS'));
    conflict = true;
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await within(banner).findByText('THEIR MOTORS')).toBeInTheDocument();
  });
});
