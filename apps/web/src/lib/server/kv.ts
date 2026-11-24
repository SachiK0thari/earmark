import "server-only";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { aevumTestnet } from "@earmark/sdk/chain";
import { chain } from "../config";
import { singleton } from "./singleton";

export interface Kv {
  get(key: string): string | undefined;
  set(key: string, value: string): void;
}

/**
 * Remembers what never changes again: which block an event was in, a final block's time, and when finality was first
 * seen. Losing the file costs a slower first page. A fork's chain is thrown away, so it is remembered in memory only.
 */
export const kv = (): Kv =>
  singleton("kv", () => {
    const path = process.env.WEB_DB?.trim() || (chain.id === aevumTestnet.id ? join(process.cwd(), "data", `web-${chain.id}.db`) : ":memory:");
    try {
      if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
      return sqliteKv(path);
    } catch (error) {
      console.error(`Cannot open ${path}, remembering in memory instead:`, error instanceof Error ? error.message : error);
      return sqliteKv(":memory:");
    }
  });

export function sqliteKv(path: string): Kv {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;");
  const get = db.prepare("SELECT value FROM kv WHERE key = ?");
  const set = db.prepare("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value");
  return {
    get: (key) => (get.get(key) as { value: string } | undefined)?.value,
    set: (key, value) => void set.run(key, value),
  };
}
