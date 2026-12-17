import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
create table if not exists hosts (
  id text primary key,
  name text not null,
  currency text not null default 'CKB',
  door_pub text not null,
  wallet_ref text,
  api_key_hash text,
  webhook_url text,
  ours integer not null default 0,
  created integer not null
);
create table if not exists events (
  id text primary key,
  host text not null references hosts(id),
  kind text not null default 'EVENT' check (kind in ('EVENT','APPOINTMENT')),
  title text not null,
  place text not null default '',
  start integer not null,
  end_at integer,
  spots integer not null check (spots > 0),
  deposit integer not null check (deposit > 0),
  grace_min integer not null check (grace_min >= 0),
  free_cancel_h integer not null check (free_cancel_h >= 0),
  lock_window_h integer not null default 24 check (lock_window_h between 1 and 144),
  lock_close_min integer not null default 240,
  door_open_min integer not null default 180,
  label text not null default 'PUBLIC' check (label in ('OURS','JUDGE','PUBLIC')),
  noshow_to text not null default 'half',
  status text not null default 'active' check (status in ('active','cancelled')),
  created integer not null
);
create table if not exists rsvps (
  id text primary key,
  event text not null references events(id),
  label text not null default 'PUBLIC' check (label in ('OURS','JUDGE','PUBLIC')),
  guest_ref text not null,
  hash text not null unique,
  secret_enc text not null,
  invoice text,
  final_delta_ms integer,
  deadline integer,
  state text not null default 'booked',
  waitlist_pos integer,
  pending_to text,
  pending_since integer,
  locked_at integer,
  refund_by integer,
  came integer not null default 0,
  recv integer,
  decided_at integer,
  created integer not null
);
create index if not exists rsvps_event on rsvps(event, state);
create table if not exists events_log (
  id integer primary key autoincrement,
  rsvp text not null references rsvps(id),
  at integer not null,
  actor text not null,
  from_state text not null,
  to_state text not null,
  reason text not null,
  node_resp_json text
);
create table if not exists notices (
  id integer primary key autoincrement,
  rsvp text not null references rsvps(id),
  kind text not null,
  body_json text not null,
  at integer not null
);
create table if not exists payout_invoices (
  id integer primary key autoincrement,
  rsvp text not null references rsvps(id),
  amount integer not null,
  invoice text not null,
  hash text not null unique,
  used integer not null default 0,
  created integer not null
);
create table if not exists payouts (
  id integer primary key autoincrement,
  event text not null,
  rsvp text not null references rsvps(id),
  amount integer not null,
  hash text unique,
  invoice text,
  recv integer not null default 0,
  state text not null check (state in ('owed','sent','paid')),
  created integer not null,
  sent_at integer,
  paid_at integer
);
create table if not exists event_splits (
  event text primary key references events(id),
  planned_at integer not null,
  mode text not null,
  pool integer not null,
  attendees integer not null,
  each integer not null,
  host_part integer not null
);
create table if not exists record_cells (
  host text not null,
  day text not null,
  root text not null,
  counts_json text not null,
  rows integer not null,
  tx_hash text not null,
  idx integer not null,
  capacity text not null,
  created integer not null,
  primary key (host, day)
);
create table if not exists webhook_log (
  id integer primary key autoincrement,
  host text not null,
  rsvp text not null,
  state text not null,
  url text not null,
  status text not null,
  attempts integer not null,
  at integer not null
);
create table if not exists proofs (
  hash text primary key,
  rsvp text not null references rsvps(id),
  event text not null,
  host text not null,
  receipt_json text not null,
  preimage text not null,
  created integer not null
);
-- Salts of the guests we run ourselves (OURS), so their stamps can be shown on the judge page. Never served raw.
create table if not exists ours_salts (
  rsvp text primary key references rsvps(id),
  event text not null,
  salt text not null
);
create table if not exists host_tasks (
  id integer primary key autoincrement,
  host text not null references hosts(id),
  rsvp text not null references rsvps(id),
  kind text not null check (kind in ('invoice','cancel','settle')),
  created integer not null,
  done_at integer,
  unique (rsvp, kind)
);
create table if not exists alerts (
  id integer primary key autoincrement,
  at integer not null,
  kind text not null,
  body text not null,
  resolved integer not null default 0,
  dedupe text
);
create unique index if not exists alerts_open on alerts(dedupe) where resolved = 0 and dedupe is not null;
`;

/** Opens the engine's database. Writes wait for the disk: the keeper must find every decision after a crash. */
export function openDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec("pragma journal_mode = wal; pragma synchronous = full; pragma foreign_keys = on; pragma busy_timeout = 5000;");
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

/** Runs `work` in one transaction that takes the write lock first. */
export function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("begin immediate");
  try {
    const result = work();
    db.exec("commit");
    return result;
  } catch (error) {
    db.exec("rollback");
    throw error;
  }
}

/** Columns added after the first release, added to a database that was made before them. */
const ADDED: [table: string, column: string, definition: string][] = [
  ["events", "lock_close_min", "integer not null default 240"],
  ["events", "door_open_min", "integer not null default 180"],
  ["rsvps", "refund_by", "integer"],
  ["rsvps", "came", "integer not null default 0"],
  ["events", "noshow_to", "text not null default 'half'"],
  ["rsvps", "recv", "integer"],
  ["hosts", "webhook_url", "text"],
  ["payouts", "recv", "integer not null default 0"],
  ["rsvps", "tag", "text"],
  ["rsvps", "amount", "integer"],
  ["events", "trusted", "text not null default 'off'"],
];

export function migrate(db: DatabaseSync): void {
  for (const [table, column, definition] of ADDED) {
    const have = (db.prepare(`pragma table_info(${table})`).all() as unknown as { name: string }[]).some((c) => c.name === column);
    if (!have) db.exec(`alter table ${table} add column ${column} ${definition}`);
  }
}
