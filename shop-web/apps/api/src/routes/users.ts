// The shop's members (shop.py: get()'s /api/mechanics and /api/users), admin only, each request one transaction in
// the admin's shop (shopRoute). People join by invite and sign in with Google: there is no password to set here.
import { Router } from 'express';
import { technicianChoices } from './tickets';
import { depsOf } from '../http/deps';
import { shopRoute } from '../http/shop-route';

export function userRoutes(): Router {
  const r = Router({ caseSensitive: true, strict: true });

  r.get(
    '/api/mechanics',
    shopRoute('admin', async ({ q }, req, res) => {
      const { memberships, settings } = depsOf(req);
      res.json({ mechanics: await technicianChoices(q, memberships, settings) }); // members, then names-only technicians
    }),
  );
  r.get(
    '/api/users',
    shopRoute('admin', async ({ q }, req, res) => {
      const members = await depsOf(req).memberships.list(q);
      res.json({ users: members.map(({ id, name, role, active, created }) => ({ id, name, role, active, created })) });
    }),
  );
  return r;
}
