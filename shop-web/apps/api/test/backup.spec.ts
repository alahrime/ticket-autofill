import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { backupFile, backupHealth, backupNow, copyBackups, lastGoodBackup, pruneBackups, restoreBackup } from '../src/backup';
import { runCopyBackupsCommand, runRestoreCommand } from '../src/cli';
import { type Config, loadConfig } from '../src/config';
import { BadInput } from '../src/errors';
import { openImDb } from '../src/invomax/imdb';
import { releaseLock, takeLock } from '../src/invomax/import';
import { tempDir } from './tmp';

let tmp: { dir: string; done: () => void };
let cfg: Config;
const NOW = new Date(2026, 10, 21, 2, 0, 0); // local 2026-11-21 02:00
const SAME = { allowSameDrive: true }; // temp dirs share one drive

beforeEach(() => {
  tmp = tempDir();
  cfg = loadConfig({ SHOP_ROOT: tmp.dir });
});
afterEach(() => tmp.done());

const makeDb = (path: string, value: string): void => {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('CREATE TABLE IF NOT EXISTS tickets (v TEXT)');
  db.prepare('INSERT INTO tickets (v) VALUES (?)').run(value);
  db.close();
};
const rows = (path: string): string[] => {
  const db = new DatabaseSync(path);
  try {
    return (db.prepare('SELECT v FROM tickets ORDER BY rowid').all() as { v: string }[]).map((r) => r.v);
  } finally {
    db.close();
  }
};
/** Real (tiny, valid) sqlite backups in the backups folder. */
const real = (names: string[]): void => {
  mkdirSync(cfg.backups, { recursive: true });
  for (const n of names) makeDb(join(cfg.backups, n), n);
};
const touch = (dir: string, names: string[]): void => {
  mkdirSync(dir, { recursive: true });
  for (const n of names) writeFileSync(join(dir, n), n);
};
const day = (start: Date, i: number): string => {
  const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
/** A drive root that does not exist on this PC (probed, so the test is deterministic). */
const missingRoot = (): string => {
  for (const l of 'ZYXWVUTSRQ') if (!existsSync(`${l}:\\`)) return `${l}:\\`;
  throw new Error('no free drive letter to probe');
};
const freePort = (): Promise<number> =>
  new Promise((ok) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => ok(p));
    });
  });

