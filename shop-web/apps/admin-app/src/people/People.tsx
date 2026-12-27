// /people (Menu → "People"): who can sign in to this shop. Invite someone by their Google email (Admin, or Technician
// once technicians can sign in), and for each member their role and how many passkeys they have, with Make admin /
// Make technician, Reset passkeys and Remove; the live invites, each with Withdraw. Every change asks "Are you sure?"
// with the person's name first, and needs a passkey confirmation (the server asks; ConfirmPasskey answers). Removing
// someone, changing their role or resetting their passkeys signs them out at once.
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import {
  getListPeopleQueryKey,
  type Invite,
  type Me,
  type PeopleList,
  type PeopleListMembersItem as Member,
  type Role,
  useGetMe,
  useInvitePerson,
  useListPeople,
  useRemovePerson,
  useResetPasskeys,
  useSetPersonRole,
  useWithdrawInvite,
} from '@shop/api-client';
import { errorText, when } from '../lib/format';

export const NO_TECHS = "Technicians don't sign in yet.";

export const roleName = (r: Role): string => (r === 'admin' ? 'Admin' : 'Technician');

type Said = { ok: string } | { error: string } | null;

/** A change waiting for "Are you sure?": what it does, in words, and the button that does it. */
type Asking = { text: string; yes: string; run(): Promise<unknown>; done: string };

function Message({ said }: { said: Said }) {
  if (!said) return null;
  return 'ok' in said ? (
    <p className="notice" role="status">
      {said.ok}
    </p>
  ) : (
    <p className="error" role="alert">
      {said.error}
    </p>
  );
}

