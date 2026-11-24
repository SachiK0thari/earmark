"use client";
import { useQuery } from "@tanstack/react-query";
import { useId, useState, type ReactNode } from "react";
import { usePublicClient } from "wagmi";
import type { Hash } from "viem";
import { earmarkAbi } from "@earmark/sdk/earmark";
import { depositAuthorization, formatTusd8, parseTusd8, receiveAuthorizationTypedData, TUSD8_ADDRESS, tusd8Abi } from "@earmark/sdk/tusd8";
import { chain, EARMARK } from "@/lib/config";
import { Button, Card, cx, Notice } from "../ui";
import type { useOwner } from "./useOwner";
import { TxStatus, useTx } from "./useTx";

type Owner = ReturnType<typeof useOwner>;

/** A tUSD8 amount above zero, or undefined. */
export const parseAmount = (text: string): bigint | undefined => {
  try {
    const v = parseTusd8(text.trim());
    return v > 0n ? v : undefined;
  } catch {
    return undefined;
  }
};

export function Field({ label, help, error, children }: { label: string; help?: ReactNode; error?: string; children: (p: { id: string; "aria-invalid": boolean; "aria-describedby": string }) => ReactNode }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="block font-semibold">{label}</label>
      {children({ id, "aria-invalid": Boolean(error), "aria-describedby": `${id}-d` })}
      <p id={`${id}-d`} className={cx("mt-1 text-[14px]", error ? "text-red" : "text-soft")}>{error ?? help}</p>
    </div>
  );
}
export const inputClass = "mt-1.5 w-full rounded-lg border border-line bg-card px-3 py-2.5 aria-invalid:border-red focus:border-blue";

export function AmountField({ label, value, onChange, help, error, max }: { label: string; value: string; onChange: (v: string) => void; help?: ReactNode; error?: string; max?: bigint }) {
  return (
    <Field label={label} help={help} error={error}>
      {(p) => (
        <span className="relative block">
          <input {...p} className={cx(inputClass, "num pr-28")} inputMode="decimal" autoComplete="off" placeholder="0.00" value={value} onChange={(e) => onChange(e.target.value.replace(",", "."))} />
          <span className="absolute bottom-0 right-3 flex h-[46px] items-center gap-2 text-[14px] text-soft">
            {max !== undefined && max > 0n && <button type="button" className="link" onClick={() => onChange(formatTusd8(max))}>all</button>}
            tUSD8
          </span>
        </span>
      )}
    </Field>
  );
}

