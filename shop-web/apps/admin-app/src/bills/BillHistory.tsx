// /bills: the tickets that still need their bill, then every bill and filled ticket searched by invoice number (its
// own search bar, on its own), or by tag, name, phone, VIN and dates, 50 a page. The filters, the page and the open row live in the URL query, so Back,
// reload and a shared link all show the same thing. A row opens beside the table (below it on a phone). At the
// bottom, the notes our deleted bills left (own billing only).
import { keepPreviousData } from '@tanstack/react-query';
import { type FormEvent, useId, useMemo, useState } from 'react';
import {
  type BillRow,
  type ListInvoices200,
  type ListInvoicesParams,
  type OwnBillDeletions,
  useGetDeletedOwnBills,
  useListInvoices,
} from '@shop/api-client';
import { errorText, money, when } from '../lib/format';
import { useQueryState } from '../lib/useQueryState';
import { BillDetail } from './BillDetail';
import { NeedsBill } from './NeedsBill';

type Filter = Exclude<keyof ListInvoicesParams, 'page' | 'invoice' | 'order'>;

const FILTERS: ReadonlyArray<{ name: Filter; label: string; type: 'text' | 'tel' | 'date'; max?: number; note?: string }> = [
  { name: 'tag', label: 'Tag', type: 'text', max: 20 },
  { name: 'name', label: 'Name', type: 'text', max: 80 },
  { name: 'phone', label: 'Phone', type: 'tel', max: 20 },
  { name: 'vin', label: 'VIN', type: 'text', max: 17, note: 'Old bills keep no VIN: this searches our tickets only.' },
  { name: 'from', label: 'From', type: 'date' },
  { name: 'to', label: 'To', type: 'date' },
];
const NAMES = FILTERS.map((f) => f.name);

type Draft = Record<Filter, string>;

const draftOf = (q: URLSearchParams): Draft =>
  Object.fromEntries(NAMES.map((n) => [n, q.get(n) ?? ''])) as Draft;

/** The request's parameters from the URL, in the filters' order, blanks left out. */
function paramsOf(q: URLSearchParams): ListInvoicesParams {
  const p: ListInvoicesParams = {};
  const invoice = q.get('invoice')?.trim();
  if (invoice) p.invoice = invoice;
  for (const n of NAMES) {
    const v = q.get(n)?.trim();
    if (v) p[n] = v;
  }
  if (q.get('order') === 'oldest') p.order = 'oldest';
  const page = q.get('page');
  if (page && /^[1-9]\d{0,5}$/.test(page) && page !== '1') p.page = page;
  return p;
}

function Filters({ query, onSearch }: { query: URLSearchParams; onSearch(d: Draft | null): void }) {
  const id = useId();
  const fromUrl = useMemo(() => draftOf(query), [query]);
  const [draft, setDraft] = useState<Draft>(fromUrl);
  const [seen, setSeen] = useState(fromUrl);
  if (seen !== fromUrl) {
    // the URL changed under the form (Back, Clear): show what it says now
    setSeen(fromUrl);
    setDraft(fromUrl);
  }

  const submit = (e: FormEvent<HTMLFormElement>): void => {
    e.preventDefault();
    onSearch(draft);
  };

  return (
    <form className="filters" role="search" aria-label="Search bills" onSubmit={submit}>
      {FILTERS.map((f) => (
        <div className="field" key={f.name}>
          <label htmlFor={`${id}-${f.name}`}>{f.label}</label>
          <input
            id={`${id}-${f.name}`}
            name={f.name}
            type={f.type}
            maxLength={f.max}
            autoComplete="off"
            spellCheck={false}
            value={draft[f.name]}
            aria-describedby={f.note ? `${id}-${f.name}-note` : undefined}
            onChange={(e) => setDraft((d) => ({ ...d, [f.name]: e.target.value }))}
          />
          {f.note && (
            <small id={`${id}-${f.name}-note`} className="note">
              {f.note}
            </small>
          )}
        </div>
      ))}
      <div className="actions">
        <button type="submit" className="primary">
          Search
        </button>
        <button type="button" onClick={() => onSearch(null)}>
          Clear
        </button>
      </div>
    </form>
  );
}

