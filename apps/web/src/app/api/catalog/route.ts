import { catalog } from "@/lib/server/catalog";
import { fail, ok } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const c = await catalog();
  return c ? ok(c) : fail("The demo merchant is not answering right now.", 503);
}
