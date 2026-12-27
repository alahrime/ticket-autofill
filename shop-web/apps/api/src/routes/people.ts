// The People page's API (admin only): the shop's members with their passkey counts and its live invites (staff
// emails: the admin may see them), and the writes, each sensitive (a passkey confirmation in the last 15 minutes):
// invite, withdraw an invite, change a role, remove someone, reset someone's passkeys. Removing a person, changing
// their role or resetting their passkeys ends their sessions in the same transaction, so they are out at once. A shop
// always keeps one active admin. Every write is audited in its own transaction.
import { type Request, Router } from 'express';
import type { Role } from '../accounts';
import { BadInput, NotFound } from '../errors';
import { validRequest } from '../http/contract';
import { depsOf } from '../http/deps';
import { validId } from '../http/ids';
import { jsonBody } from '../http/security';
import { shopRoute } from '../http/shop-route';
import { checkInviteRole } from '../people/invites';
import type { Q } from '../pg/db';
import { sensitive, SENSITIVE, signedIn } from '../view';

export const LAST_ADMIN = 'A shop needs at least one admin.';

type Body = Record<string, unknown>;

const idOf = (req: Request): number => Number(req.params['id']);

/**
 * The shop's active member `id`: their role, and whether another active admin would be left without them; NotFound if
 * there is none. Their row and every active admin's are locked in one statement, in id order, so two admins removing
 * or demoting each other at once wait for each other (no deadlock) and the second counts what the first left.
 */
async function lockMember(q: Q, id: number): Promise<{ role: Role; otherAdmin: boolean }> {
  const rows = await q.rows<{ id: number; role: Role }>(
    "SELECT id, role FROM memberships WHERE active AND (role = 'admin' OR id = $1) ORDER BY id FOR UPDATE",
    [id],
  );
  const m = rows.find((r) => r.id === id);
  if (!m) throw new NotFound(`no member ${id}`);
  return { role: m.role, otherAdmin: rows.some((r) => r.role === 'admin' && r.id !== id) };
}

/** BadInput when member `m` is the shop's last active admin. */
function keepsAnAdmin(m: { role: Role; otherAdmin: boolean }): void {
  if (m.role === 'admin' && !m.otherAdmin) throw new BadInput(LAST_ADMIN);
}

export function peopleRoutes(): Router {
  const r = Router({ caseSensitive: true, strict: true });

  r.get(
    '/api/people',
    signedIn('admin'),
    shopRoute('admin', async ({ q }, req, res) => {
      const { memberships, invites, config } = depsOf(req);
      const keys = await q.rows<{ id: number; n: number }>('SELECT membership_id AS id, count(*)::int AS n FROM passkeys GROUP BY membership_id');
      const count = new Map(keys.map((k) => [k.id, k.n]));
      res.json({
        members: (await memberships.list(q)).map(({ id, name, email, role, active }) => ({ id, name, email, role, active, passkeys: count.get(id) ?? 0 })),
        invites: (await invites.live(q)).map(({ id, email, role, expires }) => ({ id, email, role, expires })),
        techSignIn: config.techSignIn, // the page offers Technician only while they can sign in
      });
    }),
  );

  r.post(
    '/api/people/invites',
    sensitive(),
    jsonBody,
    validRequest,
    shopRoute('admin', async (ctx, req, res) => {
      const { email, role } = req.body as Body;
      const made = await depsOf(req).invites.create(ctx.q, email as string, checkInviteRole(role as Role, depsOf(req).config.techSignIn), ctx.user.id);
      await ctx.audit('invite.create', `invite#${made.id}`, { role: made.role }); // never the address
      res.status(201).json({ id: made.id, email: made.email, role: made.role, expires: made.expires });
    }, SENSITIVE),
  );

  r.delete(
    '/api/people/invites/:id',
    sensitive(),
    validId,
    shopRoute('admin', async (ctx, req, res) => {
      await depsOf(req).invites.withdraw(ctx.q, idOf(req));
      await ctx.audit('invite.withdraw', `invite#${idOf(req)}`);
      res.status(204).end();
    }, SENSITIVE),
  );

  r.put(
    '/api/people/:id/role',
    sensitive(),
    validId,
    jsonBody,
    validRequest,
    shopRoute('admin', async (ctx, req, res) => {
      const { memberships, sessions, config } = depsOf(req);
      const id = idOf(req);
      const role = checkInviteRole((req.body as Body)['role'] as Role, config.techSignIn); // one who couldn't sign in
      const m = await lockMember(ctx.q, id);
      if (m.role !== role) {
        keepsAnAdmin(m);
        await memberships.setRole(ctx.q, id, role);
        await sessions.endFor(ctx.q, id);
        await ctx.audit('member.role', `membership#${id}`, { role });
      }
      res.status(204).end();
    }, SENSITIVE),
  );

  r.delete(
    '/api/people/:id',
    sensitive(),
    validId,
    shopRoute('admin', async (ctx, req, res) => {
      const { memberships, passkeys, sessions } = depsOf(req);
      const id = idOf(req);
      keepsAnAdmin(await lockMember(ctx.q, id));
      await memberships.remove(ctx.q, id);
      // invited back later, they enrol again: an old passkey never comes back with them
      const count = await passkeys.removeAll(ctx.q, id);
      await sessions.endFor(ctx.q, id);
      await ctx.audit('member.remove', `membership#${id}`, { passkeys: count });
      res.status(204).end();
    }, SENSITIVE),
  );

  // they enrol again at their next sign-in
  r.delete(
    '/api/people/:id/passkeys',
    sensitive(),
    validId,
    shopRoute('admin', async (ctx, req, res) => {
      const { passkeys, sessions } = depsOf(req);
      const id = idOf(req);
      await lockMember(ctx.q, id);
      const count = await passkeys.removeAll(ctx.q, id);
      await sessions.endFor(ctx.q, id);
      await ctx.audit('passkey.reset', `membership#${id}`, { count });
      res.status(204).end();
    }, SENSITIVE),
  );
  return r;
}
