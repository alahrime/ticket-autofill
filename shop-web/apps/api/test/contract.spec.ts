// The OpenAPI contract (openapi.yaml) against the real app: every /api/ route is in it, every operation in it
// answers a signed-in admin, and each reply matches the schema the spec gives for its status.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020';
import type { Express } from 'express';
import { seedLegacy } from '@shop/pg-testing';
import { parse } from 'yaml';
import { createApp } from '../src/app';
import { loadContract, specPath, validRequest } from '../src/http/contract';
import { CAR, makeServer, send, type TestServer } from './helpers';
import { tempDir } from './tmp';

jest.setTimeout(60_000);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any; // the spec, as loosely as YAML gives it

const SPEC: J = parse(readFileSync(join(__dirname, '..', 'openapi.yaml'), 'utf8'));
const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

/** Every route the app serves: "METHOD /path" (:name params written {name}) -> whether it runs validRequest. */
function routes(app: Express): Map<string, boolean> {
  const found = new Map<string, boolean>();
  const walk = (stack: J[]): void => {
    for (const layer of stack) {
      if (layer.route) {
        const path = String(layer.route.path).replace(/:(\w+)/g, '{$1}');
        const validated = layer.route.stack.some((l: J) => l.handle === validRequest);
        for (const m of Object.keys(layer.route.methods)) found.set(`${m.toUpperCase()} ${path}`, validated);
      } else if (layer.handle?.stack) walk(layer.handle.stack);
    }
  };
  walk((app as J).router.stack);
  return found;
}

/** Every operation in the spec, in file order. */
const operations = (): Array<[string, string, J]> =>
  Object.entries(SPEC.paths as Record<string, J>).flatMap(([path, item]) =>
    METHODS.filter((m) => item[m]).map((m): [string, string, J] => [m, path, item[m]]),
  );

