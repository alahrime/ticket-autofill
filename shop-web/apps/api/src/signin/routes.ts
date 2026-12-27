// Continue with Google: the start, Google's return and the shop picker. A sign-in's state lives in signins (hashed,
// 10 minutes, used once) and in a cookie of the browser that started it. Joining is by invite only; the shop comes
// from the person's memberships, never from the URL, the body or Google. Every sign-in writes signin.ok or
// signin.refused (its reason: state, token, unverified, no-access or rate) to the audit log; nothing about a refused
// one is kept but that entry (and the person's row, for someone already a person or with a live invite).
import { randomBytes } from 'node:crypto';
import { type Request, type Response, Router } from 'express';
import { clientKey, type Role } from '../accounts';
import { depsOf } from '../http/deps';
import { className, logLine } from '../http/log';
import { choosePage, NO_ACCESS, REFUSED, sendHtml, signInPage, TOO_MANY } from '../http/pages';
import { clientIp, cookieOf, pendingCookie, pendingName, readForm, sessionCookie, tokenOf } from '../http/security';
import { normalEmail } from '../people/invites';
import { tokenHash } from './sessions';

const SIGNIN_LIMIT = 20; // requests per client address per window, for the start and for the return
const SIGNIN_WINDOW = 300;
const STATE_LIFE = 600; // a sign-in under way lasts 10 minutes
export const HOME: Record<Role, string> = { admin: '/admin', mechanic: '/tech' };

type Reason = 'state' | 'token' | 'unverified' | 'no-access' | 'rate';
const STATUS: Record<Reason, number> = { state: 400, token: 400, unverified: 400, 'no-access': 403, rate: 429 };

/** The refused sign-in on record (with no shop) and its page; the sign-in under way is forgotten. */
async function refuse(req: Request, res: Response, reason: Reason, personId?: number): Promise<void> {
  const { pg, audit, config } = depsOf(req);
  await pg.platform((q) =>
    audit.write(q, { actor: personId ? `person#${personId}` : 'unknown', action: 'signin.refused', ip: clientIp(req), detail: { reason } }),
  );
  const line = reason === 'no-access' ? NO_ACCESS : reason === 'rate' ? TOO_MANY : REFUSED;
  sendHtml(res, STATUS[reason], await signInPage(config.web, true, line), { 'Set-Cookie': pendingCookie(null, 0, config.appOrigin) });
}

/** True (and the 429 page sent) when this client has gone past the limit for `route`; its first refusal is on record. */
async function limited(req: Request, res: Response, route: 'start' | 'callback'): Promise<boolean> {
  const { pg, rateLimit, now } = depsOf(req);
  const n = await pg.platform((q) => rateLimit.count(q, `signin:${route}:${clientKey(clientIp(req))}`, SIGNIN_WINDOW));
  if (n <= SIGNIN_LIMIT) return false;
  res.setHeader('Retry-After', String(Math.ceil(SIGNIN_WINDOW - (now() % SIGNIN_WINDOW))));
  if (n === SIGNIN_LIMIT + 1) await refuse(req, res, 'rate');
  else sendHtml(res, 429, await signInPage(depsOf(req).config.web, true, TOO_MANY));
  return true;
}

/** Deletes the sign-in under way with this state at `step` -> its row, or null when there is none or it ran out. */
async function takeState<T extends object>(req: Request, state: string | null, step: 'google' | 'choose', columns: string): Promise<T | null> {
  if (!state) return null;
  const { pg, now } = depsOf(req);
  const row = await pg.platform((q) =>
    q.one<T & { expires: number }>(`DELETE FROM signins WHERE state_hash = $1 AND step = $2 RETURNING expires, ${columns}`, [
      tokenHash(state),
      step,
    ]),
  );
  return row && row.expires > now() ? row : null;
}

/**
 * Signs the person in to `shopId` if they are an active member there who may sign in: a session, signin.ok, and to
 * their role's home. Whatever this device was signed in as before is signed out. Else the "no access" page.
 */
async function signInTo(req: Request, res: Response, personId: number, shopId: number): Promise<void> {
  const { pg, sessions, audit, config } = depsOf(req);
  const made = await pg.withShop(shopId, async (q) => {
    const m = await q.one<{ id: number; role: Role }>(
      `SELECT m.id, m.role FROM memberships m JOIN shops s ON s.id = m.shop_id AND s.status = 'active'
       WHERE m.person_id = $1 AND m.active FOR SHARE OF m`,
      [personId],
    );
    if (!m || (m.role === 'mechanic' && !config.techSignIn)) return null;
    const token = await sessions.create(q, m, { id: personId });
    await audit.write(q, { actor: `person#${personId}`, action: 'signin.ok', target: `membership#${m.id}`, ip: clientIp(req) });
    return { token, role: m.role };
  });
  if (!made) return refuse(req, res, 'no-access', personId);
  await sessions.end(tokenOf(req));
  try {
    await sessions.prune(); // every shop's ended sessions; a failure here never fails the sign-in
  } catch (e) {
    logLine(config.log, `error session prune ${className(e)}`);
  }
  res.setHeader('Set-Cookie', [sessionCookie(made.token, made.role, config.appOrigin), pendingCookie(null, 0, config.appOrigin)]);
  res.status(303).set({ Location: HOME[made.role], 'Content-Type': 'text/plain' }).send('');
}

