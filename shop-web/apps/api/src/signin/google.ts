// Continue with Google: the OpenID Connect authorization code flow with PKCE, state and nonce, through openid-client.
// The issuer's metadata is fetched on first use (and again after a failure). The ID token's issuer, audience, expiry,
// nonce and signature are all checked; Google's email must be verified, which the caller checks.
import * as oidc from 'openid-client';

/** The only scopes asked for: no Gmail, Drive or other Google data. */
export const SCOPES = 'openid email profile';

/** One flow's secrets, kept on the server between the start and Google's return. */
export type Pending = { state: string; verifier: string; nonce: string };
/** Who Google says signed in. */
export type GoogleAccount = { sub: string; email: string; name: string; emailVerified: boolean };

export class Google {
  private config: Promise<oidc.Configuration> | null = null;

  /** issuer: Google's (the tests' fake is http, the only place insecure requests are allowed); redirectUri: our callback. */
  constructor(
    private readonly opts: { issuer: string; clientId: string; clientSecret: string; redirectUri: string },
  ) {}

  private metadata(): Promise<oidc.Configuration> {
    this.config ??= oidc
      .discovery(new URL(this.opts.issuer), this.opts.clientId, this.opts.clientSecret, undefined, {
        execute: [
          oidc.enableNonRepudiationChecks, // the ID token's signature too, against the issuer's keys
          ...(this.opts.issuer.startsWith('http://') ? [oidc.allowInsecureRequests] : []),
        ],
      })
      .catch((e: unknown) => {
        this.config = null; // try again next time
        throw e;
      });
    return this.config;
  }

  /** A new flow -> where to send the browser, and the secrets to keep until it comes back. */
  async start(): Promise<{ url: URL; pending: Pending }> {
    const config = await this.metadata();
    const pending = { state: oidc.randomState(), verifier: oidc.randomPKCECodeVerifier(), nonce: oidc.randomNonce() };
    const url = oidc.buildAuthorizationUrl(config, {
      redirect_uri: this.opts.redirectUri,
      scope: SCOPES,
      code_challenge: await oidc.calculatePKCECodeChallenge(pending.verifier),
      code_challenge_method: 'S256',
      state: pending.state,
      nonce: pending.nonce,
    });
    return { url, pending };
  }

  /** Google's return (`callback`: the URL it came back to) -> the account; throws on anything wrong. */
  async finish(callback: URL, pending: Pending): Promise<GoogleAccount> {
    const tokens = await oidc.authorizationCodeGrant(await this.metadata(), callback, {
      pkceCodeVerifier: pending.verifier,
      expectedState: pending.state,
      expectedNonce: pending.nonce,
      idTokenExpected: true,
    });
    const claims = tokens.claims();
    if (!claims) throw new Error('no ID token');
    const text = (v: unknown): string => (typeof v === 'string' ? v : '');
    return { sub: claims.sub, email: text(claims['email']), name: text(claims['name']), emailVerified: claims['email_verified'] === true };
  }
}
