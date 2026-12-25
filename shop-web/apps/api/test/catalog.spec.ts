// Each shop's parts catalog (parts_catalog): hints, the CSV download and upload with its limits, each shop's own
// catalog feeding hints, price suggestions, job-map codes and proposals, and the vehicles lists. Made-up parts only.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseParts, toCsv } from '../src/catalog/csv';
import { BadInput } from '../src/errors';
import { hints } from '../src/routes/catalog';
import { makeServer, send, type Reply, type TestServer } from './helpers';
import { REPO_ROOT } from './tmp';

jest.setTimeout(60_000);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;

const HEADER = 'code,description,aliases,sided,part_price,labor_price\n';
const CATALOG =
  HEADER +
  'FBP,FRONT BRAKE PADS,front brake pads|front pads,no,100,100\n' +
  'OIL,OIL CHANGE,oil change,no,40,0\n' +
  Array.from({ length: 10 }, (_, i) => `BR${i},BRAKE THING ${i},brake thing ${i},no,${i},5\n`).join('');

let s: TestServer;
beforeEach(async () => {
  s = await makeServer();
});
afterEach(() => s.close());

/** PUT /api/catalog/csv with `body` as `cookie`. */
function upload(body: string | Buffer, cookie: string, headers: Record<string, string> = {}): Promise<Reply> {
  return send(s.base, 'PUT', '/api/catalog/csv', Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8'), {
    Cookie: cookie,
    'Content-Type': 'text/csv',
    ...headers,
  });
}

const download = (cookie: string): Promise<Reply> => s.call('/api/catalog/csv', undefined, cookie);

/** A cookie for `name` of `shopId` (the sign-in pages serve shop-1 only). */
const cookieFor = async (shopId: number, name: string, secret: string, role: 'admin' | 'mechanic'): Promise<string> =>
  `sid=${await s.accounts.login(shopId, name, secret, role, '127.0.0.1')}`;

it('catalog', async () => {
  const c = await s.admin();
  expect((await upload(CATALOG, c)).body).toEqual({ count: 12 });
  let r = await s.call('/api/catalog?q=BRAKE', undefined, c);
  expect(r.status).toBe(200);
  const h = r.body as unknown[];
  expect(h).toHaveLength(8); // capped; in the file's order
  expect(h[0]).toEqual({ code: 'FBP', description: 'FRONT BRAKE PADS', part_price: 100, labor_price: 100 });
  expect(Object.keys(h[0] as object)).toEqual(['code', 'description', 'part_price', 'labor_price']);
  expect(((await s.call('/api/catalog?q=FRONT%20BRAKE', undefined, c)).body as J)[0]).toEqual({
    code: 'FBP',
    description: 'FRONT BRAKE PADS',
    part_price: 100,
    labor_price: 100,
  });
  expect(((await s.call('/api/catalog?q=front%20pads', undefined, c)).body as Array<{ code: string }>)[0]?.code).toBe('FBP'); // alias
  const al = await s.tech('Al Fixit');
  expect(((await s.call('/api/catalog?q=oil', undefined, al)).body as Array<{ code: string }>)[0]?.code).toBe('OIL'); // mechanics too
  expect((await s.call('/api/catalog?q=', undefined, c)).body).toEqual([]);
  expect((await s.call('/api/catalog', undefined, c)).body).toEqual([]);
  expect((await s.call('/api/catalog?q=+', undefined, c)).body).toEqual([]); // just a space
  r = await s.call('/api/catalog?q=brake');
  expect(r.status).toBe(401);
  expect((await upload(HEADER, c)).body).toEqual({ count: 0 });
  expect(await s.call('/api/catalog?q=brake', undefined, c)).toMatchObject({ status: 200, body: [] }); // an empty catalog: no hints
});

