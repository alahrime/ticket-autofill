// The wall between shops, over HTTP: every operation in openapi.yaml, called as shop A's admin and A's technician
// with shop B's ids, invoice numbers, phone, plate and keys, never shows B's data and never changes B's rows. Also:
// the server refuses a database that is missing a migration, and starts on a database with no shops yet.
// Made-up data only: B's customer QUENTIN XYLOPHONE, (555)013-7777, ZQX-9071, bills 6600417+ and 7300100+.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { APPEND_ONLY, SHOP_TABLES } from '@shop/pg';
import { freshDb, seedLegacy } from '@shop/pg-testing';
import pg from 'pg';
import { parse } from 'yaml';
import { parseParts } from '../src/catalog/csv';
import { loadConfig } from '../src/config';
import { Audit } from '../src/people/audit';
import { Invites } from '../src/people/invites';
import { Memberships } from '../src/people/memberships';
import { Passkeys } from '../src/people/passkeys';
import { People } from '../src/people/people';
import { startServer } from '../src/server';
import { CAR, makeServer, send, signInAs, type Reply, type TestServer } from './helpers';
import { tempDir } from './tmp';

jest.setTimeout(180_000);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any; // the spec and replies, as loosely as YAML and JSON give them

const SPEC: J = parse(readFileSync(join(__dirname, '..', 'openapi.yaml'), 'utf8'));
const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

/** Every operation in the spec, in file order: [method, path, operation]. */
const operations = (): Array<[string, string, J]> =>
  Object.entries(SPEC.paths as Record<string, J>).flatMap(([path, item]) =>
    METHODS.filter((m) => item[m]).map((m): [string, string, J] => [m, path, item[m]]),
  );

/** An operation's parameters, $refs resolved. */
const paramsOf = (op: J): J[] =>
  (op.parameters ?? []).map((p: J) => (p.$ref ? SPEC.components.parameters[String(p.$ref).replace('#/components/parameters/', '')] : p));

/** What one shop holds, all made up. Names differ between the shops. */
type ShopData = {
  car: Record<string, string>;
  admin: string;
  tech: string;
  /** Its one old InvoMax bill (in legacy_invoices), a v1 typed final's number and its first own number. */
  oldBill: string;
  typed: string;
  firstNo: string;
  /** Its old bill's labor line: code (with a job-map rule on it to FBP) and price in cents. */
  code: string;
  labor: number;
  words: string[];
  /** Its tickets' deposit (dollars) and bill lines. */
  deposit: number;
  lines: Array<Record<string, unknown>>;
};

const A: ShopData = {
  car: { ...CAR, vin: '', notes: 'customer will call' },
  admin: 'Owner Test', // makeServer's admin of shop-1
  tech: 'Al Fixit',
  oldBill: '9000001',
  typed: '9000050',
  firstNo: '9100000',
  code: 'LABOR',
  labor: 9000,
  words: ['FRONT', 'PADS'],
  deposit: 20,
  lines: [
    { desc: 'BRAKE PADS', qty: 1, price: 100, labor: 50 },
    { desc: 'DIAGNOSTIC', labor: 55 },
  ],
};

const B: ShopData = {
  car: {
    first: 'Quentin',
    last: 'Xylophone',
    phone: '555 013 7777',
    year: '2019',
    make: 'Cadillac',
    model: 'XT5',
    plate: 'zqx-9071',
    vin: '1ZQXB7UQ9WV000731',
    request: 'gronkulator rattle',
    notes: 'wombat flange squeal',
  },
  admin: 'Quillon Bexley',
  tech: 'Zebulon Quarrel',
  oldBill: '6600417',
  typed: '6600999',
  firstNo: '7300100',
  code: 'QZWX',
  labor: 9137, // $91.37: what a price suggestion built on B's bill would show
  words: ['WOMBAT', 'FLANGE'],
  // made-up amounts no A value has: a leaked bare number of B's shows up in dollars or in cents
  deposit: 13.57,
  lines: [
    { desc: 'BRAKE PADS', qty: 1, price: 46.19, labor: 28.64 },
    { desc: 'DIAGNOSTIC', labor: 37.82 },
  ],
};

