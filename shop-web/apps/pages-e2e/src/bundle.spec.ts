// The built bundle finds its files: openapi.yaml (specPath, or the server under test wouldn't answer) and, with
// no SHOP_ROOT, its root by walking up to web/admin.html (loadConfig). The walk-up runs on a copy of the bundle in a
// throwaway tree outside the repo (an empty web/admin.html at its top), never near the real tickets.db.
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join, relative } from 'node:path';
import { expect, test } from '@playwright/test';
import { MAIN, REPO } from './global-setup';

/** child is parent or below it. */
const inside = (child: string, parent: string): boolean => {
  const r = relative(parent, child);
  return r === '' || (!r.startsWith('..') && !isAbsolute(r));
};

test('the bundle finds openapi.yaml', async ({ request }) => {
  expect((await request.get('/api/me')).status()).toBe(401); // served through the contract: the spec loaded
});

test('the bundle walks up to the nearest web/admin.html', async () => {
  const root = mkdtempSync(join(tmpdir(), 'shop-walkup-'));
  try {
    expect(inside(root, REPO) || inside(REPO, root)).toBe(false); // nowhere near the real tickets.db
    mkdirSync(join(root, 'web'));
    writeFileSync(join(root, 'web', 'admin.html'), ''); // the marker loadConfig looks for
    const dist = join(root, 'shop-web', 'apps', 'api', 'dist');
    mkdirSync(dist, { recursive: true });
    copyFileSync(MAIN, join(dist, 'main.js'));
    // the @shop/api package it belongs to, with its openapi.yaml (the first test's lookup)
    for (const f of ['package.json', 'openapi.yaml']) copyFileSync(join(REPO, 'shop-web', 'apps', 'api', f), join(dist, '..', f));
    // the copy's packages, from where the real bundle finds them (the api's own, then the workspace's)
    const modules = [join(REPO, 'shop-web', 'apps', 'api', 'node_modules'), join(REPO, 'shop-web', 'node_modules')];
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_PATH: modules.join(delimiter), SHOP_PORT: '0' };
    delete env['SHOP_ROOT'];
    // serving needs the shop folder: it starts only if it found one
    const child = spawn(process.execPath, [join(dist, 'main.js')], { cwd: dist, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (c: Buffer) => (output += c.toString()));
    child.stderr.on('data', (c: Buffer) => (output += c.toString()));
    const exited = new Promise<void>((ok) => child.once('exit', () => ok()));
    try {
      await expect.poll(() => output, { timeout: 15_000 }).toMatch(/Serving on|not found|Cannot find module/);
      expect(output).not.toMatch(/web\/admin\.html not found|Cannot find module/);
      expect(output).toContain('Serving on 127.0.0.1:'); // found a root
    } finally {
      child.kill();
      await exited;
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
