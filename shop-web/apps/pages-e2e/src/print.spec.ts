// The bill print page (/bills/<no>/print) in the real app. The test shop has own billing off, so no bill of ours
// exists: the page must show a plain message, call no print window, and pass axe; paths that are not a bill
// number are 404 and a signed-out visitor goes to /admin. (The bill itself is covered by the component tests.)
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { BASE, signIn } from './shop';

test('print page: a bill that does not load says so, prints nothing, no axe violations', async ({ page }) => {
  await signIn(page.context().request, 'admin', 'Owner Test');
  await page.addInitScript(() => {
    (window as unknown as { printed: number }).printed = 0;
    window.print = () => {
      (window as unknown as { printed: number }).printed += 1;
    };
  });
  await page.goto('/bills/9000010/print');
  await expect(page.getByRole('alert')).toContainText('Bill 9000010 could not be loaded');
  await expect(page.getByRole('link', { name: 'Back to board' })).toHaveCount(0); // a bare page: no app header
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(0);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('print page: not a bill number is 404; signed out goes to /admin', async ({ page, browser }) => {
  await signIn(page.context().request, 'admin', 'Owner Test');
  expect((await page.request.get('/bills/abc/print')).status()).toBe(404);
  const anon = await browser.newContext();
  const res = await anon.request.get(`${BASE}/bills/9000010/print`, { maxRedirects: 0 });
  expect([res.status(), res.headers()['location']]).toEqual([303, '/admin']);
  await anon.close();
});

// ---- the bill itself: the API's answer is mocked with a made-up snapshot (own billing is off in this shop) ----

type Row = { desc: string; amount: number };
type Snapshot = ReturnType<typeof snapshot>;

/** A made-up shop and car like the real ones: the typical header the 20-row page is measured against. */
const TYPICAL_SHOP = { name: 'TEST AUTO SERVICE', address: ['100 MAIN ST', 'ANYTOWN, VA 22000'], phone: '(555)010-0001', hours: 'MON–FRI 8:00 AM – 6:00 PM' };
const TYPICAL_CAR = { year: '2019', make: 'CADILLAC', model: 'XT5', plate: 'XKS-4827', vin: '1GYKNCRS5KZ000000', odometer: '48215' };

function snapshot(over: {
  labor?: Row[];
  parts?: Array<{ desc: string; qty: number; price: number; total: number }>;
  text?: (n: number) => string;
  typical?: boolean;
}) {
  const t = over.text ?? ((n: number) => 'JANE DOE'.slice(0, n));
  const typical = over.typical
    ? { shop: TYPICAL_SHOP, vehicle: TYPICAL_CAR, customer: { first: 'JANE', last: 'DOE', phone: '(555)010-0000' }, mechanic: 'AL FIXIT' }
    : {};
  return {
    invoice_no: '9000010',
    revision: 1,
    date: '2026-11-23',
    time: '14:22',
    customer: { first: t(30), last: t(30), phone: '(555)010-0000' },
    vehicle: { year: '2015', make: t(30), model: t(30), plate: 'XKS-4827', vin: t(17), odometer: '123456' },
    mechanic: t(80),
    labor: over.labor ?? [{ desc: 'DIAGNOSTIC', amount: 55 }],
    parts: over.parts ?? [{ desc: 'BRAKE PADS', qty: 1, price: 100, total: 100 }],
    amounts: { parts: 100, labor: 55, supplies: 7.75, tax: 6.45, total: 169.2, deposit: 0, balance: 169.2 },
    shop: {
      name: t(80),
      address: [t(80), t(80), t(80), t(80), t(80)],
      phone: t(80),
      hours: t(80),
    },
    ...typical,
  };
}

/** Open the print page (no print window) over a mocked bill; resolves when the sheets show. */
async function openBill(page: Page, bill: Snapshot): Promise<void> {
  await signIn(page.context().request, 'admin', 'Owner Test');
  await page.route('**/api/own-bills/*', (route) => route.fulfill({ json: { bill, revisions: [], ticket_id: 1 } }));
  await page.goto('/bills/9000010/print?noprint=1');
  await expect(page.locator('.sheet').first()).toBeVisible();
  await page.evaluate(async () => {
    await document.fonts.ready; // measured with the fonts it prints in
  });
}

/**
 * The most a sheet may take, its 0.4in top inset included (paginate.ts PAGE_IN aims at 8.9in): it fits the ~9.3in iOS Safari leaves
 * between its own margins and footer, and leaves 1.8in free at the foot of Chrome's 11in page (@page margin 0).
 */
const SHEET_MAX_IN = 9.2;
/** The white space a sheet keeps at the top of its page (paginate.ts INSET_IN, print.css .sheet padding-top). */
const INSET_IN = 0.4;
/** The lines a page holds beside the shop's header (paginate.ts ROWS_PER_PAGE). */
const PAGE_ROWS = 15;
/** More lines than one page holds even at the smallest size. */
const TOO_MANY = 25;
/** The sheet's fixed 7.2in width (print.css .sheet) centred on Chrome's 8.5in page: 0.65in each side, in px. */
const SHEET_GAP_PX = Math.round(((8.5 - 7.2) / 2) * 96);

/** The number of pages in a PDF: its /Type /Page objects (not /Pages). */
const pdfPages = (pdf: Buffer): number => (pdf.toString('latin1').match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length;

const WORDS = ['BRAKE', 'PADS', 'FRONT', 'AXLE', 'REPLACE', 'CERAMIC', 'ROTOR', 'SENSOR', 'OIL', 'FILTER'];
const long = (n: number, i: number): string =>
  Array.from({ length: Math.ceil(n / 5) }, (_, k) => WORDS[(k + i) % WORDS.length]).join(' ').slice(0, n);
const words80 = (n: number): string => Array.from({ length: 12 }, (_, k) => WORDS[(k + n) % WORDS.length]).join(' ').slice(0, 80);

/** Laid out for paper at the print width (letter, @page margin 0: 8.5in), the tallest sheet, in inches. */
async function tallestSheet(page: Page): Promise<number> {
  await page.emulateMedia({ media: 'print' });
  await page.setViewportSize({ width: Math.round(8.5 * 96), height: Math.round(11 * 96) });
  return page.locator('.sheet').evaluateAll((s) => Math.max(...s.map((e) => e.getBoundingClientRect().height)) / 96);
}

/** The PDF's pages and the bill's sheets; every sheet, laid out for paper, leaves its 1in spare on the page. */
async function printed(page: Page): Promise<{ sheets: number; pdf: number; copy: number }> {
  const pdf = pdfPages(await page.pdf({ format: 'Letter', preferCSSPageSize: true }));
  expect(await tallestSheet(page)).toBeLessThanOrEqual(SHEET_MAX_IN);
  const sheets = await page.locator('.sheet').count();
  const copy = await page.locator('.copy').first().locator('.sheet').count();
  return { sheets, pdf, copy };
}

const plain = (n: number) => ({
  labor: Array.from({ length: n }, (_, i) => ({ desc: `LABOR LINE ${i}`, amount: 10 })),
  parts: Array.from({ length: n }, (_, i) => ({ desc: `PART ${i}`, qty: 1, price: 5, total: 5 })),
});

test(`printed to PDF: a plain ${PAGE_ROWS}/${PAGE_ROWS} bill with a typical header is exactly 2 pages (one a copy)`, async ({ page }) => {
  await openBill(page, snapshot({ ...plain(PAGE_ROWS), typical: true }));
  expect(await printed(page)).toEqual({ sheets: 2, pdf: 2, copy: 1 });
  await expect(page.getByText('Page 1 of 1').first()).toBeVisible();
});

// ---- one sheet per copy whenever the lines fit: the bill is printed twice, so a spilled sheet is two wasted ----

/** The shop's own header text, at its real length (the design's figures). */
const REAL_SHOP = {
  name: 'JAPANESE AUTO SERVICE',
  address: ['3413 WILSON BLVD', 'ARLINGTON, VA 22201'],
  phone: '(703) 522-3100',
  hours: 'MON–FRI 8:00 AM – 7:00 PM, SAT 9:00 AM – 3:00 PM',
};
const real = (n: number) => ({ ...snapshot({ ...plain(n), typical: true }), shop: REAL_SHOP });

/** A test logo (generated here, never a file in the repo): wide like a letterhead, or tall to push on the box. */
const LOGOS = {
  wide: '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="160"><rect width="480" height="160" fill="#333"/></svg>',
  tall: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="900"><rect width="200" height="900" fill="#333"/></svg>',
};

for (const logo of ['none', 'wide', 'tall'] as const) {
  for (const n of [1, 10, PAGE_ROWS]) {
    test(`printed to PDF: a ${n}-line bill with the real shop header, logo ${logo}, is 2 pages (one a copy)`, async ({ page }) => {
      if (logo !== 'none') {
        await page.route('**/shop-logo', (route) => route.fulfill({ contentType: 'image/svg+xml', body: LOGOS[logo] }));
      }
      await openBill(page, real(n));
      // the logo has settled (loaded, or none: the test shop has no logo file), not still loading
      await expect(page.locator(`.logo[data-logo="${logo === 'none' ? 'none' : 'shown'}"]`)).toHaveCount(2);
      if (logo !== 'none') await expect(page.locator('.logo img').first()).toBeVisible();
      else await expect(page.locator('.logo img')).toHaveCount(0);
      expect(await printed(page)).toEqual({ sheets: 2, pdf: 2, copy: 1 });
      await expect(page.getByText('Page 1 of 1')).toHaveCount(2);
    });
  }
}

// The cause of a short bill on 2 sheets a copy: every sheet was stretched to the foot of the page (min-height
// 10.1in, its lines padded with blank rows to 24) in a 10.2in print area, so a 1-line bill was as tall as a
// 24-line one and left no room at all. A printer that can't print that close to the edge (Chrome then grows the
// margin to what the printer can reach), a header/footer or a print scale over 100% pushed each copy onto a
// 2nd sheet. Measured before the fix: 0.7in at the bottom was enough to make a 1-line bill 4 pages.
for (const n of [1, 10, PAGE_ROWS]) {
  test(`printed to PDF: a ${n}-line bill with 1in at the foot of the page (a printer that can't reach it) is still 2 pages`, async ({ page }) => {
    await openBill(page, real(n));
    await page.addStyleTag({ content: '@page { margin: 0.4in 0.4in 1in 0.4in; }' });
    expect(pdfPages(await page.pdf({ format: 'Letter', preferCSSPageSize: true }))).toBe(2);
  });
}

// The owner's iPhone (iOS Safari) ignores @page's margins: about 0.6in at the top, 0.62in a side and 1.1in at the
// foot for its own footer (URL, date, page), so 7.26in by 9.3in. A bill laid out for Chrome's 7.7in wrapped more
// there and its signature box spilled onto a 2nd sheet a copy. The sheet is now 7.2in wide whatever the margins,
// and at most 9.2in tall.
const IPHONE_PAGE = '@page { margin: 0.6in 0.62in 1.1in 0.62in; }';

for (const n of [1, 2, 5, 10, PAGE_ROWS]) {
  test(`iPhone margins: a ${n}-line bill with the real shop header prints 2 pages (one a copy), one line of shop name`, async ({ page }) => {
    await openBill(page, real(n));
    await page.addStyleTag({ content: IPHONE_PAGE });
    expect(pdfPages(await page.pdf({ format: 'Letter', preferCSSPageSize: true }))).toBe(2);
    // laid out at iOS's width: the sheet keeps its 7.2in, the name its one line, the sheet within the 9.2in budget
    await page.emulateMedia({ media: 'print' });
    await page.setViewportSize({ width: Math.round(7.25 * 96), height: Math.round(9.3 * 96) });
    const sheets = await page.locator('.sheet').evaluateAll((all) =>
      all.map((s) => {
        const range = document.createRange();
        range.selectNodeContents(s.querySelector('.title') as Element);
        const r = s.getBoundingClientRect();
        return { width: r.width / 96, height: r.height / 96, nameLines: range.getClientRects().length };
      }),
    );
    expect(sheets).toHaveLength(2);
    for (const s of sheets) {
      expect(s.width).toBeCloseTo(7.2, 2);
      expect(s.nameLines).toBe(1);
      expect(s.height).toBeLessThanOrEqual(SHEET_MAX_IN);
    }
  });
}

test('iPhone margins: a bill too long for one page takes 2 sheets a copy, each a page, the bottom block kept whole on the last', async ({ page }) => {
  await openBill(page, real(TOO_MANY));
  await page.addStyleTag({ content: IPHONE_PAGE });
  expect(pdfPages(await page.pdf({ format: 'Letter', preferCSSPageSize: true }))).toBe(4);
  await page.emulateMedia({ media: 'print' });
  expect(await page.locator('.bottom').evaluateAll((b) => b.map((e) => getComputedStyle(e).breakInside))).toEqual(['avoid', 'avoid']);
  for (const copy of await page.locator('.copy').all()) {
    await expect(copy.locator('.sheet')).toHaveCount(2);
    await expect(copy.locator('.sheet').nth(1).locator('.bottom .sig')).toHaveCount(1);
  }
});

/**
 * The least a sheet is tall on paper, its inset included (print.css .sheet min-height): 0.3in under SHEET_MAX_IN,
 * so a short bill keeps ~0.4in of slack under iOS Safari's ~9.3in. A full page's lines may make it taller, up to
 * SHEET_MAX_IN.
 */
const FILLED_IN = 8.9;

/**
 * Laid out for paper at a page width (inches), every sheet: its height, and how far its bottom block (or, on a
 * sheet that continues, its "Continued on the next page") ends above the sheet's own bottom.
 */
async function feet(page: Page, widthIn: number): Promise<Array<{ height: number; gap: number; last: boolean }>> {
  await page.emulateMedia({ media: 'print' });
  await page.setViewportSize({ width: Math.round(widthIn * 96), height: Math.round(11 * 96) });
  return page.locator('.sheet').evaluateAll((sheets) =>
    sheets.map((s) => {
      const r = s.getBoundingClientRect();
      const foot = (s.querySelector('.bottom') ?? s.querySelector('.more')) as Element;
      return { height: r.height / 96, gap: (r.bottom - foot.getBoundingClientRect().bottom) / 96, last: !!s.querySelector('.bottom') };
    }),
  );
}

/** Every word in the first sheet that the browser broke over two lines (a range over it has more than one box). */
async function brokenWords(page: Page): Promise<string[]> {
  return page.locator('.sheet').first().evaluate((sheet) => {
    const out: string[] = [];
    const walk = document.createTreeWalker(sheet, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const t = n.textContent ?? '';
      for (const m of t.matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(n, m.index);
        range.setEnd(n, m.index + m[0].length);
        const tops = new Set(Array.from(range.getClientRects(), (b) => Math.round(b.top)));
        if (tops.size > 1) out.push(m[0]);
      }
    }
    return out;
  });
}

for (const n of [1, 5, 10, PAGE_ROWS]) {
  test(`a ${n}-line bill: the sheet is filled out (8.9in, at most the 9.2in budget), the bottom block at its foot (desktop and iPhone widths)`, async ({ page }) => {
    await openBill(page, real(n));
    const copy = page.locator('.copy').first();
    await expect(copy.locator('.lines tbody tr')).toHaveCount(n); // only its own rows: the lines box stretches instead
    await expect(copy.locator('.lines-box > .fill')).toHaveCount(1);
    for (const width of [8.5, 7.25]) {
      const sheets = await feet(page, width);
      expect(sheets).toHaveLength(2);
      for (const s of sheets) {
        expect(s.last).toBe(true);
        expect(s.height).toBeLessThanOrEqual(SHEET_MAX_IN);
        expect(s.height).toBeGreaterThan(FILLED_IN - 0.02); // filled out, inset included
        // a short bill is exactly the filled height, leaving the iPhone its slack; a full page may be taller
        if (n <= 10) expect(s.height).toBeLessThanOrEqual(FILLED_IN + 0.01);
        expect(Math.abs(s.gap)).toBeLessThanOrEqual(0.1); // the totals and signature at the foot of the sheet
      }
    }
    // the filler under the lines is ruled like them: its split rule lines up with the table's
    const [split, rule] = await copy
      .locator('.sheet')
      .first()
      .evaluate((s) => {
        const th = (s.querySelector('th.split') as Element).getBoundingClientRect();
        const fill = s.querySelector('.fill') as Element;
        return [th.right, fill.getBoundingClientRect().right - 3.75 * 96];
      });
    expect(Math.abs(split - rule)).toBeLessThanOrEqual(1);
  });
}

test(`${TOO_MANY} lines: both sheets of a copy are filled out, "Continued" at the foot of the first, the bottom block at the foot of the last`, async ({ page }) => {
  await openBill(page, real(TOO_MANY));
  const sheets = await feet(page, 8.5);
  expect(sheets.map((s) => s.last)).toEqual([false, true, false, true]);
  for (const s of sheets) {
    expect(s.height).toBeLessThanOrEqual(SHEET_MAX_IN);
    expect(s.height).toBeGreaterThan(FILLED_IN - 0.02);
    expect(Math.abs(s.gap)).toBeLessThanOrEqual(0.1);
  }
});

test('the approval box heading fits its box, each word whole, on desktop and iPhone widths; no word on the sheet is broken', async ({ page }) => {
  await openBill(page, real(2));
  for (const width of [8.5, 7.25]) {
    await page.emulateMedia({ media: 'print' });
    await page.setViewportSize({ width: Math.round(width * 96), height: Math.round(11 * 96) });
    const heading = await page
      .locator('.approval-cols')
      .first()
      .evaluate((p) => ({
        fits: p.scrollWidth <= p.clientWidth,
        // what the row leaves beside its words and their least gaps, in points: room for a wider font
        spare: ((p.clientWidth - Array.from(p.children, (w) => w.getBoundingClientRect().width).reduce((a, b) => a + b, 0) - (p.children.length - 1) * parseFloat(getComputedStyle(p).columnGap)) * 72) / 96,
        words: Array.from(p.children, (w) => {
          const range = document.createRange();
          range.selectNodeContents(w);
          const box = w.getBoundingClientRect();
          const outer = p.getBoundingClientRect();
          return { text: w.textContent, boxes: range.getClientRects().length, inside: box.left >= outer.left - 0.5 && box.right <= outer.right + 0.5 };
        }),
      }));
    expect(heading.fits).toBe(true);
    expect(heading.spare).toBeGreaterThanOrEqual(10);
    expect(heading.words).toEqual(['DATE', 'TIME', 'PHONE', 'APPROVED', 'AMOUNT'].map((text) => ({ text, boxes: 1, inside: true })));
    expect(await brokenWords(page)).toEqual([]);
  }
});

test('the vehicle box says Technician, never Mechanic', async ({ page }) => {
  await openBill(page, real(1));
  await expect(page.locator('dt', { hasText: /^Technician$/ })).toHaveCount(2);
  await expect(page.getByText('AL FIXIT').first()).toBeVisible();
  expect(await page.locator('.bill-print').innerText()).not.toMatch(/mechanic/i);
});

/** The PDF's page sizes ([w, h] in points), one per page. */
const pdfSizes = (pdf: Buffer): string[] => pdf.toString('latin1').match(/\/MediaBox\s*\[[^\]]*\]/g) ?? [];

/**
 * Laid out at the print width (letter, @page margin 0: the whole 8.5in), every sheet of every copy: its left and
 * right gaps to the paper's edges, how far past the right edge anything in it reaches and how far left of the left
 * edge anything starts (0 when nothing does), and the white space around everything printed on its page (each
 * sheet starts a page): to the top of the page, the left and right edges and the foot of the 11in page, in px.
 */
type Placed = { left: number; right: number; over: number; under: number; clear: { top: number; left: number; right: number; bottom: number } };
async function centring(page: Page): Promise<Placed[]> {
  await page.emulateMedia({ media: 'print' });
  await page.setViewportSize({ width: Math.round(8.5 * 96), height: Math.round(11 * 96) });
  return page.locator('.sheet').evaluateAll((sheets) => {
    const vw = document.documentElement.clientWidth;
    return sheets.map((s) => {
      const r = s.getBoundingClientRect();
      const boxes = Array.from(s.querySelectorAll('*'), (e) => e.getBoundingClientRect()).filter((b) => b.width > 0 && b.height > 0);
      const far = Math.max(r.right, ...boxes.map((b) => b.right));
      const near = Math.min(r.left, ...boxes.map((b) => b.left));
      return {
        left: Math.round(r.left),
        right: Math.round(vw - r.right),
        over: Math.max(0, Math.round(far - vw)),
        under: Math.max(0, Math.round(-near)),
        clear: {
          top: Math.round(Math.min(...boxes.map((b) => b.top)) - r.top),
          left: Math.round(Math.min(...boxes.map((b) => b.left))),
          right: Math.round(vw - Math.max(...boxes.map((b) => b.right))),
          bottom: Math.round(11 * 96 - (Math.max(...boxes.map((b) => b.bottom)) - r.top)),
        },
      };
    });
  });
}

for (const n of [1, 25]) {
  test(`centred: a ${n}-line bill, every sheet of both copies, symmetric margins on letter and nothing within 0.4in of an edge`, async ({ page }) => {
    await openBill(page, real(n));
    const margins = await page.evaluate(() =>
      Array.from(document.styleSheets)
        .flatMap((ss) => Array.from(ss.cssRules))
        // the tax report's own named page (@page tax-report) is only for elements that ask for it: checked next
        .filter((r): r is CSSPageRule => r instanceof CSSPageRule && r.selectorText !== 'tax-report')
        .map((r) => [r.style.marginTop, r.style.marginRight, r.style.marginBottom, r.style.marginLeft]),
    );
    // no page margin: Chrome prints no header or footer of its own (the page's title top left, its URL top right)
    expect(margins).toEqual([['0px', '0px', '0px', '0px']]);
    const named = await page.locator('body, .bill-print, .bill-print *').evaluateAll((els) => els.filter((e) => getComputedStyle(e).getPropertyValue('page') !== 'auto').length);
    expect(named).toBe(0); // nothing on the bill asks for a named page
    // and the bill itself never shows the page's title or its URL
    const shown = await page.locator('.bill-print').innerText();
    const [title, url] = await page.evaluate(() => [document.title, location.href]);
    expect(shown).not.toContain(title);
    expect(shown).not.toContain(url);
    expect(shown).not.toContain('Shop admin');
    const sizes = pdfSizes(await page.pdf({ format: 'Letter', preferCSSPageSize: true }));
    expect(sizes).toEqual(Array<string>(n > PAGE_ROWS ? 4 : 2).fill('/MediaBox [0 0 612 792]'));
    const sheets = await centring(page);
    expect(sheets).toHaveLength(n > PAGE_ROWS ? 4 : 2);
    const inset = Math.floor(INSET_IN * 96);
    for (const s of sheets) {
      expect(Math.abs(s.left - s.right)).toBeLessThanOrEqual(1);
      expect([s.over, s.under]).toEqual([0, 0]);
      // every page of both copies: at least 0.4in of white space on all four sides
      for (const gap of Object.values(s.clear)) expect(gap).toBeGreaterThanOrEqual(inset);
    }
    const copies = await page.locator('.copy').evaluateAll((cs) =>
      cs.map((c) => {
        const r = c.getBoundingClientRect();
        return Math.abs(r.left - (document.documentElement.clientWidth - r.right));
      }),
    );
    expect(copies.every((d) => d <= 1)).toBe(true);
  });
}

for (const n of [TOO_MANY, 28]) {
  test(`printed to PDF: ${n} lines with the real shop header take 2 sheets a copy, the totals on the last`, async ({ page }) => {
    await openBill(page, real(n));
    expect(await printed(page)).toEqual({ sheets: 4, pdf: 4, copy: 2 });
    for (const copy of await page.locator('.copy').all()) {
      await expect(copy.locator('.sheet').nth(0).locator('.totals')).toHaveCount(0);
      await expect(copy.locator('.sheet').nth(1).getByRole('row', { name: /^BALANCE DUE/ })).toHaveCount(1);
      await expect(copy.getByText('Page 2 of 2')).toBeVisible();
    }
  });
}

// ---- a few lines too many for full size (a fix added some): the lines print smaller, still one sheet a copy ----

for (const n of [PAGE_ROWS + 1, 18, 20, 22]) {
  test(`${n} lines still print one sheet a copy, at Chrome's and the iPhone's margins, the lines smaller but readable`, async ({ page }) => {
    await openBill(page, worst(n));
    expect(await printed(page)).toEqual({ sheets: 2, pdf: 2, copy: 1 });
    expect(await tallestSheet(page)).toBeLessThanOrEqual(FILLED_IN + 0.05); // no taller than a short bill
    const sizes = await page.locator('.sheet').first().evaluate((s) => {
      const pt = (q: string): number => (parseFloat(getComputedStyle(s.querySelector(q) as Element).fontSize) * 72) / 96;
      return { line: pt('td.ld'), total: pt('.totals td'), name: pt('.info dd') };
    });
    expect(sizes.line).toBeLessThan(9);
    expect(sizes.line).toBeGreaterThanOrEqual(5.99);
    expect([sizes.total, sizes.name]).toEqual([9, 9]);
    expect(await overflowing(page)).toEqual([]);
    await page.addStyleTag({ content: IPHONE_PAGE });
    expect(pdfPages(await page.pdf({ format: 'Letter', preferCSSPageSize: true }))).toBe(2);
  });
}

test('a bill like the one that spilled (9 lines, 6 of them wrapping) is one sheet a copy at full size', async ({ page }) => {
  const labor = Array.from({ length: 9 }, (_, i) => ({ desc: long(i === 0 ? 44 : 24, i), amount: 10 }));
  const parts = Array.from({ length: 9 }, (_, i) => ({ desc: long(i > 3 ? 32 : 14, i), qty: 1, price: 5, total: 5 }));
  await openBill(page, { ...real(1), labor, parts });
  expect(await printed(page)).toEqual({ sheets: 2, pdf: 2, copy: 1 });
  expect(await page.locator('.lines-box').first().getAttribute('style')).toBeNull();
});

test('a bill too long for one page says so on screen, never on paper', async ({ page }) => {
  await openBill(page, real(TOO_MANY));
  const notice = page.getByRole('status');
  await expect(notice).toContainText('Each copy takes 2 pages.');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.emulateMedia({ media: 'print' });
  await expect(page.getByText('This bill is too long')).toBeHidden();
});

// ---- the worst a full page can be: wide capitals, the widest amounts, the real header ----

const BIG = 99999.99;
/** Wide capitals (W and M, the widest letters) as long as one printed line holds; `wrapped` makes each two lines. */
const worst = (n: number, wrapped = false) => ({
  ...real(n),
  labor: Array.from({ length: n }, () => ({
    desc: wrapped ? 'WWWWW MMMMM WWWWW MMMMM M WWWWW MMMMM' : 'WWWWW MMMMM WWWWW MMMMM M',
    amount: BIG,
  })),
  parts: Array.from({ length: n }, () => ({
    desc: wrapped ? 'WWWW MMMM WW MMMM WWWW MM' : 'WWWW MMMM WW MMMM',
    qty: 99.5,
    price: BIG,
    total: BIG,
  })),
  amounts: { parts: BIG, labor: BIG, supplies: BIG, tax: BIG, total: BIG, deposit: BIG, balance: BIG },
});

/** Every line row's height, in printed lines (0.2in each), over all sheets. */
const rowLines = (page: Page): Promise<number[]> =>
  page.locator('.lines tbody tr').evaluateAll((rows) => rows.map((r) => Math.round(r.getBoundingClientRect().height / 19.2)));

test(`worst case: ${PAGE_ROWS} lines of wide capitals and $99,999.99 everywhere print 2 pages, each sheet 1in spare`, async ({ page }) => {
  await openBill(page, worst(PAGE_ROWS));
  expect(await printed(page)).toEqual({ sheets: 2, pdf: 2, copy: 1 });
  expect(await tallestSheet(page)).toBeLessThanOrEqual(SHEET_MAX_IN);
  expect(new Set(await rowLines(page))).toEqual(new Set([1])); // no amount and no description wrapped
  // the 7.2in sheet centred on Chrome's 8.5in page: equal gaps, nothing past either edge, its inset at the top
  const sheets = await centring(page);
  expect(sheets.map(({ left, right, over, under }) => ({ left, right, over, under }))).toEqual(
    Array(2).fill({ left: SHEET_GAP_PX, right: SHEET_GAP_PX, over: 0, under: 0 }),
  );
  for (const s of sheets) expect(s.clear.top).toBeGreaterThanOrEqual(Math.floor(INSET_IN * 96));
});

test(`worst case: ${Math.floor(PAGE_ROWS / 2)} lines that wrap to 2 printed lines each (a full page) still print 2 pages`, async ({ page }) => {
  await openBill(page, worst(Math.floor(PAGE_ROWS / 2), true));
  expect(await printed(page)).toEqual({ sheets: 2, pdf: 2, copy: 1 });
  expect(new Set(await rowLines(page))).toEqual(new Set([2]));
});

test(`worst case: a ${PAGE_ROWS}-line bill on a printer that can't print within 0.4in of the edges, 1.4in of the foot, is still 2 pages`, async ({ page }) => {
  await openBill(page, worst(PAGE_ROWS));
  await page.addStyleTag({ content: '@page { margin: 0.4in 0.4in 1.4in 0.4in; }' });
  expect(pdfPages(await page.pdf({ format: 'Letter', preferCSSPageSize: true }))).toBe(2);
});

test('no wrapped line is undercounted: wide capitals of every length still leave each sheet its spare', async ({ page }) => {
  const caps = (n: number, i: number): string => 'MMMMM WWWWW OOOOO '.repeat(8).slice(i % 5, (i % 5) + n).trim();
  const labor = Array.from({ length: 20 }, (_, i) => ({ desc: caps(20 + i * 3, i), amount: BIG }));
  const parts = Array.from({ length: 20 }, (_, i) => ({ desc: caps(10 + i * 2, i + 2), qty: 1, price: BIG, total: BIG }));
  await openBill(page, { ...worst(1), labor, parts });
  const r = await printed(page); // every sheet within SHEET_MAX_IN, however it is paginated
  expect(r.pdf).toBe(r.sheets);
});

test(`printed to PDF: ${TOO_MANY} pairs take a second sheet, Page 2 of 2`, async ({ page }) => {
  await openBill(page, snapshot({ ...plain(TOO_MANY), typical: true }));
  expect(await printed(page)).toEqual({ sheets: 4, pdf: 4, copy: 2 });
  await expect(page.getByText('Page 2 of 2').first()).toBeVisible();
});

test('rows stay level: a 3-line labor description beside a 1-line part', async ({ page }) => {
  const labor = [
    { desc: 'REPLACE FRONT BRAKE PADS AND ROTORS, CLEAN AND LUBE THE SLIDES, BLEED THE BRAKES AND ROAD TEST', amount: 300 },
    { desc: 'TIRE ROTATION', amount: 25 },
  ];
  const parts = [
    { desc: 'PADS', qty: 1, price: 100, total: 100 },
    { desc: 'ROTORS', qty: 2, price: 70, total: 140 },
  ];
  await openBill(page, snapshot({ labor, parts, typical: true }));
  const copy = page.locator('.copy').first();
  const lab = await copy.locator('td.ld').nth(1).boundingBox();
  const par = await copy.locator('td.pd').nth(1).boundingBox();
  expect(await copy.locator('td.pd').nth(1).textContent()).toBe('ROTORS');
  expect(lab && par ? Math.abs(lab.y - par.y) : 99).toBeLessThan(1);
});

/** Elements in the first sheet whose content is wider or taller than the element: anything clipped or spilling. */
async function overflowing(page: Page): Promise<string[]> {
  await page.emulateMedia({ media: 'print' });
  return page
    .locator('.sheet')
    .first()
    .evaluate((sheet) =>
      Array.from(sheet.querySelectorAll<HTMLElement>('*'))
        .filter((e) => getComputedStyle(e).display !== 'inline')
        .filter((e) => e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1)
        .map((e) => `${e.tagName.toLowerCase()}.${e.className}`),
    );
}

test('nothing overflows: a 20/20 bill, and one with the header at its caps', async ({ page }) => {
  await openBill(page, snapshot({ ...plain(20), typical: true }));
  expect(await overflowing(page)).toEqual([]);
  await page.unroute('**/api/own-bills/*');
  await page.route('**/api/own-bills/*', (route) =>
    route.fulfill({ json: { bill: snapshot({ ...plain(20), text: words80 }), revisions: [], ticket_id: 1 } }),
  );
  await page.emulateMedia({ media: 'screen' });
  await page.reload();
  await expect(page.locator('.sheet').first()).toBeVisible();
  expect(await overflowing(page)).toEqual([]);
});

test('printed to PDF: 20 labor and 20 part rows of 120 characters, shop and header values at their caps', async ({ page }) => {
  const labor = Array.from({ length: 20 }, (_, i) => ({ desc: long(120, i), amount: 10 }));
  const parts = Array.from({ length: 20 }, (_, i) => ({ desc: long(120, i + 3), qty: 1, price: 5, total: 5 }));
  await openBill(page, snapshot({ labor, parts, text: words80 }));
  const r = await printed(page);
  expect(r.copy).toBeGreaterThan(1);
  expect(r.pdf).toBe(2 * r.copy); // every sheet is one paper page: nothing spills over
  expect(r.sheets).toBe(2 * r.copy);
  await expect(page.getByText(/^Page 1 of \d+$/).first()).toBeVisible();
});

test('printed to PDF: the same with unbroken 80-character values (the widest letters) in the header', async ({ page }) => {
  const labor = Array.from({ length: 12 }, (_, i) => ({ desc: long(120, i), amount: 10 }));
  await openBill(page, snapshot({ labor, text: (n) => 'W'.repeat(n) }));
  const r = await printed(page);
  expect(r.pdf).toBe(r.sheets);
});

test('printed to PDF: one description far too long for a page still prints, all of it, on whole pages', async ({ page }) => {
  const desc = Array.from({ length: 400 }, (_, i) => `PART${i}`).join(' ');
  await openBill(page, snapshot({ labor: [{ desc, amount: 12.5 }] }));
  const r = await printed(page);
  expect(r.pdf).toBe(r.sheets);
  expect(r.copy).toBeGreaterThan(1);
  const text = (await page.locator('.copy').first().locator('tr:not(.blank) td.ld').allTextContents()).join(' ');
  expect(text).toBe(desc);
});

test('the grey bands print without "Background graphics" ticked (print-color-adjust: exact)', async ({ page }) => {
  await openBill(page, snapshot({}));
  await page.emulateMedia({ media: 'print' });
  const adjust = await page
    .locator('.bill-print')
    .evaluate((el) => getComputedStyle(el).getPropertyValue('print-color-adjust') || getComputedStyle(el).getPropertyValue('-webkit-print-color-adjust'));
  expect(adjust).toBe('exact');
  const band = await page.locator('.bill-print .lines thead th').first().evaluate((el) => getComputedStyle(el).getPropertyValue('print-color-adjust'));
  expect(band).toBe('exact'); // inherited by the bands
});

async function noViolations(page: Page): Promise<void> {
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
}

test('the bill itself has no axe violations: a short bill, and a 40-line bill', async ({ page }) => {
  await openBill(page, snapshot({ text: (n) => 'JANE DOE'.slice(0, n) }));
  await noViolations(page);
  const labor = Array.from({ length: 40 }, (_, i) => ({ desc: `LABOR LINE ${i}`, amount: 10 }));
  const parts = Array.from({ length: 40 }, (_, i) => ({ desc: `PART ${i}`, qty: 2, price: 5, total: 10 }));
  await page.unroute('**/api/own-bills/*');
  await page.route('**/api/own-bills/*', (route) =>
    route.fulfill({ json: { bill: snapshot({ labor, parts }), revisions: [], ticket_id: 1 }, status: 200 }),
  );
  await page.reload();
  await expect(page.getByText(/^Page 2 of \d+$/).first()).toBeVisible();
  await noViolations(page);
});

