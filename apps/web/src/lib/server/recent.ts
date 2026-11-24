import "server-only";
import type { Statement } from "../statement";
import { envelopeCount, statement } from "./statements";

/** The newest envelopes, newest first. One that cannot be read is left out rather than failing the page. */
export async function recentStatements(limit: number): Promise<Statement[]> {
  const count = await envelopeCount();
  const ids = Array.from({ length: Math.min(limit, count) }, (_, i) => String(count - i));
  const read = await Promise.all(ids.map((id) => statement(id).catch(() => undefined)));
  return read.filter((s) => s !== undefined);
}
