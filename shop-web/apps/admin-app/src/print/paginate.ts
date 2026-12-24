// How many rows of a bill's two columns (labor on the left, parts on the right) go on each printed page.
// A row that wraps onto more printed lines counts for more than one, so a page never outgrows the paper.

/**
 * The most printed lines per page (a one-line row is one line; a wrapped description takes more). Labor line N
 * and parts line N share a row, so a page counts rows by the taller side. A bill's own budget can be lower: see
 * pageBudget. 15: what fits, at full size, beside the shop's own header and the bottom block on the 8.9in sheet
 * (PAGE_IN). A bill with a few more prints its lines smaller instead of taking a second sheet: see fitScale.
 */
export const ROWS_PER_PAGE = 15;

/**
 * The text width of each side's description cell (print.css: on the 7.2in sheet the labor cell is what the fixed
 * columns leave, 2.73in, and the parts one 1.9in, each less 0.12in of padding: 2.61in and 1.78in measured in
 * Chromium), rounded down.
 */
export const LABOR_DESC_IN = 2.6;
export const PARTS_DESC_IN = 1.77;

/**
 * The tallest a sheet may be, its top inset included: iOS Safari ignores @page's margins and keeps about 0.6in at
 * the top and 1.1in at the foot for its own footer (measured on the owner's iPhone print preview), leaving about
 * 9.3in. 8.9in leaves 0.4in of slack there, and is what every sheet already takes (print.css .sheet min-height:
 * the lines box stretches over what the lines leave, the bottom block at its foot), so a full page is no taller
 * than a short one.
 */
export const PAGE_IN = 8.9;
/**
 * The white space at the top of every sheet (print.css: .sheet's padding-top on paper). @page's margin is 0, so
 * Chrome prints no header or footer of its own (the page's title, its URL); the sheet keeps its own margin instead.
 * What is left below it (8.5in) is shared by the header, the column headings, the rows (0.2in a line) and, on the
 * last page, the bottom block (approval, signature, fine print and totals). The header is estimated from its text:
 * each piece's width is summed from rough per-letter widths (W and M widest), so long or wide values add lines and
 * take rows from the page, never the other way round.
 */
export const INSET_IN = 0.4;
export const ROW_IN = 0.2;
export const BOTTOM_IN = 2.85; // measured 2.76in in Chromium on the 7.2in sheet, with any amounts (the totals' track is fixed: print.css), and a little over
export const MIN_ROWS = 3;

/**
 * Header geometry (inches) on the 7.2in sheet (print.css), measured in Chromium and rounded down: a value's width
 * is what its row leaves beside the label.
 */
const TEXT_COL_IN = 4.5; // the shop name, address and contact lines, left of the 2.4in logo box (4.6in measured)
const CUST_VAL_IN = 1.1; // a customer value, right of its label (1.59in measured; kept as cautious as it was)
const VEH_WIDE_VAL_IN = 3.0; // Year / Make / Model's value (3.39in measured)
const VEH_LEFT_VAL_IN = 0.8; // License, Technician (0.8in measured, beside "Technician"; it was 0.86in beside "Mechanic")
const VEH_RIGHT_VAL_IN = 1.65; // Odometer, VIN (2.18in measured)
const TITLE_LINE_IN = 0.34;
const SMALL_LINE_IN = 0.18; // 10pt at line-height 1.3
const KV_LINE_IN = 0.18;
const LOGO_IN = 0.8;
const TOP_EXTRA_IN = 0.14; // the rule under the name and the gaps around it (measured 0.13)
const INFO_EXTRA_IN = 0.25; // the info box's padding, borders and top margin (measured)
const BAR_IN = 0.35; // the invoice bar (measured)
const FIXED_IN = 0.29 + 0.2; // the column headings and the lines box's borders, the two gaps around it (never scaled)

/**
 * The sizes a header may print at (CSS zoom on .head): full size, unless even MIN_ROWS rows would not fit beside
 * it; then the largest smaller one that leaves room. Only an absurd header (shop text at its 80-character caps)
 * gets there; it prints smaller rather than spilling off the page or being cut.
 */
export const HEAD_SCALES = [1, 0.8, 0.65, 0.5] as const;

/** A text: the shop's name (22pt Times bold, letter-spaced), the address and contact lines (10pt Arial) or values (9pt Arial bold). */
type Font = { pt: number; spacingPt: number; capEm: number };
const TITLE: Font = { pt: 22, spacingPt: 1.4, capEm: 0.68 }; // Times bold capitals: measured 310pt for JAPANESE AUTO SERVICE
const ADDRESS: Font = { pt: 10, spacingPt: 1.2, capEm: 0.74 };
const CONTACT: Font = { pt: 10, spacingPt: 0.5, capEm: 0.74 };
const VALUE: Font = { pt: 9, spacingPt: 0, capEm: 0.74 };

/**
 * Arial's advance widths (em) for what a description is typed with; anything else counts as a full em. A line's
 * description is 9pt Arial (Liberation Sans, where Arial is missing, has the same widths).
 */
