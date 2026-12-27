// The installable app and the public pages: the manifest and its icons, /privacy, the signed-out sign-in screen
// (web/home.html), and on every page the manifest link, the icons and a CSP that lets no outside script run.
import { readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { type FakeGoogle, startFakeGoogle } from '@shop/oidc-testing';
import { choosePage } from '../src/http/pages';
import { makeServer, send, type TestServer } from './helpers';
import { REPO_ROOT } from './tmp';

jest.setTimeout(60_000);

let s: TestServer;
let google: FakeGoogle;

beforeAll(async () => {
  google = await startFakeGoogle();
  s = await makeServer({ google });
});
afterAll(async () => {
  await s.close();
  await google.stop();
});

const LINKS = [
  '<link rel="manifest" href="/manifest.webmanifest"',
  '<link rel="icon" type="image/png" sizes="192x192" href="/brand/icon-192.png"',
  '<link rel="apple-touch-icon" href="/brand/icon-192.png"',
];
const linked = (html: string): string[] => LINKS.filter((l) => !html.includes(l));

/** A PNG's [width, height], after checking its signature. */
async function png(path: string): Promise<{ type: unknown; cache: unknown; size: number[] }> {
  const r = await fetch(s.base + path);
  expect([path, r.status]).toEqual([path, 200]);
  const b = Buffer.from(await r.arrayBuffer());
  expect(b.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  return { type: r.headers.get('content-type'), cache: r.headers.get('cache-control'), size: [b.readUInt32BE(16), b.readUInt32BE(20)] };
}

type Icon = { src: string; sizes: string; type: string; purpose?: string };

test('the manifest names Myopic, and its icons are PNGs of the sizes it says', async () => {
  const r = await s.call('/manifest.webmanifest');
  expect([r.status, r.headers['content-type'], r.headers['cache-control']]).toEqual([
    200,
    'application/manifest+json; charset=utf-8',
    'public, max-age=3600',
  ]);
  const m = JSON.parse(r.text) as Record<string, unknown> & { icons: Icon[] };
  expect(m).toMatchObject({
    name: 'Myopic',
    short_name: 'Myopic',
    start_url: '/',
    display: 'standalone',
    background_color: expect.stringMatching(/^#[0-9a-f]{6}$/),
    theme_color: expect.stringMatching(/^#[0-9a-f]{6}$/),
  });
  expect(m.icons.map((i) => [i.sizes, i.type, i.purpose ?? 'any'])).toEqual([
    ['192x192', 'image/png', 'any'],
    ['512x512', 'image/png', 'any'],
    ['512x512', 'image/png', 'maskable'],
  ]);
  for (const i of m.icons) {
    const side = Number(i.sizes.split('x')[0]);
    expect(await png(i.src)).toEqual({ type: 'image/png', cache: 'public, max-age=3600', size: [side, side] });
  }
});

test('the logo is served as SVG with its no-script CSP; nothing else under /brand/ is', async () => {
  const r = await s.call('/brand/logo.svg');
  expect([r.status, r.headers['content-type'], r.headers['cache-control']]).toEqual([200, 'image/svg+xml', 'public, max-age=3600']);
  expect(r.headers['content-security-policy']).toBe("default-src 'none'; style-src 'unsafe-inline'");
  for (const path of ['/brand/README.md', '/brand/manifest.webmanifest', '/brand/none.png', '/brand/', '/brand/..%2Fadmin.html', '/brand/..%2F..%2Fweb%2Fbrand%2Flogo.svg', '/brand/%2e%2e%2fhome.html']) {
    const no = await send(s.base, 'GET', path);
    expect([path, no.status, no.headers['cache-control']]).toEqual([path, 404, 'no-store']);
  }
});

test('the signed-out screen: logo, name, what it is, Continue with Google and Privacy, with no script', async () => {
  for (const path of ['/', '/admin']) {
    const r = await s.call(path);
    expect(r.status).toBe(200);
    expect(r.text).toMatch(/<img [^>]*src="\/brand\/logo.svg"[^>]*alt="Myopic logo"/);
    expect(r.text).toContain('<h1>Myopic</h1>');
    expect(r.text).toContain('Shop tickets and bills, for auto repair shops.');
    expect(r.text).toContain('href="/auth/google/start">Continue with Google</a>');
    expect(r.text).toContain('<a href="/privacy">Privacy</a>');
    expect(r.text).not.toContain('<script');
    expect(linked(r.text)).toEqual([]);
  }
});

test('before Google is set up, the same screen says so and has no button', async () => {
  const off = await makeServer();
  try {
    const r = await off.call('/');
    expect([r.status, r.text.includes('Sign-in isn&#x27;t set up yet.')]).toEqual([200, true]);
    expect(r.text).not.toContain('Continue with Google');
    expect(r.text).toContain('<a href="/privacy">Privacy</a>');
  } finally {
    await off.close();
  }
});

test('/privacy is public, a draft for a lawyer, with no script and nothing real in it', async () => {
  const r = await s.call('/privacy');
  expect([r.status, r.headers['content-type']]).toEqual([200, 'text/html; charset=utf-8']);
  expect(r.text).toContain('<h1>Draft — to be checked by a lawyer.</h1>');
  expect(r.text).not.toContain('<script');
  expect(r.text).not.toMatch(/[\w.+-]+@[\w-]+\.[a-z]{2,}/i); // no real address: a placeholder
  // what the purge and bill deletion do today (libs/domain delete.ts, OwnBills.remove)
  expect(r.text).toContain('erased after 14 days, unless money was taken on it (a deposit); those are kept.');
  expect(r.text).toContain('A deleted ticket that was already approved or finished is kept too.');
  expect(r.text).toContain('If the shop deletes a bill, the bill is erased; its ticket is kept');
  // a refused sign-in is noted with its internet address only; nothing about someone with no access is kept
  expect(r.text).toContain('A refused sign-in is noted with the internet address it came from, and no shop;');
  expect(linked(r.text)).toEqual([]);
  expect((await s.call('/privacy', undefined, await s.admin())).status).toBe(200);
});

test('/privacy without web/privacy.html: a placeholder page, not a 500', async () => {
  const file = join(s.deps.config.web, 'privacy.html');
  renameSync(file, `${file}.away`);
  try {
    const r = await s.call('/privacy');
    expect([r.status, r.headers['content-type'], r.text.includes('Not built yet')]).toEqual([200, 'text/html; charset=utf-8', true]);
  } finally {
    renameSync(`${file}.away`, file);
  }
});

test('every page links the manifest and icons and runs no outside script', async () => {
  const admin = await s.admin();
  const tech = await s.tech('Al Fixit');
  const pages: Array<[string, string | undefined]> = [['/', undefined], ['/privacy', undefined], ['/admin', admin], ['/tech', tech]];
  for (const [path, who] of pages) {
    const r = await s.call(path, undefined, who);
    expect([path, r.status, linked(r.text)]).toEqual([path, 200, []]);
    const csp = String(r.headers['content-security-policy']);
    const directive = (name: string): string | undefined => csp.split('; ').find((d) => d.startsWith(`${name} `));
    expect([path, directive('script-src')]).toEqual([path, "script-src 'self' 'unsafe-inline'"]);
    expect([path, directive('default-src')]).toEqual([path, "default-src 'self'"]);
  }
  // the choose-a-shop page, and the React app's own index.html (served at /bills and the rest)
  expect(linked(choosePage([{ id: 1, name: 'Made-up Motors' }]))).toEqual([]);
  expect(linked(readFileSync(join(REPO_ROOT, 'shop-web', 'apps', 'admin-app', 'index.html'), 'utf8').replace(/(\s+vite-ignore)?\s*\/>/g, '>'))).toEqual([]);
});