/** An Ajv over the spec's components: validate(ref, value) -> the errors, or null. */
function responseChecker(): (schema: J, value: unknown) => unknown {
  const ajv = new Ajv2020({ allErrors: true, allowUnionTypes: true, strict: true });
  ajv.addVocabulary(['x-error', 'x-checked-in']);
  const toSpec = (v: unknown): J => JSON.parse(JSON.stringify(v).replace(/"#\/components\/schemas\//g, '"spec#/$defs/'));
  ajv.addSchema({ $id: 'spec', $defs: toSpec(SPEC.components.schemas) });
  return (schema, value) => {
    const check = ajv.compile(toSpec(schema));
    return check(value) ? null : check.errors;
  };
}

/** Operations whose example can't get a 200 here. */
const EXPECT: Record<string, number> = {
  'POST /api/own-bills/first-number': 204, // confirmed: nothing to say
  'POST /api/tickets/{id}/bill': 201, // a new bill
  'PUT /api/settings/logo': 204, // saved: nothing to say
  'DELETE /api/settings/logo': 204,
  'POST /api/passkeys/register': 400, // the example is no real authenticator's: "That passkey didn't work."
  'POST /api/passkeys/confirm': 400,
  'POST /api/people/invites': 201, // a new invite
  'DELETE /api/people/invites/{id}': 204, // that invite withdrawn
  'PUT /api/people/{id}/role': 204, // Bo Wrench, a technician already: nothing changes
  'DELETE /api/people/{id}/passkeys': 204, // he had none
  'DELETE /api/people/{id}': 204, // removed
};

/** Ticket 2 filled on 2026-11-20 with Jane Testcase's phone, and InvoMax bill 9000001 of the same day. */
async function seedBillHistory(): Promise<void> {
  const t = await s.tickets.create({ ...CAR, phone: '5550100000', lines: [{ desc: 'BRAKE PADS', qty: 1, price: 100, labor: 50 }] });
  expect(t.id).toBe(2);
  await s.inShop((q) =>
    q.run(
      "UPDATE tickets SET status = 'filled', updated = '2026-11-20T10:00:00', data = jsonb_set(data, '{updated}', '\"2026-11-20T10:00:00\"') WHERE id = 2",
    ),
  );
  await seedLegacy(s.pg, s.shopId, [
    {
      no: '9000001', date: '2026-11-20', name: 'JANE DOE', phone: '5550100000', plate: 'XKS-4827', vehicle: '2019 Cadillac XT5',
      parts: 12000, labor: 9000, supplies: 1050, tax: 783, total: 22833, balance: 22833, tax_rate: 0.0375,
      lines: [{ code: 'P1', desc: 'ITEM 1', kind: 'part', qty: 1, unit: 12000 }],
    },
  ]);
}

let s: TestServer;
beforeEach(async () => {
  s = await makeServer({ legacy: [] }); // no old bills yet: seedBillHistory adds bill 9000001
});
afterEach(() => s.close());

describe('the OpenAPI contract', () => {
  it('upkeep routes are gone', async () => {
    const a = await s.admin();
    expect((await s.call('/api/upkeep/status', undefined, a)).status).toBe(404);
    expect((await s.call('/api/upkeep/import', {}, a)).status).toBe(404);
    expect((await s.call('/api/upkeep/copy-backups', {}, a)).status).toBe(404);
  });

  it('linking routes are gone', async () => {
    const a = await s.admin();
    expect((await s.call('/api/needs-bill', undefined, a)).status).toBe(404);
    for (const op of ['link', 'unlink', 'none', 'final']) expect([op, (await s.call(`/api/invoices/T1/${op}`, {}, a)).status]).toEqual([op, 404]);
  });

  it('is OpenAPI 3.1 with the shared schemas', () => {
    expect(SPEC.openapi).toMatch(/^3\.1\./);
    for (const name of ['Ticket', 'Line', 'Deposit', 'Totals', 'Error', 'User', 'Me', 'Hint', 'NewTicket', 'CheckIn', 'Edit', 'Move'])
      expect(SPEC.components.schemas).toHaveProperty(name);
    expect(SPEC.components.schemas.Ticket.additionalProperties).toBe(true); // Python's unknown keys ride along
  });

  it('every route is in the spec', () => {
    const served = routes(createApp(s.deps));
    const api = [...served.keys()].filter((r) => r.split(' ')[1]?.startsWith('/api/'));
    expect(api.length).toBeGreaterThan(10);
    const ops = new Map(operations().map(([m, p, op]) => [`${m.toUpperCase()} ${p}`, op]));
    expect(api.filter((r) => !ops.has(r))).toEqual([]);
    expect([...ops.keys()].filter((r) => !api.includes(r))).toEqual([]); // and nothing the app doesn't serve
    // a route the spec gives a body or a query string checks it against the spec
    const takesInput = [...ops].filter(([, op]) => op.requestBody || (op.parameters ?? []).some((p: J) => p.in === 'query'));
    expect(takesInput.length).toBeGreaterThan(5);
    expect(takesInput.map(([r]) => r).filter((r) => !served.get(r))).toEqual([]);
  });

  it('every spec path answers', async () => {
    const a = await s.admin();
    expect((await s.call('/api/tickets', CAR, a)).body).toMatchObject({ id: 1 }); // the examples' ticket 1
    await seedBillHistory(); // the Bill history examples' filled ticket 2 and bill 9000001
    expect((await s.call('/api/tickets', { ...CAR, estimate: true }, a)).body).toMatchObject({ id: 3 }); // the examples' estimate
    // the first number is then 9000003, above InvoMax's 9000001, and ticket 1 (working, version 5) is billed
    const check = responseChecker();
    // in file order, the deletes last: a delete removes what the other examples read (ticket 1's bill)
    const ordered = [...operations()].sort(([m1], [m2]) => Number(m1 === 'delete') - Number(m2 === 'delete'));
    for (const [method, path, op] of ordered) {
      const params: J[] = (op.parameters ?? []).map((p: J) =>
        p.$ref ? SPEC.components.parameters[String(p.$ref).replace('#/components/parameters/', '')] : p,
      );
      let url = path.replace(/\{(\w+)\}/g, (_, name: string) => {
        const p = params.find((x) => x.in === 'path' && x.name === name);
        if (p?.example === undefined) throw new Error(`${path}: no example for {${name}}`);
        return encodeURIComponent(String(p.example));
      });
      const query = params.filter((x) => x.in === 'query' && x.example !== undefined);
      if (query.length) url += `?${new URLSearchParams(query.map((x): [string, string] => [x.name, String(x.example)])).toString()}`;
      let body: unknown;
      // a file upload (a CSV, an image): the first other content type with an example, sent as it is
      const file = Object.entries((op.requestBody?.content ?? {}) as Record<string, J>).find(
        ([type, c]) => type !== 'application/json' && c.example !== undefined,
      );
      if (op.requestBody && !file) {
        body = op.requestBody.content?.['application/json']?.example;
        if (body === undefined) throw new Error(`${method} ${path}: no request example`);
      }
      const raw = file ? Buffer.from(String(file[1].example)) : body === undefined ? undefined : Buffer.from(JSON.stringify(body));
      const r =
        !file && (method === 'get' || (method === 'post' && body !== undefined))
          ? await s.call(url, body, a)
          : await send(s.base, method.toUpperCase(), url, raw, {
              Cookie: a,
              ...(raw && {
                'Content-Type': file ? file[0] : 'application/json',
                'Content-Length': String(raw.length), // Node's client sends a DELETE body only with it
              }),
            });
      const where = `${method.toUpperCase()} ${url} -> ${r.status}`;
      expect([where, r.status === 404]).toEqual([where, false]);
      expect([where, r.status]).toEqual([where, EXPECT[`${method.toUpperCase()} ${path}`] ?? 200]); // good input, in file order
      const reply = op.responses[String(r.status)] ?? op.responses.default;
      expect([where, reply !== undefined]).toEqual([where, true]);
      const schema = reply?.content?.['application/json']?.schema;
      if (schema) expect([where, check(schema, r.body)]).toEqual([where, null]);
    }
    // the edit example's line and deposit were in replies checked above (Line, Deposit, Totals.deposits)
    const t = (await s.call('/api/tickets/1', undefined, a)).body as J;
    expect([t.lines.length, t.deposits.length, t.totals.deposits]).toEqual([1, 1, 50]);
  });

  it('finds openapi.yaml at the @shop/api package root, never above it', () => {
    expect(specPath()).toBe(join(__dirname, '..', 'openapi.yaml'));
    const { dir, done } = tempDir();
    try {
      // a stranger's openapi.yaml above the package must not be loaded
      writeFileSync(join(dir, 'openapi.yaml'), 'openapi: 3.1.0\n');
      const pkg = join(dir, 'api');
      mkdirSync(join(pkg, 'dist'), { recursive: true });
      writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@shop/api' }));
      expect(() => specPath(join(pkg, 'dist'))).toThrow('openapi.yaml not found in @shop/api');
      writeFileSync(join(pkg, 'openapi.yaml'), 'openapi: 3.1.0\n');
      expect(specPath(join(pkg, 'dist'))).toBe(join(pkg, 'openapi.yaml'));
    } finally {
      done();
    }
  });

  it('a mechanic gets the mechanic view, as the spec says', async () => {
    const check = responseChecker();
    const t = await s.call('/api/tickets', { ...CAR, deposits: [{ amount: 5 }] }, await s.tech('Al Fixit'));
    expect(t.status).toBe(200);
    expect(check({ $ref: '#/components/schemas/Ticket' }, t.body)).toBeNull();
    expect(t.body).not.toHaveProperty('deposits');
    const reply = SPEC.paths['/api/tickets'].post.responses['200'].content['application/json'].schema;
    expect(check(reply, t.body)).toBeNull();
  });

  it('the Deleted list is ListedTicket and a 410 is Gone, as the spec says', async () => {
    const check = responseChecker();
    const a = await s.admin();
    const al = await s.tech('Al Fixit');
    const paid = (await s.call('/api/tickets', { ...CAR, deposits: [{ amount: 100 }] }, a)).body as J;
    const own = (await s.call('/api/tickets', CAR, al)).body as J;
    expect((await s.call(`/api/tickets/${paid.id}/delete`, { version: 1 }, a)).status).toBe(200);
    expect((await s.call(`/api/tickets/${own.id}/delete`, { version: 1 }, al)).status).toBe(200);
    const list = await s.call('/api/tickets?status=deleted', undefined, a);
    const listSchema = SPEC.paths['/api/tickets'].get.responses['200'].content['application/json'].schema;
    expect(listSchema.properties.tickets.items).toEqual({ $ref: '#/components/schemas/ListedTicket' });
    expect(check(listSchema, list.body)).toBeNull();
    expect((list.body as J).tickets.map((x: J) => typeof x.purge_on)).toEqual(['string', 'object']); // a date; null
    const gone = await s.call(`/api/tickets/${own.id}`, undefined, al);
    expect(gone.status).toBe(410);
    const reply = SPEC.paths['/api/tickets/{id}'].get.responses['410'];
    expect(reply).toEqual({ $ref: '#/components/responses/Gone' });
    expect(check(SPEC.components.responses.Gone.content['application/json'].schema, gone.body)).toBeNull();
    expect(check({ $ref: '#/components/schemas/Error' }, gone.body)).toBeNull();
    // a move's `to` is a live status: the client never offers `deleted` (the route still says why not)
    expect(SPEC.components.schemas.Move.properties.to.$ref).toBe('#/components/schemas/LiveStatus');
    expect(SPEC.components.schemas.LiveStatus.enum).not.toContain('deleted');
    expect(SPEC.components.schemas.Status.enum).toContain('deleted');
  });

  it('validation messages come from the spec, never the input', () => {
    const { dir, done } = tempDir();
    try {
      const file = join(dir, 'openapi.yaml');
      writeFileSync(
        file,
        [
          'openapi: 3.1.0',
          'info: { title: t, version: "1" }',
          'paths:',
          '  /api/x:',
          '    post:',
          '      requestBody:',
          '        content:',
          '          application/json:',
          '            schema:',
          '              type: object',
          '              required: [n]',
          '              properties:',
          '                n: { type: integer }',
          '                free: { type: integer, x-checked-in: domain }',
          '              additionalProperties: { type: string }',
          '      responses: { "200": { description: ok } }',
        ].join('\n'),
      );
      const body = loadContract(file).operations.get('POST /api/x')?.body;
      if (!body) throw new Error('no body check');
      const msg = (v: unknown): string | null => (body.validate(v) ? null : body.message(body.validate.errors?.[0] as J));
      expect(msg({ n: 1, free: 'anything' })).toBeNull(); // x-checked-in: left to the domain
      expect(msg({})).toBe('n is required');
      expect(msg({ n: 'x' })).toBe('n is not valid');
      expect(msg({ n: 1, '<b>x</b>': 5 })).toBe('bad request'); // a key the spec doesn't name is never echoed
    } finally {
      done();
    }
  });

  it('a field left out that the route or domain checks keeps their message and order', async () => {
    const a = await s.admin();
    const t = (await s.call('/api/tickets', CAR, a)).body as J;
    const reply = async (path: string, body: unknown): Promise<[number, J]> => {
      const r = await s.call(path, body, a);
      return [r.status, r.body];
    };
    // Move: `to` is the route's (shop.py move()), after the ticket lookup
    expect(await reply(`/api/tickets/${t.id}/move`, { version: 1 })).toEqual([400, { error: 'to must be a status' }]);
    expect(await reply('/api/tickets/999/move', { version: 1 })).toEqual([404, { error: 'no such ticket' }]);
    // NewTicket: the required fields are the domain's, with its field errors
    const noPhone: Record<string, string> = { ...CAR };
    delete noPhone['phone'];
    const [code, r] = await reply('/api/tickets', noPhone);
    expect([code, r.errors]).toEqual([400, { phone: 'phone is required' }]);
    // Edit with only the version: nothing to change, not refused
    expect((await reply(`/api/tickets/${t.id}`, { version: 1 }))[0]).toBe(200);
  });

  it('a request the spec refuses is 400 {error}, after the sign-in and role gates', async () => {
    const a = await s.admin();
    const t = (await s.call('/api/tickets', CAR, a)).body as J;
    const url = `/api/tickets/${t.id}`;
    expect((await s.call(url, { version: '<b>x</b>', notes: 'x' })).status).toBe(401); // signed out: 401 first
    const r = await s.call(url, { version: '<b>x</b>', notes: 'x' }, a);
    expect([r.status, r.body]).toEqual([400, { error: 'version must be a whole number' }]); // the input isn't echoed
    expect((await s.call('/api/own-bills/first-number', { number: 7 }, await s.tech('Al Fixit'))).status).toBe(403); // role before body
    const bad = await s.call('/api/tickets', { ...CAR, phone: 7 }, a);
    expect(bad.status).toBe(400);
    expect(bad.body).toHaveProperty('errors.phone'); // the domain's field errors keep their shape
  });
});