export function Deposit({ owner, suggested, onDone }: { owner: Owner; suggested?: bigint; onDone?: () => void }) {
  const [text, setText] = useState(suggested ? formatTusd8(suggested) : "");
  const tx = useTx();
  const client = usePublicClient({ chainId: chain.id })!;
  const relay = useQuery({
    queryKey: ["relay"],
    queryFn: async () => (await (await fetch("/api/relay/deposit")).json()) as { enabled: boolean },
    staleTime: 60_000,
  });
  const gasless = relay.data?.enabled === true;
  const amount = parseAmount(text);
  const wallet = owner.state?.wallet ?? 0n;
  const problem = text && amount === undefined ? "Enter an amount such as 0.5." : amount !== undefined && amount > wallet ? `Your wallet holds ${formatTusd8(wallet)} tUSD8.` : undefined;
  const ok = amount !== undefined && !problem;

  const finish = async () => {
    await owner.refresh();
    setText("");
    onDone?.();
  };

  async function depositGasless() {
    const done = await tx.run("Deposit", async (submitted) => {
      if (!tx.wallet || !owner.address) throw new Error("Connect your wallet on the right network first.");
      const a = depositAuthorization(owner.address, EARMARK, amount!);
      const signature = await tx.wallet.signTypedData({ ...receiveAuthorizationTypedData(chain.id, TUSD8_ADDRESS, a), account: owner.address });
      const res = await fetch("/api/relay/deposit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chainId: chain.id, from: a.from, value: a.value.toString(), validAfter: a.validAfter.toString(), validBefore: a.validBefore.toString(), nonce: a.nonce, signature }),
      });
      const body = (await res.json().catch(() => ({}))) as { hash?: Hash; error?: string };
      if (!body.hash) throw new Error(body.error ?? "The relayer did not answer. Nothing was sent: use a normal deposit.");
      submitted(body.hash);
      await tx.confirm(body.hash);
      return { hash: body.hash, value: true };
    });
    if (done) await finish();
  }

  async function depositNormal() {
    const allowance = await client.readContract({ address: TUSD8_ADDRESS, abi: tusd8Abi, functionName: "allowance", args: [owner.address!, EARMARK] }).catch(() => 0n);
    if (allowance < amount!) {
      // Exactly this amount, so nothing is left approved.
      const approved = await tx.send("Allow this amount", { address: TUSD8_ADDRESS, abi: tusd8Abi, functionName: "approve", args: [EARMARK, amount!] });
      if (!approved) return;
    }
    if (await tx.send("Deposit", { address: EARMARK, abi: earmarkAbi, functionName: "deposit", args: [amount!] })) await finish();
  }

  return (
    <div>
      <AmountField label="Amount to deposit" value={text} onChange={setText} error={problem} help={`Your wallet holds ${formatTusd8(wallet)} tUSD8.`} max={wallet} />
      {gasless && ok && (
        <p className="mt-3 text-[15px]">This signature costs no gas. It authorises moving exactly {formatTusd8(amount)} tUSD8 into Earmark.</p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        {gasless && <Button onClick={depositGasless} disabled={!ok || tx.busy}>Sign and deposit</Button>}
        <Button kind={gasless ? "plain" : "primary"} onClick={depositNormal} disabled={!ok || tx.busy || (owner.state?.gas ?? 0n) === 0n}>{gasless ? "Deposit with gas instead" : "Deposit"}</Button>
      </div>
      <TxStatus state={tx.state} />
    </div>
  );
}

export function Balance({ owner }: { owner: Owner }) {
  const [open, setOpen] = useState<"deposit" | "withdraw">();
  const [text, setText] = useState("");
  const tx = useTx();
  const s = owner.state!;
  const amount = parseAmount(text);
  const toggle = (what: "deposit" | "withdraw") => setOpen(open === what ? undefined : what);
  return (
    <Card className="p-5 sm:p-8">
      <div className="flex flex-wrap items-end justify-between gap-5">
        <div>
          <h2 className="text-soft">Free in Earmark</h2>
          <p className="num mt-1 text-4xl font-semibold">{formatTusd8(s.free)} <span className="text-lg text-soft">tUSD8</span></p>
          <p className="mt-1 text-[15px] text-soft">Not in any envelope. You can withdraw it at any time.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button aria-expanded={open === "deposit"} onClick={() => toggle("deposit")}>Deposit</Button>
          <Button kind="plain" aria-expanded={open === "withdraw"} disabled={s.free === 0n} onClick={() => toggle("withdraw")}>Withdraw</Button>
        </div>
      </div>
      {open === "deposit" && <div className="mt-6 max-w-md border-t border-rule pt-5"><Deposit owner={owner} /></div>}
      {open === "withdraw" && (
        <div className="mt-6 max-w-md border-t border-rule pt-5">
          <AmountField label="Amount to withdraw to your wallet" value={text} onChange={setText} max={s.free} error={text && amount === undefined ? "Enter an amount such as 0.5." : amount !== undefined && amount > s.free ? `You have ${formatTusd8(s.free)} tUSD8 free.` : undefined} />
          <Button
            className="mt-3"
            disabled={amount === undefined || amount > s.free || tx.busy}
            onClick={async () => {
              if (await tx.send("Withdraw", { address: EARMARK, abi: earmarkAbi, functionName: "withdraw", args: [amount!, owner.address!] })) {
                setText("");
                await owner.refresh();
              }
            }}
          >
            Withdraw
          </Button>
          <TxStatus state={tx.state} />
        </div>
      )}
    </Card>
  );
}

/** The kill switch, always in reach. */
export function Freeze({ owner }: { owner: Owner }) {
  const tx = useTx();
  const frozen = owner.state!.frozen;
  const flip = async () => {
    if (await tx.send(frozen ? "Unfreeze" : "Freeze all", { address: EARMARK, abi: earmarkAbi, functionName: frozen ? "unfreeze" : "freeze", args: [] })) await owner.refresh();
  };
  return (
    <div>
      {frozen ? (
        <Notice tone="bad" className="flex flex-wrap items-center justify-between gap-3">
          <span><strong>All your envelopes are frozen.</strong> Every payment is refused until you unfreeze.</span>
          <Button kind="plain" disabled={tx.busy} onClick={flip}>Unfreeze</Button>
        </Notice>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-card px-5 py-4">
          <p className="text-[15px]"><strong>Something wrong?</strong> Freeze refuses every payment on all your envelopes at once.</p>
          <Button kind="danger" disabled={tx.busy} onClick={flip}>Freeze all</Button>
        </div>
      )}
      <TxStatus state={tx.state} />
    </div>
  );
}
