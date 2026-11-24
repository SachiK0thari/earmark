/** A throwaway fork with its own keys, funds and merchant, for rehearsals and tests. Spends nothing. */
import type { AddressInfo } from "node:net";
import { createServer } from "node:http";
import { getRequestListener } from "@hono/node-server";
import type { Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createMerchant } from "@earmark/merchant";
import { connect } from "@earmark/sdk/chain";
import { earmarkDeployments } from "@earmark/sdk/earmark";
import { TUSD8_ADDRESS } from "@earmark/sdk/tusd8";
import { memoryQuoteStore } from "@earmark/sdk/x402-server";
import { startFork } from "../../../tools/anvil.ts";
import type { ScenarioContext } from "./scenarios.ts";

export async function forkWorld(onEvent: ScenarioContext["onEvent"], onError?: (e: unknown) => void): Promise<{ ctx: ScenarioContext; rpcUrl: string; ownerKey: Hex; rpc: (method: string, ...params: unknown[]) => Promise<unknown>; stop: () => void }> {
  const fork = await startFork();
  const { client, chain } = await connect(fork.url);
  const fresh = () => privateKeyToAccount(generatePrivateKey());
  const ownerKey = generatePrivateKey();
  const [owner, agent, facilitator, payee] = [privateKeyToAccount(ownerKey), fresh(), fresh(), fresh().address];
  const rpc = (method: string, ...params: unknown[]) => client.request({ method, params } as never) as Promise<unknown>;
  for (const a of [owner, facilitator]) await rpc("anvil_setBalance", a.address, "0xde0b6b3a7640000");
  await rpc("anvil_dealERC20", owner.address, TUSD8_ADDRESS, "0x4c4b40"); // 5 tUSD8

  const earmark = earmarkDeployments[chain.id]!.address;
  // The port has to be known before the merchant is made: quotes name its public URL.
  let handler: ReturnType<typeof getRequestListener> | undefined;
  const http = createServer((req, res) => void handler!(req, res));
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  const merchantUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  const { app } = createMerchant({ client, chainId: chain.id, earmark, token: TUSD8_ADDRESS, payTo: payee, facilitator, publicUrl: merchantUrl, store: memoryQuoteStore(), onError });
  handler = getRequestListener(app.fetch);

  return {
    ctx: { client, chainId: chain.id, earmark, owner, agent, merchantUrl, payee, autoApprove: true, onEvent },
    rpcUrl: fork.url,
    ownerKey,
    rpc,
    stop: () => {
      http.closeAllConnections();
      http.close();
      fork.stop();
    },
  };
}
