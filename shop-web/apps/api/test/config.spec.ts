// shop-settings.json: the shop's details and technician names (made-up values only).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../src/config';
import { tempDir } from './tmp';

const EMPTY_SHOP = { name: '', address: [], phone: '', hours: '' };
const SHOP = { name: 'TEST SHOP', address: ['1 MAIN ST', 'ANYTOWN, VA 00000'], phone: '(555)010-0001', hours: 'M-F 8-5' };

let tmp: ReturnType<typeof tempDir>;
let warn: jest.SpyInstance;
const settings = (v: unknown): void => writeFileSync(join(tmp.dir, 'shop-settings.json'), typeof v === 'string' ? v : JSON.stringify(v));
const load = (): ReturnType<typeof loadConfig> => loadConfig({ SHOP_ROOT: tmp.dir });

beforeEach(() => {
  tmp = tempDir();
  warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  warn.mockRestore();
  tmp.done();
});

describe('shop in shop-settings.json', () => {
  it('loads as given', () => {
    settings({ shop: SHOP });
    const c = load();
    expect(c.shopInfo).toEqual(SHOP);
    expect(warn).not.toHaveBeenCalled();
  });

  it('a missing file gives the empty shop, no warning', () => {
    const c = load();
    expect(c.shopInfo).toEqual(EMPTY_SHOP);
    expect(warn).not.toHaveBeenCalled();
  });

  it('a file without the keys gives the defaults, no warning', () => {
    settings({});
    const c = load();
    expect(c.shopInfo).toEqual(EMPTY_SHOP);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ['shop is a list', []],
    ['shop is a number', 5],
    ['shop.name is a number', { ...SHOP, name: 5 }],
    ['shop.address holds a number', { ...SHOP, address: ['1 MAIN ST', 2] }],
    ['shop.address is text', { ...SHOP, address: '1 MAIN ST' }],
    ['shop.phone is missing', { name: 'TEST SHOP', address: [], hours: '' }],
    ['shop.name is 81 characters', { ...SHOP, name: 'X'.repeat(81) }],
    ['shop.address has 6 lines', { ...SHOP, address: ['A', 'B', 'C', 'D', 'E', 'F'] }],
    ['shop.name has a newline', { ...SHOP, name: 'TEST\nSHOP' }],
    ['shop.hours has a control character', { ...SHOP, hours: 'M-F\u00078-5' }],
  ])('%s: the empty shop and one warning', (_why, shop) => {
    settings({ technicianNames: ['TEST TECH ONE'], shop });
    const c = load();
    expect(c.technicianNames).toEqual(['TEST TECH ONE']); // the good key is kept
    expect(c.shopInfo).toEqual(EMPTY_SHOP);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('shop');
  });

  it('80 characters and 5 address lines are fine', () => {
    const shop = { ...SHOP, name: 'X'.repeat(80), address: ['A', 'B', 'C', 'D', 'E'] };
    settings({ shop });
    expect(load().shopInfo).toEqual(shop);
    expect(warn).not.toHaveBeenCalled();
  });

  it('one bad key keeps the others', () => {
    settings({ technicianNames: ['TEST TECH ONE'], shop: 5 });
    const c = load();
    expect(c.technicianNames).toEqual(['TEST TECH ONE']);
    expect(c.shopInfo).toEqual(EMPTY_SHOP);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('two bad keys: still one warning, naming both', () => {
    settings({ shop: 5, technicianNames: 'TEST TECH ONE' });
    load();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('shop, technicianNames');
  });

  it('invalid JSON gives all defaults and one warning', () => {
    settings('{ nope');
    const c = load();
    expect(c.shopInfo).toEqual(EMPTY_SHOP);
    expect(c.technicianNames).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('a v1 shop-settings.json', () => {
  it('a v1 shop-settings.json loads without a warning', () => {
    settings({ invomaxDir: null, backupTargets: ['E:'], ownBilling: false, shop: SHOP, technicianNames: ['A TECH'] });
    const c = load();
    expect(warn).not.toHaveBeenCalled();
    expect(c.shopInfo).toEqual(SHOP);
    expect(c.technicianNames).toEqual(['A TECH']);
    expect(c).not.toHaveProperty('ownBilling');
  });

  it('unknown keys stay ignored', () => {
    settings({ somethingNew: 1, shop: SHOP });
    expect(load().shopInfo).toEqual(SHOP);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('technicianNames in shop-settings.json', () => {
  it('defaults to none, with no warning', () => {
    expect(load().technicianNames).toEqual([]);
    settings({ shop: SHOP });
    expect(load().technicianNames).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('keeps the names trimmed, in order, once each (case ignored)', () => {
    settings({ technicianNames: ['  TEST TECH ONE ', 'TEST TECH TWO', 'test tech one', 'X'.repeat(40)] });
    expect(load().technicianNames).toEqual(['TEST TECH ONE', 'TEST TECH TWO', 'X'.repeat(40)]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('drops a bad name, keeps the rest, and warns once naming the key', () => {
    settings({ shop: SHOP, technicianNames: ['TEST TECH ONE', '', '   ', 'X'.repeat(41), 'TEST\nTECH', 'TEST\u0007TECH', 7, null, 'TEST TECH TWO'] });
    const c = load();
    expect(c.technicianNames).toEqual(['TEST TECH ONE', 'TEST TECH TWO']);
    expect(c.shopInfo).toEqual(SHOP);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('technicianNames');
  });

  it.each([
    ['text', 'TEST TECH ONE'],
    ['an object', { name: 'TEST TECH ONE' }],
    ['null', null],
  ])('as %s: none, and one warning', (_why, v) => {
    settings({ technicianNames: v });
    expect(load().technicianNames).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('technicianNames');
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
