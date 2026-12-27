// The Shop settings page's API (admin only): the shop's settings and whether it has a logo, the admin's save (409
// with what is stored now when someone else saved first), the logo's upload and removal, and Oil Change's lines for
// the desk (with the rule, for its wording). The rule and the first invoice number are the owner's: shown here,
// never changed here.
import type { RequestHandler } from 'express';
import { Router } from 'express';
import { nowIso } from '@shop/domain';
import { BadInput, Conflict, TooBig } from '../errors';
import { validRequest } from '../http/contract';
import { depsOf } from '../http/deps';
import { jsonBody, readBody } from '../http/security';
import { shopRoute } from '../http/shop-route';
import type { Q } from '../pg/db';
import { checkEdit } from '../settings/check';
import { LOGO_TYPES } from '../settings/logo';
import type { ShopSettings, SettingsStore } from '../settings/store';
import { sensitive, SENSITIVE, signedIn } from '../view';

/** The largest logo an upload may send (as shop_logos allows). */
export const MAX_LOGO = 256 * 1024;

/** The settings as the page reads them: with whether the shop has a logo. */
async function withLogo(store: SettingsStore, q: Q, s: ShopSettings): Promise<ShopSettings & { hasLogo: boolean }> {
  return { ...s, hasLogo: await store.hasLogo(q) };
}

/** res.locals.logo = the image sent: 400 for another type or a file that isn't one, 413 over MAX_LOGO (never read past it). */
const logoBody: RequestHandler = async (req, res, next) => {
  const type = (req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  const looksRight = LOGO_TYPES[type];
  if (!looksRight) throw new BadInput('send a PNG, JPEG or SVG image (Content-Type: image/png, image/jpeg or image/svg+xml)');
  const bytes = await readBody(req, MAX_LOGO, () => new TooBig('The logo must be at most 256 KiB.'));
  if (!looksRight(bytes)) throw new BadInput('the file is not the image its type says');
  res.locals['logo'] = { type, bytes };
  next();
};

export function settingsRoutes(): Router {
  const r = Router({ caseSensitive: true, strict: true });
  r.get('/api/settings', signedIn('admin'), validRequest, shopRoute('admin', async ({ q }, req, res) => {
    const store = depsOf(req).settings;
    res.json(await withLogo(store, q, await store.get(q)));
  }));
  r.put('/api/settings', sensitive(), jsonBody, validRequest, shopRoute('admin', async ({ q, audit }, req, res) => {
    const store = depsOf(req).settings;
    const edit = checkEdit(req.body);
    const was = await store.get(q);
    let saved: ShopSettings;
    try {
      saved = await store.put(q, edit, nowIso());
    } catch (e) {
      if (!(e instanceof Conflict)) throw e;
      throw new Conflict(e.message, { current: await withLogo(store, q, e.body['current'] as ShopSettings) });
    }
    // the keys changed, never their values
    const keys = (Object.keys(edit) as Array<keyof ShopSettings>).filter((k) => k !== 'version' && JSON.stringify(was[k]) !== JSON.stringify(saved[k]));
    if (keys.length) await audit('settings.change', 'settings', { keys: keys.sort().join(',') });
    res.json(await withLogo(store, q, saved));
  }, SENSITIVE));
  r.put('/api/settings/logo', sensitive(), logoBody, validRequest, shopRoute('admin', async ({ q, audit }, req, res) => {
    const logo = res.locals['logo'] as { type: string; bytes: Buffer };
    await depsOf(req).settings.setLogo(q, logo, nowIso());
    await audit('logo.change', 'logo', { bytes: logo.bytes.length });
    res.status(204).end();
  }, SENSITIVE));
  r.delete('/api/settings/logo', sensitive(), shopRoute('admin', async ({ q, audit }, req, res) => {
    await depsOf(req).settings.setLogo(q, null, nowIso());
    await audit('logo.change', 'logo', { bytes: 0 }); // removed
    res.status(204).end();
  }, SENSITIVE));
  r.get('/api/oil-change', signedIn('admin'), shopRoute('admin', async ({ q }, req, res) => {
    const { oilChange, rule } = await depsOf(req).settings.get(q);
    res.json({ lines: oilChange, rule }); // the rule: the desk words what a bill adds from it
  }));
  return r;
}
