// `admin <name> [--shop <slug>]`: makes or resets a shop's admin from the command line (shop.py main()). The shop
// is MYOPIC_SHOP's (config.shopSlug) unless --shop names another. `migrate`: applies the migrations the database
// lacks, as its owner (DATABASE_OWNER_URL).
import { createInterface } from 'node:readline';
import { Invalid } from '@shop/domain';
import { Accounts, makeAdmin, shopIdBySlug } from './accounts';
import { NO_DATABASE, NO_OWNER_DATABASE } from './config';
import { Db } from './pg/db';
import { migrate } from './pg/migrate';

export type CliIo = {
  prompt(q: string, hidden: boolean): Promise<string>;
  out(s: string): void;
};

/** The Postgres database (DATABASE_URL) and the shop when no --shop is given (MYOPIC_SHOP): loadConfig() has both. */
export type CliWhere = { databaseUrl: string; shopSlug: string };

/** `args` without `--shop <slug>` -> [the rest, the slug or undefined]; null when --shop has no slug. */
function shopArg(args: string[]): [string[], string | undefined] | null {
  const at = args.indexOf('--shop');
  if (at < 0) return [args, undefined];
  const slug = args[at + 1];
  return slug === undefined ? null : [[...args.slice(0, at), ...args.slice(at + 2)], slug];
}

/** Runs `admin <name> [--shop <slug>]` on the database in `where` -> exit code. Never echoes the password. */
export async function runAdminCommand(
  args: string[],
  io: CliIo,
  where: CliWhere,
): Promise<number> {
  const parsed = shopArg(args);
  if (!parsed || parsed[0].length !== 2 || parsed[0][0] !== 'admin') {
    io.out('usage: node shop-web/apps/api/dist/main.js admin <name>');
    return 1;
  }
  const [[, who], slug = where.shopSlug] = parsed;
  if (!where.databaseUrl) throw new Error(NO_DATABASE);
  const db = Db.open(where.databaseUrl, { max: 1 });
  let name: string;
  try {
    const shop = await shopIdBySlug(db, slug);
    if (shop === null) {
      io.out(`No shop ${slug}; nothing changed.`);
      return 1;
    }
    const password = await io.prompt('New password (10+ characters): ', true);
    if (password !== (await io.prompt('Same password again: ', true))) {
      io.out("The passwords don't match; nothing changed.");
      return 1;
    }
    name = (await db.withShop(shop, (q) => makeAdmin(q, new Accounts(db), who, password))).name;
  } catch (e) {
    if (!(e instanceof Invalid)) throw e;
    io.out(Object.values(e.errors).join('; '));
    return 1;
  } finally {
    await db.close();
  }
  io.out(
    `Admin ${name} is ready; sign in at /admin. A running server keeps its lockout until the server is restarted.`,
  );
  return 0;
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

/** Prompts on the terminal; a hidden prompt shows nothing of what is typed (like Python's getpass). */
export function terminalIo(): CliIo {
  // Piped input (not a terminal): one reader for every prompt, so lines that arrive together aren't lost.
  const lines: string[] = [];
  const waiting: Array<(line: string) => void> = [];
  let ended = false;
  let rl: ReturnType<typeof createInterface> | undefined;
  const nextLine = (): Promise<string> => {
    if (!rl) {
      rl = createInterface({ input: process.stdin, terminal: false });
      rl.on('line', (line) => {
        const wake = waiting.shift();
        if (wake) wake(line);
        else lines.push(line);
      });
      rl.on('close', () => {
        ended = true;
        for (const wake of waiting.splice(0)) wake('');
      });
    }
    const line = lines.shift();
    if (line !== undefined || ended) return Promise.resolve(line ?? '');
    return new Promise((ok) => waiting.push(ok));
  };
  return {
    out: (s) => console.log(s),
    prompt: async (q, hidden) => {
      const stdin = process.stdin;
      if (!hidden || !stdin.isTTY) {
        if (hidden) process.stderr.write('Warning: password input may be shown.\n'); // as Python's GetPassWarning
        process.stdout.write(q);
        return nextLine(); // the caller exits the process when done (stdin stays open)
      }
      process.stdout.write(q);
      return new Promise((ok, fail) => {
        let typed = '';
        stdin.setRawMode(true);
        stdin.setEncoding('utf8');
        stdin.resume();
        const done = (): void => {
          stdin.off('data', onData);
          stdin.setRawMode(false);
          stdin.pause();
          process.stdout.write('\n');
        };
        const onData = (chunk: string): void => {
          for (const c of chunk) {
            if (c === '\r' || c === '\n' || c === '\u0003') {
              done();
              if (c === '\u0003') fail(new Error('cancelled'));
              else ok(typed);
              return;
            }
            if (c === '\u007f' || c === '\b')
              typed = [...typed].slice(0, -1).join('');
            else if (c >= ' ') typed += c;
          }
        };
        stdin.on('data', onData);
      });
    },
  };
}
