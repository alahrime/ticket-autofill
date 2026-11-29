// Delete bill, for our own bill: a confirm box (the number, the customer, the total, an optional reason), then
// DELETE /api/own-bills/:no with the ticket's version (fetched when the box opens). The ticket goes back to
// approved and the number is never used again. Every query is fetched again afterwards, whatever the answer.
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { ApiError, type Ticket, useDeleteOwnBill, useGetTicket } from '@shop/api-client';
import { errorText, money } from '../lib/format';

type Props = {
  no: string;
  ticketId: number;
  customer: string;
  total: number;
  /** The bill is deleted (by this box). */
  onDeleted?(no: string): void;
  /** The bill was gone already (404: deleted on another device). */
  onGone(): void;
};

/** The reason field's limit, as the server's (it trims first). */
const REASON_MAX = 200;

function ConfirmBox({ no, ticketId, customer, total, onCancel, onDone }: Omit<Props, 'onDeleted' | 'onGone'> & {
  onCancel(): void;
  onDone(result: 'deleted' | 'gone'): void;
}) {
  const titleId = useId();
  const reasonId = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  const client = useQueryClient();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const ticket = useGetTicket(ticketId);
  const version = (ticket.data?.data as Ticket | undefined)?.version;
  const del = useDeleteOwnBill({ mutation: { onSettled: () => client.invalidateQueries() } });

  useEffect(() => cancel.current?.focus(), []);
  useEffect(() => {
    // Escape is Cancel
    const keys = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onCancel();
    };
    document.addEventListener('keydown', keys);
    return () => document.removeEventListener('keydown', keys);
  }, [onCancel]);

  const send = async (): Promise<void> => {
    if (version === undefined) return;
    setError(null);
    const why = reason.trim();
    try {
      await del.mutateAsync({ no, data: why ? { version, reason: why } : { version } });
      onDone('deleted');
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) onDone('gone');
      else setError(errorText(e));
    }
  };

  return (
    <div className="confirm" role="alertdialog" aria-labelledby={titleId}>
      <h3 id={titleId}>Delete bill #{no}?</h3>
      <p>
        {customer}, {money(total)}. The bill is removed from the records and its number is never used again. The ticket
        goes back to Approved, with its lines and deposits.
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
      {(error ?? (ticket.isError ? errorText(ticket.error) : null)) && (
        <p className="error" role="alert">
          {error ?? errorText(ticket.error)}
        </p>
      )}
      <div className="actions">
        <button type="button" className="danger" disabled={version === undefined || ticket.isFetching || del.isPending} onClick={() => void send()}>
          Delete
        </button>
        <button type="button" ref={cancel} onClick={onCancel}>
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
            else onGone();
          }}
        />
      )}
    </>
  );
}