const ARIAL: Readonly<Record<string, number>> = Object.fromEntries([
  ...[...'ABEKPSVXY&'].map((c) => [c, 0.667]),
  ...[...'CDHNRU'].map((c) => [c, 0.722]),
  ...[...'GOQ'].map((c) => [c, 0.778]),
  ...[...'FTZ'].map((c) => [c, 0.611]),
  ['I', 0.278],
  ['J', 0.5],
  ['L', 0.556],
  ['M', 0.833],
  ['W', 0.944],
  ...[...'0123456789#$?_abdeghnopqu'].map((c) => [c, 0.556]),
  ...[...'cksvxyz'].map((c) => [c, 0.5]),
  ...[...' .,:;/!ft'].map((c) => [c, 0.278]),
  ...[...'ijl'].map((c) => [c, 0.222]),
  ...[...'-()r'].map((c) => [c, 0.333]),
  ['m', 0.833],
  ['w', 0.722],
  ["'", 0.191],
  ['"', 0.355],
  ['+', 0.584],
  ['=', 0.584],
  ['*', 0.389],
  ['%', 0.889],
  ['@', 1.015],
  ['|', 0.26],
] as Array<[string, number]>);
/** A description's letter, in points: Arial's width at 9pt, 5% over for rounding and hinting. */
const descPt = (c: string): number => (ARIAL[c] ?? 1) * 9 * 1.05;

/**
 * A width of one character in ems, never below Arial's own: W and M widest, @ and % wider still, other capitals
 * at most O, Q and G (0.78em), lower case at most m and w. Generous, so an estimate errs high.
 */
