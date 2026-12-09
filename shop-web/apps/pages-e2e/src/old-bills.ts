// The old InvoMax bills of a test shop: made-up INVOICE.btv and DETAIL.btv bytes, decoded and written straight
// into <root>/invomax.db, as v1's import wrote them (plate_norm, and each line's year, make and model read from
// vehicles.json). Nothing in the app imports old bills any more. Call it once the server is up: its start made
// the tables. The im_imports row tells the job index there are new lines.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { normalPlate, parseVehicle, readInvoiceFiles, type Vehicles } from '@shop/invomax';

export function seedOldBills(root: string, invoiceBtv: Buffer, detailBtv: Buffer): void {
  const d = readInvoiceFiles(invoiceBtv, detailBtv);
  const vehicles = JSON.parse(readFileSync(join(root, 'vehicles.json'), 'utf8')) as Vehicles;
  const now = new Date().toISOString().slice(0, 19);
  const db = new DatabaseSync(join(root, 'invomax.db'));
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('BEGIN IMMEDIATE');
    const invoice = db.prepare(
      `INSERT INTO im_invoices (invoice_no, "date", "key", name, "first", "last", phone, plate, address, parts, labor, supplies,
         discount, deposit, tax, total, balance, tax_rate, hash, lines_hash, first_seen, updated_at, gone_at, plate_norm)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, '', ?)`,
    );
    for (const i of d.invoices)
      invoice.run(i.invoice_no, i.date, i.key, i.name, i.first, i.last, i.phone, i.plate, i.address, i.parts, i.labor, i.supplies,
        i.discount, i.deposit, i.tax, i.total, i.balance, i.tax_rate, i.hash, now, now, normalPlate(i.plate));
    const line = db.prepare(
      `INSERT OR REPLACE INTO im_lines (invoice_no, line_no, code, description, kind, qty, unit, amount, vehicle, year, make, model, trim)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const l of d.lines) {
      const v = parseVehicle(l.vehicle, vehicles);
      line.run(l.invoice_no, l.line_no, l.code, l.description, l.kind, l.qty, l.unit, l.amount, l.vehicle, v.year, v.make, v.model, v.trim);
    }
    db.prepare(
      `INSERT INTO im_imports (started, finished, ok, tries, invoices, lines, added, changed, gone)
       VALUES (?, ?, 1, 1, ?, ?, ?, 0, 0)`,
    ).run(now, now, d.invoices.length, d.lines.length, d.invoices.length);
    db.exec('COMMIT');
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
    db.close();
  }
}
