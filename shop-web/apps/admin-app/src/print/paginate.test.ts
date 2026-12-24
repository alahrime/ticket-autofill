import { describe, expect, it } from 'vitest';
import {
  fitScale,
  type HeaderText,
  headScale,
  LABOR_DESC_IN,
  linesOf,
  linesRoom,
  MIN_LINE_SCALE,
  MIN_ROWS,
  pageBudget,
  paginatePairs,
  PARTS_DESC_IN,
  pieces,
  rowsLeft,
  ROWS_PER_PAGE,
  titleFits,
  wrap,
} from './paginate';

describe('paginatePairs', () => {
  const ones = (n: number): number[] => Array<number>(n).fill(1);

  it('the full-size page is 15 lines (what fits beside the shop header on the 8.9in sheet)', () => {
    expect(ROWS_PER_PAGE).toBe(15);
  });

  it('an empty bill is one empty page', () => {
    expect(paginatePairs([], 20)).toEqual([[0, 0]]);
  });

  it('20 one-line pairs are one page; 21 take a second', () => {
    expect(paginatePairs(ones(20), 20)).toEqual([[0, 20]]);
    expect(paginatePairs(ones(21), 20)).toEqual([
      [0, 20],
      [20, 21],
    ]);
  });

  it('a wrapped pair counts its taller side: [1, 3, 1] at 4 lines a page is two pages', () => {
    expect(paginatePairs([1, 3, 1], 4)).toEqual([
      [0, 2],
      [2, 3],
    ]);
  });

  it('a pair heavier than a page still gets a page of its own (never lost)', () => {
    expect(paginatePairs([30], 20)).toEqual([[0, 1]]);
    expect(paginatePairs([1, 30, 1], 20)).toEqual([
      [0, 1],
      [1, 2],
      [2, 3],
    ]);
  });

  it('refuses a page size below 1', () => {
    expect(() => paginatePairs([1], 0)).toThrow(RangeError);
  });
});

describe('wrap, linesOf and pieces', () => {
  /** Arial's own widths (em) of the letters used below: what Chromium lays out. */
  const ARIAL: Record<string, number> = { M: 0.833, W: 0.944, O: 0.778, ' ': 0.278, A: 0.667, I: 0.278 };
  const realLines = (text: string, widthIn: number): number => {
    let lines = 1;
    let used = 0;
    for (const word of text.split(' ')) {
      const w = [...word].reduce((t, c) => t + (ARIAL[c] ?? 0.778) * 9, 0);
      const gap = used > 0 ? ARIAL[' '] * 9 : 0;
      if (used > 0 && used + gap + w > widthIn * 72) {
        lines++;
        used = w;
      } else used += gap + w;
    }
    return lines;
  };

  it('counts at least one line, even for an empty text', () => {
    expect([linesOf('', LABOR_DESC_IN), linesOf('A', LABOR_DESC_IN), linesOf('   ', PARTS_DESC_IN)]).toEqual([1, 1, 1]);
  });

  it('never counts fewer lines than the browser prints, for the widest capitals', () => {
    for (const unit of ['MMMM WWWW ', 'WWWWWWWW ', 'OOO MMM ', 'MW ', 'A I ']) {
      for (let n = 1; n <= 160; n++) {
        const text = unit.repeat(40).slice(0, n).trimEnd();
        if (!text) continue;
        expect(linesOf(text, LABOR_DESC_IN)).toBeGreaterThanOrEqual(realLines(text, LABOR_DESC_IN));
        expect(linesOf(text, PARTS_DESC_IN)).toBeGreaterThanOrEqual(realLines(text, PARTS_DESC_IN));
      }
    }
  });

  it('is not wildly cautious: a short plain line is one line, two cells of wide capitals two', () => {
    expect(linesOf('REPLACE FRONT BRAKE PADS', LABOR_DESC_IN)).toBe(1);
    expect(linesOf('MMMM WWWW MMMM WWWW MMMM WWWW MMMM WWWW', LABOR_DESC_IN)).toBe(2);
  });

  it('wraps words whole and breaks a word wider than a line anywhere', () => {
    const lines = wrap('W'.repeat(60), PARTS_DESC_IN);
    expect(lines.length).toBeGreaterThan(2);
    expect(lines.map(([a, b]) => 'W'.repeat(60).slice(a, b)).join('')).toBe('W'.repeat(60));
    const text = 'AAAA AAAA AAAA AAAA AAAA AAAA AAAA AAAA';
    for (const [a, b] of wrap(text, PARTS_DESC_IN)) expect(text.slice(a, b)).toMatch(/^\S(.*\S)?$/);
  });

  it('cuts a description too long for a page into pieces of at most a page each, none of it lost', () => {
    const text = Array.from({ length: 300 }, (_, i) => `WORD${i}`).join(' ');
    const parts = pieces(text, LABOR_DESC_IN, 20);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => linesOf(p, LABOR_DESC_IN) <= 20)).toBe(true);
    expect(parts.join(' ')).toBe(text);
  });

  it('cuts an unbroken string anywhere, none of it lost; a short one is left whole', () => {
    const text = 'Q'.repeat(2000);
    const parts = pieces(text, PARTS_DESC_IN, 20);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => linesOf(p, PARTS_DESC_IN) <= 20)).toBe(true);
    expect(parts.join('')).toBe(text);
    expect(pieces('SHORT', PARTS_DESC_IN, 20)).toEqual(['SHORT']);
  });
});