/** B's made-up amounts in dollars and in cents: deposit, line prices and labor. */
const B_AMOUNTS = ['13.57', '1357', '46.19', '4619', '28.64', '2864', '37.82', '3782'];

/**
 * B's values that must never reach A, lower case: names, phone (every way it is written), plate, VIN, request and
 * notes, its line code and rule words, its staff, every invoice number it has and its next one, its old bill's
 * labor price, and its tickets' amounts.
 */
const B_MARKERS = [
  'quentin', 'xylophone', '0137777', '013-7777', '013 7777', 'zqx-9071', 'zqx9071', '1zqxb7uq9wv000731', 'gronkulator',
  'wombat', 'flange', 'qzwx', 'bexley', 'quillon', 'zebulon', 'quarrel', '6600417', '6600999', '7300100', '7300101',
  '7300102', '91.37', 'quokkavale', 'zarnwick', ...B_AMOUNTS,
  // its shop settings: name, notice, a names-only technician, an Oil Change line, and its logo's bytes
  'grizzlethorp', 'vorpalnotice', 'ottoline', 'mumblefroth', 'snorkelwig',
  // its parts catalog: a code and a description of its own
  'qxvorn', 'flibberwock',
  // its people: a member, an invite, a passkey and an audit entry
  'thistlewood', 'brindlemoor', 'pellucidkey', 'marrowgate',
];

/** B's member, invite, passkey and audit entry (made up), written by the sign-in stores. */
async function stockPeople(shopId: number): Promise<void> {
  const person = await s.pg.platform((q) =>
    new People().upsertBySub(q, { sub: 'sub-b', email: 'thistlewood@example.test', name: 'Thistlewood Made-Up' }),
  );
  await s.pg.withShop(shopId, async (q) => {
    const member = await new Memberships().create(q, person.id, 'admin');
    await new Invites().create(q, 'brindlemoor@example.test', 'admin', member.id);
    await new Passkeys().add(q, {
      membershipId: member.id, credentialId: 'pellucidkey', publicKey: Buffer.from([1]), counter: 0, transports: [], label: 'PELLUCIDKEY',
    });
    await new Audit().write(q, { actor: `member#${member.id}`, action: 'signin.ok', target: 'marrowgate' });
  });
}

/** B's shop settings (made up), set as the owner would before B's bills are made. */
const B_SETTINGS = {
  name: 'GRIZZLETHORP MOTORS',
  address: ['1 MADE-UP WAY'],
  billNotice: 'VORPALNOTICE: MADE UP',
  technicianNames: ['Ottoline Snarf'],
  oilChange: [{ kind: 'part' as const, desc: 'MUMBLEFROTH OIL', qty: 1, price: 9.99, labor: null }],
};
/** B's parts catalog (made up): FBP, which B's job-map rule and price suggestion name, and a part of its own. */
const B_CATALOG =
  'code,description,aliases,sided,part_price,labor_price\n' +
  'FBP,FRONT BRAKE PADS,front pads,no,100,100\n' +
  'QXVORN,FLIBBERWOCK GASKET,flibberwock|gasket,yes,3.21,6.54\n';
const B_LOGO = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><!-- snorkelwig --></svg>');

let s: TestServer;
let shopB: number;


/** method path [body] with `cookie`; a JSON body always (DELETE too, with its length, as Node sends it only then). */
function call(cookie: string, method: string, path: string, body?: unknown): Promise<Reply> {
  if (body === undefined) return send(s.base, method.toUpperCase(), path, undefined, { Cookie: cookie });
  const raw = Buffer.from(JSON.stringify(body));
  return send(s.base, method.toUpperCase(), path, raw, {
    Cookie: cookie,
    'Content-Type': 'application/json',
    'Content-Length': String(raw.length),
  });
}

