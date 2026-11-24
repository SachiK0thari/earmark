import "server-only";
import { clientIp } from "@earmark/sdk/limits";

export const fail = (error: string, status = 400) => Response.json({ error }, { status, headers: { "cache-control": "no-store" } });
export const ok = (body: unknown) => Response.json(body, { headers: { "cache-control": "no-store" } });
export const ipOf = (req: Request) => clientIp(req.headers, process.env.TRUSTED_IP_HEADER?.trim().toLowerCase() || undefined);

/** A browser says where a request came from. Another site may not act through its visitors. */
export const crossSite = (req: Request) => ["cross-site", "same-site"].includes(req.headers.get("sec-fetch-site") ?? "");

/** A small JSON body, or undefined. */
export async function jsonBody(req: Request, max = 4_096): Promise<Record<string, unknown> | undefined> {
  if (!req.headers.get("content-type")?.startsWith("application/json")) return undefined;
  try {
    const text = await req.text();
    const body: unknown = text.length <= max ? JSON.parse(text) : undefined;
    return typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}
