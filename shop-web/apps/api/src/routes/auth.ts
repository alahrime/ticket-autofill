// The pages and sign-out (shop.py: get()'s page routes): the sign-in screen at /, each role's page, /api/me and
// /logout. Signing in is Continue with Google (signin/routes.ts).
import { type Request, type Response, Router } from 'express';
import { depsOf } from '../http/deps';
import { noteActor } from '../http/log';
import { redirect, sendHtml, signInPage, webPage } from '../http/pages';
import { clientIp, sessionCookie, sessionOf, type SignedIn, tokenOf } from '../http/security';
import { shopRoute } from '../http/shop-route';
import { ENROL_PAGE } from '../signin/passkey-routes';
import { HOME } from '../signin/routes';

const PAGES = [
  ['/admin', 'admin', 'admin'],
  ['/tech', 'mechanic', 'tech'],
] as const; // page, the role it's served to, its web/ file

/** The caller's live session, recorded for the log line. */
async function signedIn(req: Request, res: Response): Promise<SignedIn | null> {
  const found = await sessionOf(req, res);
  noteActor(res, found?.user ?? null);
  return found;
}

/** The sign-in screen ("Continue with Google" once Google's values are set). */
const signInScreen = async (req: Request, res: Response): Promise<void> => {
  const { config, google } = depsOf(req);
  sendHtml(res, 200, await signInPage(config.web, google !== null));
};

export function authRoutes(): Router {
  const r = Router({ caseSensitive: true, strict: true });

  r.get('/', async (req, res) => {
    const u = (await signedIn(req, res))?.user;
    if (u) return redirect(res, 302, HOME[u.role]);
    await signInScreen(req, res);
  });
  r.get('/signin', (_req, res) => redirect(res, 302, '/'));
  r.get('/desk', (_req, res) => redirect(res, 302, '/admin'));
  r.get('/checkin', (_req, res) => redirect(res, 303, '/')); // the check-in kiosk is retired
  for (const [path, role, file] of PAGES) {
    r.get(path, async (req, res) => {
      // technicians don't sign in while MYOPIC_TECH_SIGNIN is off: no phone page at all
      if (role === 'mechanic' && !depsOf(req).config.techSignIn) return void res.status(404).json({ error: 'not found' });
      const found = await signedIn(req, res);
      if (found?.user.role === role) {
        if (role === 'admin' && !found.enrolled) return redirect(res, 302, ENROL_PAGE); // a passkey first
        return sendHtml(res, 200, await webPage(depsOf(req).config.web, file));
      }
      await signInScreen(req, res);
    });
  }
  r.get(
    '/api/me',
    shopRoute('any', async ({ q, user }, req, res) => {
      // the pages' header: the settings name, else the shop's own (a shop with no settings yet)
      res.json({ role: user.role, name: user.name, id: user.id, shop: await depsOf(req).settings.shop(q) });
    }, { unenrolled: true }),
  );
  r.post('/logout', async (req, res) => {
    const found = await sessionOf(req, res);
    noteActor(res, found?.user ?? null);
    const { pg, audit, sessions, config } = depsOf(req);
    if (found)
      await pg.withShop(found.shopId, (q) =>
        audit.write(q, { actor: `person#${found.user.personId}`, action: 'signout', target: `membership#${found.user.id}`, ip: clientIp(req) }),
      );
    await sessions.end(tokenOf(req));
    redirect(res, 303, '/', { 'Set-Cookie': sessionCookie(null, null, config.appOrigin) });
  });
  return r;
}
