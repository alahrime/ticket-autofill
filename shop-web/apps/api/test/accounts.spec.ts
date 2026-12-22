// Ports tests/test_accounts.py (with an injected clock) and shop.py's test_make_admin_command, on Postgres: each
// test has its own database with one shop (two where shops are compared).
import { Invalid } from '@shop/domain';
import type { Q } from '@shop/pg';
import { freshDb, type TestDb } from '@shop/pg-testing';
import {
  Accounts,
  casefold,
  checkSecret,
  clientKey,
  hashSecret,
  ITERATIONS,
  Locked,
  LoginFailed,
  makeAdmin,
  type Role,
  tokenHash,
  type User,
} from '../src/accounts';
import { runAdminCommand } from '../src/cli';
import { NotFound } from '../src/errors';

jest.setTimeout(30_000);

const PW = 'correct horse 1';
const PIN = '123456';
const PIN2 = '567890';
const BAD = 'Sam\udc80'; // a lone surrogate: can't be encoded as UTF-8
const START = 1_800_000_000;

type Clock = { t: number };

async function rejects<T extends Error>(
  p: Promise<unknown>,
  cls: new (...a: never[]) => T,
): Promise<T> {
  try {
    await p;
  } catch (e) {
    if (e instanceof cls) return e;
    throw e;
  }
  throw new Error(`did not throw ${cls.name}`);
}

