// The Audit log page's API (admin only, sensitive: a passkey confirmation in the last 15 minutes): the shop's entries,
// newest first, a page at a time (`before` the last id of the page before, `limit` 1 to 200, 50 by default), each
// actor by their name ('cli' for the command line).
import { Router } from 'express';
import { BadInput } from '../errors';
import { validRequest } from '../http/contract';
import { depsOf } from '../http/deps';
import { shopRoute } from '../http/shop-route';
import { queryValues, sensitive, SENSITIVE } from '../view';

export const AUDIT_PAGE = 50;
export const AUDIT_MAX = 200;

/** Query parameter `name`: a whole number from `min` to `max`, or `fallback` when not given. */
function whole(url: string, name: string, min: number, max: number, fallback?: number): number | undefined {
  const v = queryValues(url, name)[0];
  if (v === undefined) return fallback;
  const n = /^\d{1,15}$/.test(v) ? Number(v) : NaN;
  if (!(n >= min && n <= max)) throw new BadInput(`${name} must be a whole number from ${min} to ${max}`);
  return n;
}

export function auditRoutes(): Router {
  const r = Router({ caseSensitive: true, strict: true });
  r.get(
    '/api/audit',
    sensitive(),
    validRequest,
    shopRoute('admin', async ({ q }, req, res) => {
      const before = whole(req.originalUrl, 'before', 1, Number.MAX_SAFE_INTEGER);
      const limit = whole(req.originalUrl, 'limit', 1, AUDIT_MAX, AUDIT_PAGE) as number;
      res.json({ entries: await depsOf(req).audit.list(q, { before, limit, names: true }) });
    }, SENSITIVE),
  );
  return r;
}
