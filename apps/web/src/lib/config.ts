/** What both the browser and the server know. Nothing secret. */
import type { Address, Chain } from "viem";
import { aevumFork, aevumTestnet, EXPLORER_URL } from "@earmark/sdk/chain";
import { earmarkDeployments } from "@earmark/sdk/earmark";

// NEXT_PUBLIC_* must be written out in full: Next.js inlines them at build time.
const onFork = process.env.NEXT_PUBLIC_CHAIN_ID === String(aevumFork.id);
const base = onFork ? aevumFork : aevumTestnet;
export const RPC_URL = process.env.NEXT_PUBLIC_RPC_URL || base.rpcUrls.default.http[0]!;

export const chain: Chain = { ...base, rpcUrls: { default: { http: [RPC_URL] } } };
export const EARMARK: Address = earmarkDeployments[chain.id]!.address;
export const DEPLOY_BLOCK = earmarkDeployments[chain.id]!.deployBlock;
export const REPO_URL = "https://github.com/SachiK0thari/earmark";

export const networkName = onFork ? "Local fork of Aevum" : "QDay Aevum testnet";

/** Explorer links exist for Aevum only: a fork's transactions are not on any explorer. */
export const txLink = (hash: string) => (onFork ? undefined : `${EXPLORER_URL}/tx/${hash}`);
export const addressLink = (address: string) => (onFork ? undefined : `${EXPLORER_URL}/address/${address}`);
