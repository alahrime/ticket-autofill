// The schema, as an ordered list of forward-only migrations. migrate() applies the ones schema_migrations doesn't
// list yet, each in its own transaction, as the owner role. `{{app}}` in the SQL is the app role (quoted), which
// owns nothing and gets only the grants below.
//
// Shop-owned tables carry shop_id first in every primary and unique key, with row-level security enabled and
// forced: a row is seen or written only when its shop_id is the transaction's app.shop_id (Db.withShop). With no
// shop set, current_setting(..., true) is NULL, or '' once a session has had it set, so NULLIF keeps '' from
// failing the int cast: either way the policy matches nothing. ISO dates stay text and money integer cents.

export type Migration = { name: string; sql: string };

/** The shop tables 001 made and walled (frozen: 001's SQL must never change). */
const INIT_TABLES = [
  'users',
  'shop_counters',
  'tickets',
  'invoice_finals',
  'invoice_unlinked',
  'own_bill_revisions',
  'own_bill_counter',
  'own_bill_deletions',
  'job_map',
  'legacy_invoices',
  'legacy_lines',
  'legacy_imports',
] as const;

/** The shop tables 005 made and walled. */
const SETTINGS_TABLES = ['shop_settings', 'shop_logos', 'parts_catalog'] as const;

/** The shop tables 007 made and walled (memberships and invites also have a no-shop read, below). */
const SIGN_IN_TABLES = ['memberships', 'invites', 'passkeys'] as const;

/** 001's tables still there: 008 dropped users (memberships took its place). */
const KEPT_INIT_TABLES = INIT_TABLES.filter((t): t is Exclude<(typeof INIT_TABLES)[number], 'users'> => t !== 'users');

/** Every table that holds a shop's own data: RLS forced, the app role may read and write its shop's rows. */
export const SHOP_TABLES = [...KEPT_INIT_TABLES, ...SETTINGS_TABLES, ...SIGN_IN_TABLES] as const;

/** Tables with a shop_id the app role may only read and add to, never change or delete. */
export const APPEND_ONLY = ['audit_log'] as const;

const SHOP = 'shop_id int NOT NULL REFERENCES shops';

/** RLS on, forced, one policy for every command, and the app role's grants: for each shop table. */
const walled = (table: string): string => `
ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;
ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;
CREATE POLICY ${table}_shop ON ${table} FOR ALL
  USING (shop_id = NULLIF(current_setting('app.shop_id', true), '')::int)
  WITH CHECK (shop_id = NULLIF(current_setting('app.shop_id', true), '')::int);
GRANT SELECT, INSERT, UPDATE, DELETE ON ${table} TO {{app}};
`;