describe('accounts', () => {
  let t: TestDb;
  let shop: number;
  let a: Accounts;
  let clock: Clock;

  beforeEach(async () => {
    t = await freshDb();
    shop = await t.shop();
    clock = { t: START };
    a = new Accounts(t.db, { iterations: 1000, now: () => clock.t });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await t.drop();
  });

  /** fn in one transaction for the shop. */
  const inShop = <T>(fn: (q: Q) => Promise<T>): Promise<T> => t.db.withShop(shop, fn);
  const rows = (sql: string, params?: unknown[]): Promise<unknown[]> => inShop((q) => q.rows(sql, params));
  const add = (name: unknown, role: unknown, secret: unknown): Promise<User> =>
    inShop((q) => a.add(q, name, role, secret));
  const get = (id: number): Promise<User | null> => inShop((q) => a.get(q, id));
  const find = (name: unknown): Promise<User | null> => inShop((q) => a.find(q, name));
  const list = (role?: string | null, active?: boolean | null): Promise<User[]> =>
    inShop((q) => a.list(q, role, active));
  const setActive = (id: number, on: boolean): Promise<void> => inShop((q) => a.setActive(q, id, on));
  const setSecret = (id: number, secret: unknown): Promise<void> => inShop((q) => a.setSecret(q, id, secret));
  const login = (name: unknown, secret: unknown, role: string, client: string): Promise<string> =>
    a.login(shop, name, secret, role as Role, client);
  /** The signed-in user of a login, through its session. */
  const who = async (token: Promise<string>): Promise<User | undefined> => (await a.session(await token))?.user;
  const fails = (): Promise<LoginFailed> =>
    rejects(login('Sam', '000000', 'mechanic', 'c'), LoginFailed);

  it('hash round trip and format', async () => {
    const h = await hashSecret(PIN, 1000);
    const [kind, iters, salt, digest] = h.split('$') as [
      string,
      string,
      string,
      string,
    ];
    expect([
      kind,
      iters,
      Buffer.from(salt, 'hex').length,
      digest.length,
    ]).toEqual(['pbkdf2', '1000', 16, 64]);
    expect(await checkSecret(PIN, h)).toBe(true);
    expect(await checkSecret(PIN2, h)).toBe(false);
    expect(await hashSecret(PIN, 1000)).not.toBe(h); // fresh salt each time
    expect(ITERATIONS).toBe(200_000);
    expect((await hashSecret('x')).split('$')[1]).toBe('200000');
    const corrupt = h.slice(0, -2) + 'éé'; // non-ASCII in the stored digest
    for (const bad of [
      '',
      'nope',
      'pbkdf2$x$00$00',
      'md5$1000$00$00',
      null,
      5,
      corrupt,
      h + '$x',
      h.slice(0, -1),
    ]) {
      expect(await checkSecret(PIN, bad)).toBe(false);
    }
    expect(await checkSecret(BAD, h)).toBe(false);
    expect(await checkSecret(null, h)).toBe(false);
  });

  it('add validation', async () => {
    const e = await rejects(add(' a ', 'boss', 'x'), Invalid);
    expect(Object.keys(e.errors).sort()).toEqual(['name', 'role']);
    expect(
      Object.keys(
        (await rejects(add('x'.repeat(41), 'mechanic', PIN), Invalid)).errors,
      ),
    ).toEqual(['name']);
    expect(
      Object.keys(
        (await rejects(add('Bob\x00', 'mechanic', PIN), Invalid)).errors,
      ),
    ).toEqual(['name']);
    expect(
      Object.keys(
        (await rejects(add(['Bob'], 'mechanic', PIN), Invalid)).errors,
      ),
    ).toEqual(['name']);
    expect(
      (await rejects(add(BAD, 'mechanic', PIN), Invalid)).errors,
    ).toEqual({
      name: "name has characters that can't be used",
    });
    for (const pin of [
      '1234',
      '12345',
      '123456789',
      '12a456',
      '１２３４５６',
      '١٢٣٤٥٦',
      ' 123456',
      '12345\udc80',
    ]) {
      expect(
        (await rejects(add('Sam', 'mechanic', pin), Invalid)).errors,
      ).toEqual({ secret: 'PIN must be 6 to 8 digits' });
    }
    expect(
      (await rejects(add('Sam', 'mechanic', 123456), Invalid)).errors,
    ).toEqual({ secret: 'must be text' });
    expect(
      Object.keys(
        (await rejects(add('Owner', 'admin', 'short pw'), Invalid)).errors,
      ),
    ).toEqual(['secret']);
    expect(
      Object.keys(
        (await rejects(add('Owner', 'admin', 'x'.repeat(201)), Invalid))
          .errors,
      ),
    ).toEqual(['secret']);
    expect(
      (await rejects(add('Owner', 'admin', 'long enough\udc80'), Invalid))
        .errors,
    ).toEqual({
      secret: "password has characters that can't be used",
    });
    const u = await add('  Sam   Lee ', 'mechanic', PIN);
    expect([u.name, u.role, u.active, u.id > 0]).toEqual([
      'Sam Lee',
      'mechanic',
      true,
      true,
    ]);
    expect(u.created).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/);
    expect((await add('Ann', 'mechanic', '12345678')).name).toBe('Ann');
    expect((await add('Owner', 'admin', '0123456789')).role).toBe('admin');
    expect(await get(u.id)).toEqual(u);
    expect(await get(999)).toBeNull();
    expect(await find(BAD)).toBeNull();
  });

  it('duplicate names any case', async () => {
    await add('Sam', 'mechanic', PIN);
    for (const n of ['sam', 'SAM', ' sAm ']) {
      expect(
        (await rejects(add(n, 'mechanic', PIN2), Invalid)).errors,
      ).toEqual({ name: `${n.trim()} is already taken` });
    }
    expect(
      (await rejects(add('SAM', 'admin', PW), Invalid)).errors['name'],
    ).toMatch(/already taken$/);
    expect((await find('sAM'))?.name).toBe('Sam');
  });

  it('duplicate names fold beyond ASCII, as casefold', async () => {
    await add('Strauss', 'mechanic', PIN);
    for (const n of ['Strauß', 'STRAUẞ', 'strauß']) {
      expect(
        (await rejects(add(n, 'mechanic', PIN2), Invalid)).errors,
      ).toEqual({ name: `${n} is already taken` });
    }
    expect(casefold('ﬁ')).toBe('fi');
    expect(casefold('ı')).not.toBe(casefold('i')); // casefold keeps the dotless i apart
    expect((await add('Fıla', 'mechanic', PIN)).name).toBe('Fıla');
    expect((await add('Fila', 'mechanic', PIN)).name).toBe('Fila');
  });

  it('list never returns hashes and filters', async () => {
    const sam = await add('Sam', 'mechanic', PIN);
    await add('ann', 'mechanic', PIN2);
    await add('Owner', 'admin', PW);
    await setActive(sam.id, false);
    const all = await list();
    const names = (us: { name: string }[]): string[] => us.map((u) => u.name);
    expect(names(all)).toEqual(['ann', 'Owner', 'Sam']);
    expect(names(await list('mechanic'))).toEqual(['ann', 'Sam']);
    expect(names(await list('mechanic', true))).toEqual(['ann']);
    expect(names(await list(undefined, false))).toEqual(['Sam']);
    expect(names(await list('admin', false))).toEqual([]);
    for (const u of [...all, await get(1), await find('sam')]) {
      expect(Object.keys(u ?? {}).sort()).toEqual([
        'active',
        'created',
        'id',
        'name',
        'role',
      ]);
      expect(JSON.stringify(u)).not.toContain('pbkdf2');
    }
    expect(
      ((await rows('SELECT hash FROM users')) as { hash: string }[]).every((r) =>
        r.hash.startsWith('pbkdf2$1000$'),
      ),
    ).toBe(true);
  });

  it('login success and failure', async () => {
    const sam = await add('Sam', 'mechanic', PIN);
    const token = await login(' sam ', PIN, 'mechanic', '1.2.3.4');
    expect(token.length).toBeGreaterThanOrEqual(40);
    expect(await a.session(token)).toEqual({ user: sam, shopId: shop });
    const expires = (tok: string): Promise<unknown[]> =>
      rows('SELECT expires FROM sessions WHERE token_hash = $1', [tokenHash(tok)]);
    expect(await expires(token)).toEqual([{ expires: START + 30 * 86400 }]);
    expect(
      (await rejects(login('Sam', PIN2, 'mechanic', 'c'), LoginFailed))
        .message,
    ).toBe('wrong name or PIN');
    expect(
      (await rejects(login('Nobody', PIN, 'mechanic', 'c'), LoginFailed))
        .message,
    ).toBe('wrong name or PIN');
    await rejects(login('Sam', null, 'mechanic', 'c'), LoginFailed);
    await rejects(login(null, PIN, 'mechanic', 'c'), LoginFailed);
    await rejects(
      login('Sam', PIN + 'x'.repeat(300), 'mechanic', 'c'),
      LoginFailed,
    );
    await rejects(
      login('Sam', PIN, 'mechanic', undefined as unknown as string),
      TypeError,
    ); // client is required
    await add('Owner', 'admin', PW);
    const adm = await login('OWNER', PW, 'admin', 'c');
    expect(await expires(adm)).toEqual([{ expires: START + 7 * 86400 }]);
    expect(
      (await rejects(login('Owner', 'nope', 'admin', 'c'), LoginFailed))
        .message,
    ).toBe('wrong name or password');
  });

  it('unknown name still hashes', async () => {
    const calls = jest.spyOn(a, 'verify');
    await rejects(login('Ghost', PIN, 'mechanic', 'c'), LoginFailed);
    const dummy = await a.dummy;
    expect(calls.mock.calls.map((c) => c[1])).toEqual([dummy]);
    expect(dummy.startsWith('pbkdf2$1000$')).toBe(true);
  });

  it('lone surrogates at login', async () => {
    await add('Sam', 'mechanic', PIN);
    const calls = jest.spyOn(a, 'verify');
    const inShops = jest.spyOn(t.db, 'withShop');
    await rejects(login(BAD, PIN, 'mechanic', 'c'), LoginFailed); // name: unknown, no query, dummy hash
    expect(calls.mock.calls.map((c) => c[1])).toEqual([await a.dummy]);
    expect(inShops.mock.calls).toEqual([]);
    await rejects(login('Sam', '12345\udc80', 'mechanic', 'c'), LoginFailed); // secret: never matches
    expect(a.fails.get(`name:${casefold(BAD)}`)?.length).toBeTruthy(); // both counted
    expect(a.fails.get('name:sam')?.length).toBe(1);
    for (let i = 0; i < 4; i++)
      await rejects(login(BAD, PIN, 'mechanic', 'd'), LoginFailed);
    await rejects(login(BAD, PIN, 'mechanic', 'd'), Locked);
    expect(await a.session('x'.repeat(30) + '\udc80')).toBeNull();
    await a.logout('x'.repeat(30) + '\udc80');
  });

  it('wrong role and inactive refused', async () => {
    const sam = await add('Sam', 'mechanic', PIN);
    await add('Owner', 'admin', PW);
    await rejects(login('Sam', PIN, 'admin', 'c'), LoginFailed);
    await rejects(login('Owner', PW, 'mechanic', 'c'), LoginFailed);
    await rejects(login('Sam', PIN, 'kiosk', 'c'), LoginFailed);
    await setActive(sam.id, false);
    expect((await get(sam.id))?.active).toBe(false);
    await rejects(login('Sam', PIN, 'mechanic', 'c'), LoginFailed);
    await setActive(sam.id, true);
    expect((await who(login('Sam', PIN, 'mechanic', 'c')))?.active).toBe(true);
    await rejects(setActive(999, false), NotFound);
    await rejects(setSecret(999, PIN), NotFound);
  });

  it('last admin guard', async () => {
    const own = await add('Owner', 'admin', PW);
    const sam = await add('Sam', 'mechanic', PIN);
    expect((await rejects(setActive(own.id, false), Invalid)).errors).toEqual({
      active: 'keep at least one admin',
    });
    await setActive(sam.id, false); // mechanics can all be off
    const boss = await add('Boss', 'admin', PW);
    await setActive(own.id, false);
    await rejects(setActive(boss.id, false), Invalid);
    await setActive(own.id, false); // already off: fine
    await setActive(boss.id, true);
    expect((await list('admin', true)).map((u) => u.name)).toEqual(['Boss']);
  });

  it('lockout per name', async () => {
    await add('Sam', 'mechanic', PIN);
    for (let i = 0; i < 5; i++) {
      clock.t += 1;
      await rejects(
        login(i % 2 ? 'SAM' : 'sam', '000000', 'mechanic', `10.0.0.${i}`),
        LoginFailed,
      );
    }
    const e = await rejects(
      login('Sam', PIN, 'mechanic', '10.0.0.99'),
      Locked,
    ); // right PIN, still locked
    expect(e.retryAfter).toBe(600);
    await rejects(
      login('Ann', '000000', 'mechanic', '10.0.0.99'),
      LoginFailed,
    ); // other names unaffected
    clock.t += 599;
    expect(
      (await rejects(login('Sam', PIN, 'mechanic', '10.0.0.98'), Locked))
        .retryAfter,
    ).toBe(1);
    clock.t += 2;
    expect((await who(login('Sam', PIN, 'mechanic', '10.0.0.98')))?.name).toBe(
      'Sam',
    );
  });

  it('success clears name failures and the window slides', async () => {
    await add('Sam', 'mechanic', PIN);
    for (let i = 0; i < 4; i++) await fails();
    await login('Sam', PIN, 'mechanic', 'c');
    for (let i = 0; i < 4; i++) await fails(); // count restarted: not locked yet
    await login('Sam', PIN, 'mechanic', 'c');
    for (let i = 0; i < 4; i++) await fails();
    clock.t += 601; // old failures age out of the 10-minute window
    for (let i = 0; i < 4; i++) await fails();
    await fails();
    await rejects(login('Sam', PIN, 'mechanic', 'c'), Locked);
  });

  it('day cap per name', async () => {
    const sam = await add('Sam', 'mechanic', PIN);
    for (let burst = 0; burst < 4; burst++) {
      // 4 slow bursts of 5: never more than 5 per 10 minutes, 20 in a day
      for (let i = 0; i < 5; i++)
        await rejects(
          login('Sam', '000000', 'mechanic', `10.0.${burst}.${i}`),
          LoginFailed,
        );
      if (burst < 3) clock.t += 601;
    }
    expect(
      (await rejects(login('Sam', PIN, 'mechanic', '10.9.9.9'), Locked))
        .retryAfter,
    ).toBe(86400);
    clock.t += 3600; // the 10-minute lock is long over; the day lock holds
    expect(
      (await rejects(login('Sam', PIN, 'mechanic', '10.9.9.9'), Locked))
        .retryAfter,
    ).toBe(86400 - 3600);
    clock.t = START + 3 * 601 + 86400 - 1;
    await rejects(login('Sam', PIN, 'mechanic', '10.9.9.9'), Locked);
    clock.t += 1;
    expect(await login('Sam', PIN, 'mechanic', '10.9.9.9')).toBeTruthy();
    // a PIN reset by the admin lifts the day lock at once
    for (let burst = 0; burst < 4; burst++) {
      for (let i = 0; i < 5; i++)
        await rejects(
          login('Sam', '000000', 'mechanic', `10.1.${burst}.${i}`),
          LoginFailed,
        );
      clock.t += 601;
    }
    await rejects(login('Sam', PIN, 'mechanic', '10.9.9.9'), Locked);
    await setSecret(sam.id, PIN2);
    expect(await login('Sam', PIN2, 'mechanic', '10.9.9.9')).toBeTruthy();
  });

  it('unlock', async () => {
    await add('Sam', 'mechanic', PIN);
    for (let i = 0; i < 5; i++) await fails();
    await rejects(login('Sam', PIN, 'mechanic', 'd'), Locked);
    a.unlock(' SAM ');
    expect(await login('Sam', PIN, 'mechanic', 'd')).toBeTruthy();
    a.unlock('nobody'); // unknown name: nothing to do
  });

  it('lockout per client', async () => {
    await add('Sam', 'mechanic', PIN);
    for (let i = 0; i < 20; i++) {
      clock.t += 1;
      await rejects(
        login(`guess${i}`, '000000', 'mechanic', '6.6.6.6'),
        LoginFailed,
      );
    }
    expect(
      (await rejects(login('Sam', PIN, 'mechanic', '6.6.6.6'), Locked))
        .retryAfter,
    ).toBe(600); // new name, same client
    clock.t += 300;
    expect(
      (await rejects(login('Sam', PIN, 'mechanic', '6.6.6.6'), Locked))
        .retryAfter,
    ).toBe(300);
    expect((await who(login('Sam', PIN, 'mechanic', '7.7.7.7')))?.name).toBe(
      'Sam',
    ); // other clients fine
    clock.t += 300;
    expect(await login('Sam', PIN, 'mechanic', '6.6.6.6')).toBeTruthy();
  });

  it('client keys', async () => {
    expect(clientKey('203.0.113.9')).toBe('203.0.113.9');
    expect(clientKey('2001:db8:1:2:aaaa::1')).toBe('2001:db8:1:2::/64');
    expect(clientKey('2001:db8:1:2:ffff::9')).toBe('2001:db8:1:2::/64');
    expect(clientKey('2001:db8:1:3::1')).not.toBe(clientKey('2001:db8:1:2::1'));
    expect(clientKey('::ffff:203.0.113.9')).toBe('203.0.113.9');
    expect(clientKey('not an ip')).toBe('not an ip');
    expect(clientKey('')).toBe('');
    for (let i = 0; i < 20; i++) {
      // one IPv6 /64 hopping addresses is still one client
      await rejects(
        login(
          `guess${i}`,
          '000000',
          'mechanic',
          `2001:db8:1:2::${(i + 1).toString(16)}`,
        ),
        LoginFailed,
      );
    }
    await rejects(
      login('x', '000000', 'mechanic', '2001:db8:1:2::ffff'),
      Locked,
    );
    await rejects(
      login('x', '000000', 'mechanic', '2001:db8:1:3::1'),
      LoginFailed,
    );
  });

  it("parallel guesses can't pass the limit", async () => {
    await add('Sam', 'mechanic', PIN);
    const out = await Promise.allSettled(
      Array.from({ length: 12 }, () =>
        login('Sam', '000000', 'mechanic', 'c'),
      ),
    );
    const names = out.map((r) =>
      r.status === 'rejected' ? (r.reason as Error).name : 'ok',
    );
    expect(names.filter((n) => n === 'LoginFailed').length).toBe(5);
    expect(names.filter((n) => n === 'Locked').length).toBe(7);
  });

  it('hash semaphore', async () => {
    await add('Sam', 'mechanic', PIN);
    a.hashWaitMs = 50;
    for (let i = 0; i < 4; i++)
      expect(await a.hashing.acquire(1000)).toBe(true); // four logins busy hashing
    try {
      const e = await rejects(login('Sam', PIN, 'mechanic', 'c'), Locked);
      expect([e.retryAfter, e.busy, a.fails.size]).toEqual([5, true, 0]); // turned away before counting
    } finally {
      for (let i = 0; i < 4; i++) a.hashing.release();
    }
    expect(await login('Sam', PIN, 'mechanic', 'c')).toBeTruthy();
    expect(() => a.hashing.release()).toThrow(RangeError); // bounded: every acquire was released
  });

  it('a 5th login waits for a free hashing slot', async () => {
    await add('Sam', 'mechanic', PIN);
    for (let i = 0; i < 4; i++) await a.hashing.acquire(1000);
    const later = login('Sam', PIN, 'mechanic', 'c');
    setTimeout(() => a.hashing.release(), 20);
    expect((await who(later))?.name).toBe('Sam');
    for (let i = 0; i < 3; i++) a.hashing.release();
  });

  it('reset racing login issues no session', async () => {
    const sam = await add('Sam', 'mechanic', PIN);
    const real = a.verify.bind(a);
    // the admin resets the PIN while this login is checking the old one
    jest.spyOn(a, 'verify').mockImplementationOnce(async (s, h) => {
      const ok = await real(s, h);
      await setSecret(sam.id, PIN2);
      return ok;
    });
    await rejects(login('Sam', PIN, 'mechanic', 'c'), LoginFailed);
    expect(await rows('SELECT COUNT(*)::int AS n FROM sessions')).toEqual([{ n: 0 }]);
    jest.spyOn(a, 'verify').mockImplementationOnce(async (s, h) => {
      // same, turning the account off
      const ok = await real(s, h);
      await setActive(sam.id, false);
      return ok;
    });
    await rejects(login('Sam', PIN2, 'mechanic', 'c'), LoginFailed);
    expect(await rows('SELECT COUNT(*)::int AS n FROM sessions')).toEqual([{ n: 0 }]);
  });

  it('session expiry and logout', async () => {
    await add('Sam', 'mechanic', PIN);
    await add('Owner', 'admin', PW);
    const mech = await login('Sam', PIN, 'mechanic', 'c');
    const adm = await login('Owner', PW, 'admin', 'c');
    clock.t += 7 * 86400 - 1;
    expect((await a.session(adm)) && (await a.session(mech))).toBeTruthy();
    clock.t += 1;
    expect(await a.session(adm)).toBeNull();
    expect(await a.session(mech)).toBeTruthy();
    expect((await rows('SELECT * FROM sessions')).length).toBe(1); // the expired one was deleted
    clock.t += 23 * 86400;
    expect(await a.session(mech)).toBeNull();
    const tok = await login('Sam', PIN, 'mechanic', 'c');
    await a.logout(tok);
    expect(await a.session(tok)).toBeNull();
    for (const junk of [null, '', 'x'.repeat(500), 5, tok + 'x'])
      expect(await a.session(junk)).toBeNull();
    await a.logout(null);
  });

  it('expired sessions pruned on new session', async () => {
    await add('Sam', 'mechanic', PIN);
    for (let i = 0; i < 3; i++) await login('Sam', PIN, 'mechanic', 'c');
    clock.t += 31 * 86400;
    await login('Sam', PIN, 'mechanic', 'c');
    expect((await rows('SELECT * FROM sessions')).length).toBe(1);
  });

  it("a login prunes every shop's expired sessions in its own transaction (a shop's transaction can't touch another's)", async () => {
    const other = await t.shop();
    await t.db.withShop(other, (q) => a.add(q, 'Bo', 'mechanic', PIN));
    await a.login(other, 'Bo', PIN, 'mechanic', 'c');
    clock.t += 31 * 86400;
    await add('Sam', 'mechanic', PIN);
    await login('Sam', PIN, 'mechanic', 'c');
    expect(await t.db.withShop(other, (q) => q.rows('SELECT user_id FROM sessions'))).toEqual([]); // B's expired one went
    expect((await rows('SELECT * FROM sessions')).length).toBe(1);
  });

  it('revoke on reset and deactivate', async () => {
    const sam = await add('Sam', 'mechanic', PIN);
    const ann = await add('Ann', 'mechanic', PIN2);
    const t1 = await login('Sam', PIN, 'mechanic', 'c');
    const t2 = await login('Sam', PIN, 'mechanic', 'c');
    let ta = await login('Ann', PIN2, 'mechanic', 'c');
    await rejects(setSecret(sam.id, '12'), Invalid); // bad PIN: nothing changes
    expect(await a.session(t1)).toBeTruthy();
    await setSecret(sam.id, '999999');
    expect([await a.session(t1), await a.session(t2)]).toEqual([null, null]);
    expect(await a.session(ta)).toBeTruthy();
    await rejects(login('Sam', PIN, 'mechanic', 'c'), LoginFailed);
    const t3 = await login('Sam', '999999', 'mechanic', 'c');
    await setActive(ann.id, false);
    expect(await a.session(ta)).toBeNull();
    expect(await a.session(t3)).toBeTruthy();
    // a session row left for an inactive user (e.g. turned off by another process) is refused and deleted
    await setActive(ann.id, true);
    ta = await login('Ann', PIN2, 'mechanic', 'c');
    await rows('UPDATE users SET active = 0 WHERE id = $1', [ann.id]);
    expect(await a.session(ta)).toBeNull();
    expect(await rows('SELECT COUNT(*)::int AS n FROM sessions WHERE user_id = $1', [ann.id])).toEqual([{ n: 0 }]);
    // revokeUser signs a user out everywhere
    await inShop((q) => a.revokeUser(q, sam.id));
    expect(await a.session(t3)).toBeNull();
  });

  it('kiosk sessions are never valid and are deleted', async () => {
    await add('Sam', 'mechanic', PIN);
    const m = await login('Sam', PIN, 'mechanic', 'c');
    const kiosk = (k: string): Promise<unknown[]> =>
      rows(
        "INSERT INTO sessions (token_hash, shop_id, user_id, role, expires, created) VALUES ($1, $2, 0, 'kiosk', $3, $4)",
        [tokenHash(k), shop, clock.t + 365 * 86400, clock.t],
      );
    await kiosk('k'.repeat(43));
    expect(await a.session('k'.repeat(43))).toBeNull(); // the kiosk isn't ported: refused and deleted on read
    expect(await rows("SELECT * FROM sessions WHERE role = 'kiosk'")).toEqual([]);
    await kiosk('k1'.repeat(22));
    await kiosk('k2'.repeat(22));
    expect(await inShop((q) => a.deleteKioskSessions(q))).toBe(2);
    expect(await inShop((q) => a.deleteKioskSessions(q))).toBe(0);
    expect(await a.session(m)).toBeTruthy();
  });

  it('tokens not stored in plain text', async () => {
    await add('Sam', 'mechanic', PIN);
    const tok = await login('Sam', PIN, 'mechanic', 'c');
    const dump = JSON.stringify([
      await rows('SELECT * FROM users'),
      await rows('SELECT * FROM sessions'),
    ]);
    expect(dump).not.toContain(tok);
    expect(dump).not.toContain(PIN);
    const hashes = (
      (await rows('SELECT token_hash FROM sessions')) as { token_hash: string }[]
    ).map((r) => r.token_hash);
    expect(hashes).toEqual([tokenHash(tok)]);
    expect(hashes[0]).toHaveLength(64);
  });

  it('a second Accounts on the same database sees the same users', async () => {
    await add('Sam', 'mechanic', PIN);
    expect(await find('sam')).toBeTruthy();
    const a2 = new Accounts(t.db, { iterations: 1000 }); // tables already there
    expect((await inShop((q) => a2.list(q))).map((u) => u.name)).toEqual(['Sam']);
  });

  it('names differing only in case clash in one shop; the same name in two shops is fine', async () => {
    const other = await t.shop();
    await add('Al Fixit', 'mechanic', PIN);
    expect((await rejects(add('al fixit', 'mechanic', PIN2), Invalid)).errors).toEqual({
      name: 'al fixit is already taken',
    });
    expect((await list()).map((u) => u.name)).toEqual(['Al Fixit']); // the refused one left nothing behind
    const there = await t.db.withShop(other, (q) => a.add(q, 'al fixit', 'mechanic', PIN2));
    expect([there.name, there.id]).toEqual(['al fixit', 1]); // its shop's own numbers
    expect((await t.db.withShop(other, (q) => a.list(q))).map((u) => u.name)).toEqual(['al fixit']);
    expect((await list()).map((u) => u.name)).toEqual(['Al Fixit']);
    // each signs in to their own shop with their own PIN, and their session says which
    const here = await a.session(await login('Al Fixit', PIN, 'mechanic', 'c'));
    const away = await a.session(await a.login(other, 'AL FIXIT', PIN2, 'mechanic', 'c'));
    expect([here?.shopId, here?.user.name, away?.shopId, away?.user.name]).toEqual([shop, 'Al Fixit', other, 'al fixit']);
    await rejects(a.login(other, 'Al Fixit', PIN, 'mechanic', 'd'), LoginFailed); // shop A's PIN is no use in B
  });

  it('make admin', async () => {
    const mk = (name: unknown, pw: unknown): Promise<User> => inShop((q) => makeAdmin(q, a, name, pw));
    await rejects(mk('Owner', 'short'), Invalid);
    const u = await mk('  Owner ', PW);
    expect([u.role, u.name]).toEqual(['admin', 'Owner']);
    let tok = await login('owner', PW, 'admin', 'c');
    const boss = await add('Boss', 'admin', PW);
    await setActive(u.id, false);
    const u2 = await mk('OWNER', 'another password');
    expect([u2.id, u2.active, await a.session(tok)]).toEqual([u.id, true, null]);
    await rejects(login('Owner', PW, 'admin', 'c'), LoginFailed);
    tok = await login('Owner', 'another password', 'admin', 'c');
    await mk('Owner', 'third password');
    expect(await a.session(tok)).toBeNull();
    for (let i = 0; i < 5; i++)
      await rejects(
        login('Owner', 'wrong password', 'admin', 'c'),
        LoginFailed,
      );
    await rejects(login('Owner', 'third password', 'admin', 'd'), Locked);
    await mk('owner', 'fourth password'); // also lifts the lock
    expect(
      await login('Owner', 'fourth password', 'admin', 'd'),
    ).toBeTruthy();
    await add('Sam', 'mechanic', PIN);
    expect((await rejects(mk('sam', PW), Invalid)).errors).toEqual({
      name: 'Sam is a technician',
    });
    expect((await list('admin')).length).toBe(2);
    expect(boss.role).toBe('admin');
  });
});

