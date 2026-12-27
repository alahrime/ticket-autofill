// The guards every request goes through (pinweb.Web.reply / body, shop.py's cross_site, data, client, token,
// cookie): security headers, cross-site refusal, the body size limit, JSON bodies, the session cookie and
// the caller's address.
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import { BlockList, isIP } from 'node:net';
import type { Request, RequestHandler, Response } from 'express';
import type { Role } from '../accounts';
import { BadInput, Gone } from '../errors';
import { LIFETIME, type SignedIn } from '../signin/sessions';
import { depsOf } from './deps';
import { beforeHeaders } from './hooks';

/** The pages' CSP. `signInAt`, the sign-in issuer's origin, is allowed only as a form's target (never a script). */
export const csp = (signInAt: string): string =>
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
  `connect-src 'self'; form-action 'self' ${signInAt}; frame-ancestors 'none'; base-uri 'none'`;
/** The brand files (logo, icons, manifest): public, the same for everyone; not named by hash, so kept an hour only. */
export const BRAND_CACHE = 'public, max-age=3600';
export const MAX_BODY = 1024 * 1024;
const TOO_BIG = 'Request too big.';

/** An SVG opened on its own (e.g. /shop-logo in a tab) is a document too: it may never run script or load anything. */
export const SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'";

/** no-store, nosniff, same-origin referrers on every reply; the CSP on HTML ones, a no-script one on SVG. */
export const securityHeaders: RequestHandler = (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin'); // our own forms keep a real Origin
  const pages = csp(new URL(depsOf(req).config.oidcIssuer).origin);
  beforeHeaders(res, () => {
    const type = String(res.getHeader('Content-Type') ?? '');
    if (type.startsWith('text/html')) res.setHeader('Content-Security-Policy', pages);
    else if (type.startsWith('image/svg+xml')) res.setHeader('Content-Security-Policy', SVG_CSP);
    else res.removeHeader('Content-Security-Policy');
  });
  next();
};

const header = (h: IncomingHttpHeaders, name: string): string | undefined => {
  const v = h[name];
  return Array.isArray(v) ? v[0] : v;
};

/**
 * True for a request another site's page made (a form or script there): the browser says so.
 * Sec-Fetch-Site wins when sent (with no-referrer, Chrome sends Origin: null on our own forms).
 */
export function crossSite(req: { headers: IncomingHttpHeaders }): boolean {
  const site = header(req.headers, 'sec-fetch-site');
  if (site) return site !== 'same-origin' && site !== 'none';
  const origin = header(req.headers, 'origin');
  const host = header(req.headers, 'host') ?? '';
  return origin !== undefined && origin !== `http://${host}` && origin !== `https://${host}`;
}

/** 403 for a cross-site POST (or any other method that can change things), before any route runs. */
export const refuseCrossSite: RequestHandler = (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || !crossSite(req)) return next();
  res.status(403).json({ error: 'not allowed' });
};

/** Uploads ("METHOD path"): their route reads the body with its own limit and answers 413 over it. */
export const UPLOADS: ReadonlySet<string> = new Set(['PUT /api/catalog/csv', 'PUT /api/settings/logo']);

/** A body said to be over 1 MB: 400 before reading any of it (an upload's route says 413 itself). */
export const refuseHugeBody: RequestHandler = (req, _res, next) => {
  if (UPLOADS.has(`${req.method} ${req.path}`)) return next();
  next(Number(req.headers['content-length'] ?? 0) > MAX_BODY ? new BadInput(TOO_BIG) : undefined);
};

/** The whole body, at most max bytes (else tooBig(): BadInput unless given); Gone when the client stops sending. */
export function readBody(req: IncomingMessage, max = MAX_BODY, tooBig: () => Error = () => new BadInput(TOO_BIG)): Promise<Buffer> {
  if (Number(req.headers['content-length'] ?? 0) > max) return Promise.reject(tooBig());
  return new Promise((ok, fail) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const stop = (): void => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onGone);
      req.off('close', onClose);
    };
    const onData = (c: Buffer): void => {
      size += c.length;
      if (size > max) {
        stop();
        req.pause();
        fail(tooBig());
      } else chunks.push(c);
    };
    const onEnd = (): void => {
      stop();
      ok(Buffer.concat(chunks));
    };
    const onGone = (): void => {
      stop();
      fail(new Gone());
    };
    const onClose = (): void => {
      if (!req.complete) onGone();
    };
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onGone);
    req.on('close', onClose);
  });
}

/** A urlencoded form body (Python's parse_qs: first value of each name, bad UTF-8 replaced). */
export async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  return new URLSearchParams(new TextDecoder().decode(await readBody(req)));
}

/**
 * Python reads tickets.db's JSON back with a recursive parser (RecursionError near 1000 levels), while V8's
 * JSON.parse takes about 100 000: a body this deep is refused before it is parsed, let alone stored.
 */
export const MAX_DEPTH = 64;

