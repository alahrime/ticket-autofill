// Delete bill, for our own bill: a confirm box (the number, the customer, the total, an optional reason), then
// DELETE /api/own-bills/:no with the ticket's version (fetched when the box opens). The ticket goes back to
// approved and the number is never used again. Every query is fetched again afterwards, whatever the answer.
// One DELETE per tap: a second tap, Cancel and Escape do nothing while it is on its way.
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { ApiError, getUpkeepStatusQueryOptions, type Ticket, type Upkeep, useDeleteOwnBill, useGetTicket } from '@shop/api-client';
import { errorText, money } from '../lib/format';

type Props = {
  no: string;
  ticketId: number;
  customer: string;
  /** The bill's total; left out of the box when unknown. */
  total?: number;
  /** The bill is deleted (by this box). */
  onDeleted?(no: string): void;
  /** The bill was gone already (404 with own billing still on: deleted on another device). */
  onGone(): void;
};

/** The reason field's limit, as the server's (it trims first). */
const REASON_MAX = 200;

function ConfirmBox({ no, ticketId, customer, total, onCancel, onDone }: Omit<Props, 'onDeleted' | 'onGone'> & {
  onCancel(): void;
  /** off: a 404 because own billing is off now (the upkeep status, fetched again, says so). */
  onDone(result: 'deleted' | 'gone' | 'off'): void;
}) {
  const titleId = useId();
  const reasonId = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  const client = useQueryClient();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  // the DELETE on its way: a ref, since isPending (and any state) only shows on the next render, and a quick
  // second tap would send it again
  const inFlight = useRef(false);
  const [sending, setSending] = useState(false);
  const ticket = useGetTicket(ticketId);
  const version = (ticket.data?.data as Ticket | undefined)?.version;
  const del = useDeleteOwnBill({ mutation: { onSettled: () => client.invalidateQueries() } });

  useEffect(() => cancel.current?.focus(), []);
  useEffect(() => {
    // Escape is Cancel, but never mid-delete
    const keys = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !inFlight.current) onCancel();
    };
    document.addEventListener('keydown', keys);
    return () => document.removeEventListener('keydown', keys);
  }, [onCancel]);

  /** Own billing as the server says now (false when it can't tell: then don't claim the bill was deleted). */
  const ownBillingOn = async (): Promise<boolean> => {
    try {
      const r = await client.fetchQuery({ ...getUpkeepStatusQueryOptions(), staleTime: 0 });
      return (r.data as Upkeep).ownBilling === true;
    } catch {
      return false;
    }
  };

  const send = async (): Promise<void> => {
    if (version === undefined || inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setError(null);
    const why = reason.trim();
    try {
      await del.mutateAsync({ no, data: why ? { version, reason: why } : { version } });
      onDone('deleted');
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) onDone((await ownBillingOn()) ? 'gone' : 'off');
      else setError(errorText(e));
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  const shownError = error ?? (ticket.isError ? errorText(ticket.error) : null);
  return (
    <div className="confirm" role="alertdialog" aria-labelledby={titleId}>
      <h3 id={titleId}>Delete bill #{no}?</h3>
      <p>
        {customer}
        {total === undefined ? '' : `, ${money(total)}`}. The bill is removed from the records and its number is never
        used again. The ticket goes back to Approved, with its lines and deposits.
      </p>
      <label htmlFor={reasonId}>Reason (optional)</label>
      <input
        id={reasonId}
        maxLength={REASON_MAX}
        autoComplete="off"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.preventDefault(); // Delete needs its own tap
        }}
      />
      {shownError && (
        <p className="error" role="alert">
          {shownError}
        </p>
      )}
      <div className="actions">
        <button type="button" className="danger" disabled={version === undefined || ticket.isFetching || sending} onClick={() => void send()}>
          Delete
        </button>
        <button type="button" ref={cancel} disabled={sending} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

export function DeleteBill({ onDeleted, onGone, ...bill }: Props) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const close = (): void => {
    setOpen(false);
    opener.current?.focus();
  };
  return (
    <>
      <button type="button" className="danger" ref={opener} aria-expanded={open} onClick={() => setOpen(true)}>
        Delete bill
      </button>
      {open && (
        <ConfirmBox
          {...bill}
          onCancel={close}
          onDone={(result) => {
            setOpen(false);
            if (result === 'deleted') onDeleted?.(bill.no);
            else if (result === 'gone') onGone();
          }}
        />
      )}
    </>
  );
}
