// The passkey confirmation a sensitive action needs: on the page once (App), it answers lib/confirm.ts's asks. A
// request answered 401 `confirm` opens it; "Use passkey" confirms (and the request is sent again), Cancel or
// Escape closes it and the request fails as it was answered, the page left as it was. Requests asking at the
// same time share one confirmation.
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { askWith } from '../lib/confirm';
import { confirmWithPasskey } from './passkey';

export function ConfirmPasskey() {
  const titleId = useId();
  const use = useRef<HTMLButtonElement>(null);
  // the asks waiting on the open dialog: each is told how it went
  const waiting = useRef<Array<(ok: boolean) => void>>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(
    () =>
      askWith(
        () =>
          new Promise<boolean>((done) => {
            waiting.current.push(done);
            setOpen(true);
          }),
      ),
    [],
  );

  const close = useCallback((ok: boolean): void => {
    for (const done of waiting.current.splice(0)) done(ok);
    setOpen(false);
    setError(null);
  }, []);

  useEffect(() => {
    if (!open) return;
    use.current?.focus();
    const keys = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !busy) close(false);
    };
    document.addEventListener('keydown', keys);
    return () => document.removeEventListener('keydown', keys);
  }, [open, busy, close]);

  const confirm = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await confirmWithPasskey();
      close(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!open) return null;
  return (
    <div className="confirm passkey-confirm" role="alertdialog" aria-modal="true" aria-labelledby={titleId}>
      <h2 id={titleId}>Confirm it&apos;s you</h2>
      <p>This change needs your passkey. You won&apos;t be asked again for 15 minutes.</p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="button" className="primary" ref={use} disabled={busy} onClick={() => void confirm()}>
          Use passkey
        </button>
        <button type="button" disabled={busy} onClick={() => close(false)}>
          Cancel
        </button>
      </div>
    </div>
  );
}
