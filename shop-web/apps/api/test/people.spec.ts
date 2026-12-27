// The sign-in stores (people/): people, memberships, invites, passkeys, the audit log and rate limits. A person is
// found by Google's sub; with no shop chosen yet, they see only their own memberships and invites. Made-up people only.
import { freshDb } from '@shop/pg-testing';
import pg from 'pg';
import { BadInput, NotFound } from '../src/errors';
import { Audit } from '../src/people/audit';
import { Invites } from '../src/people/invites';
import { Memberships } from '../src/people/memberships';
import { Passkeys } from '../src/people/passkeys';
import { People, type Person } from '../src/people/people';
import { RateLimit } from '../src/people/ratelimit';

jest.setTimeout(30_000);

const DAY = 86_400;
/** The stores' clock, in seconds: a test moves it by setting it. */
let now = Date.UTC(2026, 11, 1, 12) / 1000;
const clock = (): number => now;

const people = new People(clock);
const memberships = new Memberships(clock);
const invites = new Invites(clock);
const passkeys = new Passkeys(clock);
const audit = new Audit(clock);

let t: Awaited<ReturnType<typeof freshDb>>;
beforeAll(async () => {
  t = await freshDb();
});
afterAll(() => t?.drop());

let n = 0;
/** A new made-up person, signed in once. */
const person = (email = `p${++n}@example.test`): Promise<Person> =>
  t.db.platform((q) => people.upsertBySub(q, { sub: `sub-${email}`, email, name: 'Made Up' }));

const invite = (shop: number, email: string, role: 'admin' | 'mechanic' = 'admin') =>
  t.db.withShop(shop, (q) => invites.create(q, email, role, null));

const members = (shop: number) => t.db.withShop(shop, (q) => memberships.list(q));

test('a person is one row per sub: a later sign-in updates the email and name', async () => {
  const first = await t.db.platform((q) => people.upsertBySub(q, { sub: 'sub-same', email: 'old@example.test', name: 'Old' }));
  const again = await t.db.platform((q) => people.upsertBySub(q, { sub: 'sub-same', email: 'new@example.test', name: 'New' }));
  expect(again).toEqual({ ...first, email: 'new@example.test', name: 'New' });
  expect(await t.db.platform((q) => people.get(q, first.id))).toEqual(again);
  expect(await t.db.platform((q) => people.get(q, 999_999))).toBeNull();
});

test('an invite is accepted once', async () => {
  const shop = await t.shop();
  const made = await invite(shop, ' ADA@Example.test ', 'mechanic');
  expect(made.email).toBe('ada@example.test');
  const ada = await person('ada@example.test');
  const got = await Promise.all([invites.accept(t.db, ada.id, ada.email), invites.accept(t.db, ada.id, ada.email)]);
  expect(got.filter((x) => x === null)).toHaveLength(1);
  const [one] = got.filter((x) => x !== null);
  expect(one?.shopId).toBe(shop);
  expect(await members(shop)).toEqual([
    { id: one?.membershipId, personId: ada.id, role: 'mechanic', active: true, created: expect.any(String), email: 'ada@example.test', name: 'Made Up' },
  ]);
  expect(await invites.accept(t.db, ada.id, ada.email)).toBeNull(); // used
  expect(await t.db.withShop(shop, (q) => invites.live(q))).toEqual([]);
});

test('the sign-in email matches an invite whatever its case and spaces', async () => {
  const shop = await t.shop();
  await invite(shop, 'ivy@example.test');
  const ivy = await person('ivy@example.test');
  expect(await invites.accept(t.db, ivy.id, ' IVY@Example.TEST ')).toMatchObject({ shopId: shop });
});

