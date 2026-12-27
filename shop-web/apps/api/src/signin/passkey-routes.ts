// The admin's passkey routes: enrolment (open before the admin has a passkey; adding another needs a recent
// confirmation), the confirmation a sensitive action needs, and their own passkeys. Admins only: a technician is never
// asked. Each outcome is audited: passkey.add, passkey.confirm, passkey.refused with its reason.
import { type Request, type Response, Router } from 'express';
import { validRequest } from '../http/contract';
import { depsOf } from '../http/deps';
import { clientIp, jsonBody, sessionOf, tokenOf } from '../http/security';
import { type ShopCtx, shopRoute } from '../http/shop-route';
import { guard } from '../view';
import { type Outcome, passkeyLabel, REFUSED } from './passkeys';
import { confirmedRecently } from './sessions';

/** The page an admin with no passkey is sent to (the admin app's enrolment). */
export const ENROL_PAGE = '/passkey';

type Body = Record<string, unknown>;

/** The session token (a route's session was just found by it). */
const token = (req: Request): string => tokenOf(req) as string;

/** The audit entry for `outcome`, then 400 REFUSED for a refusal. True when it went through. */
async function settle({ q, user }: ShopCtx, req: Request, res: Response, outcome: Outcome, action: 'passkey.add' | 'passkey.confirm'): Promise<boolean> {
  const who = { actor: `person#${user.personId}`, target: `membership#${user.id}`, ip: clientIp(req) };
  if (outcome.ok) {
    await depsOf(req).audit.write(q, { ...who, action });
    return true;
  }
  await depsOf(req).audit.write(q, { ...who, action: 'passkey.refused', detail: { reason: outcome.reason } });
  // answered, not thrown: the shop's transaction commits, so the challenge stays used and the refusal recorded
  res.status(400).json({ error: REFUSED });
  return false;
}

/** An admin who already has a passkey adds another only within 15 minutes of a confirmation: 401 confirm if not. */
async function mayAdd(req: Request, res: Response): Promise<boolean> {
  const found = await sessionOf(req, res);
  if (!found?.enrolled || confirmedRecently(found, depsOf(req).now())) return true;
  res.status(401).json({ error: 'confirm' });
  return false;
}

export function passkeyRoutes(): Router {
  const r = Router({ caseSensitive: true, strict: true });
  const enrolling = guard(['admin'], { unenrolled: true }); // before a body is read; shopRoute finds the same session
  const open = { unenrolled: true };

  r.get(
    '/api/passkeys',
    enrolling,
    shopRoute('admin', async ({ q, user }, req, res) => {
      const keys = await depsOf(req).passkeys.list(q, user.id);
      res.json({ passkeys: keys.map((k) => ({ label: k.label, created: k.created, lastUsed: k.lastUsed })) });
    }, open),
  );

  r.post(
    '/api/passkeys/register/options',
    enrolling,
    shopRoute('admin', async ({ q, user }, req, res) => {
      if (!(await mayAdd(req, res))) return;
      res.json(await depsOf(req).webauthn.registerOptions(q, user, token(req)));
    }, open),
  );

  r.post(
    '/api/passkeys/register',
    enrolling,
    jsonBody,
    validRequest,
    shopRoute('admin', async (ctx, req, res) => {
      if (!(await mayAdd(req, res))) return;
      const body = req.body as Body;
      const label = passkeyLabel(body['label']); // a bad name is a 400 before the challenge is used
      const outcome = await depsOf(req).webauthn.register(ctx.q, ctx.user, token(req), body['response'], label);
      if (await settle(ctx, req, res, outcome, 'passkey.add')) res.status(201).json({ label });
    }, open),
  );

  // the confirmation itself needs a passkey to confirm with: no `open` here
  r.post(
    '/api/passkeys/confirm/options',
    guard(['admin'], {}),
    shopRoute('admin', async ({ q, user }, req, res) => {
      res.json(await depsOf(req).webauthn.confirmOptions(q, user, token(req)));
    }),
  );

  r.post(
    '/api/passkeys/confirm',
    guard(['admin'], {}),
    jsonBody,
    validRequest,
    shopRoute('admin', async (ctx, req, res) => {
      const outcome = await depsOf(req).webauthn.confirm(ctx.q, ctx.user, token(req), (req.body as Body)['response']);
      if (await settle(ctx, req, res, outcome, 'passkey.confirm')) res.status(204).end();
    }),
  );
  return r;
}