/** The invoice number search: its own bar. A search here drops the other filters, and theirs drops this one. */
function InvoiceSearch({ query, onFind }: { query: URLSearchParams; onFind(no: string): void }) {
  const id = useId();
  const fromUrl = query.get('invoice') ?? '';
  const [value, setValue] = useState(fromUrl);
  const [seen, setSeen] = useState(fromUrl);
  if (seen !== fromUrl) {
    // the URL changed under the box (Back, Clear): show what it says now
    setSeen(fromUrl);
    setValue(fromUrl);
  }
  const submit = (e: FormEvent<HTMLFormElement>): void => {
    e.preventDefault();
    onFind(value.trim());
  };
  return (
    <form className="invoice-search" role="search" aria-label="Find a bill by invoice number" onSubmit={submit}>
      <label htmlFor={id}>Invoice #</label>
      <input
        id={id}
        name="invoice"
        type="search"
        inputMode="numeric"
        maxLength={20}
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <button type="submit" className="primary">
        Find
      </button>
    </form>
  );
}

function OpenButton({ row, onOpen }: { row: BillRow; onOpen(): void }) {
  const what = row.invoice_no ? `bill ${row.invoice_no}` : `ticket #${row.ticket_id ?? ''}`;
  return (
    <button
      type="button"
      className="link"
      onClick={(e) => {
        e.stopPropagation(); // the row's own click would open it again
        onOpen();
      }}
    >
      <span className="sr-only">Open {what}</span>
      <span aria-hidden="true">{row.invoice_no ?? `Ticket #${row.ticket_id ?? ''}`}</span>
    </button>
  );
}

