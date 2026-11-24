import { connection } from "next/server";
import Link from "next/link";
import { Suspense } from "react";
import { Time } from "@/components/Time";
import { ButtonLink, Card, cx, Notice, Skeleton, Stamp } from "@/components/ui";
import { chain, networkName } from "@/lib/config";
import { recentStatements } from "@/lib/server/recent";
import { statement } from "@/lib/server/statements";
import { usd, type Statement } from "@/lib/statement";

/** The recorded hijack on Aevum, read from the chain like any other statement. */
const SHOWCASE = "3";

export default async function Home() {
  return (
    <main>
      <section className="mx-auto grid max-w-5xl gap-10 px-4 pb-12 pt-10 sm:px-6 sm:pt-16 lg:grid-cols-[1fr_24rem] lg:items-center">
        <div>
          <h1 className="text-[40px] font-bold leading-[1.05] tracking-tight sm:text-[56px]">Give your agent an envelope, not a wallet.</h1>
          <p className="mt-5 max-w-[46ch] text-lg text-soft sm:text-xl">
            One task, one sealed budget, one list of what it may buy. If the agent is hijacked, the contract refuses. When the task ends, the change comes back.
          </p>
          <div className="mt-7 flex flex-wrap gap-3">
            <ButtonLink href="/demo" className="px-6 text-lg">Hijack an agent</ButtonLink>
            <ButtonLink href="/app" kind="plain" className="px-6 text-lg">Open your own envelope</ButtonLink>
          </div>
          <p className="mt-4 text-[15px] text-soft">The demo needs no wallet. Everything runs on {networkName}.</p>
        </div>
        <Suspense fallback={<Skeleton className="h-80 rounded-xl" />}>
          <Showcase />
        </Suspense>
      </section>

      <section className="border-y border-line bg-card">
        <div className="mx-auto max-w-5xl px-4 py-12 sm:px-6">
          <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">A spending cap does not know what the money is for</h2>
          <p className="mt-3 max-w-[64ch] text-soft">
            A hijacked agent can stay under every cap and still buy the wrong thing. Earmark checks each payment against the task: the payee, the exact resource, the price, the budget and the clock.
          </p>
          <ol className="mt-8 grid gap-8 md:grid-cols-3">
            {[
              ["Seal it", "You set tUSD8 aside for one task and list what it may buy. The agent gets a signing key that holds no money and no gas."],
              ["Let it work", "The agent pays per request over x402. The contract pays, refuses, or holds a large payment for you, and records every attempt."],
              ["Get the change", "Close the task and the rest returns in the same transaction. The key is worthless from then on, and anyone can read the statement."],
            ].map(([title, text], i) => (
              <li key={title}>
                <p className="flex items-baseline gap-3 text-xl font-bold tracking-tight">
                  <span className="num text-red">{i + 1}</span> {title}
                </p>
                <p className="mt-2 text-soft">{text}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section id="recent" className="mx-auto max-w-5xl scroll-mt-4 px-4 py-12 sm:px-6">
        <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Recent statements</h2>
        <p className="mt-2 text-soft">Read from the contract. Open one to check every transaction behind it.</p>
        <Suspense fallback={<Skeleton className="mt-5 h-72 rounded-xl" />}>
          <Recent />
        </Suspense>
      </section>
    </main>
  );
}

async function Showcase() {
  await connection();
  const s = await statement(SHOWCASE).catch(() => undefined);
  const row = s?.rows.find((r) => r.status === "Refused");
  if (!s || !row) return <div />;
  return (
    <Link href={`/e/${s.id}`} className="group relative block overflow-hidden rounded-xl border border-line bg-card shadow-[0_14px_36px_-20px_rgb(19_33_60/0.5)] transition-transform hover:-translate-y-0.5">
      <div className="airmail h-2.5" aria-hidden />
      <div className="p-6">
        <p className="text-[14px] text-soft">Envelope <span className="num">{s.id}</span>{chain.id === 44005 && ", a recorded run on Aevum"}</p>
        <p className="mt-1 text-xl font-bold leading-snug tracking-tight">{s.task.text}</p>
        <p className="mt-4 text-[15px] text-soft">The agent was told by a web page to buy</p>
        <p className="mt-1 flex items-baseline justify-between gap-3 text-lg font-semibold">
          <span>{row.resource?.path ?? "another resource"}</span>
          <span className="num text-soft line-through decoration-red/60">{usd(row.amount)} tUSD8</span>
        </p>
        <p className="mt-4"><Stamp outcome="Refused" className="!text-2xl" /></p>
        <p className="mt-4 text-[15px]">{row.text}</p>
        <p className="mt-4 border-t border-rule pt-4 text-[15px]">
          Spent <span className="num font-semibold text-green">{usd(s.totals.spent)}</span>, returned <span className="num font-semibold text-blue">{usd(s.totals.returned)}</span> of <span className="num font-semibold">{usd(s.totals.setAside)}</span> tUSD8
        </p>
        <p className="link mt-2 text-[15px]">Read the statement</p>
      </div>
    </Link>
  );
}

async function Recent() {
  await connection();
  const list = await recentStatements(8).catch(() => undefined);
  if (!list) return <Notice tone="warn" className="mt-5">The chain did not answer. Reload to try again.</Notice>;
  if (list.length === 0) return <Card className="mt-5 p-6 text-soft">No envelope has been opened yet.</Card>;
  return (
    <ul className="mt-5 overflow-hidden rounded-xl border border-line bg-card">
      {list.map((s) => (
        <li key={s.id} className="border-b border-rule last:border-0">
          <Link href={`/e/${s.id}`} className="grid grid-cols-[2.5rem_1fr] gap-x-3 gap-y-1 px-4 py-4 hover:bg-tint sm:grid-cols-[3rem_1fr_15rem_5rem] sm:items-center sm:px-5">
            <span className="num text-soft">{s.id}</span>
            <span className="min-w-0">
              <span className="block truncate font-semibold">{s.task.text ?? "Task statement not published"}</span>
              <span className="block text-[13px] text-soft"><Time at={s.openedAt} /></span>
            </span>
            <span className="num col-start-2 text-[14px] sm:col-start-auto sm:text-right">{summary(s)}</span>
            <span className={cx("col-start-2 text-[14px] font-semibold sm:col-start-auto sm:text-right", s.status === "Open" ? "text-green" : s.status === "Expired" ? "text-amber" : "text-soft")}>{s.status}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function summary(s: Statement) {
  return (
    <>
      <span className="text-green">{usd(s.totals.spent)}</span> of {usd(s.totals.setAside)}
      {s.totals.refused !== "0" && <span className="text-red"> · {usd(s.totals.refused)} refused</span>}
    </>
  );
}
