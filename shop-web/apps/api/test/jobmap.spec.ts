// Job mapping: rules that map old (v1) bill lines (a shop's legacy_lines) to the shop's catalog job codes, the in-memory
// index over all lines (per shop), the proposals and the admin routes. Made-up bills only (9000001+).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GENERIC_CODES } from '@shop/domain';
import type { Q } from '@shop/pg';
import { freshDb, type SeedInvoice, type SeedLine, seedLegacy, type TestDb } from '@shop/pg-testing';
import { JobIndex } from '../src/jobs/index';
import { JobMap, matchRule, normalDesc, type Rule } from '../src/jobs/jobmap';
import { propose } from '../src/jobs/propose';
import { parseParts } from '../src/catalog/csv';
import { CatalogStore } from '../src/catalog/store';
import { makeServer, type TestServer } from './helpers';
import { REPO_ROOT } from './tmp';

jest.setTimeout(30_000);

const PARTS = parseParts(readFileSync(join(REPO_ROOT, 'parts.csv'), 'utf8'));

const rule = (im_code: string, words: string[], job: string, made_at = '2026-11-21T10:00:00', id = 1): Rule => ({
  id,
  im_code,
  words,
  job,
  made_by: 'admin#1',
  made_at,
});

type L = { code: string; desc: string; kind?: 'part' | 'labor' | 'other'; unit?: number; qty?: number };

/** A seed line: labor, 1 x $100 unless given. */
const line = (l: L): SeedLine => ({ code: l.code, desc: l.desc, kind: l.kind ?? 'labor', qty: l.qty ?? 1, unit: l.unit ?? 10000 });

/** JANE DOE's bill on a 2019 Cadillac XT5 (gone: one a v1 import found gone from InvoMax). */
const bill = (no: string, date: string, lines: L[], gone = false): SeedInvoice => ({
  no, date, name: 'JANE DOE', phone: '5550100000', plate: 'XKS-4827', vehicle: '2019 Cadillac XT5', total: 0, parts: 0, labor: 0,
  lines: lines.map(line), gone_at: gone ? '2026-11-21T01:00:00' : '',
});

type Inside = <T>(fn: (q: Q) => Promise<T>) => Promise<T>;

/** Straight into the shop's legacy_lines, no import row: a line the job index must not see until an import row says so. */
function rawLine(inShop: Inside, no: string, lineNo: number, l: L): Promise<number> {
  const x = line(l);
  return inShop((q) =>
    q.run(
      `INSERT INTO legacy_lines (shop_id, invoice_no, line_no, code, description, kind, qty, unit, amount, vehicle, year, make, model, trim)
       VALUES (current_setting('app.shop_id')::int, $1, $2, $3, $4, $5, $6, $7, $8, '2019 Cadillac XT5', 2019, 'Cadillac', 'XT5', '')`,
      [no, lineNo, x.code, x.desc, x.kind ?? 'labor', x.qty, x.unit, Math.round(x.qty * x.unit)],
    ),
  );
}

/** An import row alone (ok = 0: a v1 import that failed). */
function rawImport(inShop: Inside, ok = 1): Promise<number> {
  return inShop((q) =>
    q.run(
      `INSERT INTO legacy_imports (shop_id, started, finished, ok, tries, invoices, lines, added, changed, gone)
       VALUES (current_setting('app.shop_id')::int, '2026-11-21T01:00:00', '2026-11-21T01:00:05', $1, 1, 0, 0, 0, 0, 0)`,
      [ok],
    ),
  );
}

const OLD_BILLS: SeedInvoice[] = [
  bill('9000001', '2026-11-01', [
    { code: 'LABOR', desc: 'REPLACE FRONT BRAKE PADS', unit: 12000 },
    { code: 'FBP', desc: 'PADS CERAMIC', kind: 'part', unit: 5000 },
    { code: 'NOTE', desc: 'THANK YOU', kind: 'other', unit: 0 },
  ]),
  bill('9000002', '2026-11-10', [
    { code: 'LABOR', desc: 'replace front brake pads!', unit: 13000 },
    { code: 'LABOR', desc: 'MISC SHOP WORK', unit: 2000 },
    { code: 'FBP', desc: 'PADS 2', kind: 'part', unit: 6000, qty: 2 },
    { code: 'FBP', desc: 'NO CHARGE', kind: 'part', unit: 0 },
  ]),
  bill('9000003', '2026-11-12', [{ code: 'FBP', desc: 'PADS', kind: 'part', unit: 9900 }], true), // gone
];