function em(c: string, capEm: number): number {
  if (c === '@' || c === '%') return 1.02;
  if (c === 'W' || c === 'M') return 0.95;
  if (c === 'm' || c === 'w') return 0.85;
  if (/[\s.,:;|()\-/'1Iij!]/.test(c)) return 0.35;
  if (/[0-9]/.test(c)) return 0.56;
  if (/[a-z]/.test(c)) return 0.56;
  return capEm;
}

const estPt = (text: string, font: Font): number => {
  let pt = 0;
  for (const c of text) pt += em(c, font.capEm) * font.pt + font.spacingPt;
  return pt;
};

/** Lines `text` takes in a box `widthIn` wide (at least 1). */
export function estLines(text: string, widthIn: number, font: Font): number {
  return Math.max(1, Math.ceil((estPt(text, font) * 1.05) / (widthIn * 72)));
}

/**
 * Whether the shop's name fits its column on one line. BillPrint then keeps it from wrapping (print.css .one-line),
 * so a phone whose letters are a hair wider can't give it a second line this didn't count.
 */
export const titleFits = (title: string): boolean => estPt(title, TITLE) <= TEXT_COL_IN * 72;

/** The header's text, as printed: the address on one line, the contact line, and the values of the info box. */
export type HeaderText = {
  addressLine: string;
  contactLine: string;
  /** Name, phone, then the address's lines (none when the bill has no address). */
  customer: string[];
  /** Year / Make / Model, then License, Technician (the `mechanic` field; left column), then Odometer, VIN (right column). */
  vehicle: string[];
};

/**
 * The height (inches) left for lines on a page beside this header printed at `scale` (and the bottom block);
 * negative when they don't fit. A zoomed header lays its text out in boxes 1/scale as wide (fewer lines), then
 * everything is `scale` as tall.
 */
export function linesRoom(title: string, h: HeaderText, scale = 1): number {
  const lines = (text: string, widthIn: number, font: Font): number =>
    estLines(text, widthIn / scale, font);
  const text =
    (titleFits(title) ? 1 : lines(title, TEXT_COL_IN, TITLE)) * TITLE_LINE_IN +
    (lines(h.addressLine, TEXT_COL_IN, ADDRESS) +
      lines(h.contactLine, TEXT_COL_IN, CONTACT)) *
      SMALL_LINE_IN +
    TOP_EXTRA_IN;
  const cust = h.customer.reduce((n, v) => n + lines(v, CUST_VAL_IN, VALUE), 0);
  const [ymm = '', lic = '', mech = '', odo = '', vin = ''] = h.vehicle;
  const col = (w: number, a: string, b: string): number =>
    lines(a, w, VALUE) + lines(b, w, VALUE);
  const veh =
    lines(ymm, VEH_WIDE_VAL_IN, VALUE) +
    Math.max(col(VEH_LEFT_VAL_IN, lic, mech), col(VEH_RIGHT_VAL_IN, odo, vin));
  const head =
    scale *
      (Math.max(LOGO_IN, text) +
        Math.max(cust, veh) * KV_LINE_IN +
        INFO_EXTRA_IN +
        BAR_IN) +
    FIXED_IN;
  return PAGE_IN - INSET_IN - head - BOTTOM_IN;
}

/** The full-size rows that fit linesRoom, unclamped: below MIN_ROWS means the header is too tall at that size. */
export const rowsLeft = (title: string, h: HeaderText, scale = 1): number =>
  Math.floor(linesRoom(title, h, scale) / ROW_IN + 1e-9);

/** The smallest the lines may print: two thirds of 9pt, 6pt. Smaller is too hard to read. */
export const MIN_LINE_SCALE = 2 / 3;

/**
 * The size the lines print at so the whole bill is one page: the largest from 1 down to MIN_LINE_SCALE whose lines
 * fit `roomIn` inches, or null when even the smallest doesn't. `linesAt(k)`: the printed lines at size k (smaller
 * text wraps less, so fewer).
 */
export function fitScale(
  roomIn: number,
  linesAt: (k: number) => number,
): number | null {
  const STEPS = 20;
  for (let i = 0; i <= STEPS; i++) {
    const k = 1 - (i * (1 - MIN_LINE_SCALE)) / STEPS;
    if (linesAt(k) * ROW_IN * k <= roomIn + 1e-9) return k;
  }
  return null;
}

/** The size this bill's header prints at: the first of HEAD_SCALES that leaves MIN_ROWS rows (else the smallest). */
export function headScale(title: string, h: HeaderText): number {
  return (
    HEAD_SCALES.find((k) => rowsLeft(title, h, k) >= MIN_ROWS) ??
    HEAD_SCALES[HEAD_SCALES.length - 1]
  );
}

/** How many lines a page of this bill may hold, its header at `scale`: ROWS_PER_PAGE, less what the header takes. Never below MIN_ROWS. */
export function pageBudget(title: string, h: HeaderText, scale = 1): number {
  return Math.max(MIN_ROWS, Math.min(ROWS_PER_PAGE, rowsLeft(title, h, scale)));
}

/** A half-open range of row numbers: [from, to). */
export type Slice = [number, number];

/**
 * The printed lines of `text` in a cell `widthIn` wide, as [from, to) offsets into it: words wrap whole, as the
 * browser wraps them, and a word wider than a line breaks anywhere (overflow-wrap: anywhere). Letters are counted
 * at Arial's widths and a little over (see descPt), and only spaces are break points (the browser may also break after a hyphen), so the
 * count is never below the browser's: a line counted that isn't there only leaves space at the foot of a page,
 * one not counted would push the page over. At least one line, even for an empty text.
 */
export function wrap(text: string, widthIn: number): Slice[] {
  const max = widthIn * 72;
  const width = (t: string): number => {
    let pt = 0;
    for (const c of t) pt += descPt(c);
    return pt;
  };
  const lines: Slice[] = [];
  let from = -1; // where the current line starts (-1: none yet)
  let used = 0;
  let end = 0; // where the current line's last word ends
  for (const m of text.matchAll(/\S+/g)) {
    const at = m.index;
    const word = m[0];
    const w = width(word);
    if (from >= 0 && used + width(text.slice(end, at)) + w <= max) {
      used += width(text.slice(end, at)) + w;
      end = at + word.length;
      continue;
    }
    if (from >= 0) lines.push([from, end]);
    from = at;
    used = 0;
    for (let i = at; i < at + word.length; i++) {
      const c = width(text.charAt(i));
      if (used > 0 && used + c > max) {
        lines.push([from, i]);
        from = i;
        used = 0;
      }
      used += c;
    }
    end = at + word.length;
  }
  if (from < 0) return [[0, text.length]];
  lines.push([from, end]);
  return lines;
}

/** Printed lines `text` takes in a cell `widthIn` wide (see wrap). */
export const linesOf = (text: string, widthIn: number): number =>
  wrap(text, widthIn).length;

/**
 * `text` cut into pieces of at most `perPage` printed lines each, at line breaks: a description too long for one
 * page is printed over several rows, none of it lost, and no piece is taller than a page.
 */
export function pieces(
  text: string,
  widthIn: number,
  perPage: number,
): string[] {
  const lines = wrap(text, widthIn);
  if (lines.length <= perPage) return [text];
  const out: string[] = [];
  for (let i = 0; i < lines.length; i += perPage) {
    const group = lines.slice(i, i + perPage);
    out.push(text.slice(group[0][0], group[group.length - 1][1]));
  }
  return out;
}

/** The page breaks of one column: the row ranges that fit `perPage` lines each (a row heavier than that fills a page). */
function column(weights: number[], perPage: number): Slice[] {
  const pages: Slice[] = [];
  let from = 0;
  let used = 0;
  weights.forEach((w, i) => {
    const lines = Math.min(w, perPage);
    if (used > 0 && used + lines > perPage) {
      pages.push([from, i]);
      from = i;
      used = 0;
    }
    used += lines;
  });
  pages.push([from, weights.length]);
  return pages;
}

/**
 * The page breaks of a bill's rows, each row a labor line beside a parts line: `weights[i]` is the printed lines
 * the taller side of row i takes. A row that doesn't fit what is left of a page starts the next one; a row
 * heavier than a page gets a page of its own. At least one page, even for an empty bill.
 */
export function paginatePairs(weights: number[], perPage: number): Slice[] {
  if (!Number.isInteger(perPage) || perPage < 1)
    throw new RangeError('perPage must be a whole number of at least 1');
  return column(weights, perPage);
}
