// /passkey: an admin's passkeys. With none yet (their first sign-in) this is the only page they can reach: they name
// a passkey for this device and make it, then go on to the board. With some, it lists them and adds another (after a
// passkey confirmation, which the server asks for).
import { useId, useState } from 'react';
import { type PasskeyListPasskeysItem, useListPasskeys } from '@shop/api-client';
import { confirmedFetch } from '../lib/confirm';
import { errorText, when } from '../lib/format';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import { DEFAULT_LABEL, enrolPasskey } from './passkey';

/** As the server's limit. */
const LABEL_MAX = 40;

function AddPasskey({ first, onAdded }: { first: boolean; onAdded(): void }) {
  const id = useId();
  const [label, setLabel] = useState(DEFAULT_LABEL);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const add = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await enrolPasskey(label, confirmedFetch);
      onAdded();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
    >
      <div className="field">
        <label htmlFor={id}>Name for this passkey</label>
        <input id={id} value={label} maxLength={LABEL_MAX} autoComplete="off" onChange={(e) => setLabel(e.target.value)} />
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="primary" disabled={busy}>
        {first ? 'Add passkey' : 'Add another passkey'}
      </button>
    </form>
  );
}

function PasskeyList({ keys }: { keys: PasskeyListPasskeysItem[] }) {
  return (
    <ul className="passkeys">
      {keys.map((k) => (
        <li key={`${k.created} ${k.label}`}>
          <strong>{k.label}</strong> — added {when(k.created)}
          {k.lastUsed ? `, last used ${when(k.lastUsed)}` : ''}
        </li>
      ))}
    </ul>
  );
}

export function EnrolPasskey() {
  const list = useListPasskeys();
  const keys = list.data?.status === 200 ? list.data.data.passkeys : undefined;
  const first = keys !== undefined && keys.length === 0;
  const [added, setAdded] = useState(false);
  const title = keys === undefined ? 'Passkeys' : first ? 'Set up your passkey' : 'Your passkeys';
  useDocumentTitle(title);

  return (
    <main>
      <h1>{title}</h1>
      {list.isError && (
        <p className="error" role="alert">
          {errorText(list.error)}
        </p>
      )}
      {first && (
        <>
          <p>
            Before you start, add a passkey on this device: your fingerprint, face or screen lock. You&apos;ll use it to
            confirm changes to the shop&apos;s settings, its parts list and its bills.
          </p>
          <AddPasskey first onAdded={() => window.location.assign('/admin')} />
        </>
      )}
      {keys && keys.length > 0 && (
        <>
          <PasskeyList keys={keys} />
          {added && <p role="status">Passkey added.</p>}
          <AddPasskey
            first={false}
            onAdded={() => {
              setAdded(true);
              void list.refetch();
            }}
          />
          <p>
            <a href="/admin">Back to board</a>
          </p>
        </>
      )}
      <form method="post" action="/logout">
        <button type="submit">Sign out</button>
      </form>
    </main>
  );
}