describe('fitScale', () => {
  it('full size while the lines fit, then just small enough, never under the minimum', () => {
    expect(fitScale(3, () => 15)).toBe(1);
    const k = fitScale(3, () => 20) as number;
    expect(k).toBeLessThan(1);
    expect(k * 20 * 0.2).toBeLessThanOrEqual(3 + 1e-6);
    expect(k * 20 * 0.2).toBeGreaterThan(2.9); // no smaller than it must be
    expect(fitScale(3, () => 22)).toBeGreaterThanOrEqual(MIN_LINE_SCALE);
    expect(fitScale(3, () => 23)).toBeNull();
  });

  it('counts the lines again at each size: smaller text wraps less', () => {
    expect(fitScale(3, (k) => (k > 0.8 ? 30 : 18))).toBeCloseTo(0.8, 5);
  });

  it('no room is no fit', () => {
    expect(fitScale(-1, () => 1)).toBeNull();
    expect(linesRoom('W'.repeat(400), { addressLine: '', contactLine: '', customer: [], vehicle: [] })).toBeLessThan(0);
  });
});

describe('pageBudget', () => {
  const typical: HeaderText = {
    addressLine: '3413 WILSON BLVD | ARLINGTON, VA 22201',
    contactLine: 'TEL (703) 522-3100 HOURS M-F 8.00 AM TO 6.00 PM',
    customer: ['JANE DOE', '(555) 010-0000'],
    vehicle: ['2019 CADILLAC XT5', 'XKS-4827', 'Al Fixit', '48215', '1GYKNCRS5KZ000000'],
  };
  const W = 'W'.repeat(80);

  it('the shop header keeps the full page: 15 rows, with the hours on two lines too', () => {
    expect(pageBudget('JAPANESE AUTO SERVICE', typical)).toBe(ROWS_PER_PAGE);
    const hours = { ...typical, contactLine: 'TEL (703) 522-3100 HOURS MON–FRI 8:00 AM – 7:00 PM, SAT 9:00 AM – 3:00 PM' };
    expect(pageBudget('JAPANESE AUTO SERVICE', hours)).toBe(ROWS_PER_PAGE);
  });

  it('a header at the caps (80 W characters, 5 address lines) gets fewer rows, never under the minimum', () => {
    const caps: HeaderText = {
      addressLine: Array(5).fill(W).join(' | '),
      contactLine: `TEL ${W} HOURS ${W}`,
      customer: [`${W} ${W}`, W],
      vehicle: [`2015 ${W} ${W}`, W, W, W, W],
    };
    const n = pageBudget(W, caps);
    expect(n).toBeLessThan(ROWS_PER_PAGE);
    expect(n).toBeGreaterThanOrEqual(MIN_ROWS);
  });

  it('a header too tall for a page at full size prints smaller, so the page still holds MIN_ROWS rows', () => {
    const caps: HeaderText = {
      addressLine: Array(5).fill(W).join(' | '),
      contactLine: `TEL ${W} HOURS ${W}`,
      customer: [`${W.slice(0, 30)} ${W.slice(0, 30)}`, '(555) 010-0000'],
      vehicle: [`2015 ${W.slice(0, 30)} ${W.slice(0, 30)}`, 'XKS-4827', W, '123456', W.slice(0, 17)],
    };
    expect(headScale('JAPANESE AUTO SERVICE', typical)).toBe(1);
    const k = headScale(W, caps);
    expect(k).toBeLessThan(1);
    expect(k).toBeGreaterThanOrEqual(0.5);
    // at that scale the estimate leaves room for MIN_ROWS without the clamp: header and bottom fit the sheet
    expect(pageBudget(W, caps, k)).toBeGreaterThanOrEqual(MIN_ROWS);
    expect(rowsLeft(W, caps, k)).toBeGreaterThanOrEqual(MIN_ROWS);
    expect(rowsLeft(W, caps, 1)).toBeLessThan(MIN_ROWS); // at full size it would not fit
  });

  it('a longer shop name costs rows only when it wraps', () => {
    expect(rowsLeft('JAPANESE', typical)).toBe(rowsLeft('JAPANESE AUTO', typical));
    expect(titleFits('JAPANESE AUTO SERVICE')).toBe(true); // one line, and kept so (print.css .one-line)
    expect(rowsLeft('JAPANESE AUTO SERVICE', typical)).toBe(rowsLeft('JAPANESE AUTO', typical));
    expect(titleFits('W'.repeat(40))).toBe(false);
    expect(rowsLeft('W'.repeat(40), typical)).toBeLessThan(rowsLeft('JAPANESE AUTO', typical));
  });
});