/** call(), and a failed test unless the reply is a 2xx. */
async function ok(cookie: string, method: string, path: string, body?: unknown): Promise<J> {
  const r = await call(cookie, method, path, body);
  if (r.status < 200 || r.status > 299) throw new Error(`${method} ${path}: ${r.status} ${r.text}`);
  return r.body;
}

type Stocked = { tickets: number[]; users: number[]; ownBills: string[] };

/**
 * Fills a shop through the API (and seedLegacy for its old bill): an admin and a technician, a ticket in every
 * status (one with a deposit, one deleted), an own bill and a deleted one, a v1 link of each source (invomax,
 * typed, none: written straight into invoice_finals, as nothing makes them now; ours: the own bill) and a job-map
 * rule on its old bill's line.
 */
async function stock(shopId: number, d: ShopData, admin: string): Promise<Stocked> {
  await seedLegacy(s.pg, shopId, [
    {
      no: d.oldBill, date: '2026-11-20', name: `${d.car['first']} ${d.car['last']}`.toUpperCase(), phone: d.car['phone'] as string,
      plate: d.car['plate'] as string, vehicle: `${d.car['year']} ${d.car['make']} ${d.car['model']}`, parts: 10000, labor: d.labor,
      total: 10000 + d.labor, lines: [
        { code: 'PADS', desc: 'BRAKE PAD SET', kind: 'part', qty: 1, unit: 10000 },
        { code: d.code, desc: `REPLACE ${d.words.join(' ')}`, kind: 'labor', qty: 1, unit: d.labor },
      ],
    },
  ]);
  const car = { ...d.car, mechanic: d.tech, lines: d.lines };
  const make = async (moves: string[], extra: Record<string, unknown> = {}): Promise<J> => {
    let t = await ok(admin, 'post', '/api/tickets', { ...car, ...extra });
    for (const to of moves) t = await ok(admin, 'post', `/api/tickets/${t.id}/move`, { version: t.version, to, mechanic: d.tech });
    return t;
  };
  const waiting = await make([], { deposits: [{ amount: d.deposit, method: 'cash' }] });
  const working = await make(['working']);
  const review = await make(['working', 'review']);
  const approved = await make(['approved']);
  const linked = await make(['approved', 'filled']);
  const typed = await make(['approved', 'filled']);
  const none = await make(['approved', 'filled']);
  let gone = await make([]);
  gone = await ok(admin, 'post', `/api/tickets/${gone.id}/delete`, { version: gone.version });
  const link = (ticketId: number, no: string | null, source: string): Promise<number> =>
    s.pg.withShop(shopId, (q) =>
      q.run(
        `INSERT INTO invoice_finals (shop_id, ticket_id, invoice_no, source, linked_at, linked_by)
         VALUES (current_setting('app.shop_id')::int, $1, $2, $3, '2026-11-20T10:00:00', 'admin#1')`,
        [ticketId, no, source],
      ),
    );
  await link(linked.id, d.oldBill, 'invomax');
  await link(typed.id, d.typed, 'typed');
  await link(none.id, null, 'none');
  await ok(admin, 'post', '/api/own-bills/first-number', { invoice_no: d.firstNo });
  const billed = await make(['approved']);
  const kept = await ok(admin, 'post', `/api/tickets/${billed.id}/bill`, { version: billed.version });
  const dropped = await make(['approved']);
  const second = await ok(admin, 'post', `/api/tickets/${dropped.id}/bill`, { version: dropped.version });
  const after = await ok(admin, 'get', `/api/tickets/${dropped.id}`);
  await ok(admin, 'delete', `/api/own-bills/${second.invoice_no}`, { version: after.version, reason: `${d.words[0]} refund` });
  await ok(admin, 'post', '/api/job-map', { im_code: d.code, words: d.words, job: 'FBP' });
  const users = (await ok(admin, 'get', '/api/users')).users.map((u: J) => u.id as number);
  return {
    tickets: [waiting, working, review, approved, linked, typed, none, gone, billed, dropped].map((t) => t.id as number),
    users,
    ownBills: [kept.invoice_no as string, second.invoice_no as string],
  };
}