it("the catalog keeps the file's order: hints, a repeated code and the download", async () => {
  const c = await s.admin();
  // codes out of alphabetical order, 10 rows matching "gizmo", and ZB again later with new values
  const codes = ['ZB', 'MA', 'AC', 'QX', 'BA', 'YY', 'CA', 'XZ', 'AA', 'NN'];
  const file =
    HEADER +
    codes.map((code, i) => `${code},GIZMO ${code},gizmo,no,${i + 1},1\n`).join('') +
    'ZB,GIZMO ZB NEW,gizmo,yes,99,2\n';
  expect((await upload(file, c)).body).toEqual({ count: 10 });
  const got = (await s.call('/api/catalog?q=gizmo', undefined, c)).body as J[];
  expect(got.map((h) => h.code)).toEqual(codes.slice(0, 8)); // the first 8 in file order, not code order
  expect(got[0]).toEqual({ code: 'ZB', description: 'GIZMO ZB NEW', part_price: 99, labor_price: 2 }); // first place, last values
  const down = (await download(c)).text;
  expect(down.split('\r\n').slice(1, -1).map((l) => l.split(',')[0])).toEqual(codes);
  expect(down).toContain('ZB,GIZMO ZB NEW,gizmo,yes,99.00,2.00\r\n');
  expect((await upload(down, c)).body).toEqual({ count: 10 });
  expect((await download(c)).text).toBe(down);
});

it('hints from a list of parts', () => {
  const parts = parseParts(`${HEADER}X1,"PADS, ""CERAMIC""",pads|cer,no, 12.5 ,0\nX2,CLIP,clip,no,1,2\n`);
  expect(hints('ceramic', parts)).toEqual([{ code: 'X1', description: 'PADS, "CERAMIC"', part_price: 12.5, labor_price: 0 }]);
  expect(hints('CER', parts).map((p) => p.code)).toEqual(['X1']); // an alias, any case
  expect(hints(' ', parts)).toEqual([]);
  expect(hints('pads', [])).toEqual([]);
});

