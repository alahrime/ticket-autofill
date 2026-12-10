// User admin (shop.py: get()'s /api/mechanics and /api/users, post()'s /api/users, user()). Admin only: a
// mechanic gets 403 before any body is read, as Python's refuse(). Each request is one transaction in the
// admin's shop (shopRoute).
import { Router } from 'express';
import { checkNewSecret } from '../accounts';
import { BadInput } from '../errors';
import { technicianChoices } from './tickets';
import { validRequest } from '../http/contract';
import { depsOf } from '../http/deps';
import { validId } from '../http/ids';
import { jsonBody, sessionCookie } from '../http/security';
import { shopRoute } from '../http/shop-route';
import { signedIn } from '../view';

type Body = Record<string, unknown>;

export function userRoutes(): Router {
  const r = Router({ caseSensitive: true, strict: true });
  const admin = signedIn('admin'); // before a body is read; shopRoute then finds the same session

  r.get(
    '/api/mechanics',
    shopRoute('admin', async ({ q }, req, res) => {
      const { accounts, config } = depsOf(req);
      res.json({ mechanics: await technicianChoices(q, accounts, config.technicianNames) }); // accounts, then names-only technicians
    }),
  );
  r.get(
    '/api/users',
    shopRoute('admin', async ({ q }, req, res) => {
      res.json({ users: await depsOf(req).accounts.list(q) });
    }),
  );
  r.post(
    '/api/users',
    admin,
    jsonBody,
    validRequest,
    shopRoute('admin', async ({ q }, req, res) => {
      const d = req.body as Body;
      res.json(await depsOf(req).accounts.add(q, d['name'], d['role'], d['secret']));
    }),
  );

  // {secret} resets their PIN/password, {active: bool} turns them on or off. Everything is checked before
  // anything is written, and the request is one transaction: no half-applied change.
  r.post(
    '/api/users/:id',
    admin,
    validId,
    jsonBody,
    validRequest,
    shopRoute('admin', async ({ q, user: me }, req, res) => {
      const { accounts } = depsOf(req);
      const d = req.body as Body;
      const id = Number(req.params['id']);
      const u = await accounts.get(q, id);
      if (!u) return void res.status(404).json({ error: 'no such user' });
      const hasActive = Object.hasOwn(d, 'active');
      const hasSecret = Object.hasOwn(d, 'secret');
      if (hasActive && typeof d['active'] !== 'boolean') throw new BadInput('active must be true or false');
      if (hasSecret) checkNewSecret(u.role, d['secret']);
      // the last-admin rule is checked before its write; the secret can't fail now
      if (hasActive) await accounts.setActive(q, id, d['active'] as boolean);
      if (hasSecret) {
        await accounts.setSecret(q, id, d['secret'] as string);
        if (id === me.id && d['active'] !== false) {
          // own password: every session went; sign this device back in (they just typed it, signed in)
          const token = await accounts.sessionFor(q, id, 'admin');
          if (token) res.setHeader('Set-Cookie', sessionCookie(token, 'admin', req));
        }
      }
      res.json(await accounts.get(q, id));
    }),
  );
  return r;
}