describe('admin command', () => {
  let t: TestDb;
  beforeEach(async () => {
    t = await freshDb();
  });
  afterEach(() => t.drop());

  it('makes an admin; a mistyped repeat changes nothing', async () => {
    const shop = await t.shop('shop-1');
    const where = { databaseUrl: t.url, shopSlug: 'shop-1' };
    const typed = [
      'made-up-pass-1',
      'made-up-pass-1',
      'made-up-pass-1',
      'something-else-2',
    ];
    const out: string[] = [];
    const prompts: Array<[string, boolean]> = [];
    const io = {
      prompt: async (q: string, hidden: boolean): Promise<string> => {
        prompts.push([q, hidden]);
        return typed.shift() ?? '';
      },
      out: (s: string): void => void out.push(s),
    };
    expect(await runAdminCommand(['admin', 'Test Boss'], io, where)).toBe(0);
    expect(out.pop()).toBe(
      'Admin Test Boss is ready; sign in at /admin. A running server keeps its lockout until the server is restarted.',
    );
    expect(await runAdminCommand(['admin', 'Test Boss'], io, where)).toBe(1); // typed twice, not the same
    expect(out.pop()).toMatch(/match/);
    expect(prompts).toEqual([
      ['New password (10+ characters): ', true],
      ['Same password again: ', true],
      ['New password (10+ characters): ', true],
      ['Same password again: ', true],
    ]);
    expect(out.join('\n')).not.toContain('made-up-pass');
    expect(await runAdminCommand(['admin'], io, where)).toBe(1);
    expect(out.pop()).toBe('usage: node shop-web/apps/api/dist/main.js admin <name>');
    typed.push('short', 'short');
    expect(await runAdminCommand(['admin', 'Test Boss'], io, where)).toBe(1);
    expect(out.pop()).toBe('password must be 10 to 200 characters');
    const acc = new Accounts(t.db, { iterations: 1000 });
    expect((await t.db.withShop(shop, (q) => acc.list(q))).map((u) => [u.name, u.role])).toEqual([
      ['Test Boss', 'admin'],
    ]);
    const token = await acc.login(shop, 'test boss', 'made-up-pass-1', 'admin', '127.0.0.1');
    expect((await acc.session(token))?.user.name).toBe('Test Boss');
  });

  it('--shop <slug> picks the shop; an unknown one changes nothing', async () => {
    const one = await t.shop('shop-1');
    const two = await t.shop('shop-2');
    const out: string[] = [];
    const io = { prompt: async (): Promise<string> => 'made-up-pass-1', out: (s: string): void => void out.push(s) };
    const where = { databaseUrl: t.url, shopSlug: 'shop-1' };
    expect(await runAdminCommand(['admin', 'Test Boss', '--shop', 'shop-2'], io, where)).toBe(0);
    expect(await runAdminCommand(['admin', '--shop', 'no-such-shop', 'Test Boss'], io, where)).toBe(1);
    expect(out.pop()).toBe('No shop no-such-shop; nothing changed.');
    expect(await runAdminCommand(['admin', 'Test Boss', '--shop'], io, where)).toBe(1);
    expect(out.pop()).toBe('usage: node shop-web/apps/api/dist/main.js admin <name>');
    const acc = new Accounts(t.db, { iterations: 1000 });
    const names = async (shop: number): Promise<string[]> =>
      (await t.db.withShop(shop, (q) => acc.list(q))).map((u) => u.name);
    expect([await names(one), await names(two)]).toEqual([[], ['Test Boss']]);
  });
});