describe('parseParts', () => {
  const bad = (text: string): string => {
    try {
      parseParts(text);
    } catch (e) {
      expect(e).toBeInstanceOf(BadInput);
      return (e as Error).message;
    }
    throw new Error('not refused');
  };

  it("takes v1's files: quoted fields, CRLF / LF / CR, blank lines, a BOM; a later code replaces the earlier", () => {
    const parts = parseParts(
      `\ufeff${HEADER.replace('\n', '\r\n')}"X1","PADS, ""CERAMIC""",Pads|CER,no, 12.5 ,0\r\n\r\nX2,CLIP,clip,yes,1,2\rX3,PIN,pin,no,0.5,99999.99`,
    );
    expect(parts).toEqual([
      { code: 'X1', description: 'PADS, "CERAMIC"', aliases: ['pads', 'cer'], sided: false, part_price: 12.5, labor_price: 0 },
      { code: 'X2', description: 'CLIP', aliases: ['clip'], sided: true, part_price: 1, labor_price: 2 },
      { code: 'X3', description: 'PIN', aliases: ['pin'], sided: false, part_price: 0.5, labor_price: 99999.99 },
    ]);
    // a code once: the last row wins, in the first one's place
    expect(parseParts(`${HEADER}X1,OLD,old,no,1,1\nX2,PADS,old,no,3,3\nX1,NEW,new,no,2,2\n`).map((p) => [p.code, p.description])).toEqual([
      ['X1', 'NEW'],
      ['X2', 'PADS'],
    ]);
    // the columns in any order, and others beside them
    expect(parseParts('labor_price,sided,notes,part_price,aliases,description,code\n5,no,x,4,a,B,C\n')).toEqual([
      { code: 'C', description: 'B', aliases: ['a'], sided: false, part_price: 4, labor_price: 5 },
    ]);
    expect(parseParts(HEADER)).toEqual([]);
  });

  it('names the first bad row (the header is row 1) or the missing column', () => {
    expect(bad('')).toBe('no code column');
    expect(bad('code,description,aliases,sided,part_price\n')).toBe('no labor_price column');
    expect(bad('code,description\nX1,PADS\n')).toBe('no aliases column');
    expect(bad(`${HEADER}X1,PADS,pads,no,1,1\nX2,PADS,pads\n`)).toBe('row 3: too few columns');
    expect(bad(`${HEADER}X1,PADS,pads,no,1,1\nX2,PADS,pads,no,abc,1\n`)).toMatch(/^row 3: part_price /);
    expect(bad(`${HEADER}X1,PADS,pads,no,1,\n`)).toMatch(/^row 2: labor_price /);
    expect(bad(`${HEADER}X1,PADS,pads,no,1,-1\n`)).toBe('row 2: labor_price must be a number from 0 to 99999.99');
    expect(bad(`${HEADER}X1,PADS,pads,no,100000,1\n`)).toBe('row 2: part_price must be a number from 0 to 99999.99');
    expect(bad(`${HEADER}X1,PADS,pads,no,1.005,1\n`)).toMatch(/^row 2: part_price /); // a fraction of a cent
    expect(bad(`${HEADER}X1,PADS,pads,no,0x10,1\n`)).toMatch(/^row 2: part_price /); // not a decimal number
    expect(bad(`${HEADER}X1,PADS,pads,no,NaN,1\n`)).toMatch(/^row 2: part_price /);
    expect(bad(`${HEADER}X1,PADS,pads,maybe,1,1\n`)).toBe('row 2: sided must be yes or no');
    expect(bad(`${HEADER},PADS,pads,no,1,1\n`)).toBe('row 2: code must be 1 to 20 characters');
    expect(bad(`${HEADER}${'X'.repeat(21)},PADS,pads,no,1,1\n`)).toBe('row 2: code must be 1 to 20 characters');
    expect(parseParts(`${HEADER}X1,${'D'.repeat(200)},${'a'.repeat(500)},no,1,1\n`)).toHaveLength(1); // at the limits
    expect(bad(`${HEADER}X1,PADS,pads,no,1,1\nX2,${'D'.repeat(201)},pads,no,1,1\n`)).toBe('row 3: description too long');
    expect(bad(`${HEADER}X1,PADS,${'a|'.repeat(250)}b,no,1,1\n`)).toBe('row 2: aliases too long'); // 501, the whole field
    const many = (n: number): string => HEADER + Array.from({ length: n }, (_, i) => `P${i},PART ${i},,no,1,1\n`).join('');
    expect(parseParts(many(5000))).toHaveLength(5000);
    expect(bad(many(5001))).toBe('row 5002: more than 5000 parts');
  });

  it("reads the repo's own parts.csv", () => {
    const parts = parseParts(readFileSync(join(REPO_ROOT, 'parts.csv'), 'utf8'));
    expect(parts.length).toBeGreaterThan(40);
    expect(parts.every((p) => p.description.length <= 200)).toBe(true);
  });

  it('toCsv: the same header, 2-decimal prices, CRLF, quotes only where needed; parseParts reads it back', () => {
    const parts = parseParts(`${HEADER}X1,"PADS, ""CERAMIC""",pads|cer,yes,12.5,0\nX2,CLIP,,no,1,99999.99\n`);
    const csv = toCsv(parts);
    expect(csv).toBe(
      'code,description,aliases,sided,part_price,labor_price\r\n' +
        'X1,"PADS, ""CERAMIC""",pads|cer,yes,12.50,0.00\r\n' +
        'X2,CLIP,,no,1.00,99999.99\r\n',
    );
    expect(parseParts(csv)).toEqual(parts);
    expect(toCsv([])).toBe('code,description,aliases,sided,part_price,labor_price\r\n');
  });
});

