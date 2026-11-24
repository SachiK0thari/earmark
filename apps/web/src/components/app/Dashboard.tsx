"use client";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { usd, type Statement } from "@/lib/statement";
import { Countdown, Time } from "../Time";
import { ButtonLink, Card, cx, Skeleton } from "../ui";
import { Balance, Freeze } from "./Money";
import { isReady, Setup } from "./Setup";
import { useOwner } from "./useOwner";

const SHOWN = 20;

export function Dashboard() {
  const owner = useOwner();
  const ready = isReady(owner);
  const known = Boolean(owner.state?.hasContract && owner.onChain);
  return (
    <div className="flex flex-col gap-6">
      <Setup owner={owner} />
      {owner.isConnected && owner.onChain && !owner.state && !owner.failed && <Skeleton className="h-40 rounded-xl" />}
      {known && (
        <>
          {(ready || owner.state!.free > 0n) && <Balance owner={owner} />}
          {owner.state!.envelopeIds.length > 0 && <Freeze owner={owner} />}
          <section>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-2xl font-bold tracking-tight">Your envelopes</h2>
              {ready && <ButtonLink href="/app/new">New envelope</ButtonLink>}
            </div>
            {owner.state!.envelopeIds.length === 0 ? (
              <Card className="mt-4 p-6 text-soft">None yet. An envelope holds the budget for one task, and lists what the agent may buy with it.</Card>
            ) : (
              <ul className="mt-4 grid gap-4 md:grid-cols-2">
                {[...owner.state!.envelopeIds].reverse().slice(0, SHOWN).map((id) => <EnvelopeCard key={id.toString()} id={id.toString()} />)}
              </ul>
            )}
            {owner.state!.envelopeIds.length > SHOWN && <p className="mt-3 text-[15px] text-soft">Showing the newest {SHOWN}.</p>}
          </section>
        </>
      )}
    </div>
  );
}

export const statementQuery = (id: string) => ({
  queryKey: ["statement", id],
  queryFn: async (): Promise<Statement> => {
    const res = await fetch(`/api/statement/${id}`);
    if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "The statement could not be read.");
    return (await res.json()) as Statement;
  },
});

function EnvelopeCard({ id }: { id: string }) {
  const { data: s, isError } = useQuery({ ...statementQuery(id), refetchInterval: (q) => (q.state.data?.status === "Closed" ? false : 8_000) });
  if (!s) return <li>{isError ? <Card className="p-5 text-soft">Envelope {id} could not be read just now. <Link className="link" href={`/app/e/${id}`}>Open it</Link></Card> : <Skeleton className="h-44 rounded-xl" />}</li>;
  const waiting = s.status !== "Closed" ? s.rows.filter((r) => r.status === "Queued").length : 0;
  const budget = Number(s.totals.setAside);
  return (
    <li className="min-w-0">
      <Link href={`/app/e/${id}`} className="flex h-full flex-col overflow-hidden rounded-xl border border-line bg-card transition-shadow hover:shadow-[0_10px_26px_-18px_rgb(19_33_60/0.5)]">
        <div className={cx("h-2", s.status === "Closed" ? "bg-rule" : "airmail")} aria-hidden />
        <div className="flex grow flex-col p-5">
          <p className="flex justify-between gap-3 text-[14px] text-soft">
            <span>Envelope <span className="num">{id}</span></span>
            <span className={cx("font-semibold", s.status === "Open" ? "text-green" : s.status === "Expired" ? "text-amber" : "text-soft")}>{s.status}</span>
          </p>
          <p className="mt-1 line-clamp-2 text-lg font-semibold leading-snug">{s.task.text ?? "Task statement not published"}</p>
          <div className="mt-auto pt-4">
            <div className="h-2 overflow-hidden rounded-full bg-blue-tint"><div className="h-full bg-green" style={{ width: `${budget ? (Number(s.totals.spent) / budget) * 100 : 0}%` }} /></div>
            <p className="num mt-2 text-[14px]">
              <span className="text-green">{usd(s.totals.spent)}</span> of {usd(s.totals.setAside)} spent
              {s.totals.refused !== "0" && <span className="text-red"> · {usd(s.totals.refused)} refused</span>}
            </p>
            <p className="mt-1 text-[14px] text-soft">
              {waiting > 0 ? <strong className="text-amber">{waiting === 1 ? "1 payment is" : `${waiting} payments are`} waiting for you</strong> : s.status === "Open" ? <>Expires in <Countdown until={s.expiresAt} /></> : s.status === "Expired" ? "Expired. Close it to get the change back." : <>Opened <Time at={s.openedAt} /></>}
            </p>
          </div>
        </div>
      </Link>
    </li>
  );
}
