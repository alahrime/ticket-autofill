// The browser's side of an admin passkey (@simplewebauthn/browser): enrolling one and confirming with one. Plain
// fetch, so the desk's module (desk-passkey.ts, for web/admin.html) can share it without the rest of the app. Each
// throws an Error whose message is what to tell the admin.
import {
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  startAuthentication,
  startRegistration,
} from '@simplewebauthn/browser';

/** The server's words for any refused passkey, and ours when the browser's passkey step fails or is cancelled. */
export const DIDNT_WORK = "That passkey didn't work. Try again.";
/** The name a passkey gets when none is typed (as the server's). */
export const DEFAULT_LABEL = 'This device';
const OFFLINE = 'Could not reach the shop server. Check the connection and try again.';

type Send = (url: string, init: RequestInit) => Promise<Response>;

/** POST `body` as JSON -> the reply's JSON (undefined when none); a refusal throws with the server's `error`. */
async function post(send: Send, url: string, body: unknown = {}): Promise<unknown> {
  let res: Response;
  try {
    res = await send(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'same-origin',
    });
  } catch {
    throw new Error(OFFLINE);
  }
  const data = (await res.json().catch(() => undefined)) as { error?: unknown } | undefined;
  if (!res.ok) throw new Error(typeof data?.error === 'string' ? data.error : `The server had a problem (${res.status}).`);
  return data;
}

/** The browser's passkey step: its own failure (cancelled, timed out, no passkey) reads as DIDNT_WORK. */
async function browserStep<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch {
    throw new Error(DIDNT_WORK);
  }
}

/** Confirms it's this admin with one of their passkeys: the sensitive actions of the next 15 minutes go through. */
export async function confirmWithPasskey(send: Send = fetch): Promise<void> {
  const optionsJSON = (await post(send, '/api/passkeys/confirm/options')) as PublicKeyCredentialRequestOptionsJSON;
  const response = await browserStep(() => startAuthentication({ optionsJSON }));
  await post(send, '/api/passkeys/confirm', { response });
}

/** Makes a passkey on this device and adds it as `label` (blank: the server's "This device"). */
export async function enrolPasskey(label: string, send: Send = fetch): Promise<void> {
  const optionsJSON = (await post(send, '/api/passkeys/register/options')) as PublicKeyCredentialCreationOptionsJSON;
  const response = await browserStep(() => startRegistration({ optionsJSON }));
  await post(send, '/api/passkeys/register', { response, ...(label.trim() && { label }) });
}
