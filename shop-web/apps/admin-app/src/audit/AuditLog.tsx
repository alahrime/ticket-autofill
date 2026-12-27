// /audit (Menu → "Audit log"): every sign-in and change in this shop, newest first, 50 a page ("Older" adds the next
// page), each with when (the shop's local time, as the server wrote it), who, and what in words ("Approved bill
// 1000123"). Reading it needs a passkey confirmation (the server asks; ConfirmPasskey answers). Members are named from
// the People list; an entry never holds a customer's details or an email.
import { useQueries } from '@tanstack/react-query';
import { useState } from 'react';
import { type AuditEntry, type AuditPage, getListAuditQueryOptions, type PeopleList, useListPeople } from '@shop/api-client';
import { errorText, when } from '../lib/format';

export const PAGE = 50;

/** `kind#<id>` -> the id, or '' when the target isn't one. */
const idIn = (target: string, kind: string): string => (target.startsWith(`${kind}#`) ? target.slice(kind.length + 1) : '');

const list = (fields: unknown): string => String(fields ?? '').split(',').filter(Boolean).join(', ');

/** An entry's action in words; `names`: member id -> name. */
export function describe(e: AuditEntry, names: ReadonlyMap<number, string>): string {
  const d = e.detail;
  const ticket = `ticket ${idIn(e.target, 'ticket')}`;
  const bill = `bill ${idIn(e.target, 'bill')}`;
  const who = names.get(Number(idIn(e.target, 'membership'))) ?? 'someone';
  const role = d['role'] === 'admin' ? 'an admin' : 'a technician';
  const n = Number(d['count'] ?? 0);
  switch (e.action) {
    case 'signin.ok':
      return 'Signed in';
    case 'signout':
      return 'Signed out';
    case 'invite.create':
      return `Invited someone as ${role}`;
    case 'invite.withdraw':
      return 'Withdrew an invite';
    case 'member.remove':
      return `Removed ${who}`;
    case 'member.role':
      return `Made ${who} ${role}`;
    case 'passkey.add':
      return 'Added a passkey';
    case 'passkey.confirm':
      return 'Confirmed with a passkey';
    case 'passkey.refused':
      return 'A passkey was refused';
    case 'passkey.reset':
      return `Reset ${who}'s passkeys`;
    case 'ticket.create':
      return `Created ${ticket}`;
    case 'ticket.change':
      return list(d['fields']) ? `Changed ${ticket}: ${list(d['fields'])}` : `Changed ${ticket}`;
    case 'ticket.delete':
      return `Deleted ${ticket}`;
    case 'ticket.restore':
      return `Restored ${ticket}`;
    case 'deposit.add':
      return n > 1 ? `Added ${n} deposits to ${ticket}` : `Added a deposit to ${ticket}`;
    case 'deposit.change':
      return `Changed the deposits on ${ticket}`;
    case 'bill.approve':
      return `Approved ${bill}`;
    case 'bill.fix':
      return `Fixed ${bill}`;
    case 'bill.delete':
      return `Deleted ${bill}`;
    case 'settings.change':
      return list(d['keys']) ? `Changed the shop settings: ${list(d['keys'])}` : 'Changed the shop settings';
    case 'logo.change':
      return d['bytes'] ? 'Changed the logo' : 'Removed the logo';
    case 'catalog.upload':
      return `Uploaded the parts list (${n} ${n === 1 ? 'part' : 'parts'})`;
    default:
      return e.action;
  }
}

export function AuditLog() {
  // each page's `before`: the last id of the page above it (none for the newest)
  const [befores, setBefores] = useState<Array<string | undefined>>([undefined]);
  const pages = useQueries({
    queries: befores.map((before) => getListAuditQueryOptions({ ...(before && { before }), limit: String(PAGE) }, { query: { staleTime: 0 } })),
  });
  const people = useListPeople({ query: { staleTime: 0 } });
  const names = new Map(((people.data?.data as PeopleList | undefined)?.members ?? []).map((m) => [m.id, m.name]));
  const loaded = pages.map((p) => (p.data?.data as AuditPage | undefined)?.entries);
  const entries = loaded.flatMap((e) => e ?? []);
  const last = loaded[loaded.length - 1];
  const error = pages.find((p) => p.error)?.error;
  return (
    <div className="audit">
      <p>Every sign-in and change in this shop, newest first. Times are the shop&apos;s.</p>
      {error && (
        <p className="error" role="alert">
          {errorText(error)}
        </p>
      )}
      {!error && last === undefined && <p role="status">Loading…</p>}
      {loaded[0]?.length === 0 && <p role="status">Nothing yet.</p>}
      {entries.length > 0 && (
        <div className="table-wrap">
          <table aria-label="Audit log">
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">Who</th>
                <th scope="col">What</th>
                <th scope="col">From</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.id}>
                  <td data-label="When">{when(e.at)}</td>
                  <td data-label="Who">{e.actor === 'cli' ? 'Command line' : e.actor}</td>
                  <td data-label="What">{describe(e, names)}</td>
                  <td data-label="From">{e.ip}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {last?.length === PAGE && (
        <button type="button" onClick={() => setBefores([...befores, String(last[PAGE - 1]?.id)])}>
          Older
        </button>
      )}
    </div>
  );
}
