// Monthly Tax Gross Income (/tax-report): every bill in a date range with its parts, labor, shop supplies and tax,
// on a sheet that prints as its totals only, in black and white. The range (?from=&to=) and the bills left out (?out=) live in the URL.
import { type TaxBill, type TaxReport as Report, useGetTaxReport } from '@shop/api-client';
import { keepPreviousData } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { errorText, money } from '../lib/format';
import { useQueryState } from '../lib/useQueryState';
import { byMonth, monthName, monthRange, type Money, rangeProblem, sum, usDate } from './taxTotals';
import './tax-report.css';

const AMOUNT = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** The money columns, as in InvoMax's Sales Journal. `cls` colours them (tax-report.css). */
const COLUMNS: ReadonlyArray<{ key: keyof Money; label: string; cls: string }> = [
  { key: 'gross', label: 'Gross', cls: 'c-gross' },
  { key: 'nontaxable', label: 'Non-taxable', cls: '' },
  { key: 'taxable', label: 'Taxable', cls: '' },
  { key: 'tax', label: 'Sales tax', cls: 'c-tax' },
  { key: 'parts', label: 'Parts', cls: 'c-parts' },
  { key: 'supplies', label: 'Shop supplies', cls: 'c-supplies' },
  { key: 'labor', label: 'Labor', cls: 'c-labor' },
];
const PIECES = [
  { key: 'parts', label: 'Parts', cls: 'c-parts' },
  { key: 'labor', label: 'Labor', cls: 'c-labor' },
  { key: 'supplies', label: 'Shop supplies', cls: 'c-supplies' },
  { key: 'tax', label: 'Sales tax', cls: 'c-tax' },
] as const;

const count = (n: number): string => `${n} ${n === 1 ? 'bill' : 'bills'}`;

/** The range, the bills left out, and how to change them. Opens on this month. */
function useTaxRange() {
  const [query, setQuery] = useQueryState();
  const [today] = useState(() => new Date());
  const month = monthRange(today);
  const from = query.get('from') ?? month.from;
  const to = query.get('to') ?? month.to;
  const outText = query.get('out') ?? '';
  const out = useMemo(() => new Set(outText.split(',').filter(Boolean)), [outText]);
  return {
    today,
    from,
    to,
    out,
    setRange: (r: { from: string; to: string }) => setQuery(r),
    toggleOut: (key: string) => {
      const next = new Set(out);
      if (!next.delete(key)) next.add(key);
      setQuery({ out: [...next].join(',') });
    },
  };
}

function DateBox({ label, value, onDay }: { label: string; value: string; onDay: (day: string) => void }) {
  // the box keeps what is typed; the URL (and the report) follows each whole date
  const [typed, setTyped] = useState(value);
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setTyped(value);
  }
  return (
    <label>
      {label}
      <input
        type="date"
        value={typed}
        min="1990-01-01"
        max="2099-12-31"
        required
        onChange={(e) => {
          const day = e.currentTarget.value;
          setTyped(day);
          if (!rangeProblem(day, day)) onDay(day);
        }}
      />
    </label>
  );
}

