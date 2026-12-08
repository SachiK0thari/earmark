"use client";
import { useEffect, useState, type ReactNode } from "react";
import { isSettled, usd, type Proof, type Statement as Data, type StatementRow } from "@/lib/statement";
import { Countdown, Time } from "./Time";
import { AddressLink, Card, cx, Stamp, TxLink, type Outcome } from "./ui";

/** Shows a statement and keeps it current until nothing in it can change. */
export function Statement({ initial, children }: { initial: Data; children?: (s: Data, refresh: () => void) => ReactNode }) {
  const [s, refresh] = useStatement(initial);
  return (
    <div className="flex flex-col gap-6">
      <Envelope s={s} />
      {children?.(s, refresh)}
      <Totals s={s} />
      <Rows s={s} />
      <div className="grid gap-6 md:grid-cols-2">
        <Scope s={s} />
        <Life s={s} />
      </div>
      <Exports s={s} />
    </div>
  );
}

export function useStatement(initial: Data): [Data, () => void] {
  const [s, setS] = useState(initial);
  const [nudge, setNudge] = useState(0);
  const settled = isSettled(s);
  const live = s.status !== "Closed";
  useEffect(() => {
    if (settled && nudge === 0) return;
    let stop = false;
    const read = async () => {
      if (document.hidden) return;
      const res = await fetch(`/api/statement/${initial.id}`).catch(() => undefined);
      if (res?.ok && !stop) setS((await res.json()) as Data);
    };
    if (nudge > 0) void read();
    const t = setInterval(read, live ? 4_000 : 30_000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [initial.id, settled, live, nudge]);
  return [s, () => setNudge((n) => n + 1)];
}

export function Envelope({ s }: { s: Data }) {
  return (
    <section className="overflow-hidden rounded-xl border border-line bg-card shadow-[0_1px_0_rgb(255_255_255/0.06)_inset,0_8px_24px_-16px_rgb(19_33_60/0.35)]">
      <div className="airmail h-2.5" aria-hidden />
      <div className="relative grid gap-6 p-5 sm:grid-cols-[1fr_auto] sm:p-8">
        <div className="min-w-0">
          <p className="text-[14px] text-soft">
            Envelope <span className="num">{s.id}</span>
          </p>
          <h1 className="mt-1 text-2xl font-bold leading-tight tracking-tight sm:text-[32px]">{s.task.text ?? "Task statement not published"}</h1>
          {!s.task.text && <p className="num mt-2 break-all text-[13px] text-soft">Task hash {s.task.hash}</p>}
          <dl className="mt-6 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[15px]">
            <dt className="text-soft">Owner</dt>
            <dd><AddressLink address={s.owner} /></dd>
            <dt className="text-soft">Agent</dt>
            <dd><AddressLink address={s.agent} /></dd>
            <dt className="text-soft">Opened</dt>
            <dd><Time at={s.openedAt} /></dd>
            <dt className="text-soft">{s.status === "Open" ? "Expires in" : "Expiry"}</dt>
            <dd>{s.status === "Open" ? <Countdown until={s.expiresAt} /> : <Time at={s.expiresAt} />}</dd>
          </dl>
        </div>
        <div className="flex flex-row items-start justify-between gap-6 sm:flex-col sm:items-end">
          <div className="drop-shadow-[0_1px_2px_rgb(19_33_60/0.35)]">
            <div className="postage px-5 py-4 text-center">
              <p className="num text-2xl font-bold text-blue">{usd(s.totals.setAside)}</p>
              <p className="text-[13px] text-soft">tUSD8 set aside</p>
            </div>
          </div>
          <EnvelopeState s={s} />
        </div>
      </div>
    </section>
  );
}

function EnvelopeState({ s }: { s: Data }) {
  const [label, tone] =
    s.status === "Closed" ? ["Closed", "text-soft"]
    : s.frozen ? ["Frozen", "text-red"]
    : s.status === "Expired" ? ["Expired", "text-amber"]
    : ["Open", "text-green"];
  return <span className={cx("stamp text-lg", tone)}>{label}</span>;
}

function Totals({ s }: { s: Data }) {
  const t = s.totals;
  const closed = s.status === "Closed";
  const budget = BigInt(t.setAside);
  const pct = (v: string) => (budget === 0n ? 0 : Number((BigInt(v) * 10_000n) / budget) / 100);
  const cells: [string, string, string][] = [
    ["Set aside", t.setAside, "text-ink"],
    ["Spent", t.spent, "text-green"],
    ["Refused", t.refused, "text-red"],
    closed ? ["Returned", t.returned, "text-blue"] : ["Still available", t.remaining, "text-blue"],
  ];
  return (
    <Card className="p-5 sm:p-8">
      <h2 className="sr-only">Closing table</h2>
      <dl className="grid grid-cols-2 gap-y-6 sm:grid-cols-4">
        {cells.map(([label, value, tone]) => (
          <div key={label}>
            <dt className="text-[15px] text-soft">{label}</dt>
            <dd className={cx("num mt-0.5 text-2xl font-semibold sm:text-3xl", tone)}>{usd(value)}</dd>
            <dd className="text-[13px] text-soft">tUSD8</dd>
          </div>
        ))}
      </dl>
      <div className="mt-6 flex h-2.5 overflow-hidden rounded-full bg-blue-tint" role="img" aria-label={`${usd(t.spent)} of ${usd(t.setAside)} tUSD8 spent`}>
        <div className="bg-green" style={{ width: `${pct(t.spent)}%` }} />
        <div className="bg-amber/70" style={{ width: `${pct(t.waiting)}%` }} />
      </div>
      <p className="mt-3 text-[14px] text-soft">
        {closed ? "Spent and returned add up to what was set aside. A refused payment moves no money." : "A refused payment moves no money, so it never reduces what is available."}
        {BigInt(t.waiting) > 0n && <> {usd(t.waiting)} tUSD8 is waiting for the owner.</>}
      </p>
    </Card>
  );
}

const outcomeOf = (r: StatementRow, s: Data): Outcome => (r.status === "Queued" && s.status === "Closed" ? "Void" : r.status);

function Rows({ s }: { s: Data }) {
  return (
    <section>
      <h2 className="text-xl font-bold tracking-tight">What the agent tried to buy</h2>
      {s.rows.length === 0 ? (
        <Card className="mt-3 p-6 text-soft">Nothing yet. Every attempt will appear here, paid or refused.</Card>
      ) : (
        <ol className="mt-3 flex flex-col overflow-hidden rounded-xl border border-line bg-card">
          {s.rows.map((r) => (
            <li key={r.digest} className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 border-b border-rule p-4 last:border-0 sm:grid-cols-[7.5rem_1fr_auto] sm:p-5">
              <div className="order-first col-span-2 sm:col-span-1 sm:pt-1"><Stamp outcome={outcomeOf(r, s)} /></div>
              <div className="min-w-0">
                <p className="font-semibold">
                  <ResourceText r={r} />
                  {r.resource?.title && <span className="ml-2 font-normal text-soft">{r.resource.title}</span>}
                </p>
                <p className="text-[15px]">{r.text}</p>
                <p className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-soft">
                  <span>to {r.payeeName ? <span title={r.payee}>{r.payeeName}</span> : <AddressLink address={r.payee} />}</span>
                  <ProofText p={r.first} label={r.decision || r.status === "Queued" ? "asked" : undefined} payment={r.status === "Paid" && !r.decision} />
                  {r.decision && <ProofText p={r.decision} label="decided" payment={r.status === "Paid"} />}
                </p>
              </div>
              <p className={cx("num text-right text-lg font-semibold", r.status === "Refused" || r.status === "Rejected" ? "text-soft line-through decoration-red/60" : undefined)}>{usd(r.amount)}</p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function ResourceText({ r }: { r: Pick<StatementRow, "resource" | "resourceId"> }) {
  if (r.resource) return <span title={`${r.resource.origin}${r.resource.path}`}>{r.resource.path}</span>;
  return <span className="num text-[13px]" title={r.resourceId}>resource {r.resourceId.slice(0, 10)}…</span>;
}

export function ProofText({ p, label, payment }: { p: Proof; label?: string; payment?: boolean }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2">
      {label && <span>{label}</span>}
      <TxLink hash={p.transaction} />
      <Finality final={p.final} payment={payment} />
      <Time at={p.at} />
    </span>
  );
}

const FINALITY = "Seen means included in a block. Final means the node's finalized tag has passed that block.";
export function Finality({ final, payment }: { final: boolean; payment?: boolean }) {
  return (
    <span title={FINALITY} className={cx("cursor-help rounded px-1.5 py-px", final ? "bg-green-tint text-green" : "bg-blue-tint text-blue")}>
      {payment && "payment "}{final ? "final" : "seen"}
    </span>
  );
}

function Scope({ s }: { s: Data }) {
  const allowed = s.scopes.filter((x) => x.allowed);
  return (
    <Card className="p-5 sm:p-6">
      <h2 className="text-lg font-bold tracking-tight">What this envelope allows</h2>
      <ul className="mt-3 flex flex-col gap-2 text-[15px]">
        {allowed.length === 0 && <li className="text-soft">Nothing. Every payment is refused.</li>}
        {allowed.map((x) => (
          <li key={`${x.payee}${x.resourceId}`} className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-semibold">{x.anyResource ? "Anything" : <ResourceText r={x} />}</span>
            <span className="text-soft">at {x.payeeName ?? <AddressLink address={x.payee} />}</span>
          </li>
        ))}
      </ul>
      <dl className="mt-4 grid grid-cols-[1fr_auto] gap-y-1.5 border-t border-rule pt-4 text-[15px]">
        <dt className="text-soft">Most per payment</dt>
        <dd className="num text-right">{usd(s.maxPerPayment)}</dd>
        <dt className="text-soft">Owner must approve above</dt>
        <dd className="num text-right">{s.approvalThreshold === "0" ? "off" : usd(s.approvalThreshold)}</dd>
      </dl>
    </Card>
  );
}

function Life({ s }: { s: Data }) {
  const steps: [string, Proof][] = [
    [`Opened with ${usd(s.opened.amount)}`, s.opened],
    ...s.topUps.map((t): [string, Proof] => [`Topped up by ${usd(t.amount)}`, t]),
    ...(s.closed ? [[`Closed, ${usd(s.closed.refunded)} returned`, s.closed] as [string, Proof]] : []),
  ];
  return (
    <Card className="p-5 sm:p-6">
      <h2 className="text-lg font-bold tracking-tight">Opened and closed on chain</h2>
      <ul className="mt-3 flex flex-col gap-3 text-[15px]">
        {steps.map(([label, p]) => (
          <li key={p.transaction + p.logIndex}>
            <p className="font-semibold">{label}</p>
            <p className="text-[13px] text-soft"><ProofText p={p} /></p>
          </li>
        ))}
      </ul>
      <p className="mt-4 border-t border-rule pt-4 text-[13px] text-soft">
        Read from the contract at block <span className="num">{s.readAtBlock}</span>. The node calls block <span className="num">{s.finalizedBlock}</span> final.
      </p>
    </Card>
  );
}

function Exports({ s }: { s: Data }) {
  return (
    <p className="text-[15px] text-soft">
      Export this statement as <a className="link" href={`/api/statement/${s.id}?format=csv`}>CSV</a> or <a className="link" href={`/api/statement/${s.id}?format=json`}>JSON</a>. Amounts are in base units, with the transaction hash and log index as the key for each row.
    </p>
  );
}
