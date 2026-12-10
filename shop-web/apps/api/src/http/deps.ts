// What every route needs, kept on app.locals by createApp(). Until every store is on Postgres, the stores not
// ported yet still sit on tickets.db (SQLite) next to `pg`.
import type { Request } from 'express';
import type { Accounts } from '../accounts';
import type { OwnBills } from '../billing/ownbills';
import type { Config } from '../config';
import type { History } from '../history/bills';
import type { LinkStore } from '../history/links';
import type { JobIndex } from '../jobs/index';
import type { Db } from '../pg/db';
import type { TicketStore } from '../store';

export type Deps = {
  /** Postgres: accounts and sessions now, every shop's data by the end of phase 2. */
  pg: Db;
  store: TicketStore;
  accounts: Accounts;
  config: Config;
  links: LinkStore;
  history: History;
  jobs: JobIndex;
  ownBills: OwnBills;
};

export const depsOf = (req: Request): Deps => req.app.locals['deps'] as Deps;