function Results({
  rows,
  openKey,
  onOpen,
  labelledBy,
}: {
  rows: BillRow[];
  openKey: string | null;
  onOpen(key: string): void;
  labelledBy: string;
}) {
  return (
    <div className="table-wrap">
      <table className="results" aria-labelledby={labelledBy}>
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col">Invoice</th>
            <th scope="col">Name</th>
            <th scope="col">Vehicle</th>
            <th scope="col">Plate</th>
            <th scope="col" className="num">
              Total
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            // a mouse can click anywhere on the row; the keyboard uses the row's Open button
            <tr key={r.key} className={r.key === openKey ? 'selected' : undefined} onClick={() => onOpen(r.key)}>
              <td data-label="Date">{r.date}</td>
              <td data-label="Invoice">
                <OpenButton row={r} onOpen={() => onOpen(r.key)} />
              </td>
              <td data-label="Name">{r.name}</td>
              <td data-label="Vehicle">{r.vehicle}</td>
              <td data-label="Plate">{r.plate}</td>
              <td className="num" data-label="Total">
                {r.total === null ? (
                  <>
                    <span aria-hidden="true">—</span>
                    <span className="sr-only">no bill yet</span>
                  </>
                ) : (
                  money(r.total)
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The deleted bills' notes, newest first; nothing while there are none (or own billing is off: 404). */
function DeletedBills() {
  const id = useId();
  const q = useGetDeletedOwnBills();
  const notes = q.isError ? [] : ((q.data?.data as OwnBillDeletions | undefined)?.deletions ?? []);
  if (!notes.length) return null;
  return (
    <section className="list deleted-bills" aria-labelledby={id}>
      <h2 id={id}>Deleted bills</h2>
      <div className="table-wrap">
        <table className="notes">
          <thead>
            <tr>
              <th scope="col">Bill</th>
              <th scope="col">Deleted</th>
              <th scope="col">By</th>
              <th scope="col" className="num">
                Total
              </th>
              <th scope="col">Reason</th>
            </tr>
          </thead>
          <tbody>
            {notes.map((d) => (
              <tr key={d.invoice_no}>
                <td data-label="Bill">{d.invoice_no}</td>
                <td data-label="Deleted">{when(d.deleted_at)}</td>
                <td data-label="By">{d.deleted_by}</td>
                <td className="num" data-label="Total">
                  {money(d.total)}
                </td>
                <td data-label="Reason">{d.reason}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function BillHistory() {
  const resultsId = useId();
  const [query, setQuery] = useQueryState();
  const params = useMemo(() => paramsOf(query), [query]);
  const openKey = query.get('open');
  const [focusDetail, setFocusDetail] = useState(false);
  const [flash, setFlash] = useState(''); // "Bill #N deleted ..." after Delete bill
  const q = useListInvoices(params, { query: { placeholderData: keepPreviousData } });
  const list = q.isError ? undefined : (q.data?.data as ListInvoices200 | undefined);
  const page = list?.page ?? 1;
  const pages = list ? Math.max(1, Math.ceil(list.total / list.per_page)) : 1;

  const search = (d: Draft | null): void => {
    const patch: Record<string, string | null> = { page: null, invoice: null };
    for (const n of NAMES) patch[n] = d ? d[n].trim() || null : null;
    setQuery(patch, { push: true });
  };
  const find = (no: string): void => {
    const patch: Record<string, string | null> = { page: null, invoice: no || null };
    for (const n of NAMES) patch[n] = null;
    setQuery(patch, { push: true });
  };
  const open = (key: string | null, focus = true): void => {
    if (key) setFlash('');
    setFocusDetail(focus);
    setQuery({ open: key });
  };
  // the other filters fold away under the invoice bar: open on a wide screen, and whenever one is set
  const filterKey = NAMES.map((n) => query.get(n) ?? '').join('|');
  const anyFilter = filterKey.replace(/\|/g, '') !== '';
  const [more, setMore] = useState(() => anyFilter || (window.matchMedia?.('(min-width: 701px)')?.matches ?? true));
  const [seenFilters, setSeenFilters] = useState(filterKey);
  if (seenFilters !== filterKey) {
    setSeenFilters(filterKey);
    if (anyFilter) setMore(true);
  }
  const oldest = query.get('order') === 'oldest';
  const sortBy = (o: string): void => setQuery({ order: o === 'oldest' ? 'oldest' : null, page: null }, { push: true });
  const goTo = (n: number): void => setQuery({ page: n > 1 ? String(n) : null }, { push: true });

  return (
    <>
      <p className="notice" role="status">
        {flash}
      </p>
      <NeedsBill onOpen={(key) => open(key)} />
      <section className="search" aria-label="Search">
        <InvoiceSearch query={query} onFind={find} />
        <details className="more" open={more} onToggle={(e) => setMore(e.currentTarget.open)}>
          <summary>Search by tag, name, phone, VIN or dates</summary>
          <Filters query={query} onSearch={search} />
        </details>
      </section>
      <div className={openKey ? 'split open' : 'split'}>
        <section className="list" aria-labelledby={resultsId}>
          <div className="list-head">
            <h2 id={resultsId}>Bills</h2>
            <label className="sort">
              Sort by date{' '}
              <select value={oldest ? 'oldest' : 'newest'} onChange={(e) => sortBy(e.currentTarget.value)}>
                <option value="newest">Newest first</option>
                <option value="oldest">Oldest first</option>
              </select>
            </label>
          </div>
          {q.isPending && <p>Loading…</p>}
          {q.isError && (
            <p className="error" role="alert">
              {errorText(q.error)}
            </p>
          )}
          {list && !list.rows.length && <p className="empty">No bills match these filters.</p>}
          {list && list.rows.length > 0 && (
            <>
              <Results rows={list.rows} openKey={openKey} onOpen={(k) => open(k)} labelledBy={resultsId} />
              <nav className="pager" aria-label="Pages">
                <button type="button" disabled={page <= 1} onClick={() => goTo(page - 1)}>
                  Previous
                </button>
                <span>
                  Page {page} of {pages} ({list.total} {list.total === 1 ? 'row' : 'rows'})
                </span>
                <button type="button" disabled={page >= pages} onClick={() => goTo(page + 1)}>
                  Next
                </button>
              </nav>
            </>
          )}
        </section>
        {openKey && (
          <BillDetail
            key={openKey} // another bill: a fresh detail (no open form, typed values or alert from the last one)
            billKey={openKey}
            focus={focusDetail}
            onKeyChange={(k) => open(k, false)}
            onClose={() => open(null, false)}
            onDeleted={(no) => {
              setFlash(`Bill #${no} deleted. Its ticket is back in Approved.`);
              open(null, false);
            }}
          />
        )}
      </div>
      <DeletedBills />
    </>
  );
}