/** Every row of shop B, as the app sees it in a B transaction (and B's sessions): sorted, so order doesn't matter. */
function snapshotB(): Promise<Record<string, string[]>> {
  return s.pg.withShop(shopB, async (q) => {
    const out: Record<string, string[]> = {};
    for (const table of [...SHOP_TABLES, ...APPEND_ONLY, 'sessions']) {
      const rows = await q.rows<{ r: string }>(
        `SELECT to_jsonb(t)::text AS r FROM ${table} t${table === 'sessions' ? ' WHERE shop_id = $1' : ''}`,
        table === 'sessions' ? [shopB] : [],
      );
      out[table] = rows.map((x) => x.r).sort();
    }
    return out;
  });
}

describe('one shop never sees or changes another', () => {
  let aAdmin: string;
  let aTech: string;
  let bAdmin: string;
  let b: Stocked;
  let bEstimate: number;

  beforeAll(async () => {
    s = await makeServer(); // shop-1 is A, with its admin and two technicians
    shopB = await s.pgDb.shop('shop-b');
    await s.pg.withShop(shopB, async (q) => {
      await s.deps.settings.setOwnerFields(q, B_SETTINGS, '2026-12-24T09:00:00');
      await s.deps.settings.setLogo(q, { type: 'image/svg+xml', bytes: B_LOGO }, '2026-12-24T09:00:00');
      await s.deps.catalog.replace(q, parseParts(B_CATALOG));
    });
    // B's member ids start at 100, so no B id is also one of A's: A's people routes with B's ids find nothing of A's
    // own to change, and the sweep's identities stay signed in
    await s.pg.withShop(shopB, (q) =>
      q.run(
        `INSERT INTO shop_counters (shop_id, next_user) VALUES (current_setting('app.shop_id')::int, 100)
         ON CONFLICT (shop_id) DO UPDATE SET next_user = 100`,
      ),
    );
    bAdmin = await signInAs(s, 'shop-b', 'admin', B.admin);
    await signInAs(s, 'shop-b', 'mechanic', B.tech); // B's technician, a member there
    await stockPeople(shopB);
    aAdmin = await signInAs(s, 'shop-1', 'admin', A.admin);
    aTech = await signInAs(s, 'shop-1', 'mechanic', A.tech);
    // B first and with more tickets: B's highest ticket ids are not A's, its lower ones are A's too
    b = await stock(shopB, B, bAdmin);
    b.tickets.push((await ok(bAdmin, 'post', '/api/tickets', { ...B.car, mechanic: B.tech })).id);
    // and B's customer address (made up) on a ticket and on an estimate
    const address = { street: '88 Quokkavale Rd', city: 'Zarnwick', state: 'VA', zip: '22999' };
    b.tickets.push((await ok(bAdmin, 'post', '/api/tickets', { ...B.car, ...address, mechanic: B.tech })).id);
    bEstimate = (await ok(bAdmin, 'post', '/api/tickets', { ...B.car, ...address, lines: B.lines, estimate: true })).id;
    b.tickets.push(bEstimate);
    await stock(s.shopId, A, aAdmin);
  });
  afterAll(() => s?.close());

  it("B's own admin sees B's markers (the search below would find a leak)", async () => {
    const seen = async (path: string, ...markers: string[]): Promise<void> => {
      const text = (await call(bAdmin, 'get', path)).text.toLowerCase();
      for (const m of markers) expect([path, m, text.includes(m)]).toEqual([path, m, true]);
    };
    await seen('/api/tickets', 'xylophone', '013-7777', 'zqx-9071', '1zqxb7uq9wv000731', 'gronkulator', 'zebulon');
    await seen('/api/invoices?name=xylophone', '6600417', '6600999', '7300100');
    await seen('/api/customers/5550137777', 'quentin', 'zqx');
    await seen('/api/job-map/rules', 'qzwx', 'wombat');
    await seen('/api/own-bills/deleted', '7300101', 'wombat');
    await seen('/api/users', 'bexley', 'quarrel');
    await seen('/api/price-suggestions?code=FBP&year=2019&make=Cadillac&model=XT5&qty=1', '91.37');
    await seen('/api/tickets', '13.57', '46.19', '28.64', '37.82');
    await seen('/api/own-bills/first-number', '7300102');
    await seen('/api/tickets', 'quokkavale', 'zarnwick');
    await seen('/api/estimates', 'xylophone', 'zqx-9071');
    await seen(`/api/estimates/${bEstimate}`, 'quokkavale', 'zarnwick', '46.19');
    await seen('/api/reports/tax?from=2026-11-01&to=2099-12-31', '6600417', '6600999', '7300100', 'quentin', 'grizzlethorp');
    await seen('/api/mechanics', 'ottoline');
    await seen(`/api/own-bills/${b.ownBills[0]}`, 'grizzlethorp', 'vorpalnotice');
    await seen('/shop-logo', 'snorkelwig');
    await seen('/api/settings', 'grizzlethorp', 'vorpalnotice', 'ottoline', 'mumblefroth');
    await seen('/api/oil-change', 'mumblefroth');
    await seen('/api/catalog/csv', 'qxvorn', 'flibberwock');
    await seen('/api/catalog?q=gasket', 'qxvorn', 'flibberwock');
    await seen('/api/people', 'thistlewood', 'brindlemoor', 'bexley', 'quarrel');
    await seen('/api/audit?limit=200', 'marrowgate', 'bexley');
  });

  it("A's /shop-logo and A's pages never give B's settings or logo", async () => {
    for (const path of ['/shop-logo', '/api/settings', '/api/oil-change', '/api/mechanics', '/api/reports/tax?from=2026-11-01&to=2099-12-31', '/bills', '/admin', '/api/people', '/api/audit?limit=200']) {
      const text = (await call(aAdmin, 'get', path)).text.toLowerCase();
      expect([path, B_MARKERS.filter((m) => text.includes(m))]).toEqual([path, []]);
    }
    expect((await call(aAdmin, 'get', '/shop-logo')).status).toBe(404); // A has no logo
  });

  it("every route in openapi.yaml, as A's admin and A's technician with B's ids and values: no B data, no B change", async () => {
    // B's values for each path parameter; a parameter without one fails the test (a new route must be added here)
    const bTicketIds = b.tickets.map(String);
    const finals = await s.pg.withShop(shopB, (q) =>
      q.rows<{ ticket_id: number; invoice_no: string | null }>('SELECT ticket_id, invoice_no FROM invoice_finals'),
    );
    const bNos = [...b.ownBills, B.oldBill, B.typed];
    const bInvites = (await s.pg.withShop(shopB, (q) => q.rows<{ id: number }>('SELECT id FROM invites'))).map((r) => String(r.id));
    expect(bInvites).toHaveLength(1);
    expect(b.users.every((id) => id >= 100)).toBe(true);
    const pathValues = (path: string, name: string): string[] => {
      if (name === 'id' && path.startsWith('/api/people/invites/')) return bInvites;
      if (name === 'id') return path.startsWith('/api/people/') ? b.users.map(String) : bTicketIds;
      if (name === 'key') return [`im${B.oldBill}`, `im${B.typed}`, ...bTicketIds.map((id) => `t${id}`)];
      if (name === 'phone') return ['5550137777', '(555)013-7777'];
      if (name === 'no') return bNos;
      throw new Error(`${path}: no B value for {${name}}`);
    };
    // B's values for query parameters that name something; each is tried on its own
    const QUERY: Record<string, string> = {
      name: 'xylophone', phone: '5550137777', invoice: B.oldBill, tag: 'ZQX9071', vin: B.car['vin'] as string,
      q: 'qxvorn', // B's part code: a leaked hint would show its description
    };
    const bTickets = new Map<number, J>((await ok(bAdmin, 'get', '/api/tickets')).tickets.map((t: J) => [t.id, t]));
    for (const id of b.tickets) if (!bTickets.has(id)) bTickets.set(id, await ok(bAdmin, 'get', `/api/tickets/${id}`)); // deleted
    const ticketOfNo = (no: string): number | undefined => finals.find((f) => f.invoice_no === no)?.ticket_id;
    /** The spec's example body, aimed at B: B's ticket version, B's numbers, B's rule. */
    const bodyFor = (example: J, ticketId: number | undefined): J => {
      const body = structuredClone(example);
      if (body && typeof body === 'object') {
        if ('version' in body && ticketId !== undefined && bTickets.has(ticketId)) body.version = bTickets.get(ticketId).version;
        if ('invoice_no' in body) body.invoice_no = B.oldBill;
        if ('im_code' in body) body.im_code = B.code;
        if ('words' in body) body.words = B.words;
      }
      return body;
    };

    const before = await snapshotB();
    // B's admin and technician, and stockPeople's member; its invite and passkey (and the passkey signInAs gave B's
    // admin); its audit entries: stockPeople's and those of B's changes above
    for (const [table, n] of [['memberships', 3], ['invites', 1], ['passkeys', 2]] as const)
      expect([table, before[table]?.length]).toEqual([table, n]);
    expect(before['audit_log']?.filter((r) => r.includes('marrowgate'))).toHaveLength(1);
    expect(before['audit_log']?.length).toBeGreaterThan(20);
    const exercised = new Set<string>();
    const problems: string[] = [];
    let answered = 0;
    const byWho: Record<'A admin' | 'A technician', { ok: number; signIn: number }> = {
      'A admin': { ok: 0, signIn: 0 },
      'A technician': { ok: 0, signIn: 0 },
    };
    // the reads first (a write below may store B's values sent in it in A, which a later read would rightly show),
    // then the writes in file order, the deletes last
    const rank = (m: string): number => (m === 'get' ? 0 : m === 'delete' ? 2 : 1);
    const ordered = [...operations()].sort(([m1], [m2]) => rank(m1) - rank(m2));
    for (const [method, path, op] of ordered) {
      const params = paramsOf(op);
      const names = [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1] as string);
      // one URL per B value of the (single) path parameter, else the path itself
      const urls: Array<{ url: string; ticketId?: number }> = [];
      if (names.length > 1) throw new Error(`${path}: more than one path parameter; extend the suite`);
      const [name] = names;
      if (name === undefined) urls.push({ url: path });
      else
        for (const v of pathValues(path, name)) {
          const ticketId = name === 'no' ? ticketOfNo(v) : name === 'id' && !path.startsWith('/api/people/') ? Number(v) : undefined;
          urls.push({ url: path.replace(`{${name}}`, encodeURIComponent(v)), ticketId });
        }
      // the spec's examples for the query, then each naming parameter alone with B's value
      const query = params.filter((p) => p.in === 'query');
      const queries: string[] = [];
      const examples = query.filter((p) => p.example !== undefined).map((p): [string, string] => [p.name, String(p.example)]);
      queries.push(examples.length ? `?${new URLSearchParams(examples).toString()}` : '');
      for (const p of query) if (QUERY[p.name] !== undefined) queries.push(`?${new URLSearchParams({ [p.name]: QUERY[p.name] as string }).toString()}`);
      // a file upload (a CSV, an image): the first other content type with an example, sent as it is
      const file = Object.entries((op.requestBody?.content ?? {}) as Record<string, J>).find(
        ([type, c]) => type !== 'application/json' && c.example !== undefined,
      );
      const upload: string | undefined = file ? String(file[1].example) : undefined;
      const example = op.requestBody?.content?.['application/json']?.example;
      if (op.requestBody && example === undefined && upload === undefined) throw new Error(`${method} ${path}: no request example`);

      for (const [who, cookie] of [['A admin', aAdmin], ['A technician', aTech]] as const) {
        for (const { url, ticketId } of urls) {
          for (const q of queries) {
            const body = op.requestBody && upload === undefined ? bodyFor(example, ticketId) : undefined;
            const r =
              upload !== undefined
                ? await send(s.base, method.toUpperCase(), url + q, Buffer.from(upload), { Cookie: cookie, 'Content-Type': (file as [string, J])[0] })
                : await call(cookie, method, url + q, body);
            exercised.add(`${method.toUpperCase()} ${path}`);
            const where = `${who}: ${method.toUpperCase()} ${url}${q} -> ${r.status}`;
            if (r.status >= 500) problems.push(`${where}: server error`);
            if (r.status >= 200 && r.status < 300) {
              answered++;
              byWho[who].ok++;
            }
            if (r.status === 401) byWho[who].signIn++;
            // a value sent in the request may come back in the reply (an echo); every other B value must not
            const sent = `${url}${q} ${JSON.stringify(body ?? upload ?? '')}`.toLowerCase();
            const text = r.text.toLowerCase();
            const leaked = B_MARKERS.filter((m) => !sent.includes(m) && text.includes(m));
            if (leaked.length) problems.push(`${where}: shows B's ${leaked.join(', ')}`);
            if (method !== 'get') {
              const now = await snapshotB();
              for (const table of Object.keys(before))
                if (JSON.stringify(now[table]) !== JSON.stringify(before[table])) problems.push(`${where}: changed B's ${table}`);
            }
          }
        }
      }
    }
    expect(problems).toEqual([]);
    // every operation in the spec was called (a route the spec gains is called the next run, or the test fails above)
    expect([...exercised].sort()).toEqual(operations().map(([m, p]) => `${m.toUpperCase()} ${p}`).sort());
    expect(answered).toBeGreaterThan(30); // not just refusals: A's own data answered too
    // each of A's identities stayed signed in the whole sweep, and was answered at least once
    for (const [who, n] of Object.entries(byWho)) expect([who, n.ok > 0, n.signIn]).toEqual([who, true, 0]);
    expect(await snapshotB()).toEqual(before);
  });
});

