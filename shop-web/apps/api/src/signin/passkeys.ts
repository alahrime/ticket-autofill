// Admin passkeys (WebAuthn, through @simplewebauthn/server): enrolment and the confirmation a sensitive action needs.
// The relying party is APP_ORIGIN's host, the origin APP_ORIGIN itself, and the user must be verified. A challenge is
// kept on the session for 5 minutes and used once, whatever the answer. A passkey counts only for the membership
// (and so the shop) it was made for; its counter must go up with every use, unless it never counts (0 and 0).
import {
  type AuthenticationResponseJSON,
  type AuthenticatorTransportFuture,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type { User } from '../accounts';
import { BadInput } from '../errors';
import type { Passkeys } from '../people/passkeys';
import type { Q } from '../pg/db';
import type { Sessions } from './sessions';

/** How long a challenge lasts (seconds). */
export const CHALLENGE_FOR = 5 * 60;
export const LABEL_MAX = 40;
export const DEFAULT_LABEL = 'This device';
/** Every refused passkey says this, whatever the reason. */
export const REFUSED = "That passkey didn't work. Try again.";
/** The name the passkey shows in the person's passkey manager. */
const RP_NAME = 'Myopic';
/** The transports a credential may record (WebAuthn's list); anything else the browser says is dropped. */
const TRANSPORTS: ReadonlySet<string> = new Set(['ble', 'cable', 'hybrid', 'internal', 'nfc', 'smart-card', 'usb']);
/** A credential id longer than WebAuthn's 1023 bytes (as base64url) is no credential. */
const ID_MAX = 1400;

/** Why a passkey was refused (the audit entry's reason). */
export type Refusal = 'challenge' | 'unknown' | 'invalid' | 'counter' | 'taken';
export type Outcome = { ok: true } | { ok: false; reason: Refusal };

/** The label as given: trimmed, "This device" when blank; BadInput over 40 characters or with a control character. */
export function passkeyLabel(v: unknown): string {
  if (v === undefined || v === null) return DEFAULT_LABEL;
  if (typeof v !== 'string') throw new BadInput('The name must be text.');
  const label = v.trim();
  if ([...label].length > LABEL_MAX) throw new BadInput(`The name can be at most ${LABEL_MAX} characters.`);
  if (/\p{Cc}/u.test(label)) throw new BadInput("The name can't hold control characters.");
  return label || DEFAULT_LABEL;
}

export class PasskeyCeremonies {
  constructor(
    private readonly sessions: Sessions,
    private readonly passkeys: Passkeys,
    /** APP_ORIGIN; '' when unset (then nothing here works: there is no sign-in either). */
    private readonly appOrigin: string,
    private readonly now: () => number,
  ) {}

  private rp(): { id: string; origin: string } {
    if (!this.appOrigin) throw new Error('APP_ORIGIN is not set');
    return { id: new URL(this.appOrigin).hostname, origin: this.appOrigin };
  }

  /** The session's challenge for `kind`, taken off it; null if there was none, of another kind, or too old. */
  private async challenge(q: Q, token: string, kind: 'register' | 'confirm'): Promise<string | null> {
    const c = await this.sessions.takeChallenge(q, token);
    return c && c.kind === kind && this.now() - c.at <= CHALLENGE_FOR ? c.challenge : null;
  }

  /** Options for a new passkey of `user` (their own passkeys excluded); the challenge goes on the session. */
  async registerOptions(q: Q, user: User, token: string): Promise<PublicKeyCredentialCreationOptionsJSON> {
    const had = await this.passkeys.list(q, user.id);
    const options = await generateRegistrationOptions({
      rpName: RP_NAME,
      rpID: this.rp().id,
      userID: new TextEncoder().encode(`membership#${user.id}`),
      userName: user.email,
      userDisplayName: user.name,
      attestationType: 'none',
      excludeCredentials: had.map((k) => ({ id: k.credentialId, transports: k.transports as AuthenticatorTransportFuture[] })),
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
    });
    await this.sessions.setChallenge(q, token, 'register', options.challenge);
    return options;
  }

  /** Checks `response` against the session's challenge and keeps the new passkey for `user` as `label`. */
  async register(q: Q, user: User, token: string, response: unknown, label: string): Promise<Outcome> {
    const challenge = await this.challenge(q, token, 'register');
    if (!challenge) return { ok: false, reason: 'challenge' };
    const { id, origin } = this.rp();
    let credential;
    try {
      const v = await verifyRegistrationResponse({
        response: response as RegistrationResponseJSON,
        expectedChallenge: challenge,
        expectedOrigin: origin,
        expectedRPID: id,
        requireUserVerification: true,
      });
      if (!v.verified) return { ok: false, reason: 'invalid' };
      credential = v.registrationInfo.credential;
    } catch {
      return { ok: false, reason: 'invalid' }; // a malformed or false response: the library says no by throwing
    }
    if (credential.id.length > ID_MAX) return { ok: false, reason: 'invalid' };
    if (await this.passkeys.get(q, credential.id)) return { ok: false, reason: 'taken' };
    await this.passkeys.add(q, {
      membershipId: user.id,
      credentialId: credential.id,
      publicKey: Buffer.from(credential.publicKey),
      counter: credential.counter,
      transports: (credential.transports ?? []).filter((t) => TRANSPORTS.has(t)),
      label,
    });
    return { ok: true };
  }

  /** Options for confirming with one of `user`'s passkeys; the challenge goes on the session. */
  async confirmOptions(q: Q, user: User, token: string): Promise<PublicKeyCredentialRequestOptionsJSON> {
    const keys = await this.passkeys.list(q, user.id);
    const options = await generateAuthenticationOptions({
      rpID: this.rp().id,
      allowCredentials: keys.map((k) => ({ id: k.credentialId, transports: k.transports as AuthenticatorTransportFuture[] })),
      userVerification: 'required',
    });
    await this.sessions.setChallenge(q, token, 'confirm', options.challenge);
    return options;
  }

  /**
   * Checks `response` against the session's challenge and one of `user`'s own passkeys (q's shop only, by RLS),
   * then records the use and the session's confirmation.
   */
  async confirm(q: Q, user: User, token: string, response: unknown): Promise<Outcome> {
    const challenge = await this.challenge(q, token, 'confirm');
    if (!challenge) return { ok: false, reason: 'challenge' };
    const credentialId = (response as { id?: unknown } | null)?.id;
    const key = typeof credentialId === 'string' ? await this.passkeys.get(q, credentialId) : null;
    if (!key || key.membershipId !== user.id) return { ok: false, reason: 'unknown' };
    const { id, origin } = this.rp();
    let counter: number;
    try {
      const v = await verifyAuthenticationResponse({
        response: response as AuthenticationResponseJSON,
        expectedChallenge: challenge,
        expectedOrigin: origin,
        expectedRPID: id,
        // counter 0 here: the counter is checked by bump() below, in the same statement that records it, so two
        // uses of one assertion at once can't both pass
        credential: { id: key.credentialId, publicKey: new Uint8Array(key.publicKey), counter: 0 },
        requireUserVerification: true,
      });
      if (!v.verified) return { ok: false, reason: 'invalid' };
      counter = v.authenticationInfo.newCounter;
    } catch {
      return { ok: false, reason: 'invalid' };
    }
    if (!(await this.passkeys.bump(q, key.credentialId, counter))) return { ok: false, reason: 'counter' };
    await this.sessions.confirm(q, token);
    return { ok: true };
  }
}
