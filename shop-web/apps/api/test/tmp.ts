// Test fixtures: the repo root and a throwaway folder.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/** The repo root: the folder holding web/ (shop-web/apps/api/test -> up four). */
export const REPO_ROOT = resolve(__dirname, '..', '..', '..', '..');

/** A fresh temp folder for a test database; `done()` removes it. */
export function tempDir(): { dir: string; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'shop-api-'));
  return { dir, done: () => rmSync(dir, { recursive: true, force: true }) };
}
