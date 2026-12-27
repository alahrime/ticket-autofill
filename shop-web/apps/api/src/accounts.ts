// Who signs in (accounts.py's roles and sessions, now Google sign-in's): the two roles, the signed-in member as
// routes see them, name folding for technicians' names, and the key a client address is counted under. People,
// memberships and invites are in people/; sessions in signin/sessions.ts.
import { isIP } from 'node:net';

export type Role = 'admin' | 'mechanic';

/** The signed-in member: id is their membership's (in its shop), name and email their Google account's. */
export type User = {
  id: number;
  personId: number;
  name: string;
  email: string;
  role: Role;
};
/** Who is signed in, as the ticket rules and the log line read it. */
export type Session = {
  role: string;
  user_id: number | null;
  name: string;
};

/** A signed-in member as a Session. */
export const asSession = (u: User): Session => ({ role: u.role, user_id: u.id, name: u.name });

/** True if s is a string that encodes as UTF-8 (no lone surrogates; with /u a valid pair is one code point). */
export const utf8 = (s: unknown): s is string =>
  typeof s === 'string' && !/[\uD800-\uDFFF]/u.test(s);

/**
 * Python's str.casefold() for comparing names. Full case folding equals lower(upper(lower(s))) for every code
 * point except the dotless ı, which casefold keeps apart from i (checked against Python 3.12 over all of
 * Unicode; the only other differences are case pairs added after Unicode 15, which Python doesn't know yet).
 */
export function casefold(s: string): string {
  return s
    .split('ı')
    .map((p) => p.toLowerCase().toUpperCase().toLowerCase())
    .join('ı');
}

// ---- client keys ----

/** IPv6 text -> 8 groups (embedded IPv4 tail expanded); the caller has checked isIP() === 6. */
function ipv6Groups(ip: string): number[] {
  let s = ip.replace(/%.*$/, '');
  const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s);
  if (v4) {
    const [a, b, c, d] = v4.slice(1).map(Number) as [
      number,
      number,
      number,
      number,
    ];
    s =
      s.slice(0, v4.index) +
      ((a << 8) | b).toString(16) +
      ':' +
      ((c << 8) | d).toString(16);
  }
  const [head, tail] = s.split('::') as [string, string | undefined];
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const fill =
    tail === undefined ? [] : Array<string>(8 - h.length - t.length).fill('0');
  return [...h, ...fill, ...t].map((g) => parseInt(g, 16));
}

/** Python's compressed IPv6 text (longest run of 2+ zero groups as ::, the first one on a tie). */
function ipv6Text(g: number[]): string {
  let best = -1;
  let bestLen = 1;
  for (let i = 0; i < 8;) {
    if (g[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && g[j] === 0) j++;
    if (j - i > bestLen) [best, bestLen] = [i, j - i];
    i = j;
  }
  const hex = g.map((x) => x.toString(16));
  if (best < 0) return hex.join(':');
  return `${hex.slice(0, best).join(':')}::${hex.slice(best + bestLen).join(':')}`;
}

/** IPv4 address as is; IPv6 by its /64 (one home or phone gets a whole /64); anything else as text. */
export function clientKey(client: string): string {
  const s = String(client).trim();
  if (isIP(s) === 4) return s; // isIP refuses leading zeros, as Python does: s is already canonical
  if (isIP(s) !== 6 || s.includes('%')) return String(client); // a zoned address never comes from a client
  const g = ipv6Groups(s);
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
    const [hi, lo] = [g[6] ?? 0, g[7] ?? 0];
    return [hi >> 8, hi & 255, lo >> 8, lo & 255].join('.');
  }
  return `${ipv6Text([...g.slice(0, 4), 0, 0, 0, 0])}/64`;
}
