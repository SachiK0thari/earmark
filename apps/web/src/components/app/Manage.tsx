"use client";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { isAddressEqual, maxUint128, type Address } from "viem";
import { usePublicClient } from "wagmi";
import { earmarkAbi, reasonText } from "@earmark/sdk/earmark";
import { formatTusd8, TUSD8_ADDRESS } from "@earmark/sdk/tusd8";
import { earmarkFetch } from "@earmark/sdk/x402-client";
import { agentFor, agentKeyFor } from "@/lib/agent-keys";
import { chain, EARMARK } from "@/lib/config";
import type { Catalog } from "@/lib/server/catalog";
import { usd, type Statement as Data } from "@/lib/statement";
import { Statement } from "../Statement";
import { Button, ButtonLink, Card, Notice, Stamp, TxLink, type Outcome } from "../ui";
import { AmountField, Freeze, parseAmount } from "./Money";
import { Setup, isReady } from "./Setup";
import { useOwner } from "./useOwner";
import { TxStatus, useTx } from "./useTx";

export function Manage({ initial }: { initial: Data }) {
  const owner = useOwner();
  const isOwner = owner.address !== undefined && isAddressEqual(owner.address, initial.owner);
  return (
    <div className="flex flex-col gap-6">
      {!isReady(owner) && <Setup owner={owner} />}
      {owner.isConnected && !isOwner && (
        <Notice tone="warn">
          This envelope belongs to another address. You can read it, but only its owner can change it.
        </Notice>
      )}
      <Statement initial={initial}>
        {(s, refresh) => (isOwner && owner.onChain && owner.state ? <Controls s={s} owner={owner} refresh={refresh} /> : null)}
      </Statement>
      <p className="flex flex-wrap gap-3">
        <ButtonLink kind="plain" href="/app">Your envelopes</ButtonLink>
        <ButtonLink kind="plain" href={`/e/${initial.id}`}>Public statement</ButtonLink>
      </p>
    </div>
  );
}

function Controls({ s, owner, refresh }: { s: Data; owner: ReturnType<typeof useOwner>; refresh: () => void }) {
  const tx = useTx();
  const [topUp, setTopUp] = useState("");
  const [adding, setAdding] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const queued = s.rows.filter((r) => r.status === "Queued");
  const open = s.status !== "Closed";
  const live = s.status === "Open";
  const amount = parseAmount(topUp);
  const free = owner.state!.free;

  const act = async (label: string, functionName: string, args: readonly unknown[]) => {
    const ok = await tx.send(label, { address: EARMARK, abi: earmarkAbi, functionName, args });
    if (ok) {
      refresh();
      await owner.refresh();
    }
    return ok;
  };

  return (
    <div className="flex flex-col gap-4">
      {open && queued.map((r) => (
        <div key={r.digest} className="rounded-xl border-2 border-amber/50 bg-amber-tint p-5">
          <p className="text-lg font-semibold">The agent asks to spend {usd(r.amount)} tUSD8 on {r.resource?.path ?? "an unnamed resource"}</p>
          <p className="mt-1 text-[15px]">To {r.payeeName ?? r.payee}. The contract checks every limit again before it pays. {live ? "" : "The envelope has expired, so approving records a refusal."}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button disabled={tx.busy} onClick={() => act("Approve", "approve", [r.digest])}>Approve</Button>
            <Button kind="danger" disabled={tx.busy} onClick={() => act("Reject", "reject", [r.digest])}>Reject</Button>
          </div>
        </div>
      ))}
      {open && (
        <Card className="p-5">
          <div className="flex flex-wrap items-center gap-2">
            <p className="mr-auto text-[15px] text-soft">Owner’s controls</p>
            {live && <Button kind="plain" aria-expanded={adding} onClick={() => setAdding(!adding)}>Top up</Button>}
            {confirming ? (
              <>
                <span className="text-[15px]">Return {usd(s.totals.remaining)} tUSD8 and end this task?</span>
                <Button
                  disabled={tx.busy}
                  onClick={async () => {
                    await act("Close task", "closeEnvelope", [BigInt(s.id)]);
                    setConfirming(false);
                  }}
                >
                  Yes, close it
                </Button>
                <Button kind="plain" disabled={tx.busy} onClick={() => setConfirming(false)}>Keep it open</Button>
              </>
            ) : (
              <Button kind="danger" onClick={() => setConfirming(true)}>Close task</Button>
            )}
          </div>
          {adding && live && (
            <div className="mt-4 max-w-md border-t border-rule pt-4">
              <AmountField label="Add to the budget" value={topUp} onChange={setTopUp} max={free} help={`You have ${formatTusd8(free)} free in Earmark.`} error={topUp && amount === undefined ? "Enter an amount such as 0.05." : amount !== undefined && amount > free ? `You have ${formatTusd8(free)} tUSD8 free. Deposit first.` : undefined} />
              <Button className="mt-3" disabled={amount === undefined || amount > free || tx.busy} onClick={async () => (await act("Top up", "topUp", [BigInt(s.id), amount!])) && setTopUp("")}>Add</Button>
            </div>
          )}
        </Card>
      )}
      <TxStatus state={tx.state} />
      {live && <TryAgent s={s} refresh={refresh} />}
      {open && <Freeze owner={owner} />}
    </div>
  );
}