const INIT = `
-- platform tables (no RLS): shops, and the sessions a request reads to find its shop
CREATE TABLE shops (
  id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug text UNIQUE NOT NULL CHECK (slug ~ '^[a-z0-9-]{2,40}$'),
  name text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','closed')),
  created text NOT NULL
);
GRANT SELECT ON shops TO {{app}};

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  shop_id int NOT NULL REFERENCES shops,
  user_id int NOT NULL,
  role text NOT NULL,
  expires double precision NOT NULL,
  created double precision NOT NULL
);
CREATE INDEX sessions_user ON sessions (shop_id, user_id);
GRANT SELECT, INSERT, DELETE ON sessions TO {{app}};

-- accounts.ts: users; ids come from shop_counters.next_user, per shop
CREATE TABLE users (
  ${SHOP},
  id integer NOT NULL,
  name text NOT NULL,
  role text NOT NULL,
  hash text NOT NULL,
  active integer NOT NULL DEFAULT 1,
  created text NOT NULL,
  PRIMARY KEY (shop_id, id)
);
CREATE UNIQUE INDEX users_name ON users (shop_id, lower(name));

-- per-shop numbers: ticket ids and user ids (UPDATE ... RETURNING)
CREATE TABLE shop_counters (
  shop_id int PRIMARY KEY REFERENCES shops,
  next_ticket int NOT NULL DEFAULT 1,
  next_user int NOT NULL DEFAULT 1
);

-- db.ts: tickets, the JSON as jsonb; status and updated as columns too
CREATE TABLE tickets (
  ${SHOP},
  id integer NOT NULL,
  status text NOT NULL,
  data jsonb NOT NULL,
  updated text NOT NULL,
  PRIMARY KEY (shop_id, id)
);
CREATE INDEX tickets_status ON tickets (shop_id, status);
CREATE INDEX tickets_updated ON tickets (shop_id, updated);

-- history/links.ts: the links between filled tickets and their bills
CREATE TABLE invoice_finals (
  ${SHOP},
  ticket_id integer NOT NULL,
  invoice_no text,
  source text NOT NULL CHECK (source IN ('invomax','typed','none','ours')),
  linked_at text NOT NULL,
  linked_by text NOT NULL,
  parts integer, labor integer, supplies integer, tax integer, total integer,
  version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (shop_id, ticket_id),
  UNIQUE (shop_id, invoice_no)
);
CREATE TABLE invoice_unlinked (
  ${SHOP},
  ticket_id integer,
  invoice_no text,
  PRIMARY KEY (shop_id, ticket_id, invoice_no)
);

-- billing/ownbills.ts: the bills this app makes, one counter row per shop
CREATE TABLE own_bill_revisions (
  ${SHOP},
  invoice_no text,
  revision integer,
  snapshot text NOT NULL,
  at text NOT NULL,
  "by" text NOT NULL,
  PRIMARY KEY (shop_id, invoice_no, revision)
);
CREATE TABLE own_bill_counter (
  shop_id int PRIMARY KEY REFERENCES shops,
  next_no integer NOT NULL,
  confirmed_at text NOT NULL,
  confirmed_by text NOT NULL
);
CREATE TABLE own_bill_deletions (
  ${SHOP},
  invoice_no text,
  ticket_id integer NOT NULL,
  deleted_at text NOT NULL,
  deleted_by text NOT NULL,
  total integer NOT NULL,
  reason text NOT NULL,
  PRIMARY KEY (shop_id, invoice_no)
);

-- jobs/jobmap.ts: rules mapping old bill lines to job codes
CREATE TABLE job_map (
  ${SHOP},
  id integer GENERATED BY DEFAULT AS IDENTITY,
  im_code text NOT NULL,
  words text NOT NULL DEFAULT '',
  job text NOT NULL,
  made_by text NOT NULL,
  made_at text NOT NULL,
  PRIMARY KEY (shop_id, id),
  UNIQUE (shop_id, im_code, words)
);

-- legacy/imdb.ts: the old (v1) bills, once im_invoices, im_lines and im_imports in invomax.db
CREATE TABLE legacy_invoices (
  ${SHOP},
  invoice_no text,
  "date" text NOT NULL,
  "key" text NOT NULL,
  name text NOT NULL,
  "first" text NOT NULL,
  "last" text NOT NULL,
  phone text NOT NULL,
  plate text NOT NULL,
  address text NOT NULL,
  parts integer NOT NULL,
  labor integer NOT NULL,
  supplies integer NOT NULL,
  discount integer NOT NULL,
  deposit integer NOT NULL,
  tax integer NOT NULL,
  total integer NOT NULL,
  balance integer NOT NULL,
  tax_rate double precision NOT NULL,
  hash text NOT NULL,
  lines_hash text NOT NULL,
  first_seen text NOT NULL,
  updated_at text NOT NULL,
  gone_at text NOT NULL DEFAULT '',
  plate_norm text NOT NULL DEFAULT '',
  source text NOT NULL DEFAULT 'invomax',
  PRIMARY KEY (shop_id, invoice_no)
);
CREATE INDEX legacy_invoices_date ON legacy_invoices (shop_id, "date");
CREATE INDEX legacy_invoices_plate ON legacy_invoices (shop_id, plate);
CREATE INDEX legacy_invoices_phone ON legacy_invoices (shop_id, phone);
CREATE INDEX legacy_invoices_name ON legacy_invoices (shop_id, name);
CREATE INDEX legacy_invoices_plate_norm ON legacy_invoices (shop_id, plate_norm, "date");
CREATE INDEX legacy_invoices_phone_date ON legacy_invoices (shop_id, phone, "date");
CREATE TABLE legacy_lines (
  ${SHOP},
  invoice_no text NOT NULL,
  line_no integer NOT NULL,
  code text NOT NULL,
  description text NOT NULL,
  kind text NOT NULL,
  qty double precision NOT NULL,
  unit integer NOT NULL,
  amount integer NOT NULL,
  vehicle text NOT NULL,
  year integer,
  make text NOT NULL,
  model text NOT NULL,
  trim text NOT NULL,
  PRIMARY KEY (shop_id, invoice_no, line_no)
);
CREATE INDEX legacy_lines_code ON legacy_lines (shop_id, code);
CREATE TABLE legacy_imports (
  ${SHOP},
  id integer GENERATED BY DEFAULT AS IDENTITY,
  started text NOT NULL,
  finished text NOT NULL,
  ok integer NOT NULL,
  tries integer NOT NULL,
  invoices integer NOT NULL,
  lines integer NOT NULL,
  added integer NOT NULL,
  changed integer NOT NULL,
  gone integer NOT NULL,
  odd integer NOT NULL DEFAULT 0,
  bad integer NOT NULL DEFAULT 0,
  duplicates integer NOT NULL DEFAULT 0,
  relabeled integer NOT NULL DEFAULT 0,
  ms integer NOT NULL DEFAULT 0,
  error text NOT NULL DEFAULT '',
  vehicles_hash text NOT NULL DEFAULT '',
  PRIMARY KEY (shop_id, id)
);
${INIT_TABLES.map(walled).join('')}`;

