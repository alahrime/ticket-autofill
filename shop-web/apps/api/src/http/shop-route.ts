// Routes that work on a shop's data. The shop is the signed-in caller's, from their session (never the URL or the
// body), and the whole request runs in one transaction for it. The reply waits for COMMIT: when the handler
// throws or COMMIT fails, nothing the handler queued is sent, and the error goes to the app's error mapping.
import type { Request, RequestHandler, Response } from 'express';
import type { Role, User } from '../accounts';
import { actorOf, type AuditAction, type AuditDetail } from '../people/audit';
import type { Q } from '../pg/db';
import { admit, type Gate } from '../view';
import { depsOf } from './deps';
import { clientIp } from './security';

export type ShopCtx = {
  q: Q;
  shopId: number;
  user: User;
  /** `fn` runs once the transaction has committed, just before the reply goes; never when it rolls back. */
  onCommit(fn: () => void): void;
  /**
   * An audit entry by the caller, from their address, in this transaction: kept only if the change is. `detail`: ids,
   * numbers and field names only, never a value typed in, a customer's details or anyone's email.
   */
  audit(action: AuditAction, target: string, detail?: AuditDetail): Promise<void>;
};

/** The ServerResponse methods that put bytes on the wire. */
const WRITERS = ['writeHead', 'write', 'end', 'flushHeaders'] as const;

/**
 * Holds back everything `res` would write from now on. send() writes it, in order; drop() forgets it and puts the
 * status and headers back as they were (so the error reply carries none of the handler's, e.g. a Set-Cookie).
 */
function holdReply(res: Response): { send(): void; drop(): void } {
  const target = res as unknown as Record<string, unknown>;
  const status = res.statusCode;
  const headers = res.getHeaders();
  const own = WRITERS.map((k) => [k, Object.getOwnPropertyDescriptor(res, k)] as const);
  const held: Array<() => void> = [];
  for (const k of WRITERS) {
    const real = target[k] as (...args: unknown[]) => unknown;
    target[k] = (...args: unknown[]) => {
      held.push(() => real.apply(res, args));
      return k === 'write' ? true : res;
    };
  }
  const restore = (): void => {
    for (const [k, d] of own) {
      if (d) Object.defineProperty(res, k, d);
      else delete target[k];
    }
  };
  return {
    send() {
      restore();
      for (const write of held) write();
    },
    drop() {
      restore();
      for (const name of res.getHeaderNames()) res.removeHeader(name);
      for (const [name, value] of Object.entries(headers)) if (value !== undefined) res.setHeader(name, value);
      res.statusCode = status;
    },
  };
}

/**
 * 401 / 403 as signedIn answers them, and an admin's passkey gate (`gate`: sensitive, or open before enrolment);
 * otherwise `handler` in one transaction for the caller's shop (`role` 'any': every signed-in role), its reply sent
 * once that transaction has committed.
 */
export function shopRoute(
  role: Role | 'any',
  handler: (ctx: ShopCtx, req: Request, res: Response) => Promise<void>,
  gate: Gate = {},
): RequestHandler {
  return async (req, res) => {
    const found = await admit(req, res, role === 'any' ? [] : [role], gate);
    if (!found) return;
    const { user, shopId } = found;
    const reply = holdReply(res);
    const committed: Array<() => void> = [];
    const onCommit = (fn: () => void): void => void committed.push(fn);
    try {
      const { pg, audit } = depsOf(req);
      await pg.withShop(shopId, (q) =>
        handler(
          { q, shopId, user, onCommit, audit: (action, target, detail) => audit.write(q, { actor: actorOf(user), action, target, ip: clientIp(req), detail }) },
          req,
          res,
        ),
      );
    } catch (e) {
      reply.drop();
      throw e;
    }
    for (const fn of committed) fn();
    reply.send();
  };
}
