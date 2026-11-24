"use client";
import { useCallback, useState } from "react";
import { useAccount, usePublicClient, useWalletClient } from "wagmi";
import { getAddress, isAddressEqual, type Abi, type Address, type EIP1193Provider, type Hash, type TransactionReceipt } from "viem";
import { chain } from "@/lib/config";
import { findCode } from "@earmark/sdk/chain";
import { ACCOUNT_REQUEST, grantAccountOnChain, walletError } from "@/lib/wallet";
import { Notice, TxLink } from "../ui";

export type TxState =
  | { step: "idle" }
  | { step: "signing"; label: string; note?: string }
  | { step: "submitted"; label: string; hash: Hash }
  | { step: "seen"; label: string; hash: Hash }
  | { step: "failed"; label: string; error: string; hash?: Hash };

export interface Call {
  address: `0x${string}`;
  abi: Abi | readonly unknown[];
  functionName: string;
  args: readonly unknown[];
}

/** One wallet action at a time: signing, submitted, seen in a block, or an error in one sentence. */
export function useTx() {
  const [state, setState] = useState<TxState>({ step: "idle" });
  const { address, connector } = useAccount();
  const client = usePublicClient({ chainId: chain.id })!;
  const { data: wallet } = useWalletClient({ chainId: chain.id });
  const busy = state.step === "signing" || state.step === "submitted";

  /**
   * Before every request: a locked wallet, or one that has dropped this site, refuses to sign without showing
   * anything. Asking for the account makes it open, and answers at once when nothing is wrong.
   */
  const authorise = useCallback(async () => {
    if (!connector || !address) throw new Error("Connect your wallet first.");
    const provider = (await connector.getProvider()) as EIP1193Provider;
    const accounts = (await provider.request({ method: "eth_requestAccounts" })) as readonly Address[];
    if (!accounts.some((a) => isAddressEqual(getAddress(a), address))) throw new Error(`Your wallet is offering another account. Switch it back to ${address.slice(0, 6)}…${address.slice(-4)}, or disconnect and connect again.`);
  }, [connector, address]);

  /** Runs `work`, which reports its own hash. Returns undefined after showing what went wrong. */
  const run = useCallback(async <T,>(label: string, work: (submitted: (hash: Hash) => void) => Promise<{ hash: Hash; value: T }>): Promise<T | undefined> => {
    let hash: Hash | undefined;
    setState({ step: "signing", label });
    const attempt = async () => {
      await authorise();
      return work((h) => {
        hash = h;
        setState({ step: "submitted", label, hash: h });
      });
    };
    try {
      const done = await attempt().catch(async (error: unknown) => {
        // 4100 means the wallet refused before signing anything, so asking again cannot send twice.
        if (hash || !findCode(error, 4100) || !connector) throw error;
        setState({ step: "signing", label, note: ACCOUNT_REQUEST });
        await grantAccountOnChain((await connector.getProvider()) as EIP1193Provider);
        setState({ step: "signing", label });
        return attempt();
      });
      setState({ step: "seen", label, hash: done.hash });
      return done.value;
    } catch (error) {
      console.warn("[wallet]", error);
      setState({ step: "failed", label, error: walletError(error), ...(hash && { hash }) });
      return undefined;
    }
  }, [authorise, connector]);

  /** Waits for a transaction. A hash is never sent twice: if it is slow, the user is told where to look. */
  const confirm = useCallback(async (hash: Hash): Promise<TransactionReceipt> => {
    const receipt = await client.waitForTransactionReceipt({ hash, timeout: 120_000, pollingInterval: 1_000 }).catch(() => {
      throw new Error("Not confirmed yet. It may still go through: check the transaction before trying again.");
    });
    if (receipt.status !== "success") throw new Error("The transaction failed on chain. Nothing changed except the gas it used.");
    return receipt;
  }, [client]);

  /** Simulates first, so that a call that would fail is explained without costing gas. */
  const send = useCallback(async (label: string, call: Call): Promise<TransactionReceipt | undefined> =>
    run(label, async (submitted) => {
      if (!wallet || !address) throw new Error("Connect your wallet on the right network first.");
      await client.simulateContract({ ...call, account: address } as never);
      const hash = await wallet.writeContract({ ...call, account: address, chain } as never);
      submitted(hash);
      return { hash, value: await confirm(hash) };
    }), [run, wallet, address, client, confirm]);

  return { state, busy, send, run, confirm, wallet, reset: () => setState({ step: "idle" }) };
}

export function TxStatus({ state }: { state: TxState }) {
  switch (state.step) {
    case "idle":
      return null;
    case "signing":
      return <Notice className="mt-4">{state.note ? `${state.note} ${state.label} comes next.` : `${state.label}: confirm it in your wallet.`}</Notice>;
    case "submitted":
      return <Notice className="mt-4">{state.label}: submitted, waiting for a block. <TxLink hash={state.hash} /></Notice>;
    case "seen":
      return <Notice tone="good" className="mt-4">{state.label}: done, seen in a block. <TxLink hash={state.hash} /></Notice>;
    case "failed":
      return <Notice tone="bad" className="mt-4">{state.error} {state.hash && <TxLink hash={state.hash} />}</Notice>;
  }
}
