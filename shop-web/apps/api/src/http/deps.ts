// What every route needs, kept on app.locals by createApp(). Every store is on Postgres (`pg`): each call takes the
// request's in-shop q.
import type { Request } from 'express';
import type { CatalogStore } from '../catalog/store';
import type { OwnBills } from '../billing/ownbills';
import type { Config } from '../config';
import type { History } from '../history/bills';
import type { LinkStore } from '../history/links';
import type { JobIndex } from '../jobs/index';
import type { Audit } from '../people/audit';
import type { Invites } from '../people/invites';
import type { Memberships } from '../people/memberships';
import type { Passkeys } from '../people/passkeys';
import type { People } from '../people/people';
import type { RateLimit } from '../people/ratelimit';
import type { Db } from '../pg/db';
import type { SettingsStore } from '../settings/store';
import type { Google } from '../signin/google';
import type { PasskeyCeremonies } from '../signin/passkeys';
import type { Sessions } from '../signin/sessions';
import type { TicketStore } from '../store';

export type Deps = {
  /** Postgres: people, sessions and every shop's data. */
  pg: Db;
  store: TicketStore;
  config: Config;
  links: LinkStore;
  history: History;
  jobs: JobIndex;
  ownBills: OwnBills;
  /** Each shop's settings and logo. */
  settings: SettingsStore;
  /** Each shop's parts catalog. */
  catalog: CatalogStore;
} & SignInParts;

/**
 * Who signs in: Google (null until its values are set), sessions, people and their shops, the admins' passkeys, the
 * audit log, limits.
 */
export type SignInParts = {
  google: Google | null;
  sessions: Sessions;
  people: People;
  memberships: Memberships;
  invites: Invites;
  /** The admins' passkeys. */
  passkeys: Passkeys;
  /** Enrolling and confirming with a passkey (WebAuthn). */
  webauthn: PasskeyCeremonies;
  audit: Audit;
  rateLimit: RateLimit;
  /** The sign-in clock, in seconds (tests move it). */
  now: () => number;
};

export const depsOf = (req: Request): Deps => req.app.locals['deps'] as Deps;