/** The deepest { / [ nesting in JSON text, brackets inside strings not counted. One pass, no recursion. */
export function jsonDepth(text: string): number {
  let depth = 0;
  let deepest = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (inString) {
      if (c === 0x5c) i++; // backslash: the next character is escaped (\" included)
      else if (c === 0x22) inString = false;
    } else if (c === 0x22) inString = true;
    else if (c === 0x7b || c === 0x5b) deepest = Math.max(deepest, ++depth); // { [
    else if (c === 0x7d || c === 0x5d) depth--; // } ]
  }
  return deepest;
}

/** req.body = the JSON object sent; 400 for another Content-Type (a form from another site can't send JSON). */
export const jsonBody: RequestHandler = async (req, _res, next) => {
  const type = (header(req.headers, 'content-type') ?? '').split(';')[0]?.trim().toLowerCase();
  if (type !== 'application/json') throw new BadInput('send JSON (Content-Type: application/json)');
  const raw = await readBody(req);
  let d: unknown = {};
  if (raw.length) {
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
    } catch {
      throw new BadInput('JSON must be UTF-8');
    }
    if (jsonDepth(text) > MAX_DEPTH) throw new BadInput('JSON nested too deep');
    try {
      d = JSON.parse(text);
    } catch {
      throw new BadInput('not valid JSON');
    }
  }
  if (typeof d !== 'object' || d === null || Array.isArray(d)) throw new BadInput('expected a JSON object');
  req.body = d;
  next();
};

/** A cookie's value from the request (the first with that name), or null. */
export function cookieOf(req: { headers: IncomingHttpHeaders }, name: string): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0 || part.slice(0, eq).trim() !== name) continue;
    const v = part.slice(eq + 1).trim();
    return v.length >= 2 && v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1) : v;
  }
  return null;
}

/** On an https APP_ORIGIN: the __Host- prefix and Secure (host-only, never sent over http). */
const secure = (appOrigin: string): boolean => appOrigin.startsWith('https://');

/** The session cookie's name: __Host-myopic on https, myopic on http (local runs and e2e). */
export const sessionName = (appOrigin: string): string => (secure(appOrigin) ? '__Host-myopic' : 'myopic');

/** The cookie of a sign-in under way (its state), named as the session's with -signin. */
export const pendingName = (appOrigin: string): string => `${sessionName(appOrigin)}-signin`;

/** Set-Cookie for `name`: HttpOnly, SameSite=Lax (sent on the return from Google), Path=/, Secure on https. */
function cookie(name: string, value: string, maxAge: number, appOrigin: string): string {
  return `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure(appOrigin) ? '; Secure' : ''}`;
}

/** The browser's own cap on a cookie's life (400 days): a technician's session slides, the server ends it. */
const COOKIE_CAP = 400 * 86_400;

/** Set-Cookie for a new session token of `role`, or one that clears the cookie (token null). */
export function sessionCookie(token: string | null, role: Role | null, appOrigin: string): string {
  const age = token && role ? (LIFETIME[role].life ?? COOKIE_CAP) : 0;
  return cookie(sessionName(appOrigin), token ?? '', age, appOrigin);
}

/** Set-Cookie for a sign-in's state (it lasts `maxAge` seconds), or one that clears it (state null). */
export function pendingCookie(state: string | null, maxAge: number, appOrigin: string): string {
  return cookie(pendingName(appOrigin), state ?? '', state ? maxAge : 0, appOrigin);
}

/** The session token this request carries, or null. */
export const tokenOf = (req: Request): string | null => cookieOf(req, sessionName(depsOf(req).config.appOrigin));

export type { SignedIn };

const SIGNED_IN = 'signedIn';

/** The caller's live session, or null; looked up once per request (a guard and the route share it). */
export async function sessionOf(req: Request, res: Response): Promise<SignedIn | null> {
  if (Object.hasOwn(res.locals, SIGNED_IN)) return res.locals[SIGNED_IN] as SignedIn | null;
  const found = await depsOf(req).sessions.find(tokenOf(req));
  res.locals[SIGNED_IN] = found;
  return found;
}

const LOOPBACK = new BlockList();
LOOPBACK.addSubnet('127.0.0.0', 8, 'ipv4');
LOOPBACK.addAddress('::1', 'ipv6');
LOOPBACK.addSubnet('::ffff:127.0.0.0', 104, 'ipv6');

const isLoopback = (ip: string): boolean => {
  const family = isIP(ip);
  return family !== 0 && LOOPBACK.check(ip, family === 4 ? 'ipv4' : 'ipv6');
};

/**
 * The caller's IP for the sign-in rate limit and the audit log: cloudflared (on this PC) passes it in CF-Connecting-IP, so that header
 * counts only when the socket peer is loopback. Never X-Forwarded-For, req.ip or trust proxy.
 */
export function clientIp(req: { headers: IncomingHttpHeaders; socket: { remoteAddress?: string } }): string {
  const peer = req.socket.remoteAddress ?? '';
  const cf = (header(req.headers, 'cf-connecting-ip') ?? '').trim();
  return isLoopback(peer) && cf ? cf : peer;
}
