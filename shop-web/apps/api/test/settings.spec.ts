// Shop settings in Postgres (settings/store.ts, settings/check.ts): the defaults of a shop with no row, bills that
// freeze the rule and notice they were made with, the first number, names-only technicians, /shop-logo, and the
// owner's `shop-setup` command that loads v1's files. Made-up shops, names and addresses only.
import { mkdirSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { billAmounts, SHOP1_RULE, type TaxRule, taxedCents } from '@shop/domain';
import { runShopSetupCommand } from '../src/cli';
import { BadInput, Conflict } from '../src/errors';
import { checkEdit } from '../src/settings/check';
import { DEFAULT_SETTINGS, type SettingsEdit, SettingsStore } from '../src/settings/store';
import type { Q } from '@shop/pg';
import { CAR, makeServer, type Reply, send, type TestServer } from './helpers';
import { tempDir } from './tmp';

jest.setTimeout(60_000);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;

const rmFile = (f: string): void => rmSync(f);
const AT = '2026-12-24T10:00:00';
const LINES = [{ desc: 'BRAKE PADS', qty: 1, price: 100, labor: 50 }];
const R1: TaxRule = { ...SHOP1_RULE, taxRateBp: 700 };
const R2: TaxRule = { ...SHOP1_RULE, taxRateBp: 500, taxLabor: true };
const HEADER = { name: 'MADE-UP MOTORS', address: ['12 TEST LANE', 'NOWHERE, VA 00000'], phone: '(555)010-0042', hours: 'M-F 8-6' };
/** A few bytes that start like a PNG: made up here, never a file in the repo. */
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('made-up-logo')]);

let s: TestServer;
let a: string;
let settings: SettingsStore;

beforeEach(async () => {
  s = await makeServer();
  settings = s.deps.settings;
  a = await s.admin();
});
afterEach(() => s.close());

const inShop = <T>(fn: (q: Q) => Promise<T>): Promise<T> => s.inShop(fn);

/** A ticket ready to bill (approved, with Al Fixit and LINES) -> its id and version. */
async function billable(lines: unknown[] = LINES): Promise<{ id: number; version: number }> {
  const t = (await s.call('/api/tickets', { ...CAR, mechanic: 'Al Fixit', lines }, a)).body as J;
  const m = (await s.call(`/api/tickets/${t.id}/move`, { version: t.version, to: 'approved' }, a)).body as J;
  return { id: m.id, version: m.version };
}

async function confirm(no = '9000010'): Promise<void> {
  expect((await s.call('/api/own-bills/first-number', { invoice_no: no }, a)).status).toBe(204);
}

async function approve(t: { id: number; version: number }): Promise<J> {
  const r = await s.call(`/api/tickets/${t.id}/bill`, { version: t.version }, a);
  expect([r.status, (r.body as J).error]).toEqual([201, undefined]);
  return r.body;
}

const taxRow = async (no: string): Promise<J> => {
  const r = (await s.call('/api/reports/tax?from=2000-01-01&to=2099-12-31', undefined, a)).body as J;
  return r.bills.find((b: J) => b.invoice_no === no && b.source === 'ours');
};

