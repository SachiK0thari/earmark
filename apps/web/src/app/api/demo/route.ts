import { DEMO_NAMES, type DemoName } from "@/lib/demo";
import { demoStatus, startDemo } from "@/lib/server/demo";
import { crossSite, fail, ipOf, jsonBody, ok } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = async () => ok(await demoStatus());

export async function POST(req: Request) {
  if (crossSite(req)) return fail("Start the demo from this site.", 403);
  const name = (await jsonBody(req))?.name;
  if (typeof name !== "string" || !(DEMO_NAMES as readonly string[]).includes(name)) return fail("Unknown demo.");
  const r = await startDemo(name as DemoName, ipOf(req));
  return "error" in r ? fail(r.error, r.status) : ok(r);
}
