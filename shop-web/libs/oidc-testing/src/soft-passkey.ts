// A software passkey (a WebAuthn authenticator) for tests: a P-256 key that registers with 'none' attestation and
// signs assertions for real, so @simplewebauthn/server's checks run unchanged. It reports the user present and
// verified (unless told otherwise). Like an attacker's copy, it signs any options it is given (it never checks
// allowCredentials), but only for its own relying party.
import { createECDH, createHash, createPrivateKey, generateKeyPairSync, type KeyObject, randomBytes, sign } from 'node:crypto';

/** What the server's options give the browser, as JSON (only the fields this authenticator reads). */
export type CreationOptions = { challenge: string; rp: { id?: string }; user: { id: string } };
export type RequestOptions = { challenge: string; rpId?: string };

export type RegistrationJSON = {
  id: string;
  rawId: string;
  type: 'public-key';
  response: { clientDataJSON: string; attestationObject: string; transports: string[] };
  clientExtensionResults: Record<string, never>;
  authenticatorAttachment: 'platform';
};
export type AssertionJSON = {
  id: string;
  rawId: string;
  type: 'public-key';
  response: { clientDataJSON: string; authenticatorData: string; signature: string; userHandle?: string };
  clientExtensionResults: Record<string, never>;
  authenticatorAttachment: 'platform';
};

export type SoftPasskey = {
  /** Its credential id, base64url. */
  readonly credentialId: string;
  /** navigator.credentials.create() for these options. */
  register(options: CreationOptions): RegistrationJSON;
  /**
   * navigator.credentials.get() for these options. Each assertion counts one more use, from 1; `counter` says what
   * to report instead (and counting goes on from there). `userVerified: false`: the user was present, not verified.
   */
  assert(options: RequestOptions, opts?: { counter?: number; userVerified?: boolean }): AssertionJSON;
};

const b64url = (b: Buffer): string => b.toString('base64url');
const sha256 = (b: Buffer | string): Buffer => createHash('sha256').update(b).digest();

/** CBOR (RFC 8949), just what an attestation object and a COSE key hold: maps, integers, byte and text strings. */
type Cbor = number | string | Buffer | Map<number | string, Cbor>;
function cbor(v: Cbor): Buffer {
  const head = (major: number, n: number): Buffer => {
    if (n < 24) return Buffer.from([(major << 5) | n]);
    if (n < 0x100) return Buffer.from([(major << 5) | 24, n]);
    if (n < 0x10000) return Buffer.from([(major << 5) | 25, n >> 8, n & 0xff]);
    const b = Buffer.alloc(5);
    b[0] = (major << 5) | 26;
    b.writeUInt32BE(n, 1);
    return b;
  };
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === 'string') {
    const b = Buffer.from(v, 'utf8');
    return Buffer.concat([head(3, b.length), b]);
  }
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
}

const UP = 0x01; // user present
const UV = 0x04; // user verified
const AT = 0x40; // attested credential data follows

/** A P-256 key: from `seed` (the same key every time), else a new random one. */
function p256(seed?: string): { key: KeyObject; x: Buffer; y: Buffer } {
  let jwk: { d: string; x: string; y: string };
  if (seed === undefined) {
    const made = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' });
    jwk = made as typeof jwk;
  } else {
    const d = sha256(`soft-passkey key ${seed}`); // below the curve's order but for a 2^-128 chance
    const ecdh = createECDH('prime256v1');
    ecdh.setPrivateKey(d);
    const pub = ecdh.getPublicKey(); // 04 | x | y
    jwk = { d: b64url(d), x: b64url(pub.subarray(1, 33)), y: b64url(pub.subarray(33)) };
  }
  const key = createPrivateKey({ key: { kty: 'EC', crv: 'P-256', ...jwk }, format: 'jwk' });
  return { key, x: Buffer.from(jwk.x, 'base64url'), y: Buffer.from(jwk.y, 'base64url') };
}

/**
 * A software passkey for `rpId` on pages at `origin`. `seed`: the same key and credential id for the same seed (a
 * passkey several test processes share); none: new ones.
 */
export function softPasskey(origin: string, rpId: string, opts: { seed?: string } = {}): SoftPasskey {
  const { key, x, y } = p256(opts.seed);
  const rawId = opts.seed === undefined ? randomBytes(16) : sha256(`soft-passkey id ${opts.seed}`).subarray(0, 16);
  const id = b64url(rawId);
  const rpIdHash = sha256(rpId);
  let count = 0;
  let userHandle: string | undefined;

  const ours = (asked: string | undefined): void => {
    if (asked !== undefined && asked !== rpId) throw new Error(`soft passkey for ${rpId} asked for ${asked}`);
  };
  const clientData = (type: string, challenge: string): Buffer =>
    Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }), 'utf8');
  const authData = (flags: number, counter: number, attested?: Buffer): Buffer => {
    const c = Buffer.alloc(4);
    c.writeUInt32BE(counter);
    return Buffer.concat([rpIdHash, Buffer.from([flags]), c, ...(attested ? [attested] : [])]);
  };

  return {
    credentialId: id,
    register(options) {
      ours(options.rp.id);
      userHandle = options.user.id;
      // COSE_Key: kty EC2 (2), alg ES256 (-7), crv P-256 (1), x, y
      const cose = cbor(new Map<number, Cbor>([[1, 2], [3, -7], [-1, 1], [-2, x], [-3, y]]));
      const len = Buffer.alloc(2);
      len.writeUInt16BE(rawId.length);
      const attested = Buffer.concat([Buffer.alloc(16), len, rawId, cose]); // aaguid all zeros
      const attestationObject = cbor(
        new Map<string, Cbor>([
          ['fmt', 'none'],
          ['attStmt', new Map()],
          ['authData', authData(UP | UV | AT, count, attested)],
        ]),
      );
      return {
        id,
        rawId: id,
        type: 'public-key',
        response: {
          clientDataJSON: b64url(clientData('webauthn.create', options.challenge)),
          attestationObject: b64url(attestationObject),
          transports: ['internal'],
        },
        clientExtensionResults: {},
        authenticatorAttachment: 'platform',
      };
    },
    assert(options, o = {}) {
      ours(options.rpId);
      count = o.counter ?? count + 1;
      const data = authData(o.userVerified === false ? UP : UP | UV, count);
      const json = clientData('webauthn.get', options.challenge);
      const signature = sign('sha256', Buffer.concat([data, sha256(json)]), key); // DER, as authenticators send
      return {
        id,
        rawId: id,
        type: 'public-key',
        response: {
          clientDataJSON: b64url(json),
          authenticatorData: b64url(data),
          signature: b64url(signature),
          ...(userHandle !== undefined && { userHandle }),
        },
        clientExtensionResults: {},
        authenticatorAttachment: 'platform',
      };
    },
  };
}
