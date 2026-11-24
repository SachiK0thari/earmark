/** Node only: a QuoteStore in a SQLite file, so queued and in-flight payments survive a restart. */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Hash, Hex } from "viem";
import type { PaymentRequirements } from "../x402/index.ts";
import { BOUND_TTL_SECONDS, MAX_UNBOUND, UNBOUND_GRACE_SECONDS, type Quote, type QuoteStore } from "./store.ts";

const SCHEMA_VERSION = 1;
const SCHEMA = `
  CREATE TABLE quotes (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    url TEXT NOT NULL,
    accepted TEXT NOT NULL,
    hash TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    digest TEXT,
    pending_hash TEXT,
    pending_at INTEGER,
    settlement_tx TEXT,
    settlement_log INTEGER,
    first_delivered_at INTEGER,
    deliveries INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX quotes_unbound ON quotes (seq) WHERE digest IS NULL;
  CREATE INDEX quotes_expiry ON quotes (expires_at);
  PRAGMA user_version = ${SCHEMA_VERSION};
`;

interface Row {
  id: Hex;
  url: string;
  accepted: string;
  hash: Hex;
  expires_at: number;
  digest: Hex | null;
  pending_hash: Hash | null;
  pending_at: number | null;
  settlement_tx: Hash | null;
  settlement_log: number | null;
  first_delivered_at: number | null;
  deliveries: number;
}

const toQuote = (r: Row): Quote => ({
  id: r.id,
  url: r.url,
  accepted: JSON.parse(r.accepted) as PaymentRequirements,
  hash: r.hash,
  expiresAt: r.expires_at,
  deliveries: r.deliveries,
  ...(r.digest !== null && { digest: r.digest }),
  ...(r.pending_hash !== null && { pending: { hash: r.pending_hash, at: r.pending_at! } }),
  ...(r.settlement_tx !== null && { settlement: { transaction: r.settlement_tx, logIndex: r.settlement_log! } }),
  ...(r.first_delivered_at !== null && { firstDeliveredAt: r.first_delivered_at }),
});

export interface SqliteQuoteStore extends QuoteStore {
  close(): void;
}

/** Opens (or creates) the store at `path`. Every write is on disk before the call returns. */
export function sqliteQuoteStore(path: string, maxUnbound = MAX_UNBOUND): SqliteQuoteStore {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  // FULL: a settlement's hash must be on disk before the transaction is broadcast, even across a power cut.
  db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");
  db.exec("BEGIN IMMEDIATE");
  try {
    const { user_version: version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
    if (version === 0) db.exec(SCHEMA);
    else if (version !== SCHEMA_VERSION) throw new Error(`${path} has quote store version ${version}; this SDK reads version ${SCHEMA_VERSION}`);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    db.close();
    throw error;
  }

  const insert = db.prepare("INSERT INTO quotes (id, url, accepted, hash, expires_at, deliveries) VALUES (?, ?, ?, ?, ?, ?)");
  const select = db.prepare("SELECT * FROM quotes WHERE id = ?");
  // One statement, so it is atomic across processes too.
  const bind = db.prepare("UPDATE quotes SET digest = ? WHERE id = ? AND (digest IS NULL OR digest = ?)");
  const dropExpired = db.prepare("DELETE FROM quotes WHERE expires_at < ? AND (digest IS NULL OR expires_at < ?)");
  const dropExcess = db.prepare(
    "DELETE FROM quotes WHERE digest IS NULL AND seq <= (SELECT seq FROM quotes WHERE digest IS NULL ORDER BY seq DESC LIMIT 1 OFFSET ?)",
  );
  let lastExpirySweep = 0;

  return {
    async add(q) {
      insert.run(q.id, q.url, JSON.stringify(q.accepted), q.hash, q.expiresAt, q.deliveries);
      dropExcess.run(maxUnbound);
      const now = Math.floor(Date.now() / 1000);
      if (now - lastExpirySweep >= 60) {
        lastExpirySweep = now;
        dropExpired.run(now - UNBOUND_GRACE_SECONDS, now - BOUND_TTL_SECONDS);
      }
    },
    async get(id) {
      const row = select.get(id) as unknown as Row | undefined;
      return row && toQuote(row);
    },
    async bind(id, digest) {
      return bind.run(digest, id, digest).changes === 1;
    },
    async update(id, patch) {
      const set: Record<string, string | number | null> = {};
      if ("pending" in patch) {
        set.pending_hash = patch.pending?.hash ?? null;
        set.pending_at = patch.pending?.at ?? null;
      }
      if ("settlement" in patch) {
        set.settlement_tx = patch.settlement?.transaction ?? null;
        set.settlement_log = patch.settlement?.logIndex ?? null;
      }
      if ("firstDeliveredAt" in patch) set.first_delivered_at = patch.firstDeliveredAt ?? null;
      if (patch.deliveries !== undefined) set.deliveries = patch.deliveries;
      const columns = Object.keys(set); // fixed names from above, never caller input
      if (columns.length === 0) return;
      db.prepare(`UPDATE quotes SET ${columns.map((c) => `${c} = ?`).join(", ")} WHERE id = ? AND digest IS NOT NULL`).run(...Object.values(set), id);
    },
    close: () => db.close(),
  };
}
