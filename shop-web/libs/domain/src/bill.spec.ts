import { addressLines, billAmounts, billRows, checkRule, SHOP1_RULE, taxableCents, taxedCents, V1_NOTICE, type TaxRule } from './bill.js';
import type { Line } from './ticket.js';
import { deposit, line } from './testing.js';

const ln = (desc: string, qty: number, price: number | null, labor: number | null): Line =>
  line(desc, { qty, price, labor });
const dep = (amount: number) => deposit(amount);

describe('billAmounts', () => {
  it('caps supplies at 20.00', () => {
    expect(billAmounts({ lines: [ln('BRAKE PADS', 1, 322, 195)], deposits: [] })).toEqual({
      parts: 32200, labor: 19500, supplies: 2000, tax: 2052, total: 55752, deposit: 0, balance: 55752,
    });
  });
  it('second checked bill', () => {
    const a = billAmounts({ lines: [ln('ROTORS', 1, 362, 586)], deposits: [] });
    expect([a.supplies, a.tax, a.total]).toEqual([2000, 2292, 99092]);
  });
  it('rounds supplies half-up below the cap', () => {
    const lines = [ln('OIL FILTER', 6, 12.99, null), ln('WIPERS', 1, 19.99, null), ln('BATTERY', 1, 50, null), ln('DIAGNOSTIC', 1, null, 135)];
    const a = billAmounts({ lines, deposits: [] });
    expect([a.parts, a.labor, a.supplies, a.tax, a.total]).toEqual([14793, 13500, 1415, 972, 30680]);
  });
  it('fourth bill with a deposit', () => {
    const a = billAmounts({ lines: [ln('BRAKE PADS', 1, 219, 345)], deposits: [dep(100)] });
    expect([a.supplies, a.tax, a.total, a.deposit, a.balance]).toEqual([2000, 1434, 59834, 10000, 49834]);
  });
  it('no lines gives zeros', () => {
    expect(billAmounts({ lines: [], deposits: [] })).toEqual({
      parts: 0, labor: 0, supplies: 0, tax: 0, total: 0, deposit: 0, balance: 0,
    });
  });
});

const on = (parts: number, labor = 0, rule: Partial<TaxRule> = {}) =>
  billAmounts({ lines: [ln('X', 1, parts, labor || null)], deposits: [] }, { ...SHOP1_RULE, ...rule });

describe('tax and supplies rule', () => {
  it('SHOP1_RULE gives every amount billAmounts gave before', () => {
    expect(SHOP1_RULE).toEqual({ taxRateBp: 600, taxLabor: false, taxSupplies: true, suppliesBp: 500, suppliesCapCents: 2000 });
    const cases = [
      { lines: [ln('BRAKE PADS', 1, 322, 195)], deposits: [] },
      { lines: [ln('ROTORS', 1, 362, 586)], deposits: [] },
      { lines: [ln('OIL FILTER', 6, 12.99, null), ln('WIPERS', 1, 19.99, null), ln('BATTERY', 1, 50, null), ln('DIAGNOSTIC', 1, null, 135)], deposits: [] },
      { lines: [ln('BRAKE PADS', 1, 219, 345)], deposits: [dep(100)] },
      { lines: [], deposits: [] },
    ];
    for (const t of cases) expect(billAmounts(t, SHOP1_RULE)).toEqual(billAmounts(t));
  });
  it('labor taxed', () => {
    const a = on(100, 50, { taxLabor: true });
    expect([a.supplies, a.tax, a.total]).toEqual([750, 945, 16695]);
  });
  it('supplies untaxed', () => {
    expect(on(100, 0, { taxSupplies: false }).tax).toBe(600);
  });
  it('no supplies charge', () => {
    expect(on(100, 50, { suppliesBp: 0 }).supplies).toBe(0);
  });
  it('no cap', () => {
    expect(on(1000, 0, { suppliesCapCents: null }).supplies).toBe(5000);
  });
  it('half-up at the cent', () => {
    const rule = { taxRateBp: 825, suppliesBp: 0 };
    expect(on(0.06, 0, rule).tax).toBe(0);
    expect(on(0.07, 0, rule).tax).toBe(1);
  });
  it('rate 0', () => {
    expect(on(100, 50, { taxRateBp: 0 }).tax).toBe(0);
  });
});

describe('taxedCents', () => {
  const a = { parts: 10000, labor: 5000, supplies: 750 };
  it.each([
    [false, false, 10000],
    [false, true, 10750],
    [true, false, 15000],
    [true, true, 15750],
  ])('taxLabor %s, taxSupplies %s', (taxLabor, taxSupplies, want) => {
    expect(taxedCents(a, { ...SHOP1_RULE, taxLabor, taxSupplies })).toBe(want);
  });
});