/** The shops this person may sign in to now, by name. */
async function shopsOf(req: Request, personId: number, email: string | null): Promise<Array<{ id: number; name: string }>> {
  const { pg, memberships, config } = depsOf(req);
  const mine = await pg.withPerson(personId, email, (q) => memberships.forPerson(q));
  return mine.filter((m) => m.active && (m.role === 'admin' || config.techSignIn)).map((m) => ({ id: m.shopId, name: m.shopName }));
}

const notSetUp = async (req: Request, res: Response): Promise<void> =>
  sendHtml(res, 503, await signInPage(depsOf(req).config.web, false));

export function signInRoutes(): Router {
  const r = Router({ caseSensitive: true, strict: true });

  r.get('/auth/google/start', async (req, res) => {
    const { google, pg, now, config } = depsOf(req);
    if (!google) return notSetUp(req, res);
    if (await limited(req, res, 'start')) return;
    let flow: Awaited<ReturnType<typeof google.start>>;
    try {
      flow = await google.start();
    } catch (e) {
      logLine(config.log, `error google ${className(e)}`); // Google's metadata unreachable: try again later
      return sendHtml(res, 502, await signInPage(config.web, true, REFUSED));
    }
    const { url, pending } = flow;
    await pg.platform(async (q) => {
      await q.run('DELETE FROM signins WHERE expires <= $1', [now()]);
      await q.run("INSERT INTO signins (state_hash, verifier, nonce, expires, step) VALUES ($1, $2, $3, $4, 'google')", [
        tokenHash(pending.state),
        pending.verifier,
        pending.nonce,
        now() + STATE_LIFE,
      ]);
    });
    res.status(302).set({ Location: url.href, 'Content-Type': 'text/plain', 'Set-Cookie': pendingCookie(pending.state, STATE_LIFE, config.appOrigin) }).send('');
  });

  r.get('/auth/google/callback', async (req, res) => {
    const { google, pg, people, invites, config, now } = depsOf(req);
    if (!google) return notSetUp(req, res);
    if (await limited(req, res, 'callback')) return;
    const state = typeof req.query['state'] === 'string' ? req.query['state'] : null;
    // the state Google sent back must be this browser's, and still waiting
    const mine = cookieOf(req, pendingName(config.appOrigin));
    const pending = state && state === mine ? await takeState<{ verifier: string; nonce: string }>(req, state, 'google', 'verifier, nonce') : null;
    if (!state || !pending) return refuse(req, res, 'state');
    let account: Awaited<ReturnType<typeof google.finish>>;
    try {
      account = await google.finish(new URL(req.originalUrl, config.appOrigin), { state, ...pending });
    } catch {
      return refuse(req, res, 'token');
    }
    if (!account.emailVerified) return refuse(req, res, 'unverified');
    // someone new becomes a person only with an invite: with none, nothing about them is kept but the refusal
    const known = await pg.platform((q) => people.bySub(q, account.sub));
    if (!known && !(await invites.anyLive(pg, account.email))) return refuse(req, res, 'no-access');
    const person = await pg.platform((q) =>
      people.upsertBySub(q, { sub: account.sub, email: account.email, name: account.name || account.email }),
    );
    await invites.accept(pg, person.id, account.email);
    const shops = await shopsOf(req, person.id, normalEmail(account.email));
    const only = shops.length === 1 ? shops[0] : undefined;
    if (!shops.length) return refuse(req, res, 'no-access', person.id);
    if (only) return signInTo(req, res, person.id, only.id);
    // several shops: they choose, with a new state for the choice
    const choice = randomBytes(32).toString('base64url');
    await pg.platform((q) =>
      q.run("INSERT INTO signins (state_hash, expires, person_id, step) VALUES ($1, $2, $3, 'choose')", [
        tokenHash(choice),
        now() + STATE_LIFE,
        person.id,
      ]),
    );
    sendHtml(res, 200, choosePage(shops), { 'Set-Cookie': pendingCookie(choice, STATE_LIFE, config.appOrigin) });
  });

  r.post('/signin/choose', async (req, res) => {
    const form = await readForm(req);
    const { config } = depsOf(req);
    const pending = await takeState<{ person_id: number }>(req, cookieOf(req, pendingName(config.appOrigin)), 'choose', 'person_id');
    if (!pending) return refuse(req, res, 'state');
    const shop = form.get('shop') ?? '';
    const shopId = /^[1-9][0-9]{0,8}$/.test(shop) ? Number(shop) : 0;
    // checked again: they are in that shop now, and may sign in to it
    if (!(await shopsOf(req, pending.person_id, null)).some((s) => s.id === shopId)) return refuse(req, res, 'no-access', pending.person_id);
    await signInTo(req, res, pending.person_id, shopId);
  });
  return r;
}
