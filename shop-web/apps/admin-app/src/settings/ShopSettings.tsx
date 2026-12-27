// /settings (Menu → "Shop settings"): what this shop's bills and desk say. The bill header, the logo, technicians
// with no account, the storage notice and Oil Change's lines are the admin's, saved together with the version read
// (409: someone else saved first; their settings are shown, nothing is lost silently). The logo and the parts list
// are files, sent on their own as soon as one is picked (a raw fetch: the generated client sends JSON only). The tax
// and supplies rule and the first invoice number are Myopic support's: shown, never edited here.
import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useId, useState } from 'react';
import {
  ApiError,
  getGetMeQueryKey,
  getGetSettingsQueryKey,
  type OilLine,
  type SettingsConflict,
  type SettingsEdit,
  type ShopSettings as Settings,
  type TaxRule,
  useGetSettings,
  useRemoveLogo,
  useSaveSettings,
} from '@shop/api-client';
import { confirmedFetch } from '../lib/confirm';
import { errorText, money } from '../lib/format';

/** As the server's limits (settings/check.ts). */
const ADDRESS_LINES = 5;
const TEXT_MAX = 80;
const NOTICE_MAX = 300;
const OIL_LINES_MAX = 10;
const OIL_DESC_MAX = 60;

const CONFLICT = 'Someone else saved these settings. Showing theirs now; make your changes again.';

/** 600 basis points -> 6%. */
const pct = (bp: number): string => `${bp / 100}%`;
/** a, b and c. */
const and = (xs: string[]): string => (xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/** The rule in words: "Tax 6% on parts and supplies; labor not taxed. Supplies 5% of parts and labor, at most $20.00." */
export function ruleText(r: TaxRule): string {
  const supplied = r.suppliesBp > 0; // no supplies: they are neither taxed nor untaxed
  const taxed = ['parts', ...(r.taxLabor ? ['labor'] : []), ...(supplied && r.taxSupplies ? ['supplies'] : [])];
  const untaxed = [...(r.taxLabor ? [] : ['labor']), ...(supplied && !r.taxSupplies ? ['supplies'] : [])];
  const tax = r.taxRateBp === 0 ? 'No sales tax.' : `Tax ${pct(r.taxRateBp)} on ${and(taxed)}${untaxed.length ? `; ${and(untaxed)} not taxed` : ''}.`;
  const cap = r.suppliesCapCents === null ? '' : `, at most ${money(r.suppliesCapCents / 100)}`;
  const supplies = r.suppliesBp === 0 ? 'No shop supplies.' : `Supplies ${pct(r.suppliesBp)} of parts and labor${cap}.`;
  return `${tax} ${supplies}`;
}

/** One Oil Change line as typed: numbers still text. */
type OilRow = { kind: OilLine['kind']; desc: string; qty: string; price: string; labor: string };
/** The form as typed. */
type Form = { name: string; address: string[]; phone: string; hours: string; techs: string; notice: string; oil: OilRow[] };

const dollars = (n: number | null): string => (n === null ? '' : n.toFixed(2));

function formOf(s: Settings): Form {
  return {
    name: s.name,
    address: Array.from({ length: ADDRESS_LINES }, (_, i) => s.address[i] ?? ''),
    phone: s.phone,
    hours: s.hours,
    techs: s.technicianNames.join('\n'),
    notice: s.billNotice,
    oil: s.oilChange.map((l) => ({ kind: l.kind, desc: l.desc, qty: String(l.qty), price: dollars(l.price), labor: dollars(l.labor) })),
  };
}

/** Typed dollars -> a number, null when blank; undefined when it isn't dollars and cents. */
function amount(t: string): number | null | undefined {
  const v = t.trim().replace(/^\$/, '');
  if (v === '') return null;
  return /^\d{1,5}(\.\d{1,2})?$/.test(v) ? Number(v) : undefined;
}

/** The form as the server takes it, or what is wrong with it (the server checks the rest, naming the field). */
function editOf(f: Form, version: number): SettingsEdit | string {
  const oilChange: OilLine[] = [];
  for (const [i, r] of f.oil.entries()) {
    const at = `Oil Change line ${i + 1}`;
    if (!/^\d{1,3}$/.test(r.qty.trim()) || Number(r.qty) < 1) return `${at}: the qty must be a whole number from 1 to 999.`;
    const price = amount(r.price);
    const labor = amount(r.labor);
    if (price === undefined) return `${at}: the price must be dollars and cents, or blank.`;
    if (labor === undefined) return `${at}: the labor must be dollars and cents, or blank.`;
    oilChange.push({ kind: r.kind, desc: r.desc.trim(), qty: Number(r.qty), price, labor });
  }
  return {
    name: f.name,
    address: f.address.filter((l) => l.trim() !== ''),
    phone: f.phone,
    hours: f.hours,
    technicianNames: f.techs
      .split('\n')
      .map((n) => n.trim())
      .filter((n) => n !== ''),
    billNotice: f.notice,
    oilChange,
    version,
  };
}

type Said = { ok: string } | { error: string } | null;

/** A section of the page: its heading names it. */
function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="settings-section" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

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

/** A text box with its label. */
function Text(props: { label: string; value: string; max: number; onChange(v: string): void; caps?: boolean }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{props.label}</label>
      <input
        id={id}
        value={props.value}
        maxLength={props.max}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => props.onChange(props.caps ? e.target.value.toUpperCase() : e.target.value)}
      />
    </div>
  );
}

