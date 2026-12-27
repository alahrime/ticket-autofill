// The server's commands. `invite --shop <slug> <email> [--role admin|technician]`: the owner invites a shop's
// first admin (until the owner console). `migrate`: applies the migrations the database lacks, as its owner
// (DATABASE_OWNER_URL). `shop-setup --shop <slug> <folder>`: the owner sets a shop's settings, logo and parts catalog
// from files in v1's formats (settings/setup.ts). Both shop commands run as the app role in that shop, in one
// transaction.
import { nowIso } from '@shop/domain';
import type { Role } from './accounts';
import { CatalogStore } from './catalog/store';
import { NO_DATABASE, NO_OWNER_DATABASE, techSignIn } from './config';
import { BadInput } from './errors';
import { Audit } from './people/audit';
import { checkInviteRole, INVITE_DAYS, Invites } from './people/invites';
import { Db } from './pg/db';
import { migrate } from './pg/migrate';
import { readSetupFolder, type SetupKey } from './settings/setup';
import { SettingsStore, type ShopSettings } from './settings/store';

export type CliIo = {
  out(s: string): void;
  /** Warnings (stderr); console.error when not given. */
  err?(s: string): void;
};

/** The Postgres database (DATABASE_URL), as the app role. */
export type CliWhere = { databaseUrl: string };

/** What to type to invite someone (any other command, and v1's `admin`, gets this). */
export const USAGE = 'Use: invite --shop <slug> <email>';

/** `args` without `--<flag> <value>` -> [the rest, the value or undefined]; null when the flag has no value. */
function flagArg(args: string[], flag: string): [string[], string | undefined] | null {
  const at = args.indexOf(flag);
  if (at < 0) return [args, undefined];
  const value = args[at + 1];
  return value === undefined ? null : [[...args.slice(0, at), ...args.slice(at + 2)], value];
}

const shopArg = (args: string[]): [string[], string | undefined] | null => flagArg(args, '--shop');

/** The shop with this slug, or null. */
async function shopIdBySlug(db: Db, slug: string): Promise<number | null> {
  const row = await db.platform((q) => q.one<{ id: number }>('SELECT id FROM shops WHERE slug = $1', [slug]));
  return row?.id ?? null;
}

/** The command in `args` (from the process's `env`) -> its exit code; null for none: serve. */
export async function runCommand(args: string[], io: CliIo, env: NodeJS.ProcessEnv): Promise<number | null> {
  if (!args.length) return null;
  // none of these needs the shop folder (web/): just the database
  if (args.length === 1 && args[0] === 'migrate') return runMigrateCommand(io, env['DATABASE_OWNER_URL'] ?? '');
  const databaseUrl = env['DATABASE_URL'] ?? '';
  if (args[0] === 'shop-setup') return runShopSetupCommand(args, io, { databaseUrl });
  if (args[0] === 'invite') return runInviteCommand(args, io, { databaseUrl, techSignIn: techSignIn(env['MYOPIC_TECH_SIGNIN']) });
  io.out(USAGE);
  return 2;
}

const ROLE_WORDS: Record<string, Role> = { admin: 'admin', technician: 'mechanic' };

/**
 * Runs `invite --shop <slug> <email> [--role admin|technician]` -> exit code: an invite for 7 days and its audit
 * entry (actor cli). A Technician only while technicians' sign-in is on.
 */
export async function runInviteCommand(args: string[], io: CliIo, where: CliWhere & { techSignIn: boolean }): Promise<number> {
  const byShop = shopArg(args);
  const byRole = byShop && flagArg(byShop[0], '--role');
  const role = ROLE_WORDS[byRole?.[1] ?? 'admin'];
  if (!byShop?.[1] || !byRole || byRole[0].length !== 2 || byRole[0][0] !== 'invite' || !role) {
    io.out(USAGE);
    return 2;
  }
  const slug = byShop[1];
  const email = byRole[0][1] as string;
  if (!where.databaseUrl) throw new Error(NO_DATABASE);
  const db = Db.open(where.databaseUrl, { max: 1 });
  try {
    checkInviteRole(role, where.techSignIn);
    const shop = await shopIdBySlug(db, slug);
    if (shop === null) {
      io.out(`No shop ${slug}; nothing changed.`);
      return 1;
    }
    const invite = await db.withShop(shop, async (q) => {
      const made = await new Invites().create(q, email, role, null);
      await new Audit().write(q, { actor: 'cli', action: 'invite.create', target: `invite#${made.id}`, detail: { role } });
      return made;
    });
    io.out(`Invited ${invite.email} to ${slug} as ${role === 'admin' ? 'Admin' : 'Technician'}; it lasts ${INVITE_DAYS} days.`);
    return 0;
  } catch (e) {
    if (!(e instanceof BadInput)) throw e;
    io.out(e.message);
    return 1;
  } finally {
    await db.close();
  }
}

