// The React admin app (shop-web/apps/admin-app, built into config.app): its pages /bills, /jobs and the bill
// print page /bills/<no>/print for a signed-in admin, and its built files under /app/assets/. Nothing outside
// config.app/assets is ever served, folders are never listed, and an unknown file type is 404. Also the public files
// of web/: /privacy, the logo and icons under /brand/ and /manifest.webmanifest.
import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import { type Request, type RequestHandler, type Response, Router } from 'express';
import { depsOf } from '../http/deps';
import { noteActor } from '../http/log';
import { page, redirect, sendHtml, webPage } from '../http/pages';
import { BRAND_CACHE, sessionOf } from '../http/security';
import { shopRoute } from '../http/shop-route';
import { ENROL_PAGE } from '../signin/passkey-routes';

export const APP_PAGES = ['/passkey', '/bills', '/jobs', '/tax-report', '/estimates', '/settings', '/people', '/audit', /^\/bills\/\d{1,7}\/print$/, /^\/estimates\/\d{1,9}\/print$/] as const;
const ASSETS = '/app/assets/';
export const ASSET_CACHE = 'public, max-age=31536000, immutable';
/** The one built file whose name has no hash (the desk imports it by name): asked for afresh each time. */
export const DESK_PASSKEY = 'passkey.js';

/** The types Vite's build writes (and nothing else is served). */
export const ASSET_TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const NOT_BUILT = page(
  'Not built yet',
  '<p>The admin app isn\'t built yet: <code>cd shop-web &amp;&amp; npx nx build admin-app</code>.</p><p><a href="/admin">Back to tickets</a></p>',
);

const inside = (child: string, parent: string): boolean => {
  const r = relative(parent, child);
  return r !== '' && !r.startsWith('..') && !isAbsolute(r);
};

/**
 * The file under `dir` that URL path `raw` (still percent-encoded, after /app/assets/) names, or null for anything
 * that could step outside it: `..` (plain or encoded), backslashes, NUL, a drive or an absolute path, bad escapes.
 */
export function assetPath(dir: string, raw: string): string | null {
  let name: string;
  try {
    name = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (!name || /[\\\0:]/.test(name) || name.startsWith('/')) return null;
  const parts = name.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return null;
  const file = resolve(dir, ...parts);
  return inside(file, resolve(dir)) ? file : null;
}

const notFound = (res: Response): void => void res.status(404).json({ error: 'not found' });

/** A file in config.app/assets: its own type, cached for good (the build names each by its hash; passkey.js not). */
const asset: RequestHandler = async (req: Request, res: Response) => {
  const dir = join(depsOf(req).config.app, 'assets');
  const file = assetPath(dir, req.path.slice(ASSETS.length));
  const type = file ? ASSET_TYPES[extname(file).toLowerCase()] : undefined;
  if (!file || !type) return notFound(res);
  let body: Buffer;
  try {
    // the real path too: a link inside assets/ pointing out of it is refused like `..`
    const [real, realDir] = await Promise.all([realpath(file), realpath(dir)]);
    if (!inside(real, realDir) || !(await stat(real)).isFile()) return notFound(res);
    body = await readFile(real);
  } catch {
    return notFound(res); // missing (or gone meanwhile)
  }
  const cache = req.path === `${ASSETS}${DESK_PASSKEY}` ? 'no-cache' : ASSET_CACHE;
  res.status(200).set({ 'Content-Type': type, 'Cache-Control': cache }).send(body);
};

const BRAND = '/brand/';
/** All /brand/ serves: the logo and icons (web/brand/ also holds its README). */
const BRAND_TYPES: Record<string, string> = { '.svg': 'image/svg+xml', '.png': 'image/png' };

/** A file of web/brand/ to anyone, or 404. */
async function brandFile(req: Request, res: Response, name: string, type: string): Promise<void> {
  const file = assetPath(join(depsOf(req).config.web, 'brand'), name);
  if (!file) return notFound(res);
  let body: Buffer;
  try {
    body = await readFile(file);
  } catch {
    return notFound(res);
  }
  res.status(200).set({ 'Content-Type': type, 'Cache-Control': BRAND_CACHE }).send(body);
}

const brand: RequestHandler = async (req, res) => {
  const name = req.path.slice(BRAND.length);
  const type = BRAND_TYPES[extname(name)];
  if (!type) return notFound(res);
  await brandFile(req, res, name, type);
};

/** The public privacy policy (web/privacy.html, read fresh; a placeholder when it's missing). */
const privacy: RequestHandler = async (req, res) => {
  sendHtml(res, 200, await webPage(depsOf(req).config.web, 'privacy'));
};

/**
 * /bills, /jobs, /bills/<no>/print and the rest: the app's index.html, read fresh, to an admin (one with no passkey
 * yet: only /passkey, the others send them there); anyone else goes to /admin (its sign-in).
 */
const appPage: RequestHandler = async (req, res) => {
  const found = await sessionOf(req, res);
  noteActor(res, found?.user ?? null);
  if (found?.user.role !== 'admin') return redirect(res, 303, '/admin');
  if (!found.enrolled && req.path !== ENROL_PAGE) return redirect(res, 302, ENROL_PAGE);
  let html: Buffer | string;
  try {
    html = await readFile(join(depsOf(req).config.app, 'index.html'));
  } catch {
    html = NOT_BUILT;
  }
  sendHtml(res, 200, html);
};

/**
 * /shop-logo: the signed-in admin's shop's logo (shop_logos) for the bill's print page; 404 when the shop has none.
 * An SVG never runs script.
 */
const shopLogo = shopRoute('admin', async ({ q }, req, res) => {
  const logo = await depsOf(req).settings.logo(q);
  if (!logo) return notFound(res);
  // nosniff comes from securityHeaders, and so does an SVG's no-script CSP (it strips any other on non-HTML)
  res.set({ 'Content-Type': logo.type, 'Cache-Control': 'no-cache' });
  res.status(200).send(logo.bytes);
});

/** Not an admin (signed out, or a technician): to /admin, its sign-in, before shopRoute would answer 401 / 403. */
const adminOnly: RequestHandler = async (req, res, next) => {
  const s = (await sessionOf(req, res))?.user ?? null;
  noteActor(res, s);
  if (s?.role !== 'admin') return redirect(res, 303, '/admin');
  next();
};

export function appRoutes(): Router {
  const r = Router({ caseSensitive: true, strict: true });
  r.get('/shop-logo', adminOnly, shopLogo);
  r.get('/privacy', privacy);
  r.get('/manifest.webmanifest', (req, res) => brandFile(req, res, 'manifest.webmanifest', 'application/manifest+json; charset=utf-8'));
  r.get(/^\/brand\/./, brand);
  for (const p of APP_PAGES) r.get(p, appPage);
  r.get(/^\/app\/assets\/./, asset);
  return r;
}
