/** Starts the merchant: `pnpm merchant` from the repo root. One process only: rate limits live in its memory. */
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { getAddress, isAddress } from "viem";
import { connect } from "@earmark/sdk/chain";
import { earmarkDeployments } from "@earmark/sdk/earmark";
import { loadSigner } from "@earmark/sdk/signer";
import { assertTusd8, TUSD8_ADDRESS } from "@earmark/sdk/tusd8";
import { sqliteQuoteStore } from "@earmark/sdk/x402-server/sqlite";
import { createMerchant } from "./app.ts";

const env = (name: string) => process.env[name]?.trim() || undefined;

const { client, chain } = await connect(env("AEVUM_RPC_URL") ?? "https://rpc-test.qday.info");
await assertTusd8(client, chain.id);
const earmark = getAddress(env("EARMARK_ADDRESS") ?? earmarkDeployments[chain.id]!.address);
if (!(await client.getCode({ address: earmark }))) throw new Error(`No contract at ${earmark} on ${chain.name}`);
const payee = env("MERCHANT_PAYEE_ADDRESS");
if (!payee || !isAddress(payee)) throw new Error("Set MERCHANT_PAYEE_ADDRESS to the address that receives payments");
const port = Number(env("PORT") ?? env("MERCHANT_PORT") ?? 4021);
const publicUrl = env("MERCHANT_PUBLIC_URL") ?? `http://localhost:${port}`;
const facilitator = await loadSigner("facilitator", { chainId: chain.id });

const path = env("MERCHANT_DB") ?? fileURLToPath(new URL(`../data/quotes-${chain.id}.db`, import.meta.url));
const store = sqliteQuoteStore(path);
const { app } = createMerchant({
  client, chainId: chain.id, earmark, token: TUSD8_ADDRESS, payTo: getAddress(payee), facilitator, publicUrl, store,
  trustedIpHeader: env("TRUSTED_IP_HEADER"),
  onError: (e) => console.error(new Date().toISOString(), e instanceof Error ? e.message.split("\n")[0] : String(e)),
});

const listener = serve({ fetch: app.fetch, port }, () => {
  console.log(`Merchant on port ${port}, public URL ${publicUrl}`);
  console.log(`  ${chain.name} (${chain.id}), Earmark ${earmark}`);
  console.log(`  payee ${getAddress(payee)}, facilitator ${facilitator.address}`);
  console.log(`  quotes in ${path}`);
});

let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (stopping) process.exit(1);
    stopping = true;
    console.log("Stopping: finishing requests in progress");
    // Anything cut off here is on disk and resumes after a restart.
    setTimeout(() => process.exit(0), 25_000).unref();
    listener.close(() => {
      store.close();
      process.exit(0);
    });
    if ("closeIdleConnections" in listener) listener.closeIdleConnections();
  });
}