type FieldKey = Exclude<SetupKey, 'logo' | 'parts'>;

/** A setting as `shop-setup` compares and reports it. */
const shown: Record<FieldKey, (s: ShopSettings) => unknown> = {
  shop: (s) => ({ name: s.name, address: s.address, phone: s.phone, hours: s.hours }),
  technicianNames: (s) => s.technicianNames,
  billNotice: (s) => s.billNotice,
  oilChange: (s) => s.oilChange,
  firstInvoiceNo: (s) => s.firstInvoiceNo,
  taxRule: (s) => s.rule,
};

const SETUP_USAGE = 'usage: node shop-web/apps/api/dist/main.js shop-setup --shop <slug> <folder>';

/**
 * Runs `shop-setup --shop <slug> <folder>` on the database in `where` (as the app role) -> exit code. Every key
 * is checked before anything is written; a bad one changes nothing and is named. Prints each setting it changed.
 */
export async function runShopSetupCommand(args: string[], io: CliIo, where: CliWhere, now: () => Date = () => new Date()): Promise<number> {
  const parsed = shopArg(args);
  if (!parsed || parsed[1] === undefined || parsed[0].length !== 2 || parsed[0][0] !== 'shop-setup') {
    io.out(SETUP_USAGE);
    return 1;
  }
  const [[, folder], slug] = parsed as [[string, string], string];
  const read = readSetupFolder(folder);
  if ('bad' in read) {
    io.out(`${read.bad}; nothing changed.`);
    return 1;
  }
  for (const w of read.warnings) (io.err ?? console.error)(`Warning: ${w}`);
  if (!where.databaseUrl) throw new Error(NO_DATABASE);
  const db = Db.open(where.databaseUrl, { max: 1 });
  try {
    const shop = await shopIdBySlug(db, slug);
    if (shop === null) {
      io.out(`No shop ${slug}; nothing changed.`);
      return 1;
    }
    const settings = new SettingsStore();
    const catalog = new CatalogStore();
    const at = nowIso(now());
    const changed = await db.withShop(shop, async (q) => {
      const cur = await settings.get(q);
      const next = { ...cur, ...read.fields };
      const keys = read.given.filter((k): k is FieldKey => k !== 'logo' && k !== 'parts');
      const lines = keys
        .filter((k) => JSON.stringify(shown[k](cur)) !== JSON.stringify(shown[k](next)))
        .map((k) => `${k}: ${JSON.stringify(shown[k](next))}`);
      if (lines.length) await settings.setOwnerFields(q, read.fields, at);
      if (read.logo) {
        const was = await settings.logo(q);
        if (!was || was.type !== read.logo.type || !was.bytes.equals(read.logo.bytes)) {
          await settings.setLogo(q, read.logo, at);
          lines.push(`logo: ${read.logo.type}, ${read.logo.bytes.length} bytes`);
        }
      }
      if (read.parts) {
        const was = await catalog.key(q);
        await catalog.replace(q, read.parts);
        if ((await catalog.key(q)) !== was) lines.push(`parts: ${read.parts.length} parts`);
      }
      return lines;
    });
    if (!changed.length) io.out(`Shop ${slug}: nothing changed (the settings were already so).`);
    else {
      io.out(`Shop ${slug}: changed`);
      for (const line of changed) io.out(`  ${line}`);
    }
    return 0;
  } finally {
    await db.close();
  }
}

/**
 * Runs `migrate` on the database in `ownerUrl` (DATABASE_OWNER_URL: the owner role, which owns the tables; the app
 * role myopic_app must exist) -> exit code. Says what it applied, or that nothing was due.
 */
export async function runMigrateCommand(io: CliIo, ownerUrl: string): Promise<number> {
  if (!ownerUrl) {
    io.out(NO_OWNER_DATABASE);
    return 1;
  }
  const applied = await migrate(ownerUrl);
  io.out(applied.length ? `Applied ${applied.join(', ')}.` : 'The database is up to date; nothing applied.');
  return 0;
}

/** The terminal: lines to stdout, warnings to stderr. */
export function terminalIo(): CliIo {
  return { out: (s) => console.log(s), err: (s) => console.error(s) };
}
