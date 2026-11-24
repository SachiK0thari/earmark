"use client";
import { useCallback, useState } from "react";
import { useAccount, usePublicClient, useWalletClient } from "wagmi";
import type { Abi, Hash, TransactionReceipt } from "viem";
import { explain } from "@earmark/sdk/earmark";
import { chain } from "@/lib/config";
import { Notice, TxLink } from "../ui";

export type TxState =
  | { step: "idle" }
  | { step: "signing"; label: string }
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
  const { address } = useAccount();
  const client = usePublicClient({ chainId: chain.id })!;
  const { data: wallet } = useWalletClient({ chainId: chain.id });
  const busy = state.step === "signing" || state.step === "submitted";

  /** Runs `work`, which reports its own hash. Returns undefined after showing what went wrong. */
  const run = useCallback(async <T,>(label: string, work: (submitted: (hash: Hash) => void) => Promise<{ hash: Hash; value: T }>): Promise<T | undefined> => {
    let hash: Hash | undefined;
    setState({ step: "signing", label });
    try {
      const done = await work((h) => {
        hash = h;
        setState({ step: "submitted", label, hash: h });
      });
      setState({ step: "seen", label, hash: done.hash });
      return done.value;
    } catch (error) {
      setState({ step: "failed", label, error: explain(error), ...(hash && { hash }) });
      return undefined;
    }
  }, []);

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
      return <Notice className="mt-4">{state.label}: confirm it in your wallet.</Notice>;
    case "submitted":
      return <Notice className="mt-4">{state.label}: submitted, waiting for a block. <TxLink hash={state.hash} /></Notice>;
    case "seen":
      return <Notice tone="good" className="mt-4">{state.label}: done, seen in a block. <TxLink hash={state.hash} /></Notice>;
    case "failed":
      return <Notice tone="bad" className="mt-4">{state.error} {state.hash && <TxLink hash={state.hash} />}</Notice>;
  }
}
