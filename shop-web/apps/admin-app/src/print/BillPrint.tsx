// The print page for one of our bills (/bills/<no>/print): the stored snapshot of its latest revision (or, with
// ?rev=N, of that earlier one) on letter paper, twice (two copies), then the browser's print window. It only
// shows the snapshot, never recomputes it, and never shows the revision: a reprint looks exactly like the original.
// An open estimate prints on the same page (EstimatePrint: /estimates/<id>/print), with its own wording at the foot.
import { createContext, type CSSProperties, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { type BillSnapshot, type EstimatePrint as Estimate, type OwnBill, useGetEstimate, useGetOwnBill } from '@shop/api-client';
import { errorText } from '../lib/format';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import { useQueryState } from '../lib/useQueryState';
import * as text from './billText';
import {
  fitScale,
  type HeaderText,
  headScale,
  LABOR_DESC_IN,
  linesOf,
  linesRoom,
  PARTS_DESC_IN,
  pageBudget,
  paginatePairs,
  pieces,
  titleFits,
} from './paginate';
import { printPhone } from './printPhone';
import './print.css';

const COPIES = 2;

/** What the paper is: one of our bills, or an estimate the customer has not agreed to yet. */
type Kind = 'bill' | 'estimate';

/** 2 decimals, always: 5 -> 5.00. */
const fixed = (n: number): string => n.toFixed(2);

/** 2026-11-23 -> 11/23/26. */
export function printDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[2]}/${m[3]}/${m[1].slice(2)}` : iso;
}

/** The header's text as printed (and what pageBudget estimates from). */
export function headerText(bill: BillSnapshot): HeaderText {
  const { shop, customer: c, vehicle: v } = bill;
  return {
    addressLine: shop.address.join(' | '),
    contactLine: `TEL ${printPhone(shop.phone)} HOURS ${shop.hours}`,
    customer: [`${c.first} ${c.last}`.trim().toUpperCase(), printPhone(c.phone), ...(c.address ?? [])],
    vehicle: [`${v.year} ${v.make} ${v.model}`.trim(), v.plate, bill.mechanic, v.odometer, v.vin],
  };
}

const LOGO_URL = '/shop-logo';
/** The longest the print window waits for the logo: a slow one never holds printing up for longer. */
export const LOGO_WAIT_MS = 1500;

type LogoState = 'loading' | 'shown' | 'none';
const LogoContext = createContext<LogoState>('none');

/**
 * The shop's logo (GET /shop-logo), loaded once for the page: 'shown' once it has loaded, 'none' when there is
 * none (404), it is broken, or it takes longer than LOGO_WAIT_MS ('shown' still if it arrives later).
 */
function useShopLogo(): LogoState {
  const [state, setState] = useState<LogoState>('loading');
  useEffect(() => {
    let live = true;
    const img = new Image();
    img.onload = () => live && setState('shown');
    img.onerror = () => live && setState('none');
    img.src = LOGO_URL;
    const t = setTimeout(() => live && setState((s) => (s === 'loading' ? 'none' : s)), LOGO_WAIT_MS);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, []);
  return state;
}

/** The logo spot: the logo once loaded (already in the browser's memory, so on paper too), else blank space. */
function Logo() {
  const state = useContext(LogoContext);
  return (
    <div className="logo" data-logo={state}>
      {state === 'shown' && <img src={LOGO_URL} alt="" />}
    </div>
  );
}

/** A list of label / value pairs: the label on the left, the value on the right. */
function Pairs({ rows }: { rows: Array<[string, string]> }) {
  return (
    <dl className="kv">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The header of every sheet; `scale` below 1 (see headScale) prints it smaller, all of it still there. */
function Header({ bill, kind, page, pages, scale }: { bill: BillSnapshot; kind: Kind; page: number; pages: number; scale: number }) {
  const date = printDate(bill.date);
  const h = headerText(bill);
  const [name = '', phone = '', ...address] = h.customer;
  const [ymm = '', plate = '', mechanic = '', odometer = '', vin = ''] = h.vehicle;
  return (
    <header className="head" style={scale < 1 ? { zoom: scale } : undefined}>
      <div className="top">
        <div className="shop">
          <h1 className={titleFits(bill.shop.name) ? 'title one-line' : 'title'}>{bill.shop.name}</h1>
          <p className="addr">{h.addressLine}</p>
          <p className="contact">
            <span className="k">TEL</span> <span>{printPhone(bill.shop.phone)}</span>
            <span className="sep" aria-hidden="true" />
            <span className="k">HOURS</span> <span>{bill.shop.hours}</span>
          </p>
        </div>
        <Logo />
      </div>
      <div className="info">
        <Pairs
          rows={[
            ['Name', name],
            ...(address.length ? [['Address', address.join('\n')] as [string, string]] : []),
            ['Phone', phone],
          ]}
        />
        <div className="vehicle">
          <Pairs rows={[['Year / Make / Model', ymm]]} />
          <div className="vcols">
            <Pairs
              rows={[
                ['License', plate],
                ['Technician', mechanic], // the label only: the snapshot's field is still `mechanic`
              ]}
            />
            <Pairs
              rows={[
                ['Odometer', odometer],
                ['VIN', vin],
              ]}
            />
          </div>
        </div>
      </div>
      <div className="bar">
        <span>{`Date ${date}`}</span>
        {kind === 'bill' ? <span>{`Schedule ${date}`}</span> : <span className="is-estimate">{text.IS_ESTIMATE}</span>}
        <span className="invoice">{`${kind === 'bill' ? 'INVOICE' : 'ESTIMATE'} : ${bill.invoice_no}`}</span>
        <span className="page">{`Page ${page} of ${pages}`}</span>
      </div>
    </header>
  );
}

/** The amounts; an estimate has no deposit and no balance due, its last row is the total. */
function Totals({ bill, kind }: { bill: BillSnapshot; kind: Kind }) {
  const a = bill.amounts;
  const subTotal = Math.round((a.parts + a.labor + a.supplies) * 100) / 100;
  const work: Array<[string, number, string?]> = [
    ['Parts & Lubricants', a.parts],
    ['Labor', a.labor],
    ['Sublet', 0],
    ['HAZ. DISPOSAL', 0],
    ['SHOP SUPPLY', a.supplies],
    ['Gasoline', 0],
    ['Sub Total', subTotal],
    ['Sales Tax', a.tax],
  ];
  const rows: typeof work =
    kind === 'estimate'
      ? [...work, ['ESTIMATED TOTAL', a.total, 'due']]
      : [
          ...work,
          ['Deposit', a.deposit, 'band'],
          ['Disc. Applied', 0, 'band'],
          ['TOTAL', a.total, 'strong'],
          ['BALANCE DUE', a.balance, 'due'],
        ];
  return (
    <table className="totals">
      <tbody>
        {rows.map(([label, amount, cls]) => (
          <tr key={label} className={cls}>
            <th scope="row">{label}</th>
            <td>{fixed(amount)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The box to sign in: its title, what signing says, and the line. */
function Signature({ title, terms }: { title: string; terms: string }) {
  return (
    <div className="sig">
      <p className="sign-title">{title}</p>
      <p className="small">{terms}</p>
      <p className="sign-line">
        <span className="sign-x">X</span>
      </p>
    </div>
  );
}

/** An estimate's bottom: what it is, where the customer signs to approve the work, and the total. */
function EstimateBottom({ bill }: { bill: BillSnapshot }) {
  return (
    <div className="bottom estimate">
      <div className="stack">
        <p className="estimate-title">{text.IS_ESTIMATE}</p>
        <Signature title={text.ESTIMATE_SIGNATURE} terms={text.ESTIMATE_TERMS} />
      </div>
      <Totals bill={bill} kind="estimate" />
    </div>
  );
}

/** The notice a bill prints: its shop's, as frozen in the snapshot ('' prints none); v1's for a bill made before. */
export const noticeOf = (bill: BillSnapshot): string => bill.shop.notice ?? text.V1_NOTICE;

/** The last page's bottom: approval, notes and signature | the fine print | the totals. */
function Bottom({ bill }: { bill: BillSnapshot }) {
  const notice = noticeOf(bill);
  return (
    <div className="bottom">
      <div className="stack">
        <div className="approval box">
          {/* one row of headings, each word whole (print.css), with room under them to write the values */}
          <p className="approval-cols">
            {text.APPROVAL_COLUMNS.map((c) => (
              <span key={c}>{c}</span>
            ))}
          </p>
          <p className="small">{text.APPROVAL_NOTICE}</p>
        </div>
        <p className="notes">
          <b>{text.CHARGE}</b> <span>{text.PARTS_NEW}</span>
          {notice && <> <span>{notice}</span></>}
        </p>
        <Signature title={text.ACCEPTANCE_SIGNATURE} terms={text.ACCEPTANCE_TERMS} />
      </div>
      <div className="fine">
        <p>
          {text.LIABILITY} <span className="initial">________</span>
        </p>
        <p>{text.AUTHORIZATION}</p>
      </div>
      <div>
        <Totals bill={bill} kind="bill" />
        {bill.estimate && <p className="previously">{`${text.PREVIOUSLY} ${bill.estimate.no}, ${printDate(bill.estimate.date)}`}</p>}
      </div>
    </div>
  );
}

/** `note`: a row of the line's note (printed in italics under the line), never with amounts. */
type LaborRow = { desc: string; amount: number | null; note?: boolean };
type PartRow = { desc: string; qty: number | null; price: number | null; total: number | null; note?: boolean };
type Pair = { labor?: LaborRow; parts?: PartRow };

/** The numbers of a row, or blank (a continuation row of a description too long for one page has none). */
const num = (n: number | null | undefined): string => (n === null || n === undefined ? '' : fixed(n));

/** A line's note as printed under it: "Note: " and the note (counted in the row's width like any text). */
export const noteText = (note: string): string => `Note: ${note}`;

/**
 * The rows to print, labor line N beside parts line N. A description too long for a page goes over several
 * lines of its side, the amounts on the first; a line's note follows it on its own row(s) of the same side.
 */
function pairsOf(bill: BillSnapshot, budget: number): Pair[] {
  const notes = (note: string | undefined, widthIn: number): string[] =>
    note ? pieces(noteText(note), widthIn, budget) : [];
  const labor: LaborRow[] = bill.labor.flatMap((l) => [
    ...pieces(l.desc, LABOR_DESC_IN, budget).map((desc, i) => ({ desc, amount: i === 0 ? l.amount : null })),
    ...notes(l.note, LABOR_DESC_IN).map((desc) => ({ desc, amount: null, note: true })),
  ]);
  const parts: PartRow[] = bill.parts.flatMap((p) => [
    ...pieces(p.desc, PARTS_DESC_IN, budget).map((desc, i) => ({
      desc,
      qty: i === 0 ? p.qty : null,
      price: i === 0 ? p.price : null,
      total: i === 0 ? p.total : null,
    })),
    ...notes(p.note, PARTS_DESC_IN).map((desc) => ({ desc, qty: null, price: null, total: null, note: true })),
  ]);
  return Array.from({ length: Math.max(labor.length, parts.length) }, (_, i) => ({ labor: labor[i], parts: parts[i] }));
}

/** Printed lines a pair takes at line size `k`: its taller side. Smaller letters in the same cell are as a wider cell. */
const weightOf = (p: Pair, k = 1): number =>
  Math.max(p.labor ? linesOf(p.labor.desc, LABOR_DESC_IN / k) : 1, p.parts ? linesOf(p.parts.desc, PARTS_DESC_IN / k) : 1);

/** A copy laid out: the rows of each page, the header's size and the lines' size (1: full). */
type Layout = { pages: Pair[][]; scale: number; lineScale: number };

/**
 * One page whenever the lines fit it, printed smaller if they must be (fitScale); else as many full-size pages as
 * they take.
 */
export function layoutOf(bill: BillSnapshot): Layout {
  const h = headerText(bill);
  const scale = headScale(bill.shop.name, h);
  const whole = pairsOf(bill, Infinity); // on one page no description is cut
  const lineScale = fitScale(linesRoom(bill.shop.name, h, scale), (k) => whole.reduce((n, p) => n + weightOf(p, k), 0));
  if (lineScale !== null) return { pages: [whole], scale, lineScale };
  const budget = pageBudget(bill.shop.name, h, scale);
  const pairs = pairsOf(bill, budget);
  const pages = paginatePairs(pairs.map((p) => weightOf(p)), budget).map(([from, to]) => pairs.slice(from, to));
  return { pages, scale, lineScale: 1 };
}

type SheetProps = { bill: BillSnapshot; kind: Kind; page: number; pages: number; pairs: Pair[]; scale: number; lineScale: number };

/**
 * One paper page, 8.9in tall on paper (print.css .sheet; PAGE_IN): its header, its
 * lines, and the lines box stretched to fill the rest, ruled and shaded like the rows above it (.fill), so the
 * bottom block (on the last page) or "Continued on the next page" sits at the foot of the page (the owner's call).
 * The rows themselves never take more than the budget (pageBudget), so the stretch only ever takes up spare paper;
 * on an iPhone that wraps a little more it is simply shorter.
 */
function Sheet({ bill, kind, page, pages, pairs, scale, lineScale }: SheetProps) {
  const last = page === pages;
  return (
    <article className="sheet">
      <Header bill={bill} kind={kind} page={page} pages={pages} scale={scale} />
      <div className="lines-box" style={lineScale < 1 ? ({ '--k': lineScale } as CSSProperties) : undefined}>
        <table className="lines">
          <colgroup>
            <col />
            <col className="w-price" />
            <col className="w-pdesc" />
            <col className="w-qty" />
            <col className="w-price" />
            <col className="w-price" />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">REMARKS AND LABOR DESCRIPTIONS</th>
              <th scope="col" className="num split">
                PRICE
              </th>
              <th scope="col">PARTS &amp; LUBRICANTS</th>
              <th scope="col" className="num">
                QTY
              </th>
              <th scope="col" className="num">
                PRICE
              </th>
              <th scope="col" className="num">
                TOTAL
              </th>
            </tr>
          </thead>
          <tbody>
            {pairs.map(({ labor: l, parts: p }, i) => (
              <tr key={i}>
                <td className={l?.note ? 'ld note' : 'ld'}>{l?.desc ?? ''}</td>
                <td className="lp num split">{num(l?.amount)}</td>
                <td className={p?.note ? 'pd note' : 'pd'}>{p?.desc ?? ''}</td>
                <td className="pq num">{num(p?.qty)}</td>
                <td className="pp num">{num(p?.price)}</td>
                <td className="pt num">{num(p?.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {/* the ruled rows below the lines: shaded every other row, the next row's shade first after an odd count */}
        <div className={pairs.length % 2 ? 'fill shade-first' : 'fill'} aria-hidden="true" />
      </div>
      {!last ? <p className="more">Continued on the next page</p> : kind === 'bill' ? <Bottom bill={bill} /> : <EstimateBottom bill={bill} />}
    </article>
  );
}

function Copy({ bill, kind, n, layout }: { bill: BillSnapshot; kind: Kind; n: number; layout: Layout }) {
  const { pages, scale, lineScale } = layout;
  return (
    <section className="copy" aria-label={`${kind === 'bill' ? 'Bill' : 'Estimate'} copy ${n} of ${COPIES}`}>
      {pages.map((pairs, i) => (
        <Sheet
          key={i}
          bill={bill}
          kind={kind}
          page={i + 1}
          pages={pages.length}
          pairs={pairs}
          scale={scale}
          lineScale={lineScale}
        />
      ))}
    </section>
  );
}

/** ?rev=N: an earlier revision, as stored (Bill history's View / Print); else the latest. */
const REV = /^[1-9]\d{0,5}$/;

const ONCE = { query: { retry: false, refetchOnWindowFocus: false } };

export function BillPrint({ no }: { no: string }) {
  const [query] = useQueryState();
  const asked = query.get('rev') ?? '';
  const rev = REV.test(asked) ? asked : undefined;
  useDocumentTitle(rev ? `Bill ${no}, revision ${rev}` : `Bill ${no}`); // the tab only: the paper never says
  const q = useGetOwnBill(no, rev ? { rev } : undefined, ONCE);
  return <PrintPage kind="bill" no={no} data={q.data?.data as OwnBill | undefined} error={q.error} />;
}

/** The print page for an open estimate, as its ticket is now. */
export function EstimatePrint({ id }: { id: string }) {
  const no = `E-${id}`;
  useDocumentTitle(`Estimate ${no}`);
  const q = useGetEstimate(Number(id), ONCE);
  return <PrintPage kind="estimate" no={no} data={q.data?.data as Estimate | undefined} error={q.error} />;
}

type PageProps = { kind: Kind; no: string; data: { bill: BillSnapshot } | undefined; error: unknown };

function PrintPage({ kind, no, data, error }: PageProps) {
  const [query] = useQueryState();
  const noprint = query.get('noprint') === '1';
  const name = `${kind === 'bill' ? 'Bill' : 'Estimate'} ${no}`;
  const printed = useRef(false);
  const logo = useShopLogo();
  const loaded = data !== undefined;
  const layout = useMemo(() => (data ? layoutOf(data.bill) : null), [data]);
  const sheets = layout?.pages.length ?? 1;

  // Once the bill shows and the logo has settled (loaded, none, or LOGO_WAIT_MS gone), open the print window
  // once (not again for a refetch or a re-render): the print window stops the page, so a logo not yet in when it
  // opens would be missing on paper.
  // A bill too long for one page waits for "Print anyway" instead, so nobody is surprised by a second sheet.
  const ready = loaded && logo !== 'loading' && sheets === 1;
  useEffect(() => {
    if (!ready || noprint || printed.current) return;
    const t = setTimeout(() => {
      printed.current = true;
      window.print();
    }, 0);
    return () => clearTimeout(t);
  }, [ready, noprint]);

  if (error && !data) {
    return (
      <main className="bill-print">
        <h1 className="print-heading">{name}</h1>
        <p role="alert" className="print-message">
          {`${name} could not be loaded. ${errorText(error)}`}
        </p>
      </main>
    );
  }
  if (!data || !layout) {
    return (
      <main className="bill-print">
        <h1 className="print-heading">{name}</h1>
        <p role="status" className="print-message">
          Loading {kind} {no}...
        </p>
      </main>
    );
  }
  return (
    <LogoContext.Provider value={logo}>
      <main className="bill-print">
        {sheets > 1 && (
          <div className="too-long" role="status">
            <p>{`This ${kind} is too long for one page. Each copy takes ${sheets} pages.`}</p>
            <button type="button" onClick={() => window.print()}>
              Print anyway
            </button>
          </div>
        )}
        {Array.from({ length: COPIES }, (_, i) => (
          <Copy key={i} bill={data.bill} kind={kind} n={i + 1} layout={layout} />
        ))}
      </main>
    </LogoContext.Provider>
  );
}
