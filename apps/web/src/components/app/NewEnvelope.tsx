"use client";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { parseEventLogs } from "viem";
import { earmarkAbi } from "@earmark/sdk/earmark";
import { formatTusd8 } from "@earmark/sdk/tusd8";
import { createAgentKey } from "@/lib/agent-keys";
import { EARMARK } from "@/lib/config";
import { buildOpen, MAX_TASK, summarise, type EnvelopeForm, type FormErrors, type FormScope } from "@/lib/envelope-form";
import type { Catalog } from "@/lib/server/catalog";
import { Button, ButtonLink, Card, cx, Notice, Skeleton } from "../ui";
import { AmountField, Deposit, Field, inputClass } from "./Money";
import { isReady, Setup } from "./Setup";
import { useOwner } from "./useOwner";
import { TxStatus, useTx } from "./useTx";

const DURATIONS: [string, number][] = [["1 hour", 1], ["6 hours", 6], ["1 day", 24], ["7 days", 168], ["30 days", 720]];
const when = (s: number) => new Date(s * 1000).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function NewEnvelope() {
  const owner = useOwner();
  const ready = isReady(owner);
  return (
    <div className="flex flex-col gap-6">
      <Setup owner={owner} />
      {ready ? <Form owner={owner} /> : owner.isConnected && owner.onChain && !owner.state ? <Skeleton className="h-96 rounded-xl" /> : null}
    </div>
  );
}

