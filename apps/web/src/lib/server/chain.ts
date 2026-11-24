import "server-only";
import type { PublicClient } from "viem";
import { aevumClient } from "@earmark/sdk/chain";
import { chain, EARMARK, RPC_URL } from "../config";
import { singleton } from "./singleton";

export const client = (): PublicClient => singleton("client", () => aevumClient(RPC_URL, chain));
export const ref = () => ({ client: client(), address: EARMARK });

/** The newest block the node calls final, read at most every ten seconds. Never a hard-coded depth. */
export async function finalizedBlock(): Promise<bigint> {
  const cache = singleton("finalized", () => ({ at: 0, value: Promise.resolve(0n) }));
  if (Date.now() - cache.at > 10_000) {
    cache.at = Date.now();
    const last = cache.value;
    cache.value = client().getBlock({ blockTag: "finalized" }).then((b) => b.number, () => last);
  }
  return cache.value;
}
