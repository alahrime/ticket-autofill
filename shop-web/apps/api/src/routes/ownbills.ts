// Our own bills (billing/ownbills.ts): the first invoice number, Approve (POST /api/tickets/:id/bill), a bill's
// latest revision, Fix and Delete (with the deleted bills' notes). Admin only (no session: 401, as every /api/
// path), each request in one transaction for the admin's shop (shopRoute). by-ticket: a filled ticket's own bill
// number, for Reprint and Fix bill. Money in the replies is in dollars; the database keeps cents.
import { type RequestHandler, type Response, Router } from 'express';
import { Stale } from '@shop/domain';
import type { User } from '../accounts';
import type { BillSnapshot } from '../billing/ownbills';
import { BadInput, NotFound } from '../errors';
import { validRequest } from '../http/contract';
import { depsOf } from '../http/deps';
import { validId } from '../http/ids';
import { jsonBody } from '../http/security';
import { shopRoute } from '../http/shop-route';
import { asJson, queryValues, sensitive, SENSITIVE, signedIn } from '../view';
import { mechanicNamed, technicianChoices } from './tickets';

type Body = Record<string, unknown>;

/** :no in a path: 1 to 9 digits, else on to the 404. */
const NO = /^\d{1,9}$/;

const validNo: RequestHandler = (req, _res, next) => {
  const no = req.params['no'];
  next(typeof no === 'string' && NO.test(no) ? undefined : 'route');
};

const byOf = (user: User): string => `admin#${user.id}`;

function version(v: unknown): number {
  if (typeof v === 'number' && Number.isSafeInteger(v)) return v;
  throw new BadInput('version must be a whole number');
}

const dollars = (c: number): number => c / 100;

/** The snapshot with its money in dollars, as the replies give it. */
export function inDollars(b: BillSnapshot): unknown {
  const a = b.amounts;
  return {
    ...b,
    labor: b.labor.map((r) => ({ ...r, amount: dollars(r.amount) })),
    parts: b.parts.map((r) => ({ ...r, price: dollars(r.price), total: dollars(r.total) })),
    amounts: {
      parts: dollars(a.parts),
      labor: dollars(a.labor),
      supplies: dollars(a.supplies),
      tax: dollars(a.tax),
      total: dollars(a.total),
      deposit: dollars(a.deposit),
      balance: dollars(a.balance),
    },
  };
}

/** Stale -> 409 with the stored ticket, as the ticket routes answer; anything else goes on to the error mapping. */
function staleReply(res: Response, e: unknown): void {
  if (!(e instanceof Stale)) throw e;
  res.status(409).json({ error: e.message, ticket: asJson(e.ticket, 'admin') });
}

