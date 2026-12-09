// The links between tickets and bills (history/links.ts).
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { openDb } from '../src/db';
import { LinkStore } from '../src/history/links';
import { openImDb } from '../src/invomax/imdb';
import { tempDir } from './tmp';

// What is left of the links: old InvoMax links are kept and read (LinkStore.invomaxLinked / invomaxMarker feed
// the price suggestions), and invoice_finals is made when missing. Nothing writes an InvoMax link any more.
let tmp: { dir: string; done: () => void };
let db: DatabaseSync;
let links: LinkStore;

const insert = (id: number, no: string | null, source: string, at: string, version = 1): void => {
  db.prepare('INSERT INTO invoice_finals (ticket_id, invoice_no, source, linked_at, linked_by, version) VALUES (?, ?, ?, ?, ?, ?)').run(
    id, no, source, at, 'x', version,
  );
};

beforeEach(() => {
  tmp = tempDir();
  db = openDb(join(tmp.dir, 'tickets.db'));
  links = new LinkStore(db);
});

afterEach(() => {
  db.close();
  tmp.done();
});

describe('LinkStore', () => {
  it('makes invoice_finals and invoice_unlinked', () => {
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name);
    expect(names).toEqual(expect.arrayContaining(['invoice_finals', 'invoice_unlinked']));
  });

  it('invomaxLinked is the tickets tied to an InvoMax bill, no others', () => {
    insert(3, '9000001', 'invomax', '2026-11-21T09:00:00');
    insert(4, '9000555', 'typed', '2026-11-21T09:00:00');
    insert(5, null, 'none', '2026-11-21T09:00:00');
    insert(6, '9000003', 'ours', '2026-11-21T09:00:00');
    expect([...links.invomaxLinked()]).toEqual([3]);
  });

  it('invomaxMarker changes with any InvoMax link and with nothing else', () => {
    const empty = links.invomaxMarker();
    insert(4, '9000555', 'typed', '2026-11-21T09:00:00');
    expect(links.invomaxMarker()).toBe(empty);
    insert(3, '9000001', 'invomax', '2026-11-21T09:00:00');
    const one = links.invomaxMarker();
    expect(one).not.toBe(empty);
    db.prepare('UPDATE invoice_finals SET version = 2 WHERE ticket_id = 3').run();
    expect(links.invomaxMarker()).not.toBe(one);
  });

  it('openImDb adds plate_norm and its indexes to an older db', () => {
    const path = join(tmp.dir, 'old.db');
    const old = openImDb(path);
    old.exec('DROP INDEX im_invoices_plate_norm');
    old.exec('ALTER TABLE im_invoices DROP COLUMN plate_norm');
    old.close();
    const upgraded = openImDb(path);
    const cols = (upgraded.prepare('PRAGMA table_info(im_invoices)').all() as { name: string }[]).map((c) => c.name);
    expect(cols).toContain('plate_norm');
    const idx = (upgraded.prepare('PRAGMA index_list(im_invoices)').all() as { name: string }[]).map((i) => i.name);
    expect(idx).toEqual(expect.arrayContaining(['im_invoices_plate_norm', 'im_invoices_phone_date']));
    upgraded.close();
  });
});
