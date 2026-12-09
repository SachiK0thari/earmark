import "server-only";
import type { Statement } from "../statement";
import { envelopeCount, statement } from "./statements";

/** The newest envelopes, newest first. One that cannot be read is left out rather than failing the page.
 * Each comes from the last read when there is one, so the list never waits for an envelope it has shown before. */
export async function recentStatements(limit: number): Promise<Statement[]> {
  const count = await envelopeCount();
  const ids = Array.from({ length: Math.min(limit, count) }, (_, i) => String(count - i));
  const read = await Promise.all(ids.map((id) => statement(id, { stale: true }).catch(() => undefined)));
  return read.filter((s) => s !== undefined);
}
