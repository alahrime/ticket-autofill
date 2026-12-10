// The links between tickets and bills (history/links.ts).
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { openDb } from '../src/db';
import { LinkStore } from '../src/history/links';
import { emptyImDb, openImDb } from '../src/legacy/imdb';
import { seedLegacy } from './legacy-seed';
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

  it('openImDb reads an existing invomax.db and can never write it', () => {
    const path = join(tmp.dir, 'invomax.db');
    seedLegacy(path, [{ no: '9000001', date: '2026-11-20', name: 'JANE DOE', phone: '(555)010-0000', plate: 'XKS-4827', vehicle: '', total: 100, lines: [] }]);
    const im = openImDb(path);
    try {
      expect(im.prepare('SELECT invoice_no, phone, plate_norm FROM im_invoices').all()).toEqual([
        { invoice_no: '9000001', phone: '5550100000', plate_norm: 'XKS4827' },
      ]);
      expect(() => im.exec('UPDATE im_invoices SET total = 0')).toThrow(/readonly/);
    } finally {
      im.close();
    }
  });

  it('with no invomax.db: openImDb fails, emptyImDb has the tables with no rows and takes no writes, and no file is made', () => {
    const path = join(tmp.dir, 'invomax.db');
    expect(() => openImDb(path)).toThrow();
    const im = emptyImDb();
    try {
      for (const t of ['im_invoices', 'im_lines', 'im_imports'])
        expect((im.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n).toBe(0);
      expect(() => im.exec("INSERT INTO im_imports (started, finished, ok, tries, invoices, lines, added, changed, gone) VALUES ('', '', 1, 1, 0, 0, 0, 0, 0)")).toThrow(/readonly/);
    } finally {
      im.close();
    }
    expect(existsSync(path)).toBe(false);
    expect(readdirSync(tmp.dir).filter((f) => f.startsWith('invomax'))).toEqual([]);
  });
});