test('the server refuses to start when a migration is missing', async () => {
  const { dir, done } = tempDir();
  const t = await freshDb();
  try {
    await t.shop('shop-1');
    const owner = new pg.Client({ connectionString: t.ownerUrl });
    await owner.connect();
    await owner.query("DELETE FROM schema_migrations WHERE name = '002_own_bill_deletions_seq'");
    await owner.end();
    const config = loadConfig({ SHOP_ROOT: dir, SHOP_PORT: '0', DATABASE_URL: t.url });
    await expect(startServer(config)).rejects.toThrow(/002_own_bill_deletions_seq.*migrate/s);
  } finally {
    await t.drop();
    done();
  }
});

test('a fresh database with no shops: the sign-in screen answers, nothing crashes', async () => {
  const { dir, done } = tempDir();
  const t = await freshDb(); // no shops at all
  try {
    const config = loadConfig({ SHOP_ROOT: join(__dirname, '..', '..', '..', '..'), SHOP_PORT: '0', DATABASE_URL: t.url });
    const server = await startServer({ ...config, log: join(dir, 'shop.log') });
    try {
      const base = `http://127.0.0.1:${server.port}`;
      const NOT_SET_UP = 'Sign-in isn&#x27;t set up yet.'; // as the page escapes it
      for (const page of ['/', '/admin']) {
        const r = await send(base, 'GET', page);
        expect([page, r.status, r.text.includes(NOT_SET_UP)]).toEqual([page, 200, true]);
      }
      expect((await send(base, 'GET', '/tech')).status).toBe(404); // technicians don't sign in yet
      expect((await send(base, 'GET', '/api/me')).status).toBe(401);
      expect((await send(base, 'GET', '/admin')).status).toBe(200); // still serving
    } finally {
      await server.close();
    }
  } finally {
    await t.drop();
    done();
  }
});