describe('checkRule', () => {
  it('gives back a good rule, at the limits too', () => {
    for (const r of [
      SHOP1_RULE,
      { ...SHOP1_RULE, taxRateBp: 0, suppliesBp: 2500, suppliesCapCents: 0 },
      { ...SHOP1_RULE, taxRateBp: 2500, suppliesBp: 0, suppliesCapCents: 100000 },
      { ...SHOP1_RULE, suppliesCapCents: null },
    ])
      expect(checkRule(r)).toEqual(r);
  });
  it.each(['taxRateBp', 'suppliesBp', 'suppliesCapCents'])('refuses a bad %s, naming it', (key) => {
    for (const bad of [-1, 1.5, '600', key === 'suppliesCapCents' ? 100001 : 2501]) {
      expect(checkRule({ ...SHOP1_RULE, [key]: bad })).toContain(key);
    }
  });
  it.each(['taxLabor', 'taxSupplies'])('refuses a %s that is not a boolean', (key) => {
    expect(checkRule({ ...SHOP1_RULE, [key]: 'false' })).toContain(key);
  });
  it.each(Object.keys(SHOP1_RULE))('refuses a missing %s', (key) => {
    const r: Record<string, unknown> = { ...SHOP1_RULE };
    delete r[key];
    expect(checkRule(r)).toContain(key);
  });
  it('refuses an extra key, and what is not an object', () => {
    expect(checkRule({ ...SHOP1_RULE, discountBp: 1 })).toContain('discountBp');
    for (const x of [null, 5, 'rule', []]) expect(typeof checkRule(x)).toBe('string');
  });
});

describe('V1_NOTICE', () => {
  it('is the notice v1 printed', () => {
    expect(V1_NOTICE).toBe('DAILY STORAGE 24HRS AFTER JOB DONE $135.00. BY SIGNING I WILL NOT DISPUTE THE CHARGES.');
  });
});

describe('billRows', () => {
  it('names part+labor lines Remove & Install and keeps order', () => {
    const r = billRows([ln('BRAKE PADS', 1, 50, 80), ln('DIAGNOSTIC', 1, null, 40), ln('OIL FILTER', 1, 9, null)]);
    expect(r.labor).toEqual([
      { desc: 'Remove & Install: BRAKE PADS', amount: 8000 },
      { desc: 'DIAGNOSTIC', amount: 4000 },
    ]);
    expect(r.parts.map((p) => p.desc)).toEqual(['BRAKE PADS', 'OIL FILTER']);
  });
  it('totals qty x price', () => {
    expect(billRows([ln('OIL FILTER', 6, 12.99, null)]).parts).toEqual([
      { desc: 'OIL FILTER', qty: 6, price: 1299, total: 7794 },
    ]);
  });
  it("a line's note goes with its part row, else its labor row, once", () => {
    const r = billRows([
      { ...ln('PADS', 1, 50, 80), note: 'BOTH' },
      { ...ln('DIAG', 1, null, 40), note: 'LABOR ONLY' },
      { ...ln('FILTER', 1, 9, null), note: 'PART ONLY' },
      ln('WIPER', 1, 5, null),
    ]);
    expect(r.labor).toEqual([
      { desc: 'Remove & Install: PADS', amount: 8000 },
      { desc: 'DIAG', amount: 4000, note: 'LABOR ONLY' },
    ]);
    expect(r.parts.map((p) => p.note)).toEqual(['BOTH', 'PART ONLY', undefined]);
    expect('note' in r.parts[2]).toBe(false);
  });
  it('a line with neither gives nothing', () => {
    expect(billRows([ln('NOTE', 1, null, null)])).toEqual({ labor: [], parts: [] });
  });
});

describe('taxableCents', () => {
  const b = { parts: 10000, labor: 5000, supplies: 750, tax: 645 };
  it('is parts + supplies, a cent or two of rounding allowed', () => {
    expect(taxableCents(b)).toBe(10750);
    expect(taxableCents({ ...b, tax: 647 })).toBe(10750);
  });
  it('is worked back from the tax when part of the bill was not taxed', () => {
    expect(taxableCents({ ...b, tax: 300 })).toBe(5000);
  });
  it('is never more than the bill, and 0 with no tax or no rate', () => {
    expect(taxableCents({ ...b, tax: 5000 })).toBe(15750);
    expect(taxableCents({ ...b, tax: 0 })).toBe(0);
    expect(taxableCents(b, 0)).toBe(0);
  });
});

describe('addressLines', () => {
  it('prints what there is, and nothing for a ticket without one', () => {
    expect(addressLines({ street: '1 TEST ST', city: 'TESTVILLE', state: 'VA', zip: '22000' })).toEqual(['1 TEST ST', 'TESTVILLE, VA 22000']);
    expect(addressLines({ street: '1 TEST ST', city: '', state: '', zip: '' })).toEqual(['1 TEST ST']);
    expect(addressLines({ zip: '22000' })).toEqual(['22000']);
    expect(addressLines({})).toEqual([]);
  });
});
