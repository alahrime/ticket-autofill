// Bill history: the search, one row's both sides, and a customer's vehicles. Admin only. Money is in dollars
// (as the ticket API's); invoice_finals keeps cents.
import { type RequestHandler, Router } from 'express';
import { BadInput, NotFound } from '../errors';
import { validRequest } from '../http/contract';
import { depsOf } from '../http/deps';
import { shopRoute } from '../http/shop-route';
import { queryValues, signedIn } from '../view';

/** After Express decodes it: im<an InvoMax bill number as stored, odd ones too (1-40 characters)> or t<1-9 digits>. */
export const BILL_KEY = /^(im[^]{1,40}|t\d{1,9})$/;

/** On to the next route (in the end, the 404) unless :key is im<invoice number> or t<1-9 digits>. */
const validKey: RequestHandler = (req, _res, next) => {
  const key = req.params['key'];
  next(typeof key === 'string' && BILL_KEY.test(key) ? undefined : 'route');
};

/**
 * YYYY-MM-DD that is a real day, in year 1000 or later. A date input sends a year half typed (0002-, 0020-, 0202-)
 * as it is, which would ask for every bill since then; and Postgres has no year 0 (a 500 in the query, not a 400
 * here). The year is set with setFullYear: new Date(y, ...) reads 0-99 as 1900-1999.
 */
function day(v: string, name: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  const d = new Date(2000, 0, 1);
  if (m) d.setFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (!m || Number(m[1]) < 1000 || d.getFullYear() !== Number(m[1]) || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3]))
    throw new BadInput(`${name} must be a date (YYYY-MM-DD)`);
  return v;
}

const first = (url: string, name: string): string | undefined => queryValues(url, name)[0];

export function billRoutes(): Router {
  const r = Router({ caseSensitive: true, strict: true });
  const admin = signedIn('admin');

  r.get('/api/invoices', admin, validRequest, shopRoute('admin', async ({ q }, req, res) => {
    const url = req.originalUrl;
    const page = first(url, 'page');
    if (page !== undefined && !/^[1-9]\d{0,5}$/.test(page)) throw new BadInput('page must be 1 or more');
    const from = first(url, 'from');
    const to = first(url, 'to');
    const order = first(url, 'order');
    if (order !== undefined && order !== 'newest' && order !== 'oldest') throw new BadInput('order must be newest or oldest');
    res.json(
      await depsOf(req).history.search(q, {
        invoice: first(url, 'invoice'),
        name: first(url, 'name'),
        phone: first(url, 'phone'),
        tag: first(url, 'tag'),
        vin: first(url, 'vin'),
        from: from === undefined ? undefined : day(from, 'from'),
        to: to === undefined ? undefined : day(to, 'to'),
        page: page === undefined ? 1 : Number(page),
        order: first(url, 'order') === 'oldest' ? 'oldest' : 'newest',
      }),
    );
  }));

  r.get('/api/reports/tax', admin, validRequest, shopRoute('admin', async ({ q }, req, res) => {
    const url = req.originalUrl;
    const from = day(first(url, 'from') ?? '', 'from');
    const to = day(first(url, 'to') ?? '', 'to');
    if (from > to) throw new BadInput('from must be on or before to');
    const deps = depsOf(req);
    res.json({ shop: (await deps.settings.shop(q)).name, ...(await deps.history.taxReport(q, from, to)) });
  }));

  r.get('/api/invoices/:key', admin, validKey, shopRoute('admin', async ({ q }, req, res) => {
    const b = await depsOf(req).history.bill(q, String(req.params['key']));
    if (!b) throw new NotFound('no such bill');
    res.json(b);
  }));

  r.get('/api/invoices/:key/new-ticket', admin, validKey, shopRoute('admin', async ({ q }, req, res) => {
    const f = await depsOf(req).history.newTicket(q, String(req.params['key']));
    if (!f) throw new NotFound('no such bill');
    res.json(f);
  }));

  r.get('/api/customers/:phone', admin, shopRoute('admin', async ({ q }, req, res) => {
    const phone = String(req.params['phone']);
    const c = /^\d{3,15}$/.test(phone) ? await depsOf(req).history.customer(q, phone) : null;
    if (!c) throw new NotFound('no such customer');
    res.json(c);
  }));
  return r;
}