describe('normalDesc', () => {
  it('upper-cases, splits on non-alphanumerics and drops digit-only tokens', () => {
    expect(normalDesc('R&R FRT pads (2)')).toEqual(['R', 'R', 'FRT', 'PADS']);
    expect(normalDesc('  ')).toEqual([]);
    expect(normalDesc('5W30 oil, 5 qt')).toEqual(['5W30', 'OIL', 'QT']);
  });
});

describe('GENERIC_CODES', () => {
  it('is LABOR and INSTALL-', () => {
    expect([...GENERIC_CODES]).toEqual(['LABOR', 'INSTALL-']);
  });
});

describe('matchRule', () => {
  const line = { code: 'LABOR', words: normalDesc('REPLACE FRONT BRAKE PADS') };

  it('more words wins', () => {
    const fbp = rule('LABOR', ['FRONT', 'PADS'], 'FBP', '2026-11-01T00:00:00', 1);
    const rbp = rule('LABOR', ['PADS'], 'RBP', '2026-11-21T00:00:00', 2);
    expect(matchRule(line, [rbp, fbp])?.job).toBe('FBP');
  });

  it('a tie goes to the newer made_at', () => {
    const a = rule('LABOR', ['FRONT'], 'FBP', '2026-11-01T00:00:00', 1);
    const b = rule('LABOR', ['PADS'], 'RBP', '2026-11-02T00:00:00', 2);
    expect(matchRule(line, [a, b])?.job).toBe('RBP');
    expect(matchRule(line, [b, a])?.job).toBe('RBP');
  });

  it('needs the code and every word; words compare as a set', () => {
    expect(matchRule(line, [rule('INSTALL-', ['PADS'], 'FBP')])).toBeNull();
    expect(matchRule(line, [rule('LABOR', ['REAR', 'PADS'], 'RBP')])).toBeNull();
    expect(matchRule({ code: 'LABOR', words: ['R', 'R', 'PADS'] }, [rule('LABOR', ['R', 'PADS'], 'FBP')])?.job).toBe('FBP');
  });

  it('empty words match any line with that code', () => {
    expect(matchRule({ code: 'FBP', words: ['ANYTHING'] }, [rule('FBP', [], 'FBP')])?.job).toBe('FBP');
    expect(matchRule({ code: 'FBP', words: [] }, [rule('FBP', [], 'FBP')])?.job).toBe('FBP');
  });
});

describe('propose', () => {
  const group = (im_code: string, desc: string): Parameters<typeof propose>[0] => ({ im_code, words: normalDesc(desc) });

  it('finds FBP for FRONT BRAKE PADS with the fewest words that pick it out', () => {
    expect(propose(group('LABOR', 'FRONT BRAKE PADS'), PARTS)).toEqual({ job: 'FBP', words: ['FRONT', 'PADS'] });
  });

  it('is null for MISC SHOP WORK, and when two parts tie', () => {
    expect(propose(group('LABOR', 'MISC SHOP WORK'), PARTS)).toBeNull();
    expect(propose(group('LABOR', 'FRONT BRAKE PADS AND ROTORS'), PARTS)).toBeNull();
  });

  it('a code that is a part code proposes it for every line of that code', () => {
    expect(propose({ im_code: 'FBP', words: [] }, PARTS)).toEqual({ job: 'FBP', words: [] });
    expect(propose({ im_code: 'ZZZ', words: [] }, PARTS)).toBeNull();
  });

  it('whole tokens only', () => {
    expect(propose(group('LABOR', 'OILY RAGS'), PARTS)).toBeNull();
  });
});

