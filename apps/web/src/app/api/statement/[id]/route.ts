import { isEnvelopeId, statement } from "@/lib/server/statements";
import { exportRows, toCsv } from "@/lib/statement";

export const runtime = "nodejs";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isEnvelopeId(id)) return Response.json({ error: "Not an envelope number." }, { status: 404 });
  let s;
  try {
    s = await statement(id);
  } catch (error) {
    console.error(`[statement ${id}]`, error instanceof Error ? error.message.split("\n")[0] : error);
    return Response.json({ error: "The chain could not be read. Try again." }, { status: 503 });
  }
  if (!s) return Response.json({ error: "No such envelope." }, { status: 404 });
  const format = new URL(req.url).searchParams.get("format");
  const download = (ext: string) => ({ "content-disposition": `attachment; filename="earmark-${s.chainId}-envelope-${id}.${ext}"` });
  if (format === "csv") return new Response(toCsv(exportRows(s)), { headers: { "content-type": "text/csv; charset=utf-8", ...download("csv") } });
  if (format === "json") {
    const { chainId, earmark, token, decimals, owner, agent, task, status, totals, readAtBlock, finalizedBlock } = s;
    const notes = "final_time is when this server first saw the block at or below the node's finalized tag.";
    return new Response(JSON.stringify({ envelopeId: id, chainId, earmark, token, decimals, owner, agent, task, status, totals, readAtBlock, finalizedBlock, notes, rows: exportRows(s) }, null, 2), { headers: { "content-type": "application/json", ...download("json") } });
  }
  return Response.json(s, { headers: { "cache-control": "no-store" } });
}