/** InvoMax bills that may be the same job as one of ours: each can be left out of the report. */
function Duplicates({ bills, out, onToggle }: { bills: TaxBill[]; out: ReadonlySet<string>; onToggle: (key: string) => void }) {
  if (!bills.length) return null;
  return (
    <section className="tax-dups no-print" aria-labelledby="dups-title">
      <h2 id="dups-title">Possible double billing</h2>
      <p>These old-system bills are for the same car as one of this app&rsquo;s bills, within 7 days. Leave out any that are the same job.</p>
      <ul>
        {bills.map((b) => (
          <li key={b.key}>
            <label>
              <input type="checkbox" checked={out.has(b.key)} onChange={() => onToggle(b.key)} />
              <span>
                Leave out old bill #{b.invoice_no} ({usDate(b.date)}, {money(b.gross)}, {b.name}). This app billed{' '}
                {b.maybe_same.map((m) => `#${m.invoice_no} (${usDate(m.date)}, ${money(m.gross)})`).join(' and ')}.
              </span>
            </label>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Tiles({ t }: { t: Money }) {
  const tiles: Array<[string, number, string]> = [
    ['Gross income (with tax)', t.gross, 'c-gross'],
    ['Gross before tax', t.nontaxable + t.taxable, 'c-gross'],
    ['Taxable', t.taxable, ''],
    ['Non-taxable', t.nontaxable, ''],
    ...PIECES.map((p): [string, number, string] => [p.label, t[p.key], p.cls]),
  ];
  return (
    <dl className="tax-tiles">
      {tiles.map(([label, value, cls]) => (
        <div key={label} className={cls}>
          <dt>{label}</dt>
          <dd>{money(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Where each dollar of the gross came from. The amounts are in the tiles; here each part's share. */
function Shares({ t }: { t: Money }) {
  if (t.gross <= 0 || PIECES.some((p) => t[p.key] < 0)) return null;
  const share = (n: number): string => `${((n / t.gross) * 100).toFixed(1)}%`;
  return (
    <figure className="tax-shares no-print">
      <div className="bar" aria-hidden="true">
        {PIECES.filter((p) => t[p.key] > 0).map((p) => (
          <span key={p.key} className={p.cls} style={{ flexGrow: t[p.key] }} title={`${p.label}: ${money(t[p.key])} (${share(t[p.key])})`} />
        ))}
      </div>
      <figcaption>
        {PIECES.map((p) => (
          <span key={p.key} className={p.cls}>
            <i aria-hidden="true" />
            {p.label} {share(t[p.key])}
          </span>
        ))}
      </figcaption>
    </figure>
  );
}

const Heads = () =>
  COLUMNS.map((c) => (
    <th key={c.key} scope="col" className={`n ${c.cls}`}>
      {c.label}
    </th>
  ));
const Amounts = ({ m }: { m: Money }) =>
  COLUMNS.map((c) => (
    <td key={c.key} className={`n ${c.cls}`}>
      {AMOUNT.format(m[c.key])}
    </td>
  ));

function Months({ months }: { months: Array<[string, TaxBill[]]> }) {
  return (
    <div className="tax-scroll">
      <table className="tax-table">
        <caption>By month</caption>
        <thead>
          <tr>
            <th scope="col">Month</th>
            <th scope="col" className="n">
              Bills
            </th>
            <Heads />
          </tr>
        </thead>
        <tbody>
          {months.map(([m, bills]) => (
            <tr key={m}>
              <th scope="row">{monthName(m)}</th>
              <td className="n">{bills.length}</td>
              <Amounts m={sum(bills)} />
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Every bill: for the screen only. The printed report is the totals (the owner's call: a month was 4 pages). */
function Bills({ bills, total }: { bills: TaxBill[]; total: Money }) {
  const old = bills.some((b) => b.source === 'invomax') && bills.some((b) => b.source !== 'invomax');
  return (
    <section className="no-print">
      <div className="tax-scroll">
        <table className="tax-table bills">
          <caption>Every bill</caption>
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Invoice</th>
              <th scope="col">Customer</th>
              <Heads />
            </tr>
          </thead>
          <tbody>
            {bills.map((b) => (
              <tr key={b.key}>
                <td className="day">{usDate(b.date)}</td>
                <th scope="row">
                  {b.invoice_no}
                  {old && b.source === 'invomax' ? '*' : ''}
                </th>
                <td className="who">{b.name}</td>
                <Amounts m={b} />
              </tr>
            ))}
          </tbody>
          {/* a second body, not a tfoot: browsers print a tfoot at the foot of every page */}
          <tbody className="total">
            <tr>
              <th scope="row" colSpan={3}>
                Total, {count(bills.length)}
              </th>
              <Amounts m={total} />
            </tr>
          </tbody>
        </table>
      </div>
      {old && <p className="tax-note">* Billed in the old system, which may reuse a number of this app&rsquo;s bills.</p>}
    </section>
  );
}

function Sheet({ r, out, printed }: { r: Report; out: ReadonlySet<string>; printed: Date }) {
  const left = r.bills.filter((b) => out.has(b.key) && b.maybe_same.length > 0); // only a flagged bill can be left out
  const bills = r.bills.filter((b) => !left.includes(b));
  const total = sum(bills);
  const months = byMonth(bills);
  return (
    <article className="tax-sheet" aria-label="Monthly Tax Gross Income Report">
      <header>
        <div>
          {r.shop && <p className="shop">{r.shop}</p>}
          <h2>Monthly Tax Gross Income Report</h2>
        </div>
        <div className="when">
          <p className="range">
            {usDate(r.from)} – {usDate(r.to)}
          </p>
          <p>
            {count(bills.length)} · Printed {printed.toLocaleDateString('en-US')}
          </p>
        </div>
      </header>
      {bills.length ? (
        <>
          <Tiles t={total} />
          <Shares t={total} />
          {months.length > 1 && <Months months={months} />}
          <Bills bills={bills} total={total} />
        </>
      ) : (
        <p>No bills in these dates.</p>
      )}
      {left.length > 0 && (
        <p className="tax-note">
          Left out as double billed: {left.map((b) => `#${b.invoice_no} (${usDate(b.date)}, ${money(b.gross)})`).join(', ')}.
        </p>
      )}
    </article>
  );
}

export function TaxReport() {
  const { today, from, to, out, setRange, toggleOut } = useTaxRange();
  const problem = rangeProblem(from, to);
  const q = useGetTaxReport({ from, to }, { query: { enabled: !problem, placeholderData: keepPreviousData } });
  const r = problem || q.isError ? undefined : (q.data?.data as Report | undefined);
  const stale = q.isPlaceholderData; // the last range's bills, until this one's arrive: shown dimmed, never printed
  return (
    <div className="tax-page">
      <section className="tax-controls no-print" aria-label="Report dates">
        <DateBox label="Start date" value={from} onDay={(day) => setRange({ from: day, to })} />
        <DateBox label="End date" value={to} onDay={(day) => setRange({ from, to: day })} />
        <button type="button" onClick={() => setRange(monthRange(today))}>
          This month
        </button>
        <button type="button" onClick={() => setRange(monthRange(today, 1))}>
          Last month
        </button>
        <button type="button" className="primary" disabled={!r || stale} onClick={() => window.print()}>
          Print report
        </button>
      </section>
      {problem && (
        <p className="warn" role="status">
          {problem}
        </p>
      )}
      {!problem && q.isPending && <p role="status">Loading…</p>}
      {!problem && q.isError && (
        <p className="error" role="alert">
          {errorText(q.error)}
        </p>
      )}
      {r && (
        <div className={stale ? 'stale' : undefined} aria-busy={stale}>
          <Duplicates bills={r.bills.filter((b) => b.maybe_same.length > 0)} out={out} onToggle={toggleOut} />
          <Sheet r={r} out={out} printed={today} />
        </div>
      )}
    </div>
  );
}
