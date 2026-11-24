import { loadSigner } from "@earmark/sdk/signer";
import { TUSD8_ADDRESS } from "@earmark/sdk/tusd8";
import { chain, EARMARK } from "@/lib/config";
import { client } from "@/lib/server/chain";
import { crossSite, fail, ipOf, jsonBody, ok } from "@/lib/server/http";
import { createRelay, type Relay } from "@/lib/server/relay";
import { singleton } from "@/lib/server/singleton";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const log = (e: unknown) => console.error("[relay]", e instanceof Error ? e.message.split("\n")[0] : e);

/** One relay per process, or undefined when no usable key is configured. */
function relay(): Promise<Relay | undefined> {
  return singleton("relay", async () => {
    if (!process.env.RELAYER_ACCOUNT && !process.env.RELAYER_KEYSTORE && !process.env.RELAYER_PRIVATE_KEY) return undefined;
    try {
      const account = await loadSigner("relayer", { chainId: chain.id });
      return createRelay({ client: client(), chainId: chain.id, earmark: EARMARK, token: TUSD8_ADDRESS, account, dailyTxLimit: Number(process.env.RELAYER_DAILY_TX_LIMIT?.trim() || 500), onError: log });
    } catch (error) {
      log(error);
      return undefined;
    }
  });
}

/** Whether gasless mode is available: a key is configured and it can pay for at least one deposit. */
export async function GET() {
  const r = await relay();
  if (!r) return ok({ enabled: false, relayer: null });
  const gas = await client().getBalance({ address: r.address }).catch(() => 0n);
  return ok({ enabled: gas > 300_000_000_000_000n, relayer: r.address });
}

export async function POST(req: Request) {
  if (crossSite(req)) return fail("Deposit from this site.", 403);
  const r = await relay();
  if (!r) return fail("Gasless deposits are not available right now. Use a normal deposit.", 503);
  const { status, body } = await r.deposit(ipOf(req), await jsonBody(req));
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}