describe('bills and the settings', () => {
  it('a shop with no settings row gets the defaults and can bill', async () => {
    expect(await inShop((q) => q.one('SELECT 1 AS x FROM shop_settings'))).toBeUndefined();
    expect(await inShop((q) => settings.get(q))).toEqual(DEFAULT_SETTINGS);
    await confirm();
    const bill = await approve(await billable());
    expect(bill.shop).toEqual({ name: '', address: [], phone: '', hours: '', notice: '' });
    expect(bill.rule).toEqual(SHOP1_RULE);
    expect(bill.amounts).toMatchObject({ parts: 100, labor: 50, supplies: 7.5, tax: 6.45, total: 163.95 });
    // the tax report: the shop's own name (no settings name yet), and the bill's taxable as frozen
    const r = (await s.call('/api/reports/tax?from=2000-01-01&to=2099-12-31', undefined, a)).body as J;
    expect(r.shop).toBe('Shop shop-1');
    expect(await inShop((q) => q.one('SELECT taxable FROM invoice_finals WHERE invoice_no = $1', ['9000010']))).toEqual({ taxable: 10750 });
  });

  it('the tax report and /api/me name the shop alike: the settings name, else the shop\'s own', async () => {
    const named = async (): Promise<[unknown, unknown]> => {
      const r = (await s.call('/api/reports/tax?from=2000-01-01&to=2099-12-31', undefined, a)).body as J;
      const me = (await s.call('/api/me', undefined, a)).body as J;
      return [r.shop, me.shop];
    };
    expect(await named()).toEqual(['Shop shop-1', { slug: 'shop-1', name: 'Shop shop-1' }]);
    await inShop((q) => settings.setOwnerFields(q, { name: 'MADEUP MOTORS' }, AT));
    expect(await named()).toEqual(['MADEUP MOTORS', { slug: 'shop-1', name: 'MADEUP MOTORS' }]);
    await inShop((q) => settings.setOwnerFields(q, { name: '' }, AT));
    expect(await named()).toEqual(['Shop shop-1', { slug: 'shop-1', name: 'Shop shop-1' }]);
    expect(await inShop((q) => settings.shop(q))).toEqual({ slug: 'shop-1', name: 'Shop shop-1' });
  });

  it('the rule a bill was made with is kept', async () => {
    await inShop((q) => settings.setOwnerFields(q, { rule: R1, ...HEADER, billNotice: 'MADE-UP NOTICE' }, AT));
    await confirm();
    const t = await billable();
    const bill = await approve(t);
    expect(bill.rule).toEqual(R1);
    expect(bill.shop).toEqual({ ...HEADER, notice: 'MADE-UP NOTICE' });
    expect(bill.amounts.tax).toBe(7.53); // 7% of 107.50
    // the owner changes the rule and the header
    await inShop((q) => settings.setOwnerFields(q, { rule: R2, name: 'OTHER NAME', billNotice: 'OTHER NOTICE' }, AT));
    // a fix recomputes under R1: labor still untaxed, 7%
    const lines = [{ desc: 'BRAKE PADS', qty: 1, price: 100, labor: 80 }];
    const cur = (await s.call(`/api/tickets/${t.id}`, undefined, a)).body as J;
    const f = await s.call(`/api/own-bills/${bill.invoice_no}/fix`, { version: cur.version, fields: { lines } }, a);
    expect(f.status).toBe(200);
    const fixed = f.body as J;
    const r1 = billAmounts({ lines: [{ id: 'x', desc: 'BRAKE PADS', qty: 1, price: 100, labor: 80 }] as J, deposits: [] }, R1);
    expect(fixed.amounts.tax).toBe(r1.tax / 100);
    expect(fixed.amounts.tax).toBe(7.63); // 7% of 100 + 9.00 supplies; R2 would be 9.45
    expect(fixed.rule).toEqual(R1);
    expect(fixed.shop).toEqual({ ...HEADER, notice: 'MADE-UP NOTICE' });
    // a reprint shows R1's amounts
    const got = (await s.call(`/api/own-bills/${bill.invoice_no}`, undefined, a)).body as J;
    expect(got.bill.amounts).toEqual(fixed.amounts);
    expect((await s.call(`/api/own-bills/${bill.invoice_no}?rev=1`, undefined, a)).body).toMatchObject({ bill: { amounts: bill.amounts, rule: R1 } });
    // the tax report: taxable under R1 (parts + supplies), not worked back from the tax at 6%
    const row = await taxRow(bill.invoice_no);
    expect(row.taxable).toBe(taxedCents({ parts: 10000, labor: 8000, supplies: 900 }, R1) / 100);
    expect(row.taxable).toBe(109);
    expect(row.nontaxable).toBe(80);
  });

  it('a snapshot from before phase 3 reprints as before', async () => {
    await confirm();
    const t = await billable();
    const bill = await approve(t);
    // as phase 2 stored it: no rule, no notice, no taxable
    const old = await inShop(async (q) => {
      const row = (await q.one<{ snapshot: string }>('SELECT snapshot FROM own_bill_revisions WHERE invoice_no = $1', [bill.invoice_no])) as {
        snapshot: string;
      };
      const snap = JSON.parse(row.snapshot) as J;
      delete snap.rule;
      delete snap.shop.notice;
      snap.shop = { ...HEADER };
      await q.run('UPDATE own_bill_revisions SET snapshot = $2 WHERE invoice_no = $1', [bill.invoice_no, JSON.stringify(snap)]);
      await q.run('UPDATE invoice_finals SET taxable = NULL WHERE invoice_no = $1', [bill.invoice_no]);
      return snap;
    });
    await inShop((q) => settings.setOwnerFields(q, { rule: R2, billNotice: 'NEW NOTICE', name: 'NEW NAME' }, AT));
    const got = (await s.call(`/api/own-bills/${bill.invoice_no}`, undefined, a)).body as J;
    expect(got.bill.rule).toBeUndefined();
    expect(got.bill.shop).toEqual(HEADER);
    expect(got.bill.amounts).toEqual(bill.amounts);
    expect(got.bill.amounts.tax).toBe(old.amounts.tax / 100);
    // the tax report works it back at 6%, as before
    expect((await taxRow(bill.invoice_no)).taxable).toBe(107.5);
    // a fix: SHOP1_RULE, and revision 1's header as it was (no notice key: the print keeps v1's)
    const cur = (await s.call(`/api/tickets/${t.id}`, undefined, a)).body as J;
    const lines = [{ desc: 'BRAKE PADS', qty: 1, price: 100, labor: 80 }];
    const fixed = (await s.call(`/api/own-bills/${bill.invoice_no}/fix`, { version: cur.version, fields: { lines } }, a)).body as J;
    expect(fixed.shop).toEqual(HEADER);
    expect(fixed.rule).toEqual(SHOP1_RULE);
    expect(fixed.amounts).toMatchObject({ labor: 80, supplies: 9, tax: 6.54 }); // 6% of 109.00
  });

  it('the first number proposed follows firstInvoiceNo', async () => {
    await inShop((q) => settings.setOwnerFields(q, { firstInvoiceNo: 2000000 }, AT));
    const r = (await s.call('/api/own-bills/first-number', undefined, a)).body as J;
    expect(r).toMatchObject({ confirmed: false, proposed: '2000000', from: { source: 'none' } });
  });

  it('technicianChoices lists the settings names after the accounts', async () => {
    expect((await s.call('/api/mechanics', undefined, a)).body).toEqual({ mechanics: ['Al Fixit', 'Bo Wrench'] });
    await inShop((q) => settings.setOwnerFields(q, { technicianNames: ['TEST TECH ONE', 'al  FIXIT', 'TEST TECH TWO'] }, AT));
    expect((await s.call('/api/mechanics', undefined, a)).body).toEqual({
      mechanics: ['Al Fixit', 'Bo Wrench', 'TEST TECH ONE', 'TEST TECH TWO'],
    });
    const t = (await s.call('/api/tickets', { ...CAR, mechanic: 'test tech two' }, a)).body as J;
    expect(t.mechanic).toBe('TEST TECH TWO');
  });

  it("/shop-logo serves the shop's logo to its admin, and 404s when it has none", async () => {
    expect((await s.call('/shop-logo', undefined, a)).status).toBe(404);
    await inShop((q) => settings.setLogo(q, { type: 'image/png', bytes: PNG }, AT));
    const r = await s.call('/shop-logo', undefined, a);
    expect([r.status, r.headers['content-type'], r.headers['cache-control']]).toEqual([200, 'image/png', 'no-cache']);
    expect(Buffer.from(r.text, 'latin1').length).toBeGreaterThan(0);
    expect(r.text.includes('made-up-logo')).toBe(true);
    await inShop((q) => settings.setLogo(q, { type: 'image/svg+xml', bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>') }, AT));
    const svg = await s.call('/shop-logo', undefined, a);
    expect([svg.status, svg.headers['content-type']]).toEqual([200, 'image/svg+xml']);
    expect(svg.headers['content-security-policy']).toContain("default-src 'none'");
    const m = await s.tech('Al Fixit');
    expect((await s.call('/shop-logo', undefined, m)).status).toBe(303);
    await inShop((q) => settings.setLogo(q, null, AT));
    expect((await s.call('/shop-logo', undefined, a)).status).toBe(404);
  });
});

describe('the settings store', () => {
  const edit = (over: Partial<SettingsEdit> = {}): SettingsEdit => ({
    ...HEADER,
    technicianNames: ['TEST TECH ONE'],
    billNotice: 'MADE-UP NOTICE',
    oilChange: [{ kind: 'part', desc: 'OIL FILTER', qty: 1, price: 19.99, labor: null }],
    version: 0,
    ...over,
  });

  it('put: a missing row is version 0; a stale version is a Conflict and changes nothing', async () => {
    const saved = await inShop((q) => settings.put(q, edit(), AT));
    expect(saved).toEqual({ ...edit(), firstInvoiceNo: 1000000, rule: SHOP1_RULE, version: 1 });
    const stale = await inShop((q) => settings.put(q, edit({ name: 'LOST' }), AT).catch((e: unknown) => e));
    expect(stale).toBeInstanceOf(Conflict);
    expect((await inShop((q) => settings.get(q))).name).toBe(HEADER.name);
    const again = await inShop((q) => settings.put(q, edit({ name: 'SECOND', version: 1 }), AT));
    expect([again.name, again.version]).toEqual(['SECOND', 2]);
    // a version that is not 0 with no row at all: a Conflict too
    const other = await s.pgDb.shop('shop-other');
    expect(await s.pg.withShop(other, (q) => settings.put(q, edit({ version: 3 }), AT).catch((e: unknown) => e))).toBeInstanceOf(Conflict);
  });

  it('put never touches the rule or the first number; setOwnerFields does, and keeps the rest', async () => {
    await inShop((q) => settings.setOwnerFields(q, { rule: R1, firstInvoiceNo: 3000000 }, AT));
    const v = (await inShop((q) => settings.get(q))).version;
    const saved = await inShop((q) => settings.put(q, edit({ version: v }), AT));
    expect([saved.rule, saved.firstInvoiceNo]).toEqual([R1, 3000000]);
    const after = await inShop((q) => settings.setOwnerFields(q, { phone: '(555)010-0099' }, AT));
    expect(after).toMatchObject({ name: HEADER.name, phone: '(555)010-0099', rule: R1, version: saved.version + 1 });
  });

  it('the database refuses a rule out of range and a first number outside 7 digits', async () => {
    await expect(inShop((q) => settings.setOwnerFields(q, { rule: { ...R1, taxRateBp: 2501 } }, AT))).rejects.toThrow();
    await expect(inShop((q) => settings.setOwnerFields(q, { firstInvoiceNo: 999999 }, AT))).rejects.toThrow();
    expect(await inShop((q) => settings.get(q))).toEqual(DEFAULT_SETTINGS);
  });
});

describe('checkEdit', () => {
  const good = { ...HEADER, technicianNames: [' TEST TECH ONE ', 'test tech one', 'TEST TECH TWO'], billNotice: '', oilChange: [], version: 4 };
  const bad = (over: Record<string, unknown>): string => {
    try {
      checkEdit({ ...good, ...over });
    } catch (e) {
      expect(e).toBeInstanceOf(BadInput);
      return (e as Error).message;
    }
    throw new Error('accepted');
  };

  it('keeps a good edit, names trimmed and once each', () => {
    expect(checkEdit(good)).toEqual({ ...good, technicianNames: ['TEST TECH ONE', 'TEST TECH TWO'] });
  });

  it("refuses the owner's keys, naming them, and any other key, without echoing it", () => {
    expect(bad({ rule: R2 })).toContain('rule');
    expect(bad({ firstInvoiceNo: 5000000 })).toContain('firstInvoiceNo');
    expect(bad({ hasLogo: true })).not.toContain('hasLogo');
    expect(bad({ '<i>zzkey</i>': 1 })).not.toContain('zzkey');
  });

  it.each([
    ['name', { name: 'X'.repeat(81) }],
    ['name', { name: 'TWO\nLINES' }],
    ['address', { address: ['A', 'B', 'C', 'D', 'E', 'F'] }],
    ['address', { address: '1 MAIN ST' }],
    ['phone', { phone: 5 }],
    ['hours', { hours: 'M-F\u00078-5' }],
    ['technicianNames', { technicianNames: [''] }],
    ['technicianNames', { technicianNames: ['X'.repeat(41)] }],
    ['technicianNames', { technicianNames: Array.from({ length: 51 }, (_, i) => `TECH ${i}`) }],
    ['billNotice', { billNotice: 'X'.repeat(301) }],
    ['billNotice', { billNotice: 'A\nB' }],
    ['oilChange', { oilChange: Array.from({ length: 11 }, () => ({ kind: 'part', desc: 'X', qty: 1, price: 1, labor: null })) }],
    ['oilChange', { oilChange: [{ kind: 'part', desc: '', qty: 1, price: 1, labor: null }] }],
    ['oilChange', { oilChange: [{ kind: 'part', desc: 'X'.repeat(61), qty: 1, price: 1, labor: null }] }],
    ['oilChange', { oilChange: [{ kind: 'part', desc: 'X', qty: 0, price: 1, labor: null }] }],
    ['oilChange', { oilChange: [{ kind: 'part', desc: 'X', qty: 1.5, price: 1, labor: null }] }],
    ['oilChange', { oilChange: [{ kind: 'part', desc: 'X', qty: 1, price: 1.234, labor: null }] }],
    ['oilChange', { oilChange: [{ kind: 'part', desc: 'X', qty: 1, price: -1, labor: null }] }],
    ['oilChange', { oilChange: [{ kind: 'part', desc: 'X', qty: 1, price: null, labor: 100000 }] }],
    ['oilChange', { oilChange: [{ kind: 'tire', desc: 'X', qty: 1, price: null, labor: null }] }],
    ['version', { version: 'one' }],
  ])('names %s when it is bad', (field, over) => {
    expect(bad(over)).toContain(field);
  });

  it('takes the limits themselves', () => {
    const line = { kind: 'labor', desc: 'X'.repeat(60), qty: 999, price: 99999.99, labor: 0 };
    expect(() =>
      checkEdit({ ...good, name: 'X'.repeat(80), address: ['A', 'B', 'C', 'D', 'E'], billNotice: 'N'.repeat(300), oilChange: Array(10).fill(line) }),
    ).not.toThrow();
  });
});

describe('shop-setup', () => {
  let folder: ReturnType<typeof tempDir>;
  let out: string[];
  let err: string[];
  beforeEach(() => {
    folder = tempDir();
    out = [];
    err = [];
  });
  afterEach(() => folder.done());

  const io = { out: (x: string) => void out.push(x), err: (x: string) => void err.push(x), prompt: () => Promise.reject(new Error('no prompts')) };
  const file = (v: unknown): void =>
    writeFileSync(join(folder.dir, 'shop-settings.json'), typeof v === 'string' ? v : JSON.stringify(v));
  const run = (args: string[] = ['--shop', 'shop-1', folder.dir]): Promise<number> =>
    runShopSetupCommand(['shop-setup', ...args], io, { databaseUrl: s.pgDb.url, shopSlug: 'shop-1' });
  const now = (): Promise<J> => inShop((q) => settings.get(q));
  const TAX = { taxRatePercent: 6, taxLabor: false, taxSupplies: true, suppliesPercent: 5, suppliesCapDollars: 20 };

  it('shop-setup loads v1 files', async () => {
    await inShop((q) => settings.setOwnerFields(q, { rule: R2 }, AT)); // so the file's rule is a change
    file({
      invomaxDir: null, backupTargets: ['E:'], ownBilling: true, // v1's other keys: ignored
      shop: HEADER,
      technicianNames: ['  TEST TECH ONE ', 'test tech one', 'TEST TECH TWO'],
      billNotice: 'MADE-UP NOTICE',
      oilChange: [{ kind: 'labor', desc: 'OIL CHANGE', qty: 1, price: null, labor: null }],
      firstInvoiceNo: 4000000,
      taxRule: { ...TAX, taxRatePercent: 6, suppliesCapDollars: 20 },
    });
    writeFileSync(join(folder.dir, 'logo.png'), PNG);
    writeFileSync(join(folder.dir, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>'); // png is found first
    expect(await run()).toBe(0);
    const got = await now();
    expect(got).toMatchObject({
      ...HEADER,
      technicianNames: ['TEST TECH ONE', 'TEST TECH TWO'],
      billNotice: 'MADE-UP NOTICE',
      oilChange: [{ kind: 'labor', desc: 'OIL CHANGE', qty: 1, price: null, labor: null }],
      firstInvoiceNo: 4000000,
      rule: { taxRateBp: 600, taxLabor: false, taxSupplies: true, suppliesBp: 500, suppliesCapCents: 2000 },
    });
    const logo = await inShop((q) => settings.logo(q));
    expect(logo?.type).toBe('image/png');
    expect(Buffer.compare(logo?.bytes as Buffer, PNG)).toBe(0);
    const said = out.join('\n');
    for (const k of ['shop', 'technicianNames', 'billNotice', 'oilChange', 'firstInvoiceNo', 'taxRule', 'logo']) expect(said).toContain(k);
    // run again: nothing new to change
    out = [];
    expect(await run()).toBe(0);
    expect(out.join('\n')).toMatch(/nothing changed/i);
  });

  it('a missing key leaves its setting as it is; no cap is null', async () => {
    file({ shop: HEADER });
    expect(await run()).toBe(0);
    file({ taxRule: { ...TAX, taxRatePercent: 5.3, suppliesCapDollars: null } });
    expect(await run()).toBe(0);
    const got = await now();
    expect(got).toMatchObject({ ...HEADER, rule: { ...SHOP1_RULE, taxRateBp: 530, suppliesCapCents: null }, technicianNames: [] });
  });

  it('shop-setup changes nothing on a bad key', async () => {
    file({ shop: HEADER });
    expect(await run()).toBe(0);
    const before = await now();
    file({ shop: { ...HEADER, name: 'CHANGED' }, taxRule: { ...TAX, taxRatePercent: 30 } });
    writeFileSync(join(folder.dir, 'logo.png'), PNG);
    out = [];
    expect(await run()).not.toBe(0);
    expect(out.join('\n')).toContain('taxRule');
    expect(out.join('\n')).toMatch(/nothing changed/i);
    expect(await now()).toEqual(before);
    expect(await inShop((q) => settings.logo(q))).toBeNull();
  });

  it.each([
    ['shop', { shop: [] }],
    ['shop', { shop: 5 }],
    ['shop', { shop: { ...HEADER, name: 5 } }],
    ['shop', { shop: { ...HEADER, address: ['1 MAIN ST', 2] } }],
    ['shop', { shop: { ...HEADER, address: '1 MAIN ST' } }],
    ['shop', { shop: { name: 'TEST SHOP', address: [], hours: '' } }],
    ['shop', { shop: { ...HEADER, name: 'X'.repeat(81) } }],
    ['shop', { shop: { ...HEADER, address: ['A', 'B', 'C', 'D', 'E', 'F'] } }],
    ['shop', { shop: { ...HEADER, name: 'TEST\nSHOP' } }],
    ['shop', { shop: { ...HEADER, hours: 'M-F\u00078-5' } }],
    ['technicianNames', { technicianNames: 'TEST TECH ONE' }],
    ['technicianNames', { technicianNames: null }],
    ['technicianNames', { technicianNames: ['TEST TECH ONE', ''] }],
    ['technicianNames', { technicianNames: ['X'.repeat(41)] }],
    ['technicianNames', { technicianNames: ['TEST\nTECH'] }],
    ['billNotice', { billNotice: 5 }],
    ['oilChange', { oilChange: [{ kind: 'part', desc: 'X', qty: 0, price: 1, labor: null }] }],
    ['firstInvoiceNo', { firstInvoiceNo: 999999 }],
    ['firstInvoiceNo', { firstInvoiceNo: '2000000' }],
    ['taxRule', { taxRule: { ...TAX, taxRatePercent: 6.123 } }],
    ['taxRule', { taxRule: { ...TAX, suppliesCapDollars: -1 } }],
    ['taxRule', { taxRule: { ...TAX, taxLabor: 'no' } }],
    ['taxRule', { taxRule: { taxRatePercent: 6 } }],
  ])('a bad %s fails the run, naming it, and writes nothing', async (key, v) => {
    file({ technicianNames: ['TEST TECH NINE'], ...v });
    expect(await run()).toBe(1);
    expect(out.join('\n')).toContain(key);
    expect(await now()).toEqual(DEFAULT_SETTINGS);
  });

  it('80 characters and 5 address lines are fine', async () => {
    const shop = { ...HEADER, name: 'X'.repeat(80), address: ['A', 'B', 'C', 'D', 'E'] };
    file({ shop });
    expect(await run()).toBe(0);
    expect(await now()).toMatchObject(shop);
  });

  it('refuses unreadable JSON, a missing folder or file, an unknown shop, a logo over 256 KiB, and a call without --shop', async () => {
    file('{ nope');
    expect(await run()).toBe(1);
    expect(out.join('\n')).toContain('shop-settings.json');
    out = [];
    expect(await run(['--shop', 'shop-1', join(folder.dir, 'missing')])).toBe(1);
    const empty = join(folder.dir, 'empty');
    mkdirSync(empty);
    expect(await run(['--shop', 'shop-1', empty])).toBe(1);
    file({});
    expect(await run(['--shop', 'no-such-shop', folder.dir])).toBe(1);
    expect(out.join('\n')).toContain('no-such-shop');
    expect(await run([folder.dir])).toBe(1);
    writeFileSync(join(folder.dir, 'logo.png'), Buffer.alloc(262145));
    out = [];
    expect(await run()).toBe(1);
    expect(out.join('\n')).toContain('logo');
    expect(await now()).toEqual(DEFAULT_SETTINGS);
  });

  const PARTS_HEADER = 'code,description,aliases,sided,part_price,labor_price\n';
  const catalog = (): Promise<J> => inShop((q) => s.deps.catalog.all(q));

  it('shop-setup loads parts.csv in place of the catalog, in the same run as the settings', async () => {
    file({ shop: HEADER });
    writeFileSync(join(folder.dir, 'parts.csv'), `\ufeff${PARTS_HEADER}ZQ1,MADE-UP WIDGET,widget|gizmo,yes,12.5,30\r\nZQ2,MADE-UP GASKET,,no,1,0\r\n`);
    expect(await run()).toBe(0);
    expect(await catalog()).toEqual([
      { code: 'ZQ1', description: 'MADE-UP WIDGET', aliases: ['widget', 'gizmo'], sided: true, part_price: 12.5, labor_price: 30 },
      { code: 'ZQ2', description: 'MADE-UP GASKET', aliases: [''], sided: false, part_price: 1, labor_price: 0 },
    ]);
    expect(await now()).toMatchObject(HEADER);
    expect(out.join('\n')).toContain('parts: 2 parts');
    out = [];
    expect(await run()).toBe(0); // the same file again: nothing to change
    expect(out.join('\n')).toMatch(/nothing changed/i);
    // parts.csv alone is a setup folder too
    rmFile(join(folder.dir, 'shop-settings.json'));
    writeFileSync(join(folder.dir, 'parts.csv'), `${PARTS_HEADER}ZQ3,MADE-UP CLIP,,no,2,2\n`);
    expect(await run()).toBe(0);
    expect((await catalog()).map((p: J) => p.code)).toEqual(['ZQ3']);
  });

  it('a bad parts.csv fails the run, naming the file and row, and writes nothing', async () => {
    const before = await catalog();
    expect(before.length).toBeGreaterThan(40); // the repo's parts.csv, as makeServer loads it
    file({ shop: HEADER, technicianNames: ['TEST TECH NINE'] });
    writeFileSync(join(folder.dir, 'logo.png'), PNG);
    writeFileSync(join(folder.dir, 'parts.csv'), `${PARTS_HEADER}ZQ1,MADE-UP WIDGET,,no,1,1\nZQ2,MADE-UP GASKET,,no,abc,1\n`);
    expect(await run()).toBe(1);
    expect(out.join('\n')).toContain('parts.csv: row 3: part_price');
    expect(out.join('\n')).toMatch(/nothing changed/i);
    expect(await now()).toEqual(DEFAULT_SETTINGS);
    expect(await inShop((q) => settings.logo(q))).toBeNull();
    expect(await catalog()).toEqual(before);
    // one over 1 MiB, refused before it is read
    writeFileSync(join(folder.dir, 'parts.csv'), PARTS_HEADER);
    truncateSync(join(folder.dir, 'parts.csv'), 1024 * 1024 + 1);
    out = [];
    expect(await run()).toBe(1);
    expect(out.join('\n')).toContain('parts.csv: the file must be at most 1 MiB');
    expect(await catalog()).toEqual(before);
  });

  it("a logo whose bytes aren't the image its name says is refused, naming the file, and nothing is written", async () => {
    for (const [name, bytes] of [
      ['logo.png', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
      ['logo.jpg', PNG],
      ['logo.svg', PNG],
    ] as const) {
      folder.done();
      folder = tempDir();
      file({ shop: HEADER });
      writeFileSync(join(folder.dir, name), bytes);
      out = [];
      expect(await run()).toBe(1);
      expect(out.join('\n')).toContain(`${name}: the file is not the image its name says`);
      expect(out.join('\n')).toMatch(/nothing changed/i);
      expect(await now()).toEqual(DEFAULT_SETTINGS);
      expect(await inShop((q) => settings.logo(q))).toBeNull();
    }
  });

  it('a logo over 256 KiB is refused from its size, without reading it', async () => {
    file({ shop: HEADER });
    writeFileSync(join(folder.dir, 'logo.png'), '');
    truncateSync(join(folder.dir, 'logo.png'), 3 * 1024 ** 3); // 3 GiB, sparse: reading it would throw
    expect(await run()).toBe(1);
    expect(out.join('\n')).toContain('logo.png: the logo must be at most 256 KiB');
    expect(await now()).toEqual(DEFAULT_SETTINGS);
  });

  it('warns on stderr about top-level keys it does not know, and goes on; v1 keys stay silent', async () => {
    file({ shop: HEADER, invomaxDir: 'C:/x', backupTargets: [], ownBilling: true, shopp: {}, taxrule: 1 });
    expect(await run()).toBe(0);
    expect(err).toEqual([
      'Warning: shop-settings.json has an unknown key shopp (ignored).',
      'Warning: shop-settings.json has an unknown key taxrule (ignored).',
    ]);
    expect(await now()).toMatchObject(HEADER);
    err = [];
    file({ shop: HEADER, invomaxDir: null, backupTargets: ['E:'], ownBilling: false });
    expect(await run()).toBe(0);
    expect(err).toEqual([]);
  });

  it("writes only the --shop shop's settings", async () => {
    const other = await s.pgDb.shop('shop-two');
    file({ shop: HEADER });
    expect(await run(['--shop', 'shop-two', folder.dir])).toBe(0);
    expect(await now()).toEqual(DEFAULT_SETTINGS);
    expect(await s.pg.withShop(other, (q) => settings.get(q))).toMatchObject(HEADER);
  });
});

describe('the settings routes', () => {
  const EDIT = {
    ...HEADER,
    technicianNames: ['TEST TECH ONE'],
    billNotice: 'MADE-UP NOTICE',
    oilChange: [{ kind: 'part', desc: 'OIL FILTER', qty: 1, price: 19.99, labor: null }],
  };
  /** method path with a JSON body (or raw bytes of `type`) as `cookie`. */
  const req = (cookie: string, method: string, path: string, body?: unknown, type = 'application/json'): Promise<Reply> => {
    const raw = body === undefined ? undefined : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    const h: Record<string, string> = { Cookie: cookie };
    if (raw) Object.assign(h, { 'Content-Type': type, 'Content-Length': String(raw.length) });
    return send(s.base, method, path, raw, h);
  };
  const put = (cookie: string, body: unknown): Promise<Reply> => req(cookie, 'PUT', '/api/settings', body);
  const logo = (cookie: string, bytes: Buffer, type: string): Promise<Reply> => req(cookie, 'PUT', '/api/settings/logo', bytes, type);

  it('GET gives the defaults and whether there is a logo; PUT saves and gives the new settings', async () => {
    const got = await req(a, 'GET', '/api/settings');
    expect([got.status, got.body]).toEqual([200, { ...DEFAULT_SETTINGS, hasLogo: false }]);
    const saved = await put(a, { ...EDIT, version: 0 });
    expect([saved.status, saved.body]).toEqual([200, { ...EDIT, firstInvoiceNo: 1000000, rule: SHOP1_RULE, version: 1, hasLogo: false }]);
    expect((await req(a, 'GET', '/api/settings')).body).toEqual(saved.body);
    expect((await req(a, 'GET', '/api/oil-change')).body).toEqual({ lines: EDIT.oilChange, rule: SHOP1_RULE }); // the rule: the desk's wording
    const bad = await put(a, { ...EDIT, billNotice: 'A\nB', version: 1 });
    expect([bad.status, (bad.body as J).error]).toEqual([400, expect.stringContaining('billNotice')]);
  });

  it('two admins saving at once', async () => {
    await inShop((q) => s.accounts.add(q, 'Second Admin', 'admin', 'made-up-pass-9'));
    const a2 = await s.signIn('admin', 'Second Admin', 'made-up-pass-9');
    expect((await put(a, { ...EDIT, version: 0 })).status).toBe(200);
    const [r1, r2] = await Promise.all([put(a, { ...EDIT, name: 'FIRST SAVE', version: 1 }), put(a2, { ...EDIT, name: 'SECOND SAVE', version: 1 })]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    const [won, lost] = r1.status === 200 ? [r1, r2] : [r2, r1];
    expect((lost.body as J).error).toEqual(expect.any(String));
    expect((lost.body as J).current).toEqual(won.body);
    expect((lost.body as J).current).toMatchObject({ name: (won.body as J).name, version: 2, hasLogo: false });
    expect((await req(a, 'GET', '/api/settings')).body).toEqual(won.body);
  });

  it("an admin can't set the rule or the first number", async () => {
    const r = await put(a, { ...EDIT, version: 0, rule: { ...SHOP1_RULE, taxRateBp: 0 } });
    expect([r.status, (r.body as J).error]).toEqual([400, expect.stringContaining('rule')]);
    const n = await put(a, { ...EDIT, version: 0, firstInvoiceNo: 5000000 });
    expect([n.status, (n.body as J).error]).toEqual([400, expect.stringContaining('firstInvoiceNo')]);
    // another key: refused too, never echoed
    const u = await put(a, { ...EDIT, version: 0, '<b>zzkey</b>': 1 });
    expect(u.status).toBe(400);
    expect(u.text).not.toContain('zzkey');
    expect(await inShop((q) => settings.get(q))).toEqual(DEFAULT_SETTINGS);
  });

  it('a logo is checked', async () => {
    expect((await logo(a, Buffer.from('made up'), 'text/plain')).status).toBe(400);
    expect((await logo(a, Buffer.from('not a png at all'), 'image/png')).status).toBe(400); // not what it says it is
    const big = Buffer.concat([PNG, Buffer.alloc(262144 + 1 - PNG.length)]);
    const tooBig = await logo(a, big, 'image/png');
    expect([tooBig.status, (tooBig.body as J).error]).toEqual([413, expect.any(String)]);
    expect(await inShop((q) => settings.logo(q))).toBeNull();
    // 256 KiB exactly is fine
    expect((await logo(a, big.subarray(0, 262144), 'image/png')).status).toBe(204);
    expect((await req(a, 'GET', '/api/settings')).body).toMatchObject({ hasLogo: true });
    // an SVG with a script: stored, and served with the no-script CSP
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    expect((await logo(a, svg, 'image/svg+xml')).status).toBe(204);
    const served = await s.call('/shop-logo', undefined, a);
    expect([served.status, served.headers['content-type'], served.headers['x-content-type-options']]).toEqual([200, 'image/svg+xml', 'nosniff']);
    expect(served.headers['content-security-policy']).toBe("default-src 'none'; style-src 'unsafe-inline'");
    // removed
    expect((await req(a, 'DELETE', '/api/settings/logo')).status).toBe(204);
    expect((await s.call('/shop-logo', undefined, a)).status).toBe(404);
    // shop B uploads one: shop A's /shop-logo stays 404
    const shopB = await s.pgDb.shop('shop-b');
    await s.pg.withShop(shopB, (q) => s.accounts.add(q, 'Other Admin', 'admin', 'made-up-pass-8'));
    const b = `sid=${await s.accounts.login(shopB, 'Other Admin', 'made-up-pass-8', 'admin', '127.0.0.1')}`;
    expect((await logo(b, PNG, 'image/png')).status).toBe(204);
    expect((await s.call('/shop-logo', undefined, b)).status).toBe(200);
    expect((await s.call('/shop-logo', undefined, a)).status).toBe(404);
    expect((await req(a, 'GET', '/api/settings')).body).toMatchObject({ hasLogo: false });
  });

  it('a technician gets 403 on every settings route', async () => {
    const m = await s.tech('Al Fixit');
    const tries: Array<[string, string, unknown, string?]> = [
      ['GET', '/api/settings', undefined],
      ['PUT', '/api/settings', { ...EDIT, version: 0 }],
      ['PUT', '/api/settings/logo', PNG, 'image/png'],
      ['DELETE', '/api/settings/logo', undefined],
      ['GET', '/api/oil-change', undefined],
    ];
    for (const [method, path, body, type] of tries) expect([method, path, (await req(m, method, path, body, type)).status]).toEqual([method, path, 403]);
    expect(await inShop((q) => settings.get(q))).toEqual(DEFAULT_SETTINGS);
    expect(await inShop((q) => settings.logo(q))).toBeNull();
  });
});
