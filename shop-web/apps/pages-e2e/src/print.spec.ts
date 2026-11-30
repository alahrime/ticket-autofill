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
  await expect(page.getByRole('link', { name: 'Back to tickets' })).toHaveCount(0); // a bare page: no app header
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

/** What a sheet may take: the 10.2in between letter's 0.4in margins, less the 0.5in kept spare (paginate.ts SPARE_IN). */
const SHEET_MAX_IN = 10.2 - 0.5;

/** The number of pages in a PDF: its /Type /Page objects (not /Pages). */
const pdfPages = (pdf: Buffer): number => (pdf.toString('latin1').match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length;

const WORDS = ['BRAKE', 'PADS', 'FRONT', 'AXLE', 'REPLACE', 'CERAMIC', 'ROTOR', 'SENSOR', 'OIL', 'FILTER'];
const long = (n: number, i: number): string =>
  Array.from({ length: Math.ceil(n / 5) }, (_, k) => WORDS[(k + i) % WORDS.length]).join(' ').slice(0, n);
const words80 = (n: number): string => Array.from({ length: 12 }, (_, k) => WORDS[(k + n) % WORDS.length]).join(' ').slice(0, 80);

/** Laid out for paper at the print width (7.7in), the tallest sheet, in inches. */
async function tallestSheet(page: Page): Promise<number> {
  await page.emulateMedia({ media: 'print' });
  await page.setViewportSize({ width: Math.round(7.7 * 96), height: Math.round(10.2 * 96) });
  return page.locator('.sheet').evaluateAll((s) => Math.max(...s.map((e) => e.getBoundingClientRect().height)) / 96);
}

/** The PDF's pages and the bill's sheets; every sheet, laid out for paper, leaves its 0.5in spare on the page. */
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

test('printed to PDF: a plain 20/20 bill with a typical header is exactly 2 pages (one a copy)', async ({ page }) => {
  await openBill(page, snapshot({ ...plain(20), typical: true }));
  expect(await printed(page)).toEqual({ sheets: 2, pdf: 2, copy: 1 });
  await expect(page.getByText('Page 1 of 1').first()).toBeVisible();
});

// ---- one sheet per copy whenever the lines fit: the bill is printed twice, so a spilled sheet is two wasted ----

/** The shop's own header text, at its real length (the design's figures). */
const REAL_SHOP = {
  name: 'JAPANESE AUTO SERVICE',
  address: ['3413 WILSON BLVD', 'ARLINGTON, VA 22201'],
  phone: '(703) 522-3100',
  hours: 'M-F 8.00 AM TO 6.00 PM',
};
const real = (n: number) => ({ ...snapshot({ ...plain(n), typical: true }), shop: REAL_SHOP });

/** A test logo (generated here, never a file in the repo): wide like a letterhead, or tall to push on the box. */
const LOGOS = {
  wide: '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="160"><rect width="480" height="160" fill="#333"/></svg>',
  tall: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="900"><rect width="200" height="900" fill="#333"/></svg>',
};

for (const logo of ['none', 'wide', 'tall'] as const) {
  for (const n of [1, 10, 20]) {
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
for (const n of [1, 10, 20]) {
  test(`printed to PDF: a ${n}-line bill with 1in at the foot of the page (a printer that can't reach it) is still 2 pages`, async ({ page }) => {
    await openBill(page, real(n));
    await page.addStyleTag({ content: '@page { margin: 0.4in 0.4in 1in 0.4in; }' });
    expect(pdfPages(await page.pdf({ format: 'Letter', preferCSSPageSize: true }))).toBe(2);
  });
}

for (const n of [1, 10, 20]) {
  test(`a ${n}-line bill is filled with blank rows: the totals sit near the foot, the sheet keeps its spare`, async ({ page }) => {
    await openBill(page, real(n));
    const copy = page.locator('.copy').first();
    await expect(copy.locator('.lines tbody tr:not(.blank)')).toHaveCount(n);
    if (n < 5) expect(await copy.locator('.lines tbody tr.blank').count()).toBeGreaterThan(0);
    const h = await tallestSheet(page);
    if (n < 5) expect(h).toBeGreaterThan(6.3); // the totals sit in the lower part of the page
    if (n < 10) expect(h).toBeLessThanOrEqual(7.4); // SPARE_IN and FILL_GAP_ROWS (2.4in) kept free: room for a phone's print margins
  });
}

/** The PDF's page sizes ([w, h] in points), one per page. */
const pdfSizes = (pdf: Buffer): string[] => pdf.toString('latin1').match(/\/MediaBox\s*\[[^\]]*\]/g) ?? [];

/**
 * Laid out at the print width (letter less its margins, 7.7in), every sheet of every copy: its left and right gaps
 * to the margins, how far past the right margin anything in it reaches and how far left of the left margin
 * anything starts (0 when nothing does).
 */
async function centring(page: Page): Promise<Array<{ left: number; right: number; over: number; under: number }>> {
  await page.emulateMedia({ media: 'print' });
  await page.setViewportSize({ width: Math.round(7.7 * 96), height: Math.round(10.2 * 96) });
  return page.locator('.sheet').evaluateAll((sheets) => {
    const vw = document.documentElement.clientWidth;
    return sheets.map((s) => {
      const r = s.getBoundingClientRect();
      const boxes = Array.from(s.querySelectorAll('*'), (e) => e.getBoundingClientRect()).filter((b) => b.width > 0);
      const far = Math.max(r.right, ...boxes.map((b) => b.right));
      const near = Math.min(r.left, ...boxes.map((b) => b.left));
      return {
        left: Math.round(r.left),
        right: Math.round(vw - r.right),
        over: Math.max(0, Math.round(far - vw)),
        under: Math.max(0, Math.round(-near)),
      };
    });
  });
}

for (const n of [1, 25]) {
  test(`centred: a ${n}-line bill, every sheet of both copies, symmetric margins on letter and nothing past the edge`, async ({ page }) => {
    await openBill(page, real(n));
    const margins = await page.evaluate(() =>
      Array.from(document.styleSheets)
        .flatMap((ss) => Array.from(ss.cssRules))
        .filter((r): r is CSSPageRule => r instanceof CSSPageRule)
        .map((r) => [r.style.marginTop, r.style.marginRight, r.style.marginBottom, r.style.marginLeft]),
    );
    expect(margins).toEqual([['0.4in', '0.4in', '0.4in', '0.4in']]);
    const sizes = pdfSizes(await page.pdf({ format: 'Letter', preferCSSPageSize: true }));
    expect(sizes).toEqual(Array<string>(n > 20 ? 4 : 2).fill('/MediaBox [0 0 612 792]'));
    const sheets = await centring(page);
    expect(sheets).toHaveLength(n > 20 ? 4 : 2);
    for (const s of sheets) {
      expect(Math.abs(s.left - s.right)).toBeLessThanOrEqual(1);
      expect([s.over, s.under]).toEqual([0, 0]);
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

for (const n of [21, 25]) {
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

// ---- the worst a 20-line bill can be: wide capitals, the widest amounts, the real header ----

const BIG = 99999.99;
/** Wide capitals (W and M, the widest letters) as long as one printed line holds; `wrapped` makes each two lines. */
const worst = (n: number, wrapped = false) => ({
  ...real(n),
  labor: Array.from({ length: n }, () => ({
    desc: wrapped ? 'WWWWW MMMMM WWWWW MMMMM WW MM WWWWW MMMMM' : 'WWWWW MMMMM WWWWW MMMMM WW MM',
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

test('worst case: 20 lines of wide capitals and $99,999.99 everywhere print 2 pages, each sheet 0.5in spare', async ({ page }) => {
  await openBill(page, worst(20));
  expect(await printed(page)).toEqual({ sheets: 2, pdf: 2, copy: 1 });
  expect(await tallestSheet(page)).toBeLessThanOrEqual(SHEET_MAX_IN);
  expect(new Set(await rowLines(page))).toEqual(new Set([1])); // no amount and no description wrapped
  expect(await centring(page)).toEqual(Array(2).fill({ left: 0, right: 0, over: 0, under: 0 }));
});

test('worst case: 10 lines that wrap to 2 printed lines each still print 2 pages', async ({ page }) => {
  await openBill(page, worst(10, true));
  expect(await printed(page)).toEqual({ sheets: 2, pdf: 2, copy: 1 });
  expect(new Set(await rowLines(page))).toEqual(new Set([2]));
});

test('worst case: a 20-line bill on a printer that needs 0.5in more at the foot is still 2 pages', async ({ page }) => {
  await openBill(page, worst(20));
  await page.addStyleTag({ content: '@page { margin: 0.4in 0.4in 0.9in 0.4in; }' });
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

test('printed to PDF: 21 pairs take a second sheet, Page 2 of 2', async ({ page }) => {
  await openBill(page, snapshot({ ...plain(21), typical: true }));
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
  const text = (await page.locator('.copy').first().locator('td.ld').allTextContents()).join(' ');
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
