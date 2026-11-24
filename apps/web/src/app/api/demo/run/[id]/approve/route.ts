import { approveDemo } from "@/lib/server/demo";
import { crossSite, fail, ok } from "@/lib/server/http";

export const runtime = "nodejs";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (crossSite(req)) return fail("Approve from this site.", 403);
  return approveDemo((await params).id) ? ok({ approved: true }) : fail("This payment is no longer waiting.", 409);
}
