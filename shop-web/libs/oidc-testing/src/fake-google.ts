// A small OpenID Connect issuer standing in for Google in tests: discovery, JWKS, /authorize (no consent screen: it
// signs in the account chosen with nextLogin, or named by login_hint, and redirects straight back) and /token (the
// PKCE verifier and the redirect URI checked, each code used once). ID tokens are RS256, signed with jose. tamper()
// spoils the next token one way, so a test can show the server refuses it. Made-up accounts only.
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, type JWK, SignJWT } from 'jose';

export type FakeAccount = { sub: string; email: string; name: string; emailVerified?: boolean };
export type Tamper = 'nonce' | 'audience' | 'issuer' | 'expired' | 'signature';

export type FakeGoogle = {
  /** The issuer URL (http://127.0.0.1:<port>), as OIDC_ISSUER. */
  issuer: string;
  addAccount(account: FakeAccount): void;
  /** The account the next authorize request signs in. */
  nextLogin(sub: string): void;
  /** Spoils the next ID token issued. */
  tamper(next: Tamper): void;
  stop(): Promise<void>;
};

/** The only scopes the app may ask for. */
export const SCOPES = 'openid email profile';
const KID = 'fake-google-1';
const CODE_LIFE_MS = 60_000;

type Code = { clientId: string; redirectUri: string; challenge: string; nonce: string; account: Required<FakeAccount>; at: number };

const b64url = (b: Buffer): string => b.toString('base64url');

function reply(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((ok, fail) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => ok(Buffer.concat(chunks).toString('utf8')));
    req.on('error', fail);
  });
}

/** The client id and secret from HTTP Basic or the form (client_secret_basic / client_secret_post). */
function clientOf(req: IncomingMessage, form: URLSearchParams): { id: string; secret: string } {
  const basic = /^Basic (.+)$/.exec(req.headers.authorization ?? '');
  if (basic) {
    const [id = '', secret = ''] = Buffer.from(basic[1] as string, 'base64').toString('utf8').split(':');
    return { id: decodeURIComponent(id), secret: decodeURIComponent(secret) };
  }
  return { id: form.get('client_id') ?? '', secret: form.get('client_secret') ?? '' };
}

export async function startFakeGoogle(): Promise<FakeGoogle> {
  const keys = await generateKeyPair('RS256', { extractable: true });
  const stranger = await generateKeyPair('RS256'); // signs a 'signature'-tampered token: not in the JWKS
  const jwk: JWK = { ...(await exportJWK(keys.publicKey)), kid: KID, alg: 'RS256', use: 'sig' };
  const accounts = new Map<string, Required<FakeAccount>>();
  const codes = new Map<string, Code>();
  let next: string | null = null;
  let spoil: Tamper | null = null;
  let issuer = '';

  async function idToken(code: Code): Promise<string> {
    const t = spoil;
    spoil = null;
    const now = Math.floor(Date.now() / 1000);
    const { account } = code;
    return new SignJWT({
      email: account.email,
      email_verified: account.emailVerified,
      name: account.name,
      nonce: t === 'nonce' ? 'not-the-nonce' : code.nonce,
    })
      .setProtectedHeader({ alg: 'RS256', kid: KID, typ: 'JWT' })
      .setIssuer(t === 'issuer' ? `${issuer}/someone-else` : issuer)
      .setAudience(t === 'audience' ? 'another-client' : code.clientId)
      .setSubject(account.sub)
      .setIssuedAt(t === 'expired' ? now - 7200 : now)
      .setExpirationTime(t === 'expired' ? now - 3600 : now + 3600)
      .sign(t === 'signature' ? stranger.privateKey : keys.privateKey);
  }

  function authorize(url: URL, res: ServerResponse): void {
    const p = url.searchParams;
    const redirectUri = p.get('redirect_uri') ?? '';
    const sub = next ?? p.get('login_hint');
    next = null;
    const account = sub ? accounts.get(sub) : undefined;
    const bad =
      p.get('response_type') !== 'code' ? 'response_type must be code'
      : p.get('scope') !== SCOPES ? `scope must be exactly "${SCOPES}"`
      : p.get('code_challenge_method') !== 'S256' || !p.get('code_challenge') ? 'PKCE (S256) is required'
      : !p.get('state') || !p.get('nonce') ? 'state and nonce are required'
      : !p.get('client_id') || !/^https?:\/\//.test(redirectUri) ? 'client_id and redirect_uri are required'
      : !account ? 'no account chosen (nextLogin or login_hint)'
      : '';
    if (bad) return reply(res, 400, { error: 'invalid_request', error_description: bad });
    const code = b64url(randomBytes(24));
    codes.set(code, {
      clientId: p.get('client_id') as string,
      redirectUri,
      challenge: p.get('code_challenge') as string,
      nonce: p.get('nonce') as string,
      account: account as Required<FakeAccount>,
      at: Date.now(),
    });
    const back = new URL(redirectUri);
    back.searchParams.set('code', code);
    back.searchParams.set('state', p.get('state') as string);
    res.writeHead(302, { Location: back.toString(), 'Cache-Control': 'no-store' });
    res.end();
  }

  async function token(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const form = new URLSearchParams(await readBody(req));
    const client = clientOf(req, form);
    const code = codes.get(form.get('code') ?? '');
    codes.delete(form.get('code') ?? ''); // one use, right or wrong
    const verifier = form.get('code_verifier') ?? '';
    const bad =
      form.get('grant_type') !== 'authorization_code' ? 'unsupported_grant_type'
      : !code || Date.now() - code.at > CODE_LIFE_MS ? 'invalid_grant'
      : code.clientId !== client.id || !client.secret ? 'invalid_client'
      : code.redirectUri !== form.get('redirect_uri') ? 'invalid_grant'
      : b64url(createHash('sha256').update(verifier).digest()) !== code.challenge ? 'invalid_grant'
      : '';
    if (bad || !code) return reply(res, 400, { error: bad });
    reply(res, 200, { access_token: 'fake-access-token', token_type: 'Bearer', expires_in: 3600, scope: SCOPES, id_token: await idToken(code) });
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', issuer);
    const route = `${req.method} ${url.pathname}`;
    const done = (e: unknown): void => reply(res, 500, { error: String(e) });
    if (route === 'GET /.well-known/openid-configuration')
      return reply(res, 200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        scopes_supported: SCOPES.split(' '),
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
      });
    if (route === 'GET /jwks') return reply(res, 200, { keys: [jwk] });
    if (route === 'GET /authorize') return authorize(url, res);
    if (route === 'POST /token') return void token(req, res).catch(done);
    reply(res, 404, { error: 'not found' });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    issuer,
    addAccount: ({ emailVerified = true, ...a }) => void accounts.set(a.sub, { ...a, emailVerified }),
    nextLogin: (sub) => {
      next = sub;
    },
    tamper: (t) => {
      spoil = t;
    },
    stop: () =>
      new Promise((ok) => {
        server.closeAllConnections();
        server.close(() => ok());
      }),
  };
}
