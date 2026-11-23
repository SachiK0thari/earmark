// Chain definitions and link helpers adapted from qday-io/aevum-starter-kit
// packages/aevum/src/chain.ts @ e87bcff (MIT, PQA Labs).
import { defineChain, type Chain } from "viem";

export const EXPLORER_URL = "https://explorer-test.qday.info";

/** QDay Aevum testnet. Shanghai EVM, HTTPS RPC only, legacy transactions recommended. */
export const aevumTestnet: Chain = defineChain({
  id: 44005,
  name: "QDay Aevum Testnet",
  nativeCurrency: { name: "Test QDAY", symbol: "tQDAY", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc-test.qday.info"] } },
  blockExplorers: { default: { name: "Aevum Explorer", url: EXPLORER_URL } },
  contracts: { multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" } },
  testnet: true,
});

/** Chain id of the local Aevum fork. Signatures made on it are not valid on 44005. */
export const AEVUM_FORK_CHAIN_ID = 440050;

/** A local copy of Aevum testnet (`make fork`). */
export const aevumFork: Chain = defineChain({
  ...aevumTestnet,
  id: AEVUM_FORK_CHAIN_ID,
  name: "Aevum fork (local)",
  rpcUrls: { default: { http: ["http://127.0.0.1:8555"] } },
  blockExplorers: undefined,
});

/** CAIP-2 network id, as x402 uses it. */
export function caip2(chainId: number): `eip155:${number}` {
  return `eip155:${chainId}`;
}

/** Chains where publicly known keys and plaintext keys are acceptable. */
export function isLocalChain(chainId: number): boolean {
  return chainId === AEVUM_FORK_CHAIN_ID || chainId === 31337;
}

export function txUrl(hash: string): string {
  return `${EXPLORER_URL}/tx/${hash}`;
}

export function addressUrl(address: string): string {
  return `${EXPLORER_URL}/address/${address}`;
}
