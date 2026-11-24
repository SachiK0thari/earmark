"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { useAccount, usePublicClient } from "wagmi";
import type { Address } from "viem";
import { earmarkAbi } from "@earmark/sdk/earmark";
import { TUSD8_ADDRESS, tusd8Abi } from "@earmark/sdk/tusd8";
import { chain, EARMARK } from "@/lib/config";

export interface OwnerState {
  gas: bigint;
  wallet: bigint;
  free: bigint;
  frozen: boolean;
  envelopeIds: readonly bigint[];
  hasContract: boolean;
}

/** Everything about the connected wallet, read together from the app's chain (never from the wallet's). */
export function useOwner() {
  const { address, chainId, isConnected, status } = useAccount();
  const client = usePublicClient({ chainId: chain.id })!;
  const queries = useQueryClient();
  const query = useQuery({
    queryKey: ["owner", chain.id, address],
    enabled: Boolean(address),
    refetchInterval: 6_000,
    queryFn: async (): Promise<OwnerState> => {
      const who = address as Address;
      const ear = { address: EARMARK, abi: earmarkAbi } as const;
      const [gas, code] = await Promise.all([client.getBalance({ address: who }), client.getCode({ address: EARMARK })]);
      if (!code) return { gas, wallet: 0n, free: 0n, frozen: false, envelopeIds: [], hasContract: false };
      const [wallet, free, frozen, envelopeIds] = await Promise.all([
        client.readContract({ address: TUSD8_ADDRESS, abi: tusd8Abi, functionName: "balanceOf", args: [who] }),
        client.readContract({ ...ear, functionName: "freeBalance", args: [who] }),
        client.readContract({ ...ear, functionName: "frozen", args: [who] }),
        client.readContract({ ...ear, functionName: "envelopeIdsOf", args: [who] }),
      ]);
      return { gas, wallet, free, frozen, envelopeIds, hasContract: true };
    },
  });
  const refresh = useCallback(() => queries.invalidateQueries({ queryKey: ["owner"] }), [queries]);
  // Only a page load restoring a wallet. "connecting" also means the user is being asked, when the connect card must stay.
  return { address, isConnected, restoring: status === "reconnecting", walletChainId: chainId, onChain: chainId === chain.id, state: query.data, failed: query.isError && !query.data, refresh };
}