test('an invite lasts 7 days, and a withdrawn one is not accepted', async () => {
  const shop = await t.shop();
  const start = now;
  await invite(shop, 'late@example.test');
  const late = await person('late@example.test');
  now = start + 7 * DAY;
  expect(await t.db.withShop(shop, (q) => invites.live(q))).toEqual([]);
  expect(await invites.accept(t.db, late.id, late.email)).toBeNull();
  // an expired one doesn't block a new one, which works up to the last second
  await invite(shop, 'late@example.test');
  now += 7 * DAY - 1;
  expect(await invites.accept(t.db, late.id, late.email)).toMatchObject({ shopId: shop });

  const gone = await invite(shop, 'gone@example.test');
  await t.db.withShop(shop, (q) => invites.withdraw(q, gone.id));
  const g = await person('gone@example.test');
  expect(await invites.accept(t.db, g.id, g.email)).toBeNull();
  await expect(t.db.withShop(shop, (q) => invites.withdraw(q, gone.id))).rejects.toThrow(NotFound);
  expect(await members(shop)).toHaveLength(1);
  now = start;
});

test('invites refuse an unusable address, a second live invite and a member; two at once make one', async () => {
  const shop = await t.shop();
  for (const bad of ['', 'ada', 'a b@example.test', 'a@b', 'a@@example.test', 'a\0@example.test', `${'x'.repeat(250)}@example.test`]) {
    await expect(invite(shop, bad)).rejects.toThrow(BadInput);
  }
  await invite(shop, 'two@example.test');
  await expect(invite(shop, 'TWO@example.test')).rejects.toThrow('already invited');
  const two = await person('two@example.test');
  await invites.accept(t.db, two.id, two.email);
  await expect(invite(shop, 'two@example.test')).rejects.toThrow('already a member');
  const both = await Promise.allSettled([invite(shop, 'race@example.test'), invite(shop, 'race@example.test')]);
  expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
});

test('every invited shop is joined, the oldest invite returned; a suspended shop waits', async () => {
  const older = await t.shop();
  const newer = await t.shop();
  const closed = await t.shop();
  await invite(newer, 'many@example.test');
  now -= 60;
  await invite(older, 'many@example.test');
  now += 60;
  await invite(closed, 'many@example.test');
  const owner = new pg.Client({ connectionString: t.ownerUrl }); // the app role can't change shops
  await owner.connect();
  await owner.query("UPDATE shops SET status = 'suspended' WHERE id = $1", [closed]);
  await owner.end();
  const many = await person('many@example.test');
  expect(await invites.accept(t.db, many.id, many.email)).toMatchObject({ shopId: older });
  expect(await members(newer)).toHaveLength(1);
  expect(await members(closed)).toEqual([]);
  expect((await t.db.withPerson(many.id, null, (q) => memberships.forPerson(q))).map((m) => m.shopId).sort()).toEqual([older, newer].sort());
});

test('a removed person comes back only by a new invite, with its role; a member keeps theirs', async () => {
  const shop = await t.shop();
  await invite(shop, 'back@example.test');
  const back = await person('back@example.test');
  const first = await invites.accept(t.db, back.id, back.email);
  const id = first?.membershipId as number;
  await t.db.withShop(shop, (q) => memberships.remove(q, id));
  expect(await invites.accept(t.db, back.id, back.email)).toBeNull();
  await invite(shop, 'back@example.test', 'mechanic');
  expect(await invites.accept(t.db, back.id, back.email)).toEqual({ shopId: shop, membershipId: id });
  expect(await members(shop)).toMatchObject([{ id, role: 'mechanic', active: true }]);
  // an invite to another address of a current member (their Google email changed) makes nothing and is used up
  await invite(shop, 'other@example.test');
  expect(await invites.accept(t.db, back.id, 'other@example.test')).toBeNull();
  expect(await members(shop)).toMatchObject([{ id, role: 'mechanic' }]);
  expect(await t.db.withShop(shop, (q) => invites.live(q))).toEqual([]);
});

