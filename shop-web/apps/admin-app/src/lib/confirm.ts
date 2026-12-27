// The admin app's fetch (every generated hook's, through sendThrough, and the file uploads'): a sensitive action
// answered 401 `confirm` asks for the passkey (ConfirmPasskey's dialog) and, once confirmed, is sent again, once;
// a 403 `enrol` (an admin with no passkey) goes to /passkey. Any other reply is the caller's, as fetch gave it.

/** Asks the admin to confirm with their passkey -> true once confirmed, false if they cancelled. */
export type Asker = () => Promise<boolean>;

let asker: Asker | null = null;

/** `ask` answers every confirmation from now on (ConfirmPasskey, while it is on the page) -> undoes that. */
export function askWith(ask: Asker): () => void {
  asker = ask;
  return () => {
    if (asker === ask) asker = null;
  };
}

/** The reply's `error`, read from a copy (the caller still reads the reply itself). */
async function errorOf(res: Response): Promise<unknown> {
  try {
    return ((await res.clone().json()) as { error?: unknown } | null)?.error;
  } catch {
    return undefined;
  }
}

export const ENROL_PAGE = '/passkey';

/** fetch, with the passkey's confirmation when the server asks for one (the request sent again once). */
export async function confirmedFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(input, init);
  if (res.status !== 401 && res.status !== 403) return res;
  const error = await errorOf(res);
  if (res.status === 403 && error === 'enrol') {
    window.location.assign(ENROL_PAGE);
    return res;
  }
  if (res.status !== 401 || error !== 'confirm' || !asker || !(await asker())) return res;
  return fetch(input, init);
}
