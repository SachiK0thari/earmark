import { createPublicClient, http, type Chain, type PublicClient } from "viem";
import { aevumFork, aevumTestnet } from "./chains.ts";

/** A read client for the public RPC: HTTPS only, retries with backoff, reads batched through Multicall3. */
export function aevumClient(rpcUrl?: string, chain: Chain = aevumTestnet): PublicClient {
  return createPublicClient({
    chain,
    transport: http(rpcUrl, { retryCount: 5, retryDelay: 400, timeout: 20_000 }),
    batch: { multicall: true },
    pollingInterval: 1_000,
  });
}

/** Connects to `rpcUrl` and picks the chain from its chain id. Throws on anything but Aevum or its fork. */
export async function connect(rpcUrl: string): Promise<{ client: PublicClient; chain: Chain }> {
  const id = await createPublicClient({ transport: http(rpcUrl, { retryCount: 5, retryDelay: 400 }) }).getChainId();
  const chain = [aevumTestnet, aevumFork].find((c) => c.id === id);
  if (!chain) throw new Error(`RPC is on chain ${id}; expected ${aevumTestnet.id} (Aevum testnet) or ${aevumFork.id} (local fork)`);
  return { client: aevumClient(rpcUrl, chain), chain };
}