test('memberships: ids come from the shop counter; setRole and remove', async () => {
  const shop = await t.shop();
  await t.db.withShop(shop, (q) => q.run('INSERT INTO shop_counters (shop_id, next_user) VALUES ($1, 5)', [shop]));
  const a = await person();
  const b = await person();
  const [ma, mb] = await t.db.withShop(shop, async (q) => [await memberships.create(q, a.id, 'admin'), await memberships.create(q, b.id, 'admin')]);
  expect([ma?.id, mb?.id]).toEqual([5, 6]);
  await expect(t.db.withShop(shop, (q) => memberships.create(q, a.id, 'admin'))).rejects.toThrow(/duplicate key/);
  await t.db.withShop(shop, async (q) => {
    await memberships.setRole(q, 5, 'mechanic');
    await memberships.remove(q, 6);
  });
  expect((await members(shop)).map((m) => [m.id, m.role, m.active])).toEqual([[5, 'mechanic', true], [6, 'admin', false]]);
  await expect(t.db.withShop(shop, (q) => memberships.setRole(q, 99, 'admin'))).rejects.toThrow(NotFound);
  await expect(t.db.withShop(shop, (q) => memberships.remove(q, 99))).rejects.toThrow(NotFound);
});

test('a person sees only their own memberships and invites', async () => {
  const a = await t.shop();
  const b = await t.shop();
  const p1 = await person('p-one@example.test');
  const p2 = await person('p-two@example.test');
  await t.db.withShop(a, (q) => memberships.create(q, p1.id, 'admin'));
  await t.db.withShop(b, (q) => memberships.create(q, p2.id, 'admin'));
  await invite(a, p2.email);
  await invite(b, p1.email);
  const emails = 'SELECT email_norm FROM invites';
  const persons = 'SELECT person_id FROM memberships';
  await t.db.withPerson(p1.id, p1.email, async (q) => {
    expect(await memberships.forPerson(q)).toEqual([{ shopId: a, id: 1, role: 'admin', active: true, shopName: expect.any(String) }]);
    expect(await q.rows(persons)).toEqual([{ person_id: p1.id }]);
    expect(await q.rows(emails)).toEqual([{ email_norm: p1.email }]);
    expect(await q.run('UPDATE invites SET used_at = NULL')).toBe(0); // their own too: read only until in the shop
    expect(await q.run('UPDATE memberships SET active = false')).toBe(0);
    expect(await q.run('DELETE FROM invites')).toBe(0);
  });
  await expect(
    t.db.withPerson(p1.id, p1.email, (q) =>
      q.run("INSERT INTO memberships (shop_id, id, person_id, role, created) VALUES ($1, 50, $2, 'admin', '')", [b, p1.id]),
    ),
  ).rejects.toThrow(/row-level security/);
  // nobody named: nothing
  await t.db.withPerson(null, null, async (q) => {
    expect(await q.rows(persons)).toEqual([]);
    expect(await q.rows(emails)).toEqual([]);
  });
  // in a shop, naming another person opens nothing of another shop's
  await t.db.withShop(a, async (q) => {
    await q.run("SELECT set_config('app.person_id', $1, true), set_config('app.email', $2, true)", [String(p2.id), p1.email]);
    expect(await q.rows(persons)).toEqual([{ person_id: p1.id }]);
    expect(await q.rows(emails)).toEqual([{ email_norm: p2.email }]);
  });
});

test('passkeys: kept per shop and membership', async () => {
  const a = await t.shop();
  const b = await t.shop();
  const key = { membershipId: 1, credentialId: 'cred-a', publicKey: Buffer.from([1, 2, 3]), counter: 0, transports: ['internal'], label: 'Phone' };
  await t.db.withShop(a, (q) => passkeys.add(q, key));
  await t.db.withShop(a, async (q) => {
    const stored = { ...key, created: expect.any(String), lastUsed: null };
    expect(await passkeys.get(q, 'cred-a')).toEqual(stored);
    expect(await passkeys.list(q, 1)).toEqual([stored]);
    expect(await passkeys.list(q, 2)).toEqual([]);
    expect(await passkeys.bump(q, 'cred-a', 0)).toBe(true); // an authenticator that never counts
    expect(await passkeys.bump(q, 'cred-a', 7)).toBe(true);
    expect(await passkeys.bump(q, 'cred-a', 7)).toBe(false);
    expect(await passkeys.bump(q, 'cred-a', 0)).toBe(false);
    expect(await passkeys.get(q, 'cred-a')).toMatchObject({ counter: 7, lastUsed: expect.any(String) });
  });
  await t.db.withShop(b, async (q) => {
    expect(await passkeys.get(q, 'cred-a')).toBeNull();
    expect(await passkeys.removeAll(q, 1)).toBe(0);
  });
  expect(await t.db.withShop(a, (q) => passkeys.removeAll(q, 1))).toBe(1);
});

