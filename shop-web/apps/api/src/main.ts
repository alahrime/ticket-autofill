// The shop server: no arguments -> serve on 127.0.0.1:8081; `invite --shop <slug> <email>` -> invite a shop's admin;
// `migrate` -> apply the database's missing migrations as its owner (DATABASE_OWNER_URL);
// `shop-setup --shop <slug> <folder>` -> set a shop's settings and logo from v1-format files (DATABASE_URL).
// Exit codes while serving, for whatever supervises the process: 1 = stopped by an error, restart it;
// 3 = the port is already taken (another copy is serving), don't restart.
import { runCommand, terminalIo } from './cli';
import { loadConfig } from './config';
import { crashExit, logLine, processGuard } from './http/log';
import { startServer } from './server';

const EXIT_PORT_IN_USE = 3;

async function main(args: string[]): Promise<number | null> {
  const code = await runCommand(args, terminalIo(), process.env);
  if (code !== null) return code;
  const config = loadConfig();
  const server = await startServer(config);
  // serving (R13): an uncaught error is logged (class name only) and the process exits for a clean restart;
  // a stray rejected promise is only logged
  process.on('uncaughtException', crashExit(config.log));
  process.on('unhandledRejection', processGuard(config.log));
  logLine(config.log, `started ${config.host}:${server.port}`);
  const ready = config.google && config.appOrigin;
  console.log(
    `Serving on ${config.host}:${server.port}.` +
      (ready ? '' : " Sign-in isn't set up yet: set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and APP_ORIGIN."),
  );
  return null; // keeps running
}

main(process.argv.slice(2)).then(
  (code) => {
    if (code !== null) process.exit(code);
  },
  (e: unknown) => {
    // the shop PC's own console: the reason, never a stack
    const err = e as NodeJS.ErrnoException;
    if (err?.code === 'EADDRINUSE') {
      console.error('The shop server is already running on this port.');
      process.exit(EXIT_PORT_IN_USE);
    }
    console.error(String(err?.message ?? e));
    process.exit(1);
  },
);