describe('backupNow', () => {
  it('writes both files, readable and holding the rows', async () => {
    makeDb(cfg.db, 'JANE DOE');
    openImDb(cfg.invomaxDb).close();
    const r = await backupNow(cfg, NOW);
    expect(r.tickets).toBe(join(cfg.backups, 'tickets-2026-11-21.db'));
    expect(r.invomax).toBe(join(cfg.backups, 'invomax-2026-11-21.db'));
    expect(rows(r.tickets)).toEqual(['JANE DOE']);
    const im = new DatabaseSync(r.invomax as string);
    expect(im.prepare('SELECT count(*) AS n FROM im_invoices').get()).toEqual({ n: 0 });
    im.close();
    expect(readdirSync(cfg.backups).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('skips invomax when there is no invomax.db, and overwrites that day', async () => {
    makeDb(cfg.db, 'a');
    expect((await backupNow(cfg, NOW)).invomax).toBeNull();
    makeDb(cfg.db, 'b');
    const r = await backupNow(cfg, NOW);
    expect(rows(r.tickets)).toEqual(['a', 'b']);
    expect(readdirSync(cfg.backups)).toEqual(['tickets-2026-11-21.db']);
  });

  it('works while another connection holds an open write transaction', async () => {
    makeDb(cfg.db, 'committed');
    const other = new DatabaseSync(cfg.db);
    other.exec('BEGIN IMMEDIATE');
    other.prepare('INSERT INTO tickets (v) VALUES (?)').run('pending');
    try {
      const r = await backupNow(cfg, NOW);
      expect(rows(r.tickets)).toEqual(['committed']);
    } finally {
      other.exec('ROLLBACK');
      other.close();
    }
  });

  it('never makes a tickets.db that is not there (the source is opened read-only)', async () => {
    expect(existsSync(cfg.db)).toBe(false);
    await expect(backupNow(cfg, NOW)).rejects.toThrow();
    expect(existsSync(cfg.db)).toBe(false);
    expect(existsSync(cfg.backups) ? readdirSync(cfg.backups) : []).toEqual([]);
  });

  it('backupFile backs up one of the two on its own', async () => {
    makeDb(cfg.db, 'a');
    writeFileSync(cfg.invomaxDb, 'not a database: a damaged invomax.db'.repeat(50));
    await expect(backupFile(cfg, 'invomax', NOW)).rejects.toThrow();
    expect(await backupFile(cfg, 'tickets', NOW)).toBe(join(cfg.backups, 'tickets-2026-11-21.db'));
    expect(readdirSync(cfg.backups)).toEqual(['tickets-2026-11-21.db']);
    rmSync(cfg.invomaxDb);
    expect(await backupFile(cfg, 'invomax', NOW)).toBeNull(); // no invomax.db: nothing to back up
  });

  it('throws and leaves no .tmp when the source is not a database', async () => {
    writeFileSync(cfg.db, 'this is not a database file at all, just text'.repeat(50));
    await expect(backupNow(cfg, NOW)).rejects.toThrow();
    expect(existsSync(cfg.backups) ? readdirSync(cfg.backups) : []).toEqual([]);
  });
});

describe('pruneBackups', () => {
  it('keeps the newest 90 tickets files', () => {
    const start = new Date(2026, 0, 1);
    const names = Array.from({ length: 100 }, (_, i) => `tickets-${day(start, i)}.db`);
    touch(cfg.backups, names);
    const removed = pruneBackups(cfg.backups, NOW);
    expect(removed.sort()).toEqual(names.slice(0, 10).sort());
    expect(readdirSync(cfg.backups)).toHaveLength(90);
    expect(readdirSync(cfg.backups)).toContain(names[99]);
  });

  it('keeps 14 daily plus one per month for 24 months of invomax files', () => {
    const start = new Date(2024, 0, 1);
    const names: string[] = [];
    for (let i = 0; i < 912; i++) names.push(`invomax-${day(start, i)}.db`); // ~30 months, to 2026-06-30
    touch(cfg.backups, names);
    pruneBackups(cfg.backups, NOW);
    const left = readdirSync(cfg.backups).sort();
    expect(left.length).toBeLessThanOrEqual(38);
    expect(left.length).toBeGreaterThanOrEqual(24);
    for (const n of names.slice(-14)) expect(left).toContain(n);
    expect(left).toContain('invomax-2026-06-01.db'); // first of the month kept
    expect(left).toContain('invomax-2024-07-01.db'); // the 24th month back (2024-07..2026-06)
    expect(left).not.toContain('invomax-2024-06-01.db'); // the 25th month is gone
    expect(left).not.toContain('invomax-2026-06-10.db');
  });

  it('keeps the earliest file of a month when the first is missing', () => {
    touch(cfg.backups, ['invomax-2026-05-03.db', 'invomax-2026-05-04.db']);
    const start = new Date(2026, 5, 1);
    touch(cfg.backups, Array.from({ length: 20 }, (_, i) => `invomax-${day(start, i)}.db`));
    pruneBackups(cfg.backups, NOW);
    const left = readdirSync(cfg.backups);
    expect(left).toContain('invomax-2026-05-03.db');
    expect(left).not.toContain('invomax-2026-05-04.db');
  });

  it('leaves offsite.json and unknown files alone', () => {
    const start = new Date(2026, 0, 1);
    const names = Array.from({ length: 100 }, (_, i) => `tickets-${day(start, i)}.db`);
    const odd = [
      'offsite.json',
      'notes.txt',
      'tickets-2026-01-01.db.tmp',
      'tickets-2026-1-1.db',
      'tickets-backup-2026-01-01.db',
      'invomax-2026-01-01.db.bak',
    ];
    touch(cfg.backups, [...names, ...odd]);
    pruneBackups(cfg.backups, NOW);
    const left = readdirSync(cfg.backups);
    for (const o of odd) expect(left).toContain(o);
  });

  it('returns [] for a missing folder', () => {
    expect(pruneBackups(join(tmp.dir, 'nope'), NOW)).toEqual([]);
  });
});

describe('lastGoodBackup and backupHealth', () => {
  it('reads the newest tickets date', () => {
    expect(lastGoodBackup(cfg.backups)).toBeNull();
    touch(cfg.backups, ['tickets-2026-11-19.db', 'tickets-2026-11-20.db', 'invomax-2026-11-21.db']);
    expect(lastGoodBackup(cfg.backups)).toEqual(new Date(2026, 10, 20));
  });

  it('flags stale after 2 days and reports offsite', () => {
    const none = { invomax: null, offsite: null, offsite_stale: false, offsite_failed: null };
    expect(backupHealth(cfg.backups, NOW)).toEqual({ last: null, stale: true, ...none });
    touch(cfg.backups, ['tickets-2026-11-20.db']);
    expect(backupHealth(cfg.backups, NOW)).toEqual({ last: '2026-11-20', stale: false, ...none });
    expect(backupHealth(cfg.backups, new Date(2026, 10, 23, 3)).stale).toBe(true);
    writeFileSync(join(cfg.backups, 'offsite.json'), JSON.stringify({ at: '2026-11-20T10:00:00.000Z', target: 'E:\\shop-backups' }));
    expect(backupHealth(cfg.backups, NOW).offsite).toBe('2026-11-20T10:00:00.000Z');
    writeFileSync(join(cfg.backups, 'offsite.json'), '{not json');
    expect(backupHealth(cfg.backups, NOW).offsite).toBeNull();
  });

  it('is stale when the invomax backup is old, though the tickets one is new (when there is an invomax.db)', () => {
    touch(cfg.backups, ['tickets-2026-11-21.db', 'invomax-2026-11-17.db']);
    expect(backupHealth(cfg.backups, NOW, cfg.invomaxDb)).toMatchObject({ last: '2026-11-21', invomax: '2026-11-17', stale: false });
    writeFileSync(cfg.invomaxDb, '');
    expect(backupHealth(cfg.backups, NOW, cfg.invomaxDb)).toMatchObject({ last: '2026-11-21', invomax: '2026-11-17', stale: true });
    touch(cfg.backups, ['invomax-2026-11-20.db']);
    expect(backupHealth(cfg.backups, NOW, cfg.invomaxDb)).toMatchObject({ invomax: '2026-11-20', stale: false });
    rmSync(join(cfg.backups, 'invomax-2026-11-20.db'));
    rmSync(join(cfg.backups, 'invomax-2026-11-17.db'));
    expect(backupHealth(cfg.backups, NOW, cfg.invomaxDb)).toMatchObject({ invomax: null, stale: true });
  });

  it('the copy off this PC goes stale after 7 days, or at once when the last copy failed', () => {
    touch(cfg.backups, ['tickets-2026-11-21.db']);
    const at = (iso: string): void => writeFileSync(join(cfg.backups, 'offsite.json'), JSON.stringify({ at: iso, target: 'E:\\shop-backups' }));
    at(new Date(2026, 10, 14, 3).toISOString());
    expect(backupHealth(cfg.backups, NOW)).toMatchObject({ offsite_stale: false, offsite_failed: null });
    at(new Date(2026, 10, 13, 23).toISOString());
    expect(backupHealth(cfg.backups, NOW)).toMatchObject({ offsite_stale: true, offsite_failed: null });
    at(new Date(2026, 10, 20, 3).toISOString());
    writeFileSync(join(cfg.backups, 'offsite-attempt.json'), JSON.stringify({ at: NOW.toISOString(), ok: false, error: 'Error ENOSPC' }));
    expect(backupHealth(cfg.backups, NOW)).toMatchObject({ offsite_stale: true, offsite_failed: 'Error ENOSPC' });
    writeFileSync(join(cfg.backups, 'offsite-attempt.json'), JSON.stringify({ at: NOW.toISOString(), ok: true, error: null }));
    expect(backupHealth(cfg.backups, NOW)).toMatchObject({ offsite_stale: false, offsite_failed: null });
  });
});

describe('copyBackups', () => {
  it('copies, is idempotent, and writes offsite.json', async () => {
    real(['tickets-2026-11-20.db', 'invomax-2026-11-20.db']);
    touch(cfg.backups, ['notes.txt']);
    const target = join(tmp.dir, 'usb', 'shop-backups');
    expect(await copyBackups(cfg.backups, target, NOW, SAME)).toEqual({ copied: 2, skipped: 0 });
    expect(readdirSync(target).sort()).toEqual(['invomax-2026-11-20.db', 'tickets-2026-11-20.db']);
    expect(await copyBackups(cfg.backups, target, NOW, SAME)).toEqual({ copied: 0, skipped: 2 });
    const o = JSON.parse(readFileSync(join(cfg.backups, 'offsite.json'), 'utf8')) as { at: string; target: string };
    expect(o).toEqual({ at: NOW.toISOString(), target });
  });

  it('recopies a same-size file whose mtime differs, and keeps the source mtime on the copy', async () => {
    real(['tickets-2026-11-20.db']);
    const target = join(tmp.dir, 'usb');
    const src = join(cfg.backups, 'tickets-2026-11-20.db');
    const when = new Date(2026, 10, 20, 2, 0, 0);
    utimesSync(src, when, when);
    expect(await copyBackups(cfg.backups, target, NOW, SAME)).toEqual({ copied: 1, skipped: 0 });
    expect(Math.abs(statSync(join(target, 'tickets-2026-11-20.db')).mtimeMs - when.getTime())).toBeLessThan(2000);
    expect(await copyBackups(cfg.backups, target, NOW, SAME)).toEqual({ copied: 0, skipped: 1 });
    const later = new Date(2026, 10, 20, 5, 0, 0); // same name and size, different time
    utimesSync(src, later, later);
    expect(await copyBackups(cfg.backups, target, NOW, SAME)).toEqual({ copied: 1, skipped: 0 });
  });

  it('records each attempt beside offsite.json: a failed one by its error class, then a good one', async () => {
    real(['tickets-2026-11-20.db']);
    const target = join(tmp.dir, 'usb');
    const corrupt = (p: string): void => writeFileSync(p, 'not the same bytes');
    await expect(copyBackups(cfg.backups, target, NOW, { ...SAME, afterCopy: corrupt })).rejects.toThrow('copy did not match');
    const attempt = (): unknown => JSON.parse(readFileSync(join(cfg.backups, 'offsite-attempt.json'), 'utf8'));
    expect(attempt()).toEqual({ at: NOW.toISOString(), ok: false, error: 'Error' });
    expect(backupHealth(cfg.backups, NOW)).toMatchObject({ offsite: null, offsite_stale: true, offsite_failed: 'Error' });
    await copyBackups(cfg.backups, target, NOW, SAME);
    expect(attempt()).toEqual({ at: NOW.toISOString(), ok: true, error: null });
    expect(backupHealth(cfg.backups, NOW)).toMatchObject({ offsite: NOW.toISOString(), offsite_stale: false, offsite_failed: null });
  });

  it('prunes the target after a good copy by the same rule, dated names only', async () => {
    real(['tickets-2026-11-20.db']);
    const target = join(tmp.dir, 'usb');
    const start = new Date(2026, 0, 1);
    const old = Array.from({ length: 100 }, (_, i) => `tickets-${day(start, i)}.db`); // 2026-01-01 .. 2026-04-10
    touch(target, [...old, 'notes.txt', 'tickets-2026-01-01.db.tmp']);
    expect(await copyBackups(cfg.backups, target, NOW, SAME)).toEqual({ copied: 1, skipped: 0 });
    const left = readdirSync(target);
    expect(left.filter((n) => /^tickets-\d{4}-\d{2}-\d{2}\.db$/.test(n))).toHaveLength(90);
    expect(left).toContain('tickets-2026-11-20.db');
    expect(left).not.toContain(old[10]); // the oldest 11 went: 89 old ones plus the new copy are kept
    expect(left).toContain(old[11]);
    expect(left).toContain('notes.txt');
    expect(left).toContain('tickets-2026-01-01.db.tmp');
  });

  it('does not prune the target when the copy fails', async () => {
    real(['tickets-2026-11-20.db']);
    const target = join(tmp.dir, 'usb');
    const start = new Date(2026, 0, 1);
    touch(target, Array.from({ length: 100 }, (_, i) => `tickets-${day(start, i)}.db`));
    const corrupt = (p: string): void => writeFileSync(p, 'not the same bytes');
    await expect(copyBackups(cfg.backups, target, NOW, { ...SAME, afterCopy: corrupt })).rejects.toThrow();
    expect(readdirSync(target)).toHaveLength(100);
  });

  it('skips a backup the prune deleted while the copy ran (no ENOENT), and still writes offsite.json', async () => {
    real(['tickets-2026-11-20.db', 'invomax-2026-11-20.db']);
    const target = join(tmp.dir, 'usb');
    const gone = join(cfg.backups, 'invomax-2026-11-20.db');
    const r = await copyBackups(cfg.backups, target, NOW, { ...SAME, afterCopy: () => rmSync(gone, { force: true }) });
    expect(r).toEqual({ copied: 1, skipped: 0 });
    expect(readdirSync(target)).toEqual(['tickets-2026-11-20.db']);
    expect(existsSync(join(cfg.backups, 'offsite.json'))).toBe(true);
  });

  it('fails a copy that differs from its source by one byte, deletes it and writes no offsite.json', async () => {
    real(['tickets-2026-11-20.db']);
    const target = join(tmp.dir, 'usb');
    const corrupt = (tmpPath: string): void => {
      const b = readFileSync(tmpPath);
      const at = b.length - 1; // the file's last byte: a quick_check could well pass it
      b[at] = (b[at] ?? 0) ^ 0x01;
      writeFileSync(tmpPath, b);
    };
    await expect(copyBackups(cfg.backups, target, NOW, { ...SAME, afterCopy: corrupt })).rejects.toThrow('copy did not match');
    expect(existsSync(join(cfg.backups, 'offsite.json'))).toBe(false);
    expect(readdirSync(target)).toEqual([]);
  });

  it('copies off the event loop: requests are answered while a copy waits', async () => {
    real(['tickets-2026-11-20.db', 'invomax-2026-11-20.db']);
    let release!: () => void;
    const hold = new Promise<void>((ok) => (release = ok));
    let held = 0;
    let reached!: () => void;
    const atCheck = new Promise<void>((ok) => (reached = ok));
    let ticks = 0;
    const timer = setInterval(() => ticks++, 1); // counts while the copy runs: the event loop is free
    const copy = copyBackups(cfg.backups, join(tmp.dir, 'usb'), NOW, {
      ...SAME,
      afterCopy: () => {
        held++;
        reached();
        return hold;
      },
    });
    await atCheck;
    const at = ticks;
    await new Promise<void>((ok) => setTimeout(ok, 20)); // a timer still runs while the copy is held
    clearInterval(timer);
    expect([ticks > at, held]).toEqual([true, 1]);
    expect(existsSync(join(cfg.backups, 'offsite.json'))).toBe(false); // not complete yet
    release();
    expect(await copy).toEqual({ copied: 2, skipped: 0 });
    expect(existsSync(join(cfg.backups, 'offsite.json'))).toBe(true);
  });

  it('refuses a target on the same drive as the backups', async () => {
    real(['tickets-2026-11-20.db']);
    await expect(copyBackups(cfg.backups, join(tmp.dir, 'usb'), NOW)).rejects.toThrow(BadInput);
    await expect(copyBackups(cfg.backups, join(tmp.dir, 'usb'), NOW)).rejects.toThrow('that drive holds the backups already');
    expect(existsSync(join(cfg.backups, 'offsite.json'))).toBe(false);
  });

  it('throws BadInput for a missing drive and writes no offsite.json', async () => {
    real(['tickets-2026-11-20.db']);
    const root = missingRoot();
    expect(existsSync(root)).toBe(false);
    await expect(copyBackups(cfg.backups, join(root, 'shop-backups'), NOW, SAME)).rejects.toThrow(BadInput);
    await expect(copyBackups(cfg.backups, join(root, 'shop-backups'), NOW, SAME)).rejects.toThrow('drive not found');
    expect(existsSync(join(cfg.backups, 'offsite.json'))).toBe(false);
  });
});

describe('restoreBackup', () => {
  let listener: Server | undefined;
  afterEach(async () => {
    if (listener) await new Promise((ok) => listener?.close(ok));
    listener = undefined;
  });
  const listen = (): Promise<number> =>
    new Promise((ok) => {
      listener = createServer().listen(0, '127.0.0.1', () => ok((listener?.address() as { port: number }).port));
    });

  it('refuses while a listener is on the port', async () => {
    makeDb(cfg.db, 'now');
    const good = await backupNow(cfg, NOW);
    const busy = { ...cfg, port: await listen() };
    await expect(restoreBackup(good.tickets, busy)).rejects.toThrow('stop the shop server first');
    expect(rows(cfg.db)).toEqual(['now']);
  });

  it('restores on a free port and sets the old file aside', async () => {
    makeDb(cfg.db, 'old');
    const good = await backupNow(cfg, NOW);
    makeDb(cfg.db, 'newer');
    writeFileSync(`${cfg.db}-wal`, '');
    const aside = await restoreBackup(good.tickets, { ...cfg, port: await freePort() });
    expect(aside).toMatch(/^tickets\.db\.before-restore-\d{8}-\d{6}$/);
    expect(rows(cfg.db)).toEqual(['old']);
    expect(rows(join(tmp.dir, aside))).toEqual(['old', 'newer']);
    expect(existsSync(`${cfg.db}-wal`)).toBe(false);
    expect(readdirSync(tmp.dir).filter((n) => n.includes('.restoring'))).toEqual([]);
  });

  it('restores invomax.db by the file name prefix', async () => {
    makeDb(cfg.db, 'x');
    openImDb(cfg.invomaxDb).close();
    const r = await backupNow(cfg, NOW);
    const aside = await restoreBackup(r.invomax as string, { ...cfg, port: await freePort() });
    expect(aside).toMatch(/^invomax\.db\.before-restore-/);
    expect(existsSync(cfg.invomaxDb)).toBe(true);
  });

  it('refuses a corrupt backup before moving anything', async () => {
    makeDb(cfg.db, 'keep');
    const good = await backupNow(cfg, NOW);
    const bytes = readFileSync(good.tickets);
    for (let i = 0; i < bytes.length; i += 7) bytes[i] = 0xff;
    writeFileSync(good.tickets, bytes);
    await expect(restoreBackup(good.tickets, { ...cfg, port: await freePort() })).rejects.toThrow();
    expect(rows(cfg.db)).toEqual(['keep']);
    expect(readdirSync(tmp.dir).filter((n) => n.includes('before-restore') || n.includes('.restoring'))).toEqual([]);
  });

  it('treats a non-refused connect error as the server being up', async () => {
    makeDb(cfg.db, 'now');
    const good = await backupNow(cfg, NOW);
    const odd = { ...cfg, host: '256.256.256.256', port: await freePort() }; // an error that is not ECONNREFUSED
    await expect(restoreBackup(good.tickets, odd)).rejects.toThrow('stop the shop server first');
    expect(rows(cfg.db)).toEqual(['now']);
  });

  it('puts the old files back when the final rename fails', async () => {
    makeDb(cfg.db, 'old');
    const good = await backupNow(cfg, NOW);
    makeDb(cfg.db, 'newer');
    writeFileSync(`${cfg.db}-wal`, '');
    const failing = (from: string, to: string): void => {
      if (from.endsWith('.restoring')) throw new Error('EPERM: simulated'); // only the swap-in fails
      renameSync(from, to);
    };
    const err = (await restoreBackup(good.tickets, { ...cfg, port: await freePort() }, { rename: failing }).catch((e: Error) => e)) as Error;
    expect(err.message).toContain('undone');
    expect(err.message).not.toContain('Nothing restored');
    expect(existsSync(`${cfg.db}-wal`)).toBe(true);
    expect(rows(cfg.db)).toEqual(['old', 'newer']);
    expect(readdirSync(tmp.dir).filter((n) => n.includes('before-restore') || n.includes('.restoring'))).toEqual([]);
  });

  it('names where the data sits when the rollback fails too', async () => {
    makeDb(cfg.db, 'old');
    const good = await backupNow(cfg, NOW);
    let swapped = false;
    const failing = (from: string, to: string): void => {
      if (to === cfg.db) throw new Error('EPERM: simulated');
      if (from === cfg.db && swapped) throw new Error('EPERM: rollback');
      if (to.includes('before-restore')) swapped = true;
      renameSync(from, to);
    };
    const err = (await restoreBackup(good.tickets, { ...cfg, port: await freePort() }, { rename: failing }).catch((e: Error) => e)) as Error;
    expect(err.message).toMatch(/tickets\.db\.before-restore-\d{8}-\d{6}/);
    expect(err.message).toContain(`${cfg.db}.restoring`);
    expect(existsSync(`${cfg.db}.restoring`)).toBe(true);
    const aside = readdirSync(tmp.dir).find((n) => n.includes('before-restore')) as string;
    expect(rows(join(tmp.dir, aside))).toEqual(['old']);
  });

  it('refuses a database of the wrong kind before moving anything', async () => {
    makeDb(cfg.db, 'keep');
    openImDb(cfg.invomaxDb).close();
    const r = await backupNow(cfg, NOW);
    const wrong = join(tmp.dir, 'tickets-2026-11-20.db'); // an invomax file named like a tickets backup
    copyFileSync(r.invomax as string, wrong);
    await expect(restoreBackup(wrong, { ...cfg, port: await freePort() })).rejects.toThrow('not a tickets backup');
    const wrong2 = join(tmp.dir, 'invomax-2026-11-20.db'); // and the other way round
    copyFileSync(r.tickets, wrong2);
    await expect(restoreBackup(wrong2, { ...cfg, port: await freePort() })).rejects.toThrow('not a invomax backup');
    expect(rows(cfg.db)).toEqual(['keep']);
    expect(readdirSync(tmp.dir).filter((n) => n.includes('before-restore') || n.includes('.restoring'))).toEqual([]);
  });

  it('refuses an invomax restore while an import holds the lock', async () => {
    makeDb(cfg.db, 'x');
    openImDb(cfg.invomaxDb).close();
    const r = await backupNow(cfg, NOW);
    const lock = takeLock(cfg.importDir);
    expect(lock).not.toBeNull();
    try {
      await expect(restoreBackup(r.invomax as string, { ...cfg, port: await freePort() })).rejects.toThrow(
        'an InvoMax import is running; try again later',
      );
    } finally {
      if (lock) releaseLock(lock);
    }
    expect(readdirSync(tmp.dir).filter((n) => n.includes('before-restore') || n.includes('.restoring'))).toEqual([]);
    await expect(restoreBackup(r.invomax as string, { ...cfg, port: await freePort() })).resolves.toMatch(/^invomax\.db\.before-restore-/);
  });

  it('rejects an unknown file name', async () => {
    writeFileSync(join(tmp.dir, 'other.db'), 'x');
    await expect(restoreBackup(join(tmp.dir, 'other.db'), { ...cfg, port: await freePort() })).rejects.toThrow(BadInput);
  });
});

describe('CLI wrappers', () => {
  it('copy-backups says drive not found for a missing drive and returns 1', async () => {
    const out: string[] = [];
    const drive = missingRoot().slice(0, 2);
    expect(await runCopyBackupsCommand(cfg, drive, (s) => out.push(s))).toBe(1);
    expect(out.join(' ')).toContain('drive not found');
  });

  it('restore prints the set-aside name', async () => {
    makeDb(cfg.db, 'v');
    const good = await backupNow(cfg, NOW);
    const out: string[] = [];
    expect(await runRestoreCommand({ ...cfg, port: await freePort() }, good.tickets, (s) => out.push(s))).toBe(0);
    expect(out.join(' ')).toContain('before-restore');
  });

  it.each(['D', '..', 'C:\\hunni', 'C:\\hunni\\files', 'E:foo', ''])('copy-backups refuses %p as a drive', async (drive) => {
    const out: string[] = [];
    expect(await runCopyBackupsCommand(cfg, drive, (s) => out.push(s))).toBe(1);
    expect(out.join(' ')).toContain('give a drive letter, like D:');
  });

  it('copy-backups refuses the drive that holds the backups', async () => {
    const out: string[] = [];
    const own = { ...cfg, backups: 'C:\\somewhere\\backups' };
    expect(await runCopyBackupsCommand(own, 'c:', (s) => out.push(s))).toBe(1);
    expect(out.join(' ')).toContain('that drive holds the backups already; use the USB drive');
  });
});