it('a bad upload is refused and the catalog is unchanged', async () => {
  const c = await s.admin();
  expect((await upload(CATALOG, c)).body).toEqual({ count: 12 });
  const before = (await download(c)).text;
  expect(before).toContain('FRONT BRAKE PADS');
  const many = HEADER + Array.from({ length: 5001 }, (_, i) => `P${i},PART ${i},,no,1,1\n`).join('');
  const cases: Array<[string, string | Buffer, Record<string, string>, number, string]> = [
    ['no labor_price column', 'code,description,aliases,sided,part_price\nX1,PADS,pads,no,1\n', {}, 400, 'no labor_price column'],
    ['row 3 price abc', `${HEADER}X1,PADS,pads,no,1,1\nX2,PADS,pads,no,abc,1\n`, {}, 400, 'row 3: part_price must be a number from 0 to 99999.99'],
    ['a negative price', `${HEADER}X1,PADS,pads,no,1,-5\n`, {}, 400, 'row 2: labor_price must be a number from 0 to 99999.99'],
    ['a short row', `${HEADER}X1,PADS,pads,no,1,1\nX2,PADS\n`, {}, 400, 'row 3: too few columns'],
    ['5001 rows', many, {}, 400, 'row 5002: more than 5000 parts'],
    ['not UTF-8', Buffer.concat([Buffer.from(`${HEADER}X1,PAD`), Buffer.from([0xff]), Buffer.from(',p,no,1,1\n')]), {}, 400, 'the file must be UTF-8 text'],
    ['JSON, not CSV', '{}', { 'Content-Type': 'application/json' }, 400, 'send CSV (Content-Type: text/csv)'],
    ['no content type', CATALOG, { 'Content-Type': '' }, 400, 'send CSV (Content-Type: text/csv)'],
    ['1 MiB + 1 byte', HEADER + 'x'.repeat(1024 * 1024 + 1 - HEADER.length), {}, 413, 'Request too big.'],
    ['1 MiB + 1 byte, chunked', HEADER + 'x'.repeat(1024 * 1024 + 1 - HEADER.length), { 'Transfer-Encoding': 'chunked' }, 413, 'Request too big.'],
  ];
  for (const [what, body, headers, status, error] of cases) {
    const r = await upload(body, c, headers);
    expect([what, r.status, (r.body as J).error]).toEqual([what, status, error]);
    expect([what, (await download(c)).text]).toEqual([what, before]);
  }
  // exactly 1 MiB is read (and parsed: here one long bad row)
  const r = await upload(HEADER + 'x'.repeat(1024 * 1024 - HEADER.length), c);
  expect([r.status, (r.body as J).error]).toEqual([400, 'row 2: too few columns']);
});

it('a BOM and CRLF upload round-trips', async () => {
  const c = await s.admin();
  const sent =
    '\ufeffcode,description,aliases,sided,part_price,labor_price\r\n' +
    '"Q1","STRUT, ""HEAVY""",strut|heavy strut,yes,150.5,99.99\r\n' +
    'Q0,CLIP,,no,0,1\r\n' +
    'Q1,"STRUT, NEW",strut,yes,151,100\r\n'; // the same code again: this row wins, in the first one's place
  expect((await upload(sent, c)).body).toEqual({ count: 2 });
  const r = await download(c);
  expect([r.status, r.headers['content-type'], r.headers['content-disposition']]).toEqual([
    200,
    'text/csv; charset=utf-8',
    'attachment; filename="parts.csv"',
  ]);
  expect(r.text).toBe(
    'code,description,aliases,sided,part_price,labor_price\r\n' + 'Q1,"STRUT, NEW",strut,yes,151.00,100.00\r\n' + 'Q0,CLIP,,no,0.00,1.00\r\n',
  );
  const byCode = (text: string) => parseParts(text).sort((a, b) => (a.code < b.code ? -1 : 1));
  expect(byCode(r.text)).toEqual(byCode(sent));
  // and the download uploads back as itself
  expect((await upload(r.text, c)).body).toEqual({ count: 2 });
  expect((await download(c)).text).toBe(r.text);
});

it("a technician can't upload or download, and can still look up parts", async () => {
  const al = await s.tech('Al Fixit');
  expect((await upload(CATALOG, al)).status).toBe(403);
  expect((await download(al)).status).toBe(403);
  expect((await upload(CATALOG, '')).status).toBe(401);
  expect((await download('')).status).toBe(401);
  const r = await s.call('/api/catalog?q=front%20pads', undefined, al);
  expect([r.status, (r.body as J)[0]?.code]).toEqual([200, 'FBP']); // shop-1's catalog is the repo's parts.csv here
});