test('the audit log is append-only', async () => {
  const a = await t.shop();
  const b = await t.shop();
  await t.db.withShop(a, async (q) => {
    await audit.write(q, { actor: 'member#1', action: 'signin.ok', ip: '127.0.0.1', detail: { membershipId: 1 } });
    await audit.write(q, { actor: 'member#1', action: 'signout' });
  });
  await t.db.withShop(b, (q) => audit.write(q, { actor: 'member#2', action: 'signin.ok', target: 'b-only' }));
  await t.db.platform((q) => audit.write(q, { actor: 'nobody', action: 'signin.refused' }));
  const seen = await t.db.withShop(a, (q) => audit.list(q, { limit: 10 }));
  expect(seen).toEqual([
    { id: expect.any(Number), at: expect.any(String), actor: 'member#1', action: 'signout', target: '', ip: '', detail: {} },
    { id: expect.any(Number), at: expect.any(String), actor: 'member#1', action: 'signin.ok', target: '', ip: '127.0.0.1', detail: { membershipId: 1 } },
  ]);
  const [newest, oldest] = seen;
  expect(await t.db.withShop(a, (q) => audit.list(q, { limit: 1 }))).toEqual([newest]);
  expect(await t.db.withShop(a, (q) => audit.list(q, { before: newest?.id, limit: 10 }))).toEqual([oldest]);
  // no shop: nothing is read, and no entry can be given to a shop; in a shop, none can be given to another or to none
  expect(await t.db.platform((q) => audit.list(q, { limit: 10 }))).toEqual([]);
  const ins = "INSERT INTO audit_log (shop_id, at, actor, action) VALUES ($1, '', 'x', 'signout')";
  await expect(t.db.platform((q) => q.run(ins, [a]))).rejects.toThrow(/row-level security/);
  await expect(t.db.withShop(a, (q) => q.run(ins, [b]))).rejects.toThrow(/row-level security/);
  await expect(t.db.withShop(a, (q) => q.run(ins, [null]))).rejects.toThrow(/row-level security/);
  for (const sql of ["UPDATE audit_log SET actor = 'x'", 'DELETE FROM audit_log']) {
    await expect(t.db.withShop(a, (q) => q.run(sql))).rejects.toThrow(/permission denied/);
    await expect(t.db.platform((q) => q.run(sql))).rejects.toThrow(/permission denied/);
  }
});

test('rate limit', async () => {
  const limits = new RateLimit(clock);
  const start = now;
  now = 3_000_000 * 300; // a window's first second
  const hit = (key = '203.0.113.9') => t.db.platform((q) => limits.hit(q, key, 20, 300));
  for (let i = 0; i < 20; i++) expect(await hit()).toBe(true);
  expect(await hit()).toBe(false);
  expect(await hit('203.0.113.10')).toBe(true); // another key counts on its own
  now += 299;
  expect(await hit()).toBe(false);
  now += 1;
  expect(await hit()).toBe(true); // the next window
  // buckets older than an hour go
  now += 3600 + 300;
  expect(await hit()).toBe(true);
  expect(await t.db.platform((q) => q.rows('SELECT key, count FROM rate_limits'))).toEqual([{ key: '203.0.113.9', count: 1 }]);
  now = start;
});
