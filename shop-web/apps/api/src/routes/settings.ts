// The Shop settings page's API (admin only): the shop's settings and whether it has a logo, the admin's save (409
// with what is stored now when someone else saved first), the logo's upload and removal, and Oil Change's lines for
// the desk. The rule and the first invoice number are the owner's: shown here, never changed here.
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
import type { ShopSettings, SettingsStore } from '../settings/store';
import { signedIn } from '../view';

/** The largest logo an upload may send (as shop_logos allows). */
export const MAX_LOGO = 256 * 1024;

/** The types a logo may be, and how each file starts (so a file is what it says it is). */
const LOGO_TYPES: Record<string, (b: Buffer) => boolean> = {
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/svg+xml': (b) => /<svg[\s>/]/i.test(b.toString('utf8')),
};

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
  r.put('/api/settings', signedIn('admin'), jsonBody, validRequest, shopRoute('admin', async ({ q }, req, res) => {
    const store = depsOf(req).settings;
    const edit = checkEdit(req.body);
    let saved: ShopSettings;
    try {
      saved = await store.put(q, edit, nowIso());
    } catch (e) {
      if (!(e instanceof Conflict)) throw e;
      throw new Conflict(e.message, { current: await withLogo(store, q, e.body['current'] as ShopSettings) });
    }
    res.json(await withLogo(store, q, saved));
  }));
  r.put('/api/settings/logo', signedIn('admin'), logoBody, validRequest, shopRoute('admin', async ({ q }, req, res) => {
    await depsOf(req).settings.setLogo(q, res.locals['logo'] as { type: string; bytes: Buffer }, nowIso());
    res.status(204).end();
  }));
  r.delete('/api/settings/logo', signedIn('admin'), shopRoute('admin', async ({ q }, req, res) => {
    await depsOf(req).settings.setLogo(q, null, nowIso());
    res.status(204).end();
  }));
  r.get('/api/oil-change', signedIn('admin'), shopRoute('admin', async ({ q }, req, res) => {
    res.json({ lines: (await depsOf(req).settings.get(q)).oilChange });
  }));
  return r;
}