/**
 * own_bill_deletions in the order its notes were written: the list is newest first by deleted_at (whole seconds),
 * and two notes of one second keep the order they were written in (SQLite's rowid did this before).
 */
const DELETIONS_ORDER = `
ALTER TABLE own_bill_deletions ADD COLUMN seq bigint GENERATED ALWAYS AS IDENTITY;
`;

/** The server checks at start that every migration is applied: the app role reads the list (nothing else). */
const MIGRATIONS_READABLE = `
GRANT SELECT ON schema_migrations TO {{app}};
`;

/**
 * sessions has a shop_id, so it is walled too (spec §4). A request finds its shop from its token before any shop is
 * set, and logout has no shop: with no shop set a session row may be read and deleted, but never written. In a shop,
 * only that shop's rows are seen, deleted or written. The app role's grants stay as 001 made them.
 */
const SESSIONS_WALLED = `
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY sessions_read ON sessions FOR SELECT
  USING (NULLIF(current_setting('app.shop_id', true), '') IS NULL
    OR shop_id = NULLIF(current_setting('app.shop_id', true), '')::int);
CREATE POLICY sessions_delete ON sessions FOR DELETE
  USING (NULLIF(current_setting('app.shop_id', true), '') IS NULL
    OR shop_id = NULLIF(current_setting('app.shop_id', true), '')::int);
CREATE POLICY sessions_insert ON sessions FOR INSERT
  WITH CHECK (shop_id = NULLIF(current_setting('app.shop_id', true), '')::int);
CREATE POLICY sessions_update ON sessions FOR UPDATE
  USING (shop_id = NULLIF(current_setting('app.shop_id', true), '')::int)
  WITH CHECK (shop_id = NULLIF(current_setting('app.shop_id', true), '')::int);
`;

/**
 * Each shop's settings (spec §3): the bill header, names-only technicians, the bill's notice, Oil Change's lines (in
 * dollars, as the desk's lines), the first invoice number and the tax and supplies rule, with the limits of
 * checkRule (@shop/domain). No row reads as the neutral defaults below. `version` counts saves (a missing row is 0).
 * The logo, at most 256 KiB, of one of three types. The parts catalog (filled by phase 3's catalog task; prices in
 * cents). invoice_finals.taxable: the part of our bill its rule taxed (cents), frozen at approve and fix; NULL for
 * bills from before it and for typed finals.
 */
