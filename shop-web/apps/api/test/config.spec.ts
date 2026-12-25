// loadConfig: the server's files and where it listens. The shop's own settings are in Postgres now (settings.spec:
// the `shop-setup` command took over shop-settings.json's rules); the server no longer reads that file.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../src/config';
import { tempDir } from './tmp';

let tmp: ReturnType<typeof tempDir>;
beforeEach(() => {
  tmp = tempDir();
});
afterEach(() => tmp.done());

describe('shop-settings.json', () => {
  it('is not read by the server: no shop details or technicians in the config', () => {
    writeFileSync(join(tmp.dir, 'shop-settings.json'), JSON.stringify({ shop: { name: 'TEST SHOP' }, technicianNames: ['A TECH'] }));
    const c = loadConfig({ SHOP_ROOT: tmp.dir });
    expect(c).not.toHaveProperty('shopInfo');
    expect(c).not.toHaveProperty('technicianNames');
    expect(JSON.stringify(c)).not.toContain('TEST SHOP');
  });
});

describe('the root walk-up', () => {
  it('the root is the nearest folder holding web/admin.html', () => {
    mkdirSync(join(tmp.dir, 'a', 'web'), { recursive: true });
    writeFileSync(join(tmp.dir, 'a', 'web', 'admin.html'), '');
    const start = join(tmp.dir, 'a', 'shop-web', 'apps', 'api', 'dist');
    mkdirSync(start, { recursive: true });
    expect(loadConfig({}, start).root).toBe(join(tmp.dir, 'a'));
  });

  it('a shop.py alone no longer marks the root', () => {
    mkdirSync(join(tmp.dir, 'b', 'sub'), { recursive: true });
    writeFileSync(join(tmp.dir, 'b', 'shop.py'), '');
    expect(() => loadConfig({}, join(tmp.dir, 'b', 'sub'))).toThrow(/web\/admin\.html not found/);
  });
});