/** A file sent as it is (PUT, its own Content-Type) -> the reply's JSON (undefined for a 204), else ApiError. */
async function sendFile(url: string, file: File, type: string): Promise<unknown> {
  const res = await confirmedFetch(url, { method: 'PUT', headers: { 'Content-Type': type }, body: file, credentials: 'same-origin' });
  const text = res.status === 204 ? '' : await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = undefined;
  }
  if (!res.ok) throw new ApiError(res.status, data as { error?: string } | undefined);
  return data;
}

function OilLines({ rows, onChange }: { rows: OilRow[]; onChange(rows: OilRow[]): void }) {
  const set = (i: number, patch: Partial<OilRow>): void => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <>
      <p>What the desk&apos;s Oil Change button adds to a ticket. Leave a price or labor blank to type it on the ticket.</p>
      {rows.length === 0 ? (
        <p className="empty">No Oil Change lines: the desk shows no Oil Change button.</p>
      ) : (
        <div className="table-wrap">
          <table className="oil-lines">
            <thead>
              <tr>
                <th scope="col">Kind</th>
                <th scope="col">Description</th>
                <th scope="col" className="num">
                  Qty
                </th>
                <th scope="col" className="num">
                  Price
                </th>
                <th scope="col" className="num">
                  Labor
                </th>
                <th scope="col">
                  <span className="sr-only">Remove</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                const n = `Oil Change line ${i + 1}`;
                return (
                  <tr key={i}>
                    <td>
                      <select aria-label={`${n} kind`} value={r.kind} onChange={(e) => set(i, { kind: e.target.value as OilRow['kind'] })}>
                        <option value="labor">Labor</option>
                        <option value="part">Part</option>
                      </select>
                    </td>
                    <td>
                      <input
                        aria-label={`${n} description`}
                        value={r.desc}
                        maxLength={OIL_DESC_MAX}
                        autoComplete="off"
                        autoCapitalize="characters"
                        spellCheck={false}
                        onChange={(e) => set(i, { desc: e.target.value.toUpperCase() })}
                      />
                    </td>
                    <td>
                      <input aria-label={`${n} qty`} className="num" inputMode="numeric" value={r.qty} maxLength={3} onChange={(e) => set(i, { qty: e.target.value })} />
                    </td>
                    <td>
                      <input aria-label={`${n} price`} className="num" inputMode="decimal" value={r.price} maxLength={9} onChange={(e) => set(i, { price: e.target.value })} />
                    </td>
                    <td>
                      <input aria-label={`${n} labor`} className="num" inputMode="decimal" value={r.labor} maxLength={9} onChange={(e) => set(i, { labor: e.target.value })} />
                    </td>
                    <td>
                      <button type="button" aria-label={`Remove ${n}`} onClick={() => onChange(rows.filter((_, j) => j !== i))}>
                        Remove
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <button
        type="button"
        disabled={rows.length >= OIL_LINES_MAX}
        onClick={() => onChange([...rows, { kind: 'part', desc: '', qty: '1', price: '', labor: '' }])}
      >
        Add an Oil Change line
      </button>
    </>
  );
}

/** `has` follows the page's settings (as loaded, saved, or reloaded after a 409); `setHas` after an upload or removal. */
function Logo({ has, setHas }: { has: boolean; setHas(has: boolean): void }) {
  const id = useId();
  const [shown, setShown] = useState(0); // the preview's ?v=: a new one after each upload
  const [said, setSaid] = useState<Said>(null);
  const [busy, setBusy] = useState(false);
  const remove = useRemoveLogo();
  const upload = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    setBusy(true);
    setSaid(null);
    try {
      await sendFile('/api/settings/logo', file, file.type || 'application/octet-stream');
      setHas(true);
      setShown((n) => n + 1);
      setSaid({ ok: 'Logo saved.' });
    } catch (e) {
      setSaid({ error: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  const drop = async (): Promise<void> => {
    setBusy(true);
    setSaid(null);
    try {
      await remove.mutateAsync();
      setHas(false);
      setSaid({ ok: 'Logo removed.' });
    } catch (e) {
      setSaid({ error: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <p>Printed at the top of every bill. A PNG, JPEG or SVG image, at most 256 KiB.</p>
      {has ? <img className="logo-preview" src={`/shop-logo?v=${shown}`} alt="The shop logo" /> : <p className="empty">No logo.</p>}
      <div className="field">
        <label htmlFor={id}>Upload a logo</label>
        <input
          id={id}
          type="file"
          accept="image/png,image/jpeg,image/svg+xml"
          disabled={busy}
          onChange={(e) => {
            void upload(e.target.files?.[0]);
            e.target.value = ''; // the same file can be picked again
          }}
        />
      </div>
      {has && (
        <button type="button" disabled={busy} onClick={() => void drop()}>
          Remove the logo
        </button>
      )}
      <Message said={said} />
    </>
  );
}

function PartsList() {
  const id = useId();
  const [said, setSaid] = useState<Said>(null);
  const [busy, setBusy] = useState(false);
  const upload = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    setBusy(true);
    setSaid(null);
    try {
      const { count } = (await sendFile('/api/catalog/csv', file, 'text/csv')) as { count: number };
      setSaid({ ok: `Parts list saved: ${count} ${count === 1 ? 'part' : 'parts'}.` });
    } catch (e) {
      setSaid({ error: `${errorText(e)} The parts list is as it was: nothing changed.` });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <p>The parts and prices the desk suggests as you type a line. Upload a whole new list to replace it.</p>
      <p>
        <a className="btn" href="/api/catalog/csv" download="parts.csv">
          Download parts.csv
        </a>
      </p>
      <div className="field">
        <label htmlFor={id}>Upload a parts list (CSV)</label>
        <input
          id={id}
          type="file"
          accept=".csv,text/csv"
          disabled={busy}
          onChange={(e) => {
            void upload(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </div>
      <Message said={said} />
    </>
  );
}

export function ShopSettings() {
  const q = useGetSettings({ query: { staleTime: 0, refetchOnMount: 'always', refetchOnWindowFocus: false } });
  const loaded = q.data?.data as Settings | undefined;
  if (loaded) return <Editor initial={loaded} />;
  return q.error ? (
    <p className="error" role="alert">
      {errorText(q.error)}
    </p>
  ) : (
    <p role="status">Loading…</p>
  );
}

/** The page once the settings have loaded: they fill the form once; a later refetch never overwrites what is typed. */
function Editor({ initial }: { initial: Settings }) {
  const client = useQueryClient();
  const techsId = useId();
  const noticeId = useId();
  // what is shown: the settings loaded, then as saved, or someone else's after a 409
  const [shown, setShown] = useState<Settings>(initial);
  const [form, setForm] = useState<Form>(() => formOf(initial));
  const [said, setSaid] = useState<Said>(null);
  const saveM = useSaveSettings();

  const take = (s: Settings): void => {
    setShown(s);
    setForm(formOf(s));
    client.setQueryData(getGetSettingsQueryKey(), (old: object | undefined) => (old ? { ...old, data: s } : old));
    void client.invalidateQueries({ queryKey: getGetMeQueryKey() }); // the header and tab title name the shop
  };

  const save = async (): Promise<void> => {
    if (saveM.isPending) return;
    const edit = editOf(form, shown.version);
    if (typeof edit === 'string') return setSaid({ error: edit });
    setSaid(null);
    try {
      const r = await saveM.mutateAsync({ data: edit });
      take(r.data as Settings);
      setSaid({ ok: 'Saved.' });
    } catch (e) {
      const current = e instanceof ApiError && e.status === 409 ? (e.data as SettingsConflict | undefined)?.current : undefined;
      if (current) {
        take(current);
        setSaid({ error: CONFLICT });
      } else setSaid({ error: errorText(e) });
    }
  };

  const change = (patch: Partial<Form>): void => setForm({ ...form, ...patch });
  return (
    <div className="settings">
      <p>What this shop&apos;s bills and desk say. Save settings keeps the bill header, technician names, notice and Oil Change lines; a logo or parts list is saved as soon as you pick the file.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Section title="Bill header">
          <p>Printed at the top of every new bill, as typed. Bills already made keep the header they were printed with.</p>
          <Text label="Shop name" value={form.name} max={TEXT_MAX} onChange={(name) => change({ name })} />
          {form.address.map((line, i) => (
            <Text
              key={i}
              label={`Address line ${i + 1}`}
              value={line}
              max={TEXT_MAX}
              onChange={(v) => change({ address: form.address.map((l, j) => (j === i ? v : l)) })}
            />
          ))}
          <Text label="Phone" value={form.phone} max={TEXT_MAX} onChange={(phone) => change({ phone })} />
          <Text label="Hours" value={form.hours} max={TEXT_MAX} onChange={(hours) => change({ hours })} />
        </Section>
        <Section title="Technician names">
          <p>Technicians who don&apos;t sign in, offered on the desk with the technicians who do. One name per line.</p>
          <label htmlFor={techsId} className="sr-only">
            Technician names
          </label>
          <textarea id={techsId} rows={5} value={form.techs} spellCheck={false} onChange={(e) => change({ techs: e.target.value })} />
        </Section>
        <Section title="Storage notice">
          <p>Printed above the signature on every new bill. Leave it blank to print none.</p>
          <label htmlFor={noticeId} className="sr-only">
            Storage notice
          </label>
          <textarea
            id={noticeId}
            rows={3}
            maxLength={NOTICE_MAX}
            value={form.notice}
            onChange={(e) => change({ notice: e.target.value.replace(/[\r\n]+/g, ' ') })}
          />
        </Section>
        <Section title="Oil Change lines">
          <OilLines rows={form.oil} onChange={(oil) => change({ oil })} />
        </Section>
        <div className="actions settings-save">
          <button type="submit" className="primary" disabled={saveM.isPending}>
            Save settings
          </button>
          <Message said={said} />
        </div>
      </form>
      <Section title="Logo">
        <Logo has={shown.hasLogo} setHas={(hasLogo) => setShown((s) => ({ ...s, hasLogo }))} />
      </Section>
      <Section title="Parts list">
        <PartsList />
      </Section>
      <Section title="Tax and supplies">
        <p>{ruleText(shown.rule)}</p>
        <p>Set by Myopic support.</p>
        <p>{`First invoice number: ${shown.firstInvoiceNo}`}</p>
      </Section>
    </div>
  );
}