interface Attempt {
  key: number;
  title: string;
  outcome?: Outcome;
  text: string;
  transaction?: string;
}

/** Plays the agent with a key made in this tab, so an owner can see what their envelope does before using it. */
function TryAgent({ s, refresh }: { s: Data; refresh: () => void }) {
  const client = usePublicClient({ chainId: chain.id })!;
  const [hasKey, setHasKey] = useState(false);
  const [shown, setShown] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [attempts, setAttempts] = useState<Attempt[]>([]);
  useEffect(() => setHasKey(agentFor(s.agent) !== undefined), [s.agent]);
  const catalog = useQuery({ queryKey: ["catalog"], queryFn: async () => (await (await fetch("/api/catalog")).json()) as Catalog, staleTime: 60_000, enabled: hasKey });
  if (!hasKey || !catalog.data?.resources) return null;
  const c = catalog.data;

  async function buy(r: Catalog["resources"][number]) {
    const agent = agentFor(s.agent);
    if (!agent) return;
    setBusy(true);
    const key = Date.now();
    const put = (a: Omit<Attempt, "key" | "title">) => setAttempts((x) => [{ key, title: r.title, ...a }, ...x.filter((y) => y.key !== key)]);
    put({ text: "The agent signs, and the merchant submits it…" });
    try {
      const url = r.path === "/api/weather" ? `${r.url}?city=Hong%20Kong` : r.path === "/api/fx" ? `${r.url}?pair=USDHKD` : r.url;
      // Its own limit is off: what stops it here is the contract.
      const { response, payment } = await earmarkFetch(url, { envelopeId: BigInt(s.id), agent, chainId: chain.id, earmark: EARMARK, token: TUSD8_ADDRESS, client, maxAmount: maxUint128, payees: [c.payTo as Address], retries: 5, retryDelayMs: 1_000 });
      if (!payment) {
        const body = (await response?.json().catch(() => ({}))) as { error?: string } | undefined;
        put({ text: body?.error ?? "The merchant did not ask for a payment." });
      } else {
        const outcome = payment.status === "Paid" || payment.status === "Refused" || payment.status === "Rejected" || payment.status === "Queued" ? payment.status : undefined;
        put({
          ...(outcome && { outcome }),
          text: payment.status === "Paid" ? (response?.ok ? "Paid, and the merchant served it." : "Paid. The merchant has not served it yet.")
            : payment.status === "Queued" ? "Above your threshold. It waits for you, above."
            : outcome ? reasonText(payment.reason, { resource: r.path, amount: payment.intent.amount, maxPerPayment: BigInt(s.maxPerPayment), remaining: BigInt(s.totals.remaining) })
            : "Not confirmed yet. Check the list below in a moment.",
          ...(payment.transaction && { transaction: payment.transaction }),
        });
      }
    } catch (error) {
      put({ text: error instanceof Error ? error.message.split("\n")[0]! : "The merchant could not be reached." });
    } finally {
      setBusy(false);
      refresh();
    }
  }

  return (
    <Card className="p-5">
      <h2 className="text-lg font-bold tracking-tight">Play the agent</h2>
      <p className="mt-1 text-[15px] text-soft">This tab holds the agent’s key. Buy something the task allows, then something it does not.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {c.resources.map((r) => (
          <Button key={r.path} kind="plain" disabled={busy} onClick={() => buy(r)}>
            Buy {r.title} <span className="num text-[14px] text-soft">{formatTusd8(BigInt(r.price))}</span>
          </Button>
        ))}
      </div>
      {attempts.length > 0 && (
        <ul aria-live="polite" className="mt-4 flex flex-col gap-3">
          {attempts.map((a) => (
            <li key={a.key} className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[15px]">
              {a.outcome && <Stamp outcome={a.outcome} className="animate-land" />}
              <span><strong>{a.title}.</strong> {a.text}</span>
              {a.transaction && <TxLink hash={a.transaction} />}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-4 border-t border-rule pt-3 text-[14px] text-soft">
        {shown ? <code className="num break-all">AGENT_PRIVATE_KEY={shown}</code> : <button type="button" className="link" onClick={() => setShown(agentKeyFor(s.agent))}>Show the agent’s key, to use it elsewhere</button>}
      </p>
    </Card>
  );
}