describe('JobIndex', () => {
  let pg: TestDb;
  let shop: number;
  let map: JobMap;
  let jobs: JobIndex;
  const inShop: Inside = (fn) => pg.db.withShop(shop, fn);
  const put = (r: { im_code: string; words: string[]; job: string }, by = 'admin#1', m = map, now?: Date): Promise<Rule> =>
    inShop((q) => m.put(q, r, by, now));
  const rules = (): Promise<Rule[]> => inShop((q) => map.rules(q));
  const job = (no: string, lineNo: number): Promise<string | null> => inShop((q) => jobs.job(q, shop, no, lineNo));
  const samples = (j: string, kind: 'part' | 'labor') => inShop((q) => jobs.samples(q, shop, j, kind));
  const groups = (unmappedOnly: boolean) => inShop((q) => jobs.groups(q, shop, { unmappedOnly }));
  const coverage = () => inShop((q) => jobs.coverage(q, shop));

  beforeEach(async () => {
    pg = await freshDb();
    shop = await pg.shop();
    // the shop's vehicles.json, as the import read the lines' vehicle text against it
    await seedLegacy(pg.db, shop, OLD_BILLS, { vehicles: { Cadillac: { XT5: [2017, 2027] } } });
    map = new JobMap();
    const catalog = new CatalogStore();
    await pg.db.withShop(shop, (q) => catalog.replace(q, PARTS)); // the repo's parts.csv as the shop's catalog
    jobs = new JobIndex(map, catalog);
  });

  afterEach(() => pg.drop());

  it('maps lines by rule: more words wins; an empty-words rule maps all lines of a specific code', async () => {
    await put({ im_code: 'LABOR', words: ['FRONT', 'PADS'], job: 'FBP' });
    await put({ im_code: 'LABOR', words: ['PADS'], job: 'RBP' });
    await put({ im_code: 'FBP', words: [], job: 'FBP' });
    expect(await job('9000001', 1)).toBe('FBP');
    expect(await job('9000002', 1)).toBe('FBP');
    expect(await job('9000002', 2)).toBeNull();
    const each: (string | null)[] = [];
    for (const k of ['9000001|2', '9000002|3', '9000002|4', '9000003|1']) each.push(await job(k.split('|')[0] as string, Number(k.split('|')[1])));
    expect(each).toEqual(['FBP', 'FBP', 'FBP', 'FBP']);
    expect(await job('9999999', 1)).toBeNull();
  });

  it('samples: per unit, newest first, the kind asked for, not gone, not unit <= 0', async () => {
    await put({ im_code: 'LABOR', words: ['FRONT', 'PADS'], job: 'FBP' });
    await put({ im_code: 'FBP', words: [], job: 'FBP' });
    expect(await samples('FBP', 'labor')).toEqual([
      { unit: 13000, date: '2026-11-10', year: 2019, make: 'Cadillac', model: 'XT5' },
      { unit: 12000, date: '2026-11-01', year: 2019, make: 'Cadillac', model: 'XT5' },
    ]);
    expect((await samples('FBP', 'part')).map((x) => x.unit)).toEqual([6000, 5000]);
  });

  it('an ignore rule gives the job ignore, which has no samples', async () => {
    await put({ im_code: 'LABOR', words: ['MISC'], job: 'ignore' });
    expect(await job('9000002', 2)).toBe('ignore');
    expect(await samples('ignore', 'labor')).toEqual([]);
  });

  it('groups split LABOR by description but not other codes, biggest first; unmappedOnly leaves mapped ones out', async () => {
    const g = await groups(false);
    expect(g.map((x) => [x.im_code, x.words.join(' '), x.lines, x.dollars])).toEqual([
      ['FBP', '', 3, 170],
      ['LABOR', 'REPLACE FRONT BRAKE PADS', 2, 250],
      ['LABOR', 'MISC SHOP WORK', 1, 20],
    ]);
    expect(g[0]?.samples).toEqual(['PADS 2', 'NO CHARGE', 'PADS CERAMIC']); // most lines, then newest, then line order
    expect(g[1]?.samples).toEqual(['replace front brake pads!', 'REPLACE FRONT BRAKE PADS']);
    expect(g[1]?.proposed).toEqual({ job: 'FBP', words: ['FRONT', 'PADS'] });
    expect(g[0]?.proposed).toEqual({ job: 'FBP', words: [] });
    expect(g[2]?.proposed).toBeNull();
    expect(g.every((x) => x.rule === null)).toBe(true);
    await put({ im_code: 'LABOR', words: ['FRONT', 'PADS'], job: 'FBP' });
    const all = await groups(false);
    expect(all[1]?.rule).toEqual({ job: 'FBP', words: ['FRONT', 'PADS'] });
    expect((await groups(true)).map((x) => x.im_code + ' ' + x.words.join(' '))).toEqual(['FBP ', 'LABOR MISC SHOP WORK']);
  });

  it('coverage counts part and labor lines and their dollars, not gone bills', async () => {
    expect(await coverage()).toEqual({ lines: 6, mapped_lines: 0, dollars: 440, mapped_dollars: 0 });
    await put({ im_code: 'LABOR', words: ['FRONT', 'PADS'], job: 'FBP' });
    expect(await coverage()).toEqual({ lines: 6, mapped_lines: 2, dollars: 440, mapped_dollars: 250 });
  });

  it('rebuilds after a rule change (even in the same second) and after an import, else keeps its build', async () => {
    expect(await job('9000002', 2)).toBeNull();
    const built = jobs.builds;
    await job('9000002', 2);
    expect(jobs.builds).toBe(built); // nothing changed: no rebuild
    await put({ im_code: 'LABOR', words: ['MISC'], job: 'ignore' });
    expect(await job('9000002', 2)).toBe('ignore');
    expect(jobs.builds).toBe(built); // a rule change applies the rules again, without reading the lines
    const applied = jobs.applies;
    await put({ im_code: 'LABOR', words: ['MISC'], job: 'FBP' }); // same key, same second
    expect(await job('9000002', 2)).toBe('FBP');
    expect(jobs.applies).toBe(applied + 1);
    await rawLine(inShop, '9000002', 5, { code: 'LABOR', desc: 'MISC SHOP WORK' });
    expect(await job('9000002', 5)).toBeNull(); // not yet: no new import row
    await rawImport(inShop);
    expect(await job('9000002', 5)).toBe('FBP');
  });

  it('a failed import (ok = 0) does not read the lines again; a good one does', async () => {
    await coverage();
    const built = jobs.builds;
    await rawImport(inShop, 0);
    await coverage();
    expect(jobs.builds).toBe(built);
    await rawImport(inShop, 1);
    await coverage();
    expect(jobs.builds).toBe(built + 1);
  });

  it('caps rules at 300 per code and 2000 in all; changing a stored rule is always allowed', async () => {
    const word = (i: number): string => `W${i}`;
    for (let i = 0; i < 300; i++) await put({ im_code: 'LABOR', words: [word(i)], job: 'FBP' });
    await expect(put({ im_code: 'LABOR', words: ['W300'], job: 'FBP' })).rejects.toThrow('too many rules');
    expect((await put({ im_code: 'LABOR', words: ['W7'], job: 'RBP' })).job).toBe('RBP');
    let n = 300;
    for (let c = 0; c < 6; c++) for (let i = 0; i < 300 && n < 2000; i++, n++) await put({ im_code: `C${c}`, words: [word(i)], job: 'FBP' });
    expect(await rules()).toHaveLength(2000);
    await expect(put({ im_code: 'NEW', words: [], job: 'FBP' })).rejects.toThrow('too many rules');
    expect((await put({ im_code: 'C0', words: ['W1'], job: 'RBP' })).job).toBe('RBP');
    expect(await rules()).toHaveLength(2000);
  });

  it('a second JobMap (another server process) changing rules is seen by the version key', async () => {
    expect((await coverage()).mapped_lines).toBe(0);
    await put({ im_code: 'FBP', words: [], job: 'FBP' }, 'admin#2', new JobMap());
    expect((await coverage()).mapped_lines).toBe(3);
  });

  it('a replace by another process that keeps the count and made_at (same second) is seen by the next use', async () => {
    const at = new Date('2026-11-21T10:00:00');
    await put({ im_code: 'LABOR', words: ['MISC'], job: 'ignore' }, 'admin#1', map, at);
    expect(await job('9000002', 2)).toBe('ignore');
    await put({ im_code: 'LABOR', words: ['MISC'], job: 'FBP' }, 'admin#2', new JobMap(), at);
    expect(await job('9000002', 2)).toBe('FBP');
  });

  it('a use while a rule write is still open sees the old rule, and the first use after its COMMIT sees the new one', async () => {
    const at = new Date('2026-11-21T10:00:00');
    await put({ im_code: 'LABOR', words: ['MISC'], job: 'ignore' }, 'admin#1', map, at);
    expect(await job('9000002', 2)).toBe('ignore');
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    let written!: () => void;
    const wrote = new Promise<void>((r) => (written = r));
    const open = inShop(async (q) => {
      await map.put(q, { im_code: 'LABOR', words: ['MISC'], job: 'FBP' }, 'admin#1', at);
      written();
      await hold; // not committed yet
    });
    await wrote;
    expect(await job('9000002', 2)).toBe('ignore'); // the write isn't committed: the old rule, cached
    release();
    await open;
    expect(await job('9000002', 2)).toBe('FBP');
  });

  it('upserts by (im_code, words): words are a set, digit-only tokens dropped', async () => {
    const a = await put({ im_code: 'LABOR', words: ['PADS', 'FRONT', 'FRONT', '2'], job: 'RBP' });
    const b = await put({ im_code: 'LABOR', words: ['FRONT', 'PADS'], job: 'FBP' }, 'admin#3');
    expect(b).toMatchObject({ id: a.id, im_code: 'LABOR', words: ['FRONT', 'PADS'], job: 'FBP', made_by: 'admin#3' });
    expect(await rules()).toHaveLength(1);
    expect(await inShop((q) => map.remove(q, 'LABOR', ['PADS', 'FRONT']))).toBe(true);
    expect(await inShop((q) => map.remove(q, 'LABOR', ['PADS', 'FRONT']))).toBe(false);
    expect(await rules()).toEqual([]);
  });

  it('numbers rules as tickets.db did: 1, 2, 3 in each shop; a replaced rule keeps its id; the highest freed id is used again', async () => {
    const other = await pg.shop();
    const a = await put({ im_code: 'LABOR', words: ['PADS'], job: 'RBP' });
    expect((await put({ im_code: 'LABOR', words: ['PADS'], job: 'FBP' })).id).toBe(a.id);
    const b = await put({ im_code: 'LABOR', words: ['MISC'], job: 'ignore' });
    expect([a.id, b.id]).toEqual([1, 2]);
    expect((await pg.db.withShop(other, (q) => map.put(q, { im_code: 'FBP', words: [], job: 'FBP' }, 'admin#1'))).id).toBe(1);
    await inShop((q) => map.remove(q, 'LABOR', ['MISC']));
    expect((await put({ im_code: 'OIL', words: [], job: 'OIL' })).id).toBe(2);
  });

  it('two new rules at once in one shop: both kept, numbered 1 and 2', async () => {
    const both = await Promise.all([
      put({ im_code: 'LABOR', words: ['PADS'], job: 'RBP' }),
      put({ im_code: 'LABOR', words: ['MISC'], job: 'ignore' }),
    ]);
    expect(both.map((r) => r.id).sort()).toEqual([1, 2]);
  });

  it("job index caches per shop: one shop never sees another's groups, rules or samples", async () => {
    const other = await pg.shop();
    await seedLegacy(pg.db, other, [bill('9000001', '2026-11-05', [{ code: 'ZZZ', desc: 'MOUNT AND BALANCE', unit: 2500 }])]);
    await put({ im_code: 'FBP', words: [], job: 'FBP' });
    expect((await groups(false)).map((g) => g.im_code)).toEqual(['FBP', 'LABOR', 'LABOR']); // A's index is built
    const inOther = <T>(fn: (q: Q) => Promise<T>): Promise<T> => pg.db.withShop(other, fn);
    expect(await inOther((q) => jobs.groups(q, other, { unmappedOnly: false }))).toEqual([
      { im_code: 'ZZZ', words: [], lines: 1, dollars: 25, samples: ['MOUNT AND BALANCE'], proposed: null, rule: null },
    ]);
    expect(await inOther((q) => jobs.coverage(q, other))).toEqual({ lines: 1, mapped_lines: 0, dollars: 25, mapped_dollars: 0 });
    expect(await inOther((q) => jobs.job(q, other, '9000001', 2))).toBeNull(); // A's line 2 of its 9000001 is FBP
    expect(await inOther((q) => jobs.samples(q, other, 'FBP', 'part'))).toEqual([]);
    expect(await inOther((q) => map.rules(q))).toEqual([]);
    expect(await job('9000001', 2)).toBe('FBP'); // A's own cache still answers for A
    const built = jobs.builds;
    await job('9000001', 2);
    await inOther((q) => jobs.coverage(q, other));
    expect(jobs.builds).toBe(built); // each shop's build is kept: going back and forth reads no lines again
  });
});