export function ownBillRoutes(): Router {
  const r = Router({ caseSensitive: true, strict: true });
  const admin = signedIn('admin'); // before a body is read; shopRoute then finds the same session

  r.get(
    '/api/own-bills/first-number',
    admin,
    shopRoute('admin', async ({ q }, req, res) => {
      res.json(await depsOf(req).ownBills.firstNumber(q));
    }),
  );

  r.post(
    '/api/own-bills/first-number',
    admin,
    jsonBody,
    validRequest,
    shopRoute('admin', async ({ q, user }, req, res) => {
      const own = depsOf(req).ownBills;
      const no = (req.body as Body)['invoice_no'];
      if (typeof no !== 'string') throw new BadInput('invoice_no must be 7 digits');
      if ((await own.firstNumber(q)).confirmed)
        return void res.status(409).json({ error: 'the first invoice number is already confirmed' });
      await own.confirmFirst(q, no, byOf(user)); // BadInput at or below the highest used, Refused (409) if confirmed meanwhile
      res.status(204).end();
    }),
  );

  r.post(
    '/api/tickets/:id/bill',
    admin,
    validId,
    jsonBody,
    validRequest,
    shopRoute('admin', async ({ q, user, audit }, req, res) => {
      const v = version((req.body as Body)['version']);
      const id = Number(req.params['id']);
      try {
        const bill = await depsOf(req).ownBills.approve(q, id, v, byOf(user), new Date());
        await audit('bill.approve', `bill#${bill.invoice_no}`, { ticket: id });
        res.status(201).json(inDollars(bill));
      } catch (e) {
        staleReply(res, e);
      }
    }),
  );

  r.get(
    '/api/own-bills/by-ticket/:id',
    admin,
    validId,
    shopRoute('admin', async ({ q }, req, res) => {
      const no = await depsOf(req).ownBills.ofTicket(q, Number(req.params['id']));
      if (no === null) throw new NotFound('no bill of ours for this ticket');
      res.json({ invoice_no: no });
    }),
  );

  // open estimates: no bills yet, so in no search and no report
  r.get(
    '/api/estimates',
    admin,
    shopRoute('admin', async ({ q }, req, res) => {
      const estimates = (await depsOf(req).ownBills.estimates(q)).map((e) => ({ ...e, total: e.total === null ? null : dollars(e.total) }));
      res.json({ estimates });
    }),
  );

  r.get(
    '/api/estimates/:id',
    admin,
    validId,
    shopRoute('admin', async ({ q }, req, res) => {
      const id = Number(req.params['id']);
      res.json({ bill: inDollars(await depsOf(req).ownBills.estimate(q, id)), ticket_id: id });
    }),
  );

  // the deleted bills' notes, newest first (before /:no)
  r.get(
    '/api/own-bills/deleted',
    admin,
    shopRoute('admin', async ({ q }, req, res) => {
      const deletions = (await depsOf(req).ownBills.deletions(q)).map((d) => ({ ...d, total: dollars(d.total) }));
      res.json({ deletions });
    }),
  );

  // ?rev=N: that revision as stored (read-only, what that print showed); else the latest
  r.get(
    '/api/own-bills/:no',
    admin,
    validNo,
    validRequest,
    shopRoute('admin', async ({ q }, req, res) => {
      const no = String(req.params['no']);
      const rev = queryValues(req.originalUrl, 'rev')[0];
      const own = depsOf(req).ownBills;
      const got = rev === undefined ? await own.latest(q, no) : await own.revision(q, no, Number(rev));
      if (!got) throw new NotFound(rev === undefined ? 'no such bill' : 'no such bill or revision');
      res.json({ ...got, bill: inDollars(got.bill) });
    }),
  );

  r.post(
    '/api/own-bills/:no/fix',
    sensitive(),
    validNo,
    jsonBody,
    validRequest,
    shopRoute('admin', async ({ q, user, audit }, req, res) => {
      const { ownBills, store, memberships, settings } = depsOf(req);
      const choices = await technicianChoices(q, memberships, settings);
      const no = String(req.params['no']);
      const d = req.body as Body;
      const v = version(d['version']);
      const fields = d['fields'];
      if (fields === null || typeof fields !== 'object' || Array.isArray(fields)) throw new BadInput('fields must be an object');
      const f: Body = { ...(fields as Body) };
      const got = await ownBills.latest(q, no);
      if (!got) throw new NotFound('no such bill');
      if (Object.hasOwn(f, 'mechanic')) {
        // the bill's own ticket, in this shop and this transaction: the one fix() edits
        const t = await store.get(q, got.ticket_id);
        f['mechanic'] = mechanicNamed(choices, f['mechanic'], t?.mechanic ?? ''); // as the edit route
      }
      try {
        const bill = await ownBills.fix(q, no, f, v, byOf(user), new Date());
        await audit('bill.fix', `bill#${no}`, { ticket: got.ticket_id, revision: bill.revision }); // never the fields' values
        res.json(inDollars(bill));
      } catch (e) {
        staleReply(res, e);
      }
    }, SENSITIVE),
  );

  // delete our bill: the ticket goes back to approved; the number is skipped and noted
  r.delete(
    '/api/own-bills/:no',
    sensitive(),
    validNo,
    jsonBody,
    validRequest,
    shopRoute('admin', async ({ q, user, audit }, req, res) => {
      const d = req.body as Body;
      const v = version(d['version']);
      const reason = d['reason'] ?? '';
      if (typeof reason !== 'string') throw new BadInput('reason must be text');
      const no = String(req.params['no']);
      try {
        const t = await depsOf(req).ownBills.remove(q, no, v, reason, byOf(user), new Date());
        await audit('bill.delete', `bill#${no}`, { ticket: t.id }); // never the reason
        res.json({ ticket: asJson(t, 'admin') });
      } catch (e) {
        staleReply(res, e);
      }
    }, SENSITIVE),
  );
  return r;
}
