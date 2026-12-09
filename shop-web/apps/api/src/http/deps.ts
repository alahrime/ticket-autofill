// What every route needs, kept on app.locals by createApp().
import type { Request } from 'express';
import type { Accounts } from '../accounts';
import type { OwnBills } from '../billing/ownbills';
import type { Config } from '../config';
import type { History } from '../history/bills';
import type { LinkStore } from '../history/links';
import type { JobIndex } from '../jobs/index';
import type { TicketStore } from '../store';

export type Deps = {
  store: TicketStore;
  accounts: Accounts;
  config: Config;
  links: LinkStore;
  history: History;
  jobs: JobIndex;
  ownBills: OwnBills;
};

export const depsOf = (req: Request): Deps => req.app.locals['deps'] as Deps;
