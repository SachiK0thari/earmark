import { demoRun } from "@/lib/server/demo";
import { fail, ok } from "@/lib/server/http";

export const runtime = "nodejs";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const run = demoRun((await params).id);
  return run ? ok(run) : fail("That run is no longer kept. Its envelope is still on chain.", 404);
}