const SHOP_SETTINGS = `
CREATE TABLE shop_settings (
  ${SHOP} PRIMARY KEY,
  name text NOT NULL DEFAULT '',
  address text[] NOT NULL DEFAULT '{}',
  phone text NOT NULL DEFAULT '',
  hours text NOT NULL DEFAULT '',
  technician_names text[] NOT NULL DEFAULT '{}',
  bill_notice text NOT NULL DEFAULT '',
  oil_change jsonb NOT NULL DEFAULT '[]',
  first_invoice_no integer NOT NULL DEFAULT 1000000 CHECK (first_invoice_no BETWEEN 1000000 AND 9999999),
  tax_rate_bp integer NOT NULL DEFAULT 600 CHECK (tax_rate_bp BETWEEN 0 AND 2500),
  tax_labor boolean NOT NULL DEFAULT false,
  tax_supplies boolean NOT NULL DEFAULT true,
  supplies_bp integer NOT NULL DEFAULT 500 CHECK (supplies_bp BETWEEN 0 AND 2500),
  supplies_cap integer DEFAULT 2000 CHECK (supplies_cap BETWEEN 0 AND 100000),
  version integer NOT NULL DEFAULT 0,
  updated text NOT NULL DEFAULT ''
);
CREATE TABLE shop_logos (
  ${SHOP} PRIMARY KEY,
  type text NOT NULL CHECK (type IN ('image/png', 'image/jpeg', 'image/svg+xml')),
  bytes bytea NOT NULL CHECK (octet_length(bytes) <= 262144),
  updated text NOT NULL DEFAULT ''
);
CREATE TABLE parts_catalog (
  ${SHOP},
  code text NOT NULL,
  description text NOT NULL DEFAULT '',
  aliases text NOT NULL DEFAULT '',
  sided boolean NOT NULL DEFAULT false,
  part_price integer,
  labor_price integer,
  PRIMARY KEY (shop_id, code)
);
ALTER TABLE invoice_finals ADD COLUMN taxable integer;
${SETTINGS_TABLES.map(walled).join('')}`;

/**
 * A catalog keeps its file's order (v1's parts.csv: hints are its first matching rows): `position` is the row's place
 * in the file, from 0. ADD COLUMN's default fills rows already there without reading them (forced row-level security
 * would hide them from an UPDATE here), so they read in code order (the tiebreak); every later write gives its own.
 */
const CATALOG_POSITION = `
ALTER TABLE parts_catalog ADD COLUMN position integer NOT NULL DEFAULT 0 CHECK (position >= 0);
ALTER TABLE parts_catalog ALTER COLUMN position DROP DEFAULT;
`;

/**
 * Sign-in by Google (spec §5). people is shared by every shop, keyed by Google's sub. memberships, invites and
 * passkeys are walled; before a shop is chosen (Db.withPerson) a person also reads (never writes) their own
 * memberships and the invites to their email, as sessions are read with no shop set (004). audit_log: the app role only
 * reads and inserts; a row with no shop (a refused sign-in) is written only with no shop set and read by no shop.
 * signins (sign-ins under way) and rate_limits are platform tables. sessions gains who signed in, when they last
 * confirmed with a passkey, when they were last seen and a passkey challenge; sessions_update (004) walls the new
 * UPDATE grant. sessions.user_id holds the membership id from now on.
 */
