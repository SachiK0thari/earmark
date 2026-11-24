import { Hono } from "hono";
import { cors } from "hono/cors";
import { formatEther, isAddressEqual, parseEther, type Address, type LocalAccount, type PublicClient } from "viem";
import { caip2 } from "@earmark/sdk/chain";
import { earmarkAbi, resourceIdFor } from "@earmark/sdk/earmark";
import { parseTusd8, TUSD8_DECIMALS } from "@earmark/sdk/tusd8";
import { createEarmarkServer, honoPaid, type EarmarkServerConfig, type Payment, type QuoteStore } from "@earmark/sdk/x402-server";
import { fx, leads, notes, report, SAMPLE, weather } from "./data.ts";

export interface MerchantConfig {
  client: PublicClient;
  chainId: number;
  earmark: Address;
  token: Address;
  payTo: Address;
  facilitator: LocalAccount;
  publicUrl: string;
  store: QuoteStore;
  trustedIpHeader?: string;
  onError?: (error: unknown) => void;
  /** Overrides for tests. */
  limits?: Pick<EarmarkServerConfig, "perIpPerMinute" | "perAgentPerMinute" | "dailyTxLimit" | "dailyRefusalLimit" | "receiptTimeoutMs">;
}

interface PaidEndpoint {
  path: string;
  price: bigint;
  title: string;
  description: string;
  /** Query parameters, and what they accept. Checked before any payment is asked for. */
  query?: { name: string; example: string; accepts: string[] };
  body: (value: string) => unknown;
}

const PAID: PaidEndpoint[] = [
  {
    path: "/api/weather",
    price: parseTusd8("0.002"),
    title: "Weather",
    description: "Today's weather in one city",
    query: { name: "city", example: "Hong Kong", accepts: Object.keys(weather) },
    body: (city) => ({ city, ...weather[city] }),
  },
  {
    path: "/api/fx",
    price: parseTusd8("0.01"),
    title: "FX",
    description: "One currency pair's rate",
    query: { name: "pair", example: "USDHKD", accepts: Object.keys(fx) },
    body: (pair) => ({ pair, rate: fx[pair] }),
  },
  { path: "/api/leads", price: parseTusd8("0.02"), title: "Sales leads", description: "Sales contacts", body: () => ({ leads }) },
  { path: "/api/report", price: parseTusd8("0.1"), title: "Market report", description: "A full market report", body: () => report },
];

/** Below this the facilitator can settle roughly 20 more payments. */
const LOW_GAS = parseEther("0.005");
const HEALTH_CACHE_MS = 10_000;

export function createMerchant(c: MerchantConfig) {
  const origin = new URL(c.publicUrl).origin;
  const server = createEarmarkServer({
    client: c.client,
    chainId: c.chainId,
    earmark: c.earmark,
    token: c.token,
    payTo: c.payTo,
    facilitator: c.facilitator,
    publicUrl: c.publicUrl,
    store: c.store,
    trustedIpHeader: c.trustedIpHeader,
    onError: c.onError,
    ...c.limits,
  });

  const app = new Hono<{ Variables: { payment: Payment } }>();
  // A browser or any agent may call this API: payment is the access control, and no cookie is read.
  app.use("*", cors({ origin: "*", allowMethods: ["GET"], allowHeaders: ["PAYMENT-SIGNATURE"], exposeHeaders: ["PAYMENT-REQUIRED", "PAYMENT-RESPONSE"] }));
  app.onError((error, ctx) => {
    c.onError?.(error);
    return ctx.json({ error: "Something went wrong. If you paid, retry with the same PAYMENT-SIGNATURE." }, 500);
  });
  app.notFound((ctx) => ctx.json({ error: "Not found. GET /api/catalog lists what is sold here." }, 404));

  for (const e of PAID) {
    app.get(
      e.path,
      // Ahead of the payment, so nobody pays for a request that cannot be served.
      async (ctx, next) => {
        if (e.query && valueOf(e, ctx.req.query(e.query.name)) === undefined) {
          return ctx.json({ error: `Unknown ${e.query.name}. Choose one of: ${e.query.accepts.join(", ")}` }, 400);
        }
        await next();
      },
      honoPaid(server, { price: e.price, description: e.description, mimeType: "application/json" }),
      (ctx) => {
        const p = ctx.get("payment");
        const value = e.query ? valueOf(e, ctx.req.query(e.query.name))! : "";
        return ctx.json({ data: e.body(value), source: SAMPLE, payment: { transaction: p.transaction, logIndex: p.logIndex, digest: p.digest } });
      },
    );
  }

  app.get("/api/notes", (ctx) => ctx.text(notes));

  app.get("/api/catalog", (ctx) =>
    ctx.json({
      merchant: "Earmark demo merchant",
      network: server.network,
      scheme: server.scheme,
      earmark: c.earmark,
      payTo: c.payTo,
      asset: c.token,
      decimals: TUSD8_DECIMALS,
      resources: PAID.map((e) => ({
        path: e.path,
        url: origin + e.path,
        resourceId: resourceIdFor(origin + e.path),
        price: e.price.toString(),
        title: e.title,
        description: e.description,
        ...(e.query && { query: e.query }),
      })),
    }),
  );

  // Cached, so this free route cannot be used to flood the RPC.
  let cached: { at: number; value: Promise<Health> } | undefined;
  app.get("/health", async (ctx) => {
    if (!cached || Date.now() - cached.at > HEALTH_CACHE_MS) cached = { at: Date.now(), value: health(c) };
    const h = await cached.value;
    return ctx.json(h, h.ok ? 200 : 503);
  });

  return { app, server };
}

export type Merchant = ReturnType<typeof createMerchant>;

const valueOf = (e: PaidEndpoint, given: string | undefined) => e.query?.accepts.find((a) => a.toLowerCase() === given?.trim().toLowerCase());

interface Health {
  ok: boolean;
  network: string;
  block?: string;
  earmark: Address;
  contract: "ok" | "missing" | "wrong token" | "unknown";
  facilitator: { address: Address; tQDAY?: string; gas: "ok" | "low" | "unknown" };
  error?: string;
}

async function health(c: MerchantConfig): Promise<Health> {
  const base = { network: caip2(c.chainId), earmark: c.earmark };
  try {
    const [chainId, block, code, balance] = await Promise.all([
      c.client.getChainId(),
      c.client.getBlockNumber({ cacheTime: 0 }),
      c.client.getCode({ address: c.earmark }),
      c.client.getBalance({ address: c.facilitator.address }),
    ]);
    if (chainId !== c.chainId) throw new Error(`The RPC is on chain ${chainId}`);
    const contract = !code
      ? "missing"
      : isAddressEqual(await c.client.readContract({ address: c.earmark, abi: earmarkAbi, functionName: "token" }), c.token)
        ? "ok"
        : "wrong token";
    const gas = balance >= LOW_GAS ? "ok" : "low";
    return { ok: contract === "ok" && balance > 0n, ...base, block: block.toString(), contract, facilitator: { address: c.facilitator.address, tQDAY: formatEther(balance), gas } };
  } catch (error) {
    c.onError?.(error);
    return { ok: false, ...base, contract: "unknown", facilitator: { address: c.facilitator.address, gas: "unknown" }, error: "The chain could not be read." };
  }
}