it("hints, suggestions and job-map codes use the shop's own catalog", async () => {
  const a = await s.admin();
  const shopB = await s.pgDb.shop('shop-b');
  await s.pg.withShop(shopB, (q) => s.accounts.add(q, 'Made Up Bee', 'admin', 'made-up-pass-2'));
  const b = await cookieFor(shopB, 'Made Up Bee', 'made-up-pass-2', 'admin');
  expect((await upload(`${HEADER}ZQP,ZIPPY QUUX PART,quux,no,12.34,56.78\n`, b)).body).toEqual({ count: 1 });
  // hints
  expect((await s.call('/api/catalog?q=quux', undefined, b)).body).toEqual([
    { code: 'ZQP', description: 'ZIPPY QUUX PART', part_price: 12.34, labor_price: 56.78 },
  ]);
  expect((await s.call('/api/catalog?q=quux', undefined, a)).body).toEqual([]);
  expect((await s.call('/api/catalog?q=front%20pads', undefined, b)).body).toEqual([]);
  expect(((await s.call('/api/catalog?q=front%20pads', undefined, a)).body as J)[0].code).toBe('FBP');
  // the catalog price of a suggestion
  const sug = (code: string, cookie: string) => s.call(`/api/price-suggestions?code=${code}&qty=1`, undefined, cookie);
  expect((await sug('ZQP', b)).body).toMatchObject({ part: { price: 12.34, basis: { level: 'catalog' } }, labor: { price: 56.78 } });
  expect((await sug('ZQP', a)).body).toEqual({ part: null, labor: null });
  expect((await sug('FBP', b)).body).toEqual({ part: null, labor: null });
  expect((await sug('FBP', a)).body).toMatchObject({ part: { price: 100 }, labor: { price: 100 } });
  // the job codes a rule may name
  const rule = (job: string, cookie: string) => s.call('/api/job-map', { im_code: 'LABOR', words: ['QUUX'], job }, cookie);
  expect((await rule('ZQP', b)).status).toBe(200);
  expect(await rule('FBP', b)).toMatchObject({ status: 400, body: { error: 'job must be a catalog code or ignore' } });
  expect(await rule('ZQP', a)).toMatchObject({ status: 400, body: { error: 'job must be a catalog code or ignore' } });
  expect((await rule('FBP', a)).status).toBe(200);
  // and each shop's download is its own
  expect((await download(b)).text).toBe(`${HEADER.replace('\n', '\r\n')}ZQP,ZIPPY QUUX PART,quux,no,12.34,56.78\r\n`);
  expect((await download(a)).text).toContain('FRONT BRAKE PADS');
  expect((await download(a)).text).not.toContain('QUUX');
});

describe('job proposals', () => {
  let srv: TestServer;
  beforeEach(async () => {
    await s.close();
    srv = await makeServer({
      legacy: [
        {
          no: '9000001', date: '2026-11-20', name: 'JANE DOE', phone: '5550100000', plate: 'XKS4827', vehicle: '', total: 9000,
          lines: [{ code: 'LABOR', desc: 'REPLACE FRONT PADS', kind: 'labor', qty: 1, unit: 9000 }],
        },
      ],
    });
    s = srv;
  });

  it('the job proposals follow a catalog upload', async () => {
    const a = await srv.admin();
    const proposed = async (): Promise<unknown> => ((await srv.call('/api/job-map', undefined, a)).body as J).groups[0].proposed;
    expect(await proposed()).toEqual({ job: 'FBP', words: ['FRONT', 'PADS'] }); // the repo's parts.csv
    expect((await upload(`${HEADER}XFP,EXTRA FRONT PADS,front pads,no,1,1\n`, a)).status).toBe(200);
    expect(await proposed()).toEqual({ job: 'XFP', words: ['FRONT', 'PADS'] }); // the next request
    expect((await upload(HEADER, a)).status).toBe(200);
    expect(await proposed()).toBeNull();
  });
});

it('vehicles', async () => {
  const cars = { TOYOTA: { CAMRY: [1990, 2027] } };
  writeFileSync(s.config.vehicles, JSON.stringify(cars), 'utf8');
  expect((await s.call('/api/vehicles')).status).toBe(401);
  const c = await s.admin();
  let r = await s.call('/api/vehicles', undefined, c);
  expect([r.status, r.body, r.headers['content-type']]).toEqual([200, cars, 'application/json']);
  expect((await s.call('/api/vehicles', undefined, await s.tech('Al Fixit'))).body).toEqual(cars); // mechanics too
  rmSync(s.config.vehicles);
  expect(await s.call('/api/vehicles', undefined, c)).toMatchObject({ status: 200, body: cars }); // read once
  s.config.vehicles += '.missing';
  expect(await s.call('/api/vehicles', undefined, c)).toMatchObject({ status: 200, body: {} });
  s.config.vehicles = join(s.config.root, 'bad.json');
  writeFileSync(s.config.vehicles, '{not json', 'utf8');
  r = await s.call('/api/vehicles', undefined, c);
  expect([r.status, r.body, r.text]).toEqual([200, {}, '{}']);
});