describe('job-map routes', () => {
  let s: TestServer;
  beforeEach(async () => {
    s = await makeServer({
      legacy: [
        bill('9000001', '2026-11-01', [
          { code: 'LABOR', desc: 'REPLACE FRONT BRAKE PADS', unit: 12000 },
          { code: 'LABOR', desc: 'MISC SHOP WORK', unit: 2000 },
        ]),
      ],
    });
  });
  afterEach(() => s.close());

  it('lists groups and coverage, adds and deletes a rule, and the list follows', async () => {
    const a = await s.admin();
    const r = await s.call('/api/job-map?unmapped=1&page=1', undefined, a);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ page: 1, coverage: { lines: 2, mapped_lines: 0, dollars: 140, mapped_dollars: 0 } });
    expect((r.body as { groups: unknown[] }).groups).toHaveLength(2);
    const add = await s.call('/api/job-map', { im_code: 'LABOR', words: ['FRONT', 'PADS'], job: 'FBP' }, a);
    expect(add.status).toBe(200);
    expect(add.body).toEqual({
      rule: { id: 1, im_code: 'LABOR', words: ['FRONT', 'PADS'], job: 'FBP', made_by: `admin#${s.ids['Owner Test']}`, made_at: expect.any(String) },
    });
    const after = (await s.call('/api/job-map?unmapped=1', undefined, a)).body as { groups: { words: string[] }[]; coverage: { mapped_lines: number } };
    expect(after.groups.map((g) => g.words.join(' '))).toEqual(['MISC SHOP WORK']);
    expect(after.coverage.mapped_lines).toBe(1);
    expect(await s.inShop((q) => s.deps.jobs.job(q, s.shopId, '9000001', 1))).toBe('FBP');
    const del = await s.call('/api/job-map/delete', { im_code: 'LABOR', words: ['PADS', 'FRONT'] }, a);
    expect([del.status, del.body]).toEqual([200, { deleted: true }]);
    expect(await s.inShop((q) => s.deps.jobs.job(q, s.shopId, '9000001', 1))).toBeNull();
    expect((await s.call('/api/job-map?page=2', undefined, a)).body).toMatchObject({ groups: [], page: 2 });
  });

  it('refuses a job that is not a catalog code or ignore, and bad input', async () => {
    const a = await s.admin();
    const post = async (body: unknown): Promise<[number, unknown]> => {
      const r = await s.call('/api/job-map', body, a);
      return [r.status, r.body];
    };
    expect(await post({ im_code: 'LABOR', words: ['MISC'], job: 'NOPE' })).toEqual([400, { error: 'job must be a catalog code or ignore' }]);
    expect((await post({ im_code: 'LABOR', words: ['MISC'], job: 'ignore' }))[0]).toBe(200);
    expect((await post({ im_code: '', words: [], job: 'FBP' }))[0]).toBe(400);
    expect((await post({ im_code: 'TOOLONGCODE', words: [], job: 'FBP' }))[0]).toBe(400);
    expect((await post({ im_code: 'LABOR', words: ['front'], job: 'FBP' }))[0]).toBe(400);
    expect((await post({ im_code: 'LABOR', words: ['A B'], job: 'FBP' }))[0]).toBe(400);
    expect((await post({ im_code: 'LABOR', words: Array(11).fill('PADS'), job: 'FBP' }))[0]).toBe(400);
    // a digit-only word would be dropped and leave a catch-all rule: refused, as is an empty LABOR / INSTALL- rule
    expect((await post({ im_code: 'LABOR', words: ['12'], job: 'FBP' }))[0]).toBe(400);
    expect((await post({ im_code: 'FBP', words: ['12'], job: 'FBP' }))[0]).toBe(400);
    expect(await post({ im_code: 'LABOR', words: [], job: 'FBP' })).toEqual([400, { error: 'a LABOR or INSTALL- rule needs words' }]);
    expect(await post({ im_code: 'INSTALL-', words: [], job: 'FBP' })).toEqual([400, { error: 'a LABOR or INSTALL- rule needs words' }]);
    expect((await post({ im_code: 'FBP', words: [], job: 'FBP' }))[0]).toBe(200); // a specific code may have none
    expect((await post({ im_code: 'LABOR', words: ['5W30'], job: 'OIL' }))[0]).toBe(200);
    const del = async (body: unknown): Promise<[number, unknown]> => {
      const r = await s.call('/api/job-map/delete', body, a);
      return [r.status, r.body];
    };
    expect((await del({ im_code: 'LABOR', words: ['12'] }))[0]).toBe(400);
    expect(await del({ im_code: 'LABOR', words: [] })).toEqual([400, { error: 'a LABOR or INSTALL- rule needs words' }]);
    expect(await del({ im_code: 'LABOR', words: ['5W30'] })).toEqual([200, { deleted: true }]);
    expect((await s.inShop((q) => s.deps.jobs.map.rules(q))).map((x) => [x.im_code, x.words])).toEqual([
      ['LABOR', ['MISC']],
      ['FBP', []],
    ]);
    expect((await post({ im_code: 'LABOR', job: 'FBP' }))[0]).toBe(400);
    expect((await s.call('/api/job-map?page=0', undefined, a)).status).toBe(400);
    expect((await s.call('/api/job-map?unmapped=yes', undefined, a)).status).toBe(400);
    expect(s.log()).not.toMatch(/MISC|BRAKE/);
  });

  it('too many rules is 400 for a new one, a stored one still changes', async () => {
    const a = await s.admin();
    for (let i = 0; i < 300; i++) await s.inShop((q) => s.deps.jobs.map.put(q, { im_code: 'LABOR', words: [`W${i}`], job: 'FBP' }, 'admin#1'));
    const r = await s.call('/api/job-map', { im_code: 'LABOR', words: ['PADS'], job: 'FBP' }, a);
    expect([r.status, r.body]).toEqual([400, { error: 'too many rules' }]);
    expect((await s.call('/api/job-map', { im_code: 'LABOR', words: ['W0'], job: 'RBP' }, a)).status).toBe(200);
  });

  it('lists every rule by code then words, including ones no line matches', async () => {
    const a = await s.admin();
    for (const [im_code, words, job] of [
      ['ZZZ', [], 'ignore'],
      ['LABOR', ['PADS', 'REAR'], 'RBP'],
      ['LABOR', ['FRONT', 'PADS'], 'FBP'],
      ['OIL', ['SYNTHETIC'], 'ignore'],
    ] as const)
      expect((await s.call('/api/job-map', { im_code, words, job }, a)).status).toBe(200);
    const r = await s.call('/api/job-map/rules', undefined, a);
    expect(r.status).toBe(200);
    const rules = (r.body as { rules: { im_code: string; words: string[]; job: string; made_by: string; made_at: string }[] }).rules;
    expect(rules.map((x) => `${x.im_code} ${x.words.join(' ')} ${x.job}`)).toEqual([
      'LABOR FRONT PADS FBP',
      'LABOR PADS REAR RBP',
      'OIL SYNTHETIC ignore',
      'ZZZ  ignore',
    ]);
    expect(rules[0]).toEqual({ im_code: 'LABOR', words: ['FRONT', 'PADS'], job: 'FBP', made_by: `admin#${s.ids['Owner Test']}`, made_at: expect.any(String) });
  });

  it('mechanics get 403, no session 401', async () => {
    const t = await s.tech('Al Fixit');
    expect((await s.call('/api/job-map/rules', undefined, t)).status).toBe(403);
    expect((await s.call('/api/job-map/rules')).status).toBe(401);
    expect((await s.call('/api/job-map', undefined, t)).status).toBe(403);
    expect((await s.call('/api/job-map', { im_code: 'LABOR', words: ['PADS'], job: 'FBP' }, t)).status).toBe(403);
    expect((await s.call('/api/job-map/delete', { im_code: 'LABOR', words: ['PADS'] }, t)).status).toBe(403);
    expect((await s.call('/api/job-map')).status).toBe(401);
  });
});