/** "Are you sure?", with what will happen; Escape or Cancel leaves everything as it was. */
function Sure({ asking, busy, onCancel, onYes }: { asking: Asking; busy: boolean; onCancel(): void; onYes(): void }) {
  const titleId = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), [asking]);
  useEffect(() => {
    const keys = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !busy) onCancel();
    };
    document.addEventListener('keydown', keys);
    return () => document.removeEventListener('keydown', keys);
  }, [busy, onCancel]);
  return (
    <div className="confirm" role="alertdialog" aria-labelledby={titleId}>
      <h3 id={titleId}>Are you sure?</h3>
      <p>{asking.text}</p>
      <div className="actions">
        <button type="button" className="danger" disabled={busy} onClick={onYes}>
          {asking.yes}
        </button>
        <button type="button" ref={cancel} disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function InviteForm({ techSignIn, onSaid }: { techSignIn: boolean; onSaid(s: Said): void }) {
  const emailId = useId();
  const roleId = useId();
  const hintId = useId();
  const client = useQueryClient();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('admin');
  const invite = useInvitePerson();
  const send = async (): Promise<void> => {
    if (invite.isPending) return;
    onSaid(null);
    try {
      const made = (await invite.mutateAsync({ data: { email, role } })).data as Invite;
      setEmail('');
      onSaid({ ok: `Invited ${made.email} as ${roleName(made.role)}. The invite lasts 7 days.` });
    } catch (e) {
      onSaid({ error: errorText(e) });
    } finally {
      void client.invalidateQueries({ queryKey: getListPeopleQueryKey() });
    }
  };
  return (
    <form
      className="invite"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <div className="field">
        <label htmlFor={emailId}>Their Google email</label>
        <input id={emailId} type="email" required maxLength={254} autoComplete="off" spellCheck={false} value={email} onChange={(e) => setEmail(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={roleId}>Role</label>
        <select id={roleId} value={role} aria-describedby={techSignIn ? undefined : hintId} onChange={(e) => setRole(e.target.value as Role)}>
          <option value="admin">Admin</option>
          <option value="mechanic" disabled={!techSignIn}>
            Technician
          </option>
        </select>
        {!techSignIn && (
          <p className="hint" id={hintId}>
            {NO_TECHS}
          </p>
        )}
      </div>
      <button type="submit" className="primary" disabled={invite.isPending}>
        Invite
      </button>
    </form>
  );
}

export function People() {
  const q = useListPeople({ query: { staleTime: 0, refetchOnMount: 'always' } });
  const me = useGetMe({ query: { staleTime: Infinity, gcTime: Infinity } });
  const myId = (me.data?.data as Me | undefined)?.id;
  const list = q.data?.data as PeopleList | undefined;
  const client = useQueryClient();
  const [said, setSaid] = useState<Said>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [busy, setBusy] = useState(false);
  const remove = useRemovePerson();
  const setRole = useSetPersonRole();
  const reset = useResetPasskeys();
  const withdraw = useWithdrawInvite();

  const yes = async (): Promise<void> => {
    if (!asking || busy) return;
    setBusy(true);
    try {
      await asking.run();
      setSaid({ ok: asking.done });
    } catch (e) {
      setSaid({ error: errorText(e) });
    } finally {
      setBusy(false);
      setAsking(null);
      void client.invalidateQueries({ queryKey: getListPeopleQueryKey() });
    }
  };
  const ask = (a: Asking): void => {
    setSaid(null);
    setAsking(a);
  };

  if (!list)
    return q.error ? (
      <p className="error" role="alert">
        {errorText(q.error)}
      </p>
    ) : (
      <p role="status">Loading…</p>
    );

  const members = list.members.filter((m) => m.active);
  const other = (m: Member): Role => (m.role === 'admin' ? 'mechanic' : 'admin');
  return (
    <div className="people">
      <p>Who can sign in to this shop, with Continue with Google. Someone you remove, or whose role or passkeys you change, is signed out at once.</p>
      <h2>Invite someone</h2>
      <InviteForm techSignIn={list.techSignIn} onSaid={setSaid} />
      <Message said={said} />
      {asking && <Sure asking={asking} busy={busy} onCancel={() => setAsking(null)} onYes={() => void yes()} />}

      <h2>Members</h2>
      <div className="table-wrap">
        <table aria-label="Members">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Email</th>
              <th scope="col">Role</th>
              <th scope="col">Passkeys</th>
              <th scope="col">
                <span className="sr-only">Changes</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {members.map((m) => (
              <tr key={m.id}>
                <td data-label="Name">
                  {m.name}
                  {m.id === myId && <span className="you"> (you)</span>}
                </td>
                <td data-label="Email">{m.email}</td>
                <td data-label="Role">{roleName(m.role)}</td>
                <td data-label="Passkeys">{m.passkeys}</td>
                <td className="row-actions">
                  <button
                    type="button"
                    disabled={other(m) === 'mechanic' && !list.techSignIn}
                    title={other(m) === 'mechanic' && !list.techSignIn ? NO_TECHS : undefined}
                    onClick={() =>
                      ask({
                        text: `Make ${m.name} ${other(m) === 'admin' ? 'an admin' : 'a technician'}? They are signed out at once.`,
                        yes: other(m) === 'admin' ? 'Make admin' : 'Make technician',
                        run: () => setRole.mutateAsync({ id: m.id, data: { role: other(m) } }),
                        done: `${m.name} is ${other(m) === 'admin' ? 'an admin' : 'a technician'} now.`,
                      })
                    }
                  >
                    {other(m) === 'admin' ? 'Make admin' : 'Make technician'}
                  </button>
                  <button
                    type="button"
                    disabled={m.passkeys === 0}
                    onClick={() =>
                      ask({
                        text: `Reset ${m.name}'s passkeys? They are signed out at once and set up a passkey again at their next sign-in.`,
                        yes: 'Reset passkeys',
                        run: () => reset.mutateAsync({ id: m.id }),
                        done: `${m.name}'s passkeys are reset.`,
                      })
                    }
                  >
                    Reset passkeys
                  </button>
                  <button
                    type="button"
                    className="danger"
                    onClick={() =>
                      ask({
                        text: `Remove ${m.name} from the shop? They are signed out at once and can't sign in again unless invited.`,
                        yes: 'Remove',
                        run: () => remove.mutateAsync({ id: m.id }),
                        done: `Removed ${m.name}.`,
                      })
                    }
                  >
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Invites</h2>
      {list.invites.length === 0 ? (
        <p>No invites waiting.</p>
      ) : (
        <div className="table-wrap">
          <table aria-label="Invites">
            <thead>
              <tr>
                <th scope="col">Email</th>
                <th scope="col">Role</th>
                <th scope="col">Lasts until</th>
                <th scope="col">
                  <span className="sr-only">Changes</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.invites.map((i) => (
                <tr key={i.id}>
                  <td data-label="Email">{i.email}</td>
                  <td data-label="Role">{roleName(i.role)}</td>
                  <td data-label="Lasts until">{when(i.expires)}</td>
                  <td className="row-actions">
                    <button
                      type="button"
                      onClick={() =>
                        ask({
                          text: `Withdraw the invite for ${i.email}? They can't join with it then.`,
                          yes: 'Withdraw',
                          run: () => withdraw.mutateAsync({ id: i.id }),
                          done: `Withdrew the invite for ${i.email}.`,
                        })
                      }
                    >
                      Withdraw
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