function Form({ owner }: { owner: ReturnType<typeof useOwner> }) {
  const router = useRouter();
  const tx = useTx();
  const catalog = useQuery({
    queryKey: ["catalog"],
    queryFn: async (): Promise<Catalog> => {
      const res = await fetch("/api/catalog");
      if (!res.ok) throw new Error("The demo merchant is not answering right now. You can add another merchant below.");
      return (await res.json()) as Catalog;
    },
    staleTime: 60_000,
    retry: 1,
  });
  const [form, setForm] = useState<Omit<EnvelopeForm, "scopes">>({ task: "Morning market brief: Hong Kong weather and the USD/HKD rate", agent: "", budget: "0.2", maxPerPayment: "0.02", approvalThreshold: "", hours: 24 });
  const [picked, setPicked] = useState<string[]>(["/api/weather", "/api/fx"]);
  const [custom, setCustom] = useState<{ payee: string; url: string }[]>([]);
  const [madeKey, setMadeKey] = useState<string>();
  const [tried, setTried] = useState(false);
  const [opened, setOpened] = useState(false);
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));

  const scopes = useMemo<FormScope[]>(() => [
    ...(catalog.data?.resources ?? []).filter((r) => picked.includes(r.path)).map((r) => ({ payee: catalog.data!.payTo, payeeName: catalog.data!.merchant, url: r.url, title: r.title })),
    ...custom.map((c) => ({ payee: c.payee.trim(), payeeName: "", url: c.url.trim(), title: "" })),
  ], [catalog.data, picked, custom]);

  const now = Math.floor(Date.now() / 1000);
  const built = buildOpen({ ...form, scopes }, owner.address!, now);
  const errors: FormErrors = "errors" in built ? built.errors : {};
  const show = (k: keyof EnvelopeForm) => (tried ? errors[k] : undefined);
  const args = "args" in built ? built.args : undefined;
  const free = owner.state!.free;
  const short = args && args.budget > free ? args.budget - free : 0n;

  async function open() {
    setTried(true);
    // Rebuilt now, so that the expiry counts from the moment of signing.
    const fresh = buildOpen({ ...form, scopes }, owner.address!, Math.floor(Date.now() / 1000));
    if (!("args" in fresh)) return;
    const a = fresh.args;
    const receipt = await tx.send("Open the envelope", {
      address: EARMARK, abi: earmarkAbi, functionName: "openEnvelope",
      args: [a.agent, a.taskHash, a.budget, a.maxPerPayment, a.approvalThreshold, a.expiresAt, a.scopes, a.taskURI],
    });
    if (!receipt) return;
    const own = receipt.logs.filter((l) => l.address.toLowerCase() === EARMARK.toLowerCase());
    const [log] = parseEventLogs({ abi: earmarkAbi, eventName: "EnvelopeOpened", logs: own });
    setOpened(true);
    await owner.refresh();
    router.push(log ? `/app/e/${log.args.envelopeId}` : "/app");
  }

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[1fr_22rem]">
      <Card className="flex flex-col gap-6 p-5 sm:p-8">
        <h1 className="text-2xl font-bold tracking-tight">New envelope</h1>
        <Field label="Task" error={show("task")} help="Published on chain, and shown on the public statement. Do not put anything private here.">
          {(p) => <textarea {...p} className={inputClass} rows={2} maxLength={MAX_TASK} value={form.task} onChange={(e) => set("task", e.target.value)} />}
        </Field>

        <fieldset>
          <legend className="font-semibold">What the agent may buy</legend>
          {catalog.isPending && <Skeleton className="mt-2 h-32" />}
          {catalog.isError && <Notice tone="warn" className="mt-2">{catalog.error.message}</Notice>}
          {catalog.data && (
            <div className="mt-2 overflow-hidden rounded-lg border border-line">
              <p className="bg-tint px-4 py-2 text-[14px] text-soft">{catalog.data.merchant}</p>
              {catalog.data.resources.map((r) => (
                <label key={r.path} className="flex items-center gap-3 border-t border-rule px-4 py-3 hover:bg-tint">
                  <input type="checkbox" className="size-5 accent-blue" checked={picked.includes(r.path)} onChange={(e) => setPicked((x) => (e.target.checked ? [...x, r.path] : x.filter((y) => y !== r.path)))} />
                  <span className="min-w-0 grow">
                    <span className="font-medium">{r.title}</span> <span className="text-[14px] text-soft">{r.description}</span>
                  </span>
                  <span className="num text-[14px]">{formatTusd8(BigInt(r.price))}</span>
                </label>
              ))}
            </div>
          )}
          {custom.map((c, i) => (
            <div key={i} className="mt-3 grid gap-2 rounded-lg border border-line p-4">
              <input aria-label="Payee address" className={cx(inputClass, "num !mt-0 text-[14px]")} placeholder="Payee address 0x…" value={c.payee} onChange={(e) => setCustom((x) => x.map((y, j) => (j === i ? { ...y, payee: e.target.value } : y)))} />
              <input aria-label="Resource web address" className={cx(inputClass, "!mt-0 text-[14px]")} placeholder="https://merchant.example/api/thing (leave empty to allow anything they sell)" value={c.url} onChange={(e) => setCustom((x) => x.map((y, j) => (j === i ? { ...y, url: e.target.value } : y)))} />
              {c.url.trim() === "" && <p className="text-[14px] text-amber">Any resource at this payee will be allowed, up to the limits.</p>}
              <button type="button" className="link justify-self-start text-[14px]" onClick={() => setCustom((x) => x.filter((_, j) => j !== i))}>Remove</button>
            </div>
          ))}
          <button type="button" className="link mt-2 text-[15px]" onClick={() => setCustom((x) => [...x, { payee: "", url: "" }])}>Add another merchant</button>
          {show("scopes") && <p className="mt-1 text-[14px] text-red">{errors.scopes}</p>}
        </fieldset>

        <div className="grid gap-5 sm:grid-cols-2">
          <AmountField label="Budget" value={form.budget} onChange={(v) => set("budget", v)} error={show("budget")} help={`You have ${formatTusd8(free)} free in Earmark.`} />
          <AmountField label="Most per payment" value={form.maxPerPayment} onChange={(v) => set("maxPerPayment", v)} error={show("maxPerPayment")} help="A larger payment is refused." />
          <AmountField label="Ask me above (optional)" value={form.approvalThreshold} onChange={(v) => set("approvalThreshold", v)} error={show("approvalThreshold")} help="A larger payment waits for your approval." />
          <Field label="Expires after" error={show("hours")} help="Nothing can be spent after that.">
            {(p) => (
              <select {...p} className={inputClass} value={form.hours} onChange={(e) => set("hours", Number(e.target.value))}>
                {DURATIONS.map(([label, h]) => <option key={h} value={h}>{label}</option>)}
              </select>
            )}
          </Field>
        </div>

        <div>
          <Field label="Agent’s address" error={show("agent")} help="The key that will sign payments. It should hold no money and no gas.">
            {(p) => <input {...p} className={cx(inputClass, "num text-[14px]")} autoComplete="off" spellCheck={false} placeholder="0x…" value={form.agent} onChange={(e) => { set("agent", e.target.value); setMadeKey(undefined); }} />}
          </Field>
          <Button
            kind="plain"
            className="mt-2 !py-1.5"
            onClick={() => {
              const made = createAgentKey();
              set("agent", made.address);
              setMadeKey(made.key);
            }}
          >
            Create a new agent key
          </Button>
          {madeKey && (
            <Notice className="mt-3">
              <p>A fresh key, made in this browser and never sent anywhere. It is kept until you close this tab, so you can try the envelope right away. For a real agent, copy it now:</p>
              <code className="num mt-2 block break-all rounded bg-card px-2 py-1.5 text-[13px]">AGENT_PRIVATE_KEY={madeKey}</code>
            </Notice>
          )}
        </div>
      </Card>

      <div className="flex flex-col gap-4 lg:sticky lg:top-6">
        <Card className="overflow-hidden">
          <div className="airmail h-2.5" aria-hidden />
          <div className="p-5">
            <h2 className="text-lg font-bold tracking-tight">What you are agreeing to</h2>
            {args ? <p className="mt-2">{summarise(args, scopes, when)}</p> : <p className="mt-2 text-soft">{Object.values(errors)[0]}</p>}
            {short > 0n && !opened && !tx.busy ? (
              <div className="mt-5 border-t border-rule pt-4">
                <p className="mb-3 font-semibold">First put {formatTusd8(short)} tUSD8 into Earmark</p>
                <Deposit key={short.toString()} owner={owner} suggested={short} />
              </div>
            ) : (
              <Button className="mt-5 w-full text-lg" disabled={tx.busy || opened} onClick={open}>{opened ? "Opened" : "Open the envelope"}</Button>
            )}
            <TxStatus state={tx.state} />
          </div>
        </Card>
        <ButtonLink kind="plain" href="/app">Back to your envelopes</ButtonLink>
      </div>
    </div>
  );
}