const SIGN_IN = `
CREATE TABLE people (
  id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sub text UNIQUE NOT NULL,
  email text NOT NULL,
  name text NOT NULL,
  created text NOT NULL
);
GRANT SELECT, INSERT, UPDATE ON people TO {{app}};

CREATE TABLE memberships (
  ${SHOP},
  id int NOT NULL,
  person_id int NOT NULL REFERENCES people,
  role text NOT NULL CHECK (role IN ('admin','mechanic')),
  active boolean NOT NULL DEFAULT true,
  created text NOT NULL,
  PRIMARY KEY (shop_id, id),
  UNIQUE (shop_id, person_id)
);
CREATE INDEX memberships_person ON memberships (person_id);
CREATE TABLE invites (
  ${SHOP},
  id int GENERATED ALWAYS AS IDENTITY,
  email_norm text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin','mechanic')),
  invited_by int,
  created text NOT NULL,
  expires text NOT NULL,
  used_at text,
  used_by int,
  withdrawn_at text,
  PRIMARY KEY (shop_id, id)
);
CREATE INDEX invites_email ON invites (email_norm);
CREATE TABLE passkeys (
  ${SHOP},
  membership_id int NOT NULL,
  credential_id text NOT NULL,
  public_key bytea NOT NULL,
  counter bigint NOT NULL,
  transports text[] NOT NULL DEFAULT '{}',
  label text NOT NULL,
  created text NOT NULL,
  last_used text,
  PRIMARY KEY (shop_id, credential_id)
);
${SIGN_IN_TABLES.map(walled).join('')}
CREATE POLICY memberships_own ON memberships FOR SELECT
  USING (NULLIF(current_setting('app.shop_id', true), '') IS NULL
    AND person_id = NULLIF(current_setting('app.person_id', true), '')::int);
CREATE POLICY invites_own_read ON invites FOR SELECT
  USING (NULLIF(current_setting('app.shop_id', true), '') IS NULL
    AND email_norm = NULLIF(current_setting('app.email', true), ''));

CREATE TABLE audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  shop_id int REFERENCES shops,
  at text NOT NULL,
  actor text NOT NULL,
  action text NOT NULL,
  target text NOT NULL DEFAULT '',
  ip text NOT NULL DEFAULT '',
  detail jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX audit_log_shop ON audit_log (shop_id, id);
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_log_read ON audit_log FOR SELECT
  USING (shop_id = NULLIF(current_setting('app.shop_id', true), '')::int);
CREATE POLICY audit_log_insert ON audit_log FOR INSERT
  WITH CHECK (shop_id = NULLIF(current_setting('app.shop_id', true), '')::int
    OR (shop_id IS NULL AND NULLIF(current_setting('app.shop_id', true), '') IS NULL));
GRANT SELECT, INSERT ON audit_log TO {{app}};

CREATE TABLE signins (
  state_hash text PRIMARY KEY,
  verifier text,
  nonce text,
  expires double precision NOT NULL,
  person_id int,
  step text NOT NULL CHECK (step IN ('google','choose'))
);
GRANT SELECT, INSERT, UPDATE, DELETE ON signins TO {{app}};
CREATE TABLE rate_limits (
  key text NOT NULL,
  bucket text NOT NULL,
  count int NOT NULL,
  PRIMARY KEY (key, bucket)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON rate_limits TO {{app}};

ALTER TABLE sessions
  ADD COLUMN person_id int,
  ADD COLUMN confirmed_at double precision,
  ADD COLUMN last_seen double precision,
  ADD COLUMN challenge text,
  ADD COLUMN challenge_at double precision;
GRANT UPDATE ON sessions TO {{app}};
`;

/**
 * Passwords and PINs are gone: Google sign-in and memberships replace users. Every session made before this goes
 * (each was a user's, not a person's), so everyone signs in again; a session now always has its person and when it
 * was last used. memberships.id keeps taking shop_counters.next_user, so an old ticket's user id never names a new
 * member.
 */
const PASSWORDS_GONE = `
DROP TABLE users;
DELETE FROM sessions;
ALTER TABLE sessions
  ALTER COLUMN person_id SET NOT NULL,
  ALTER COLUMN last_seen SET NOT NULL;
`;

export const MIGRATIONS: readonly Migration[] = [
  { name: '001_init', sql: INIT },
  { name: '002_own_bill_deletions_seq', sql: DELETIONS_ORDER },
  { name: '003_schema_migrations_readable', sql: MIGRATIONS_READABLE },
  { name: '004_sessions_walled', sql: SESSIONS_WALLED },
  { name: '005_shop_settings', sql: SHOP_SETTINGS },
  { name: '006_parts_catalog_position', sql: CATALOG_POSITION },
  { name: '007_sign_in', sql: SIGN_IN },
  { name: '008_passwords_gone', sql: PASSWORDS_GONE },
];
