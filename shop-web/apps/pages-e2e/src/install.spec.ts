// Installable: Chromium reads the manifest and its icons from the sign-in screen and finds nothing in the way
// (CDP's Page.getAppManifest and Page.getInstallabilityErrors). A persistent context, since the usual one is
// incognito, which is never installable.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { PORT } from './shop';

test('the app is installable as Myopic, with its icons', async ({ playwright, launchOptions }) => {
  const profile = mkdtempSync(join(tmpdir(), 'shop-install-e2e-'));
  const context = await playwright.chromium.launchPersistentContext(profile, launchOptions);
  try {
    const page = await context.newPage();
    await page.goto(`http://localhost:${PORT}/`);
    await expect(page.getByRole('img', { name: 'Myopic logo' })).toBeVisible();
    const cdp = await context.newCDPSession(page);
    const manifest = await cdp.send('Page.getAppManifest');
    expect(manifest.url).toBe(`http://localhost:${PORT}/manifest.webmanifest`);
    expect(manifest.errors).toEqual([]);
    const { name, icons } = JSON.parse(manifest.data ?? '{}') as { name: string; icons: Array<{ sizes: string }> };
    expect(name).toBe('Myopic');
    expect(icons.map((i) => i.sizes)).toEqual(['192x192', '512x512', '512x512']);
    expect((await cdp.send('Page.getInstallabilityErrors')).installabilityErrors).toEqual([]);
  } finally {
    await context.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
});
