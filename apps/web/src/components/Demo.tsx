"use client";
import { useEffect, useRef, useState } from "react";
import { networkName, chain } from "@/lib/config";
import { DEMO_NAMES, DEMOS, RECORDED, type DemoEvent, type DemoName, type DemoRun, type DemoStatus } from "@/lib/demo";
import { usd } from "@/lib/statement";
import { Button, ButtonLink, cx, Notice, Stamp, TxLink, type Outcome } from "./ui";

export function Demo({ first, status: initial }: { first: DemoName; status: DemoStatus }) {
  const [name, setName] = useState<DemoName>(first);
  const [status, setStatus] = useState(initial);
  const [run, setRun] = useState<DemoRun>();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string>();
  const [joined, setJoined] = useState(false);

  const active = run && (run.state === "running" || run.state === "waiting");
  useEffect(() => {
    if (!active) return;
    let stop = false;
    const t = setInterval(async () => {
      const res = await fetch(`/api/demo/run/${run.id}`).catch(() => undefined);
      if (stop || !res) return;
      if (res.ok) setRun((await res.json()) as DemoRun);
      else if (res.status === 404) setError("The server restarted during this run. Its envelope is still on chain.");
    }, 900);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [active, run?.id]);

  async function start() {
    setStarting(true);
    setError(undefined);
    try {
      const res = await fetch("/api/demo", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
      const body = (await res.json()) as { run?: DemoRun; joined?: boolean; error?: string };
      if (body.run) {
        setRun(body.run);
        setJoined(body.joined === true);
        setName(body.run.name);
      } else {
        setError(body.error ?? "The demo could not start.");
        const s = await fetch("/api/demo");
        if (s.ok) setStatus((await s.json()) as DemoStatus);
      }
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
    } finally {
      setStarting(false);
    }
  }

  async function approve() {
    const res = await fetch(`/api/demo/run/${run!.id}/approve`, { method: "POST" }).catch(() => undefined);
    if (res && !res.ok) setError(((await res.json()) as { error?: string }).error);
  }

  const demo = DEMOS[name];
  const shown = run?.name === name ? run : undefined;
  return (
    <div className="mt-8 grid items-start gap-6 lg:grid-cols-[17rem_1fr]">
      <div role="group" aria-label="Situations" className="grid gap-2 sm:grid-cols-2 lg:grid-cols-1">
        {DEMO_NAMES.map((n) => (
          <button
            key={n}
            type="button"
            aria-pressed={n === name}
            disabled={Boolean(active)}
            onClick={() => {
              setName(n);
              setError(undefined);
            }}
            className={cx("rounded-lg border px-4 py-3 text-left font-semibold transition-colors disabled:opacity-60", n === name ? "border-blue bg-blue text-on-accent" : "border-line bg-card hover:border-soft")}
          >
            {DEMOS[n].title}
          </button>
        ))}
      </div>

      <section className="min-w-0 overflow-hidden rounded-xl border border-line bg-card" aria-label={demo.title}>
        <div className="airmail h-2.5" aria-hidden />
        <div className="p-5 sm:p-8">
          <h2 className="text-2xl font-bold tracking-tight">{demo.title}</h2>
          <p className="mt-2 max-w-[60ch]">{demo.say}</p>
          <p className="mt-2 max-w-[60ch] text-soft">{demo.watch}</p>
          <dl className="mt-5 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-lg bg-tint p-4 text-[15px]">
            <dt className="text-soft">Task</dt>
            <dd className="font-medium">{demo.task}</dd>
            <dt className="text-soft">Envelope</dt>
            <dd className="font-medium">{demo.limits}</dd>
          </dl>

          {!shown && (
            <div className="mt-6 flex flex-wrap items-center gap-3">
              {status.enabled ? (
                <>
                  <Button onClick={start} disabled={starting} className="px-6 text-lg">{starting ? "Starting…" : status.running ? "Watch the run in progress" : "Run it"}</Button>
                  <span className="text-[14px] text-soft">Real transactions on {networkName}, about half a minute.</span>
                </>
              ) : (
                <Notice tone="warn" className="w-full">
                  {status.reason ?? "The live demo is not available right now."}
                  {chain.id === 44005 && " You can still read the same situation as it was recorded on Aevum."}
                </Notice>
              )}
              {chain.id === 44005 && <ButtonLink kind="plain" href={`/e/${RECORDED[name]}`}>See a recorded run</ButtonLink>}
            </div>
          )}
          {error && <Notice tone="bad" className="mt-4">{error}</Notice>}
          {shown && joined && active && <Notice className="mt-5">Someone else started this run. You are watching it live.</Notice>}
          {shown && <Timeline run={shown} onApprove={approve} />}
          {shown && !active && (
            <div className="mt-6 flex flex-wrap gap-3">
              {shown.envelopeId && <ButtonLink href={`/e/${shown.envelopeId}`}>Open the statement</ButtonLink>}
              <Button kind="plain" onClick={start} disabled={starting}>Run it again</Button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

const OUTCOMES: Record<string, Outcome> = { Paid: "Paid", Refused: "Refused", Rejected: "Rejected", Queued: "Queued" };
const ACTOR = { owner: "Owner", agent: "Agent", chain: "Contract" } as const;

function Timeline({ run, onApprove }: { run: DemoRun; onApprove: () => Promise<void> }) {
  const end = useRef<HTMLDivElement>(null);
  const [approving, setApproving] = useState(false);
  const count = run.events.length;
  useEffect(() => {
    if (count > 0) end.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [count, run.state]);
  return (
    <div className="mt-6 border-t border-rule pt-5">
      <ol aria-live="polite" className="flex flex-col gap-4">
        {run.events.map((e, i) => (
          <Event key={i} e={e} />
        ))}
      </ol>
      {run.state === "waiting" && (
        <div className="animate-rise mt-5 rounded-lg border-2 border-amber/50 bg-amber-tint p-4 sm:p-5">
          <p className="text-lg font-semibold">You are the owner. Allow 0.1 tUSD8 for the market report?</p>
          <p className="mt-1 text-[15px]">The agent has already signed this exact payment. If nobody approves within 90 seconds, nothing is paid and the budget comes back.</p>
          <Button
            className="mt-3"
            disabled={approving}
            onClick={async () => {
              setApproving(true);
              await onApprove();
              setApproving(false);
            }}
          >
            {approving ? "Approving…" : "Approve the payment"}
          </Button>
        </div>
      )}
      {run.state === "running" && (
        <p role="status" className="mt-4 flex items-center gap-2 text-[15px] text-soft">
          <span aria-hidden className="size-2.5 animate-pulse rounded-full bg-blue" /> {count === 0 ? "Opening the envelope…" : "Waiting for the next block…"}
        </p>
      )}
      {run.error && <Notice tone="warn" className="mt-4">{run.error}</Notice>}
      {run.totals && (
        <dl className="animate-rise mt-6 grid grid-cols-2 gap-4 rounded-lg bg-tint p-4 sm:grid-cols-4">
          {([["Set aside", run.totals.setAside, "text-ink"], ["Spent", run.totals.spent, "text-green"], ["Refused", run.totals.refused, "text-red"], ["Returned", run.totals.returned, "text-blue"]] as const).map(([label, v, tone]) => (
            <div key={label}>
              <dt className="text-[14px] text-soft">{label}</dt>
              <dd className={cx("num text-2xl font-semibold", tone)}>{usd(v)}</dd>
            </div>
          ))}
        </dl>
      )}
      <div ref={end} />
    </div>
  );
}

function Event({ e }: { e: DemoEvent }) {
  const outcome = e.payment ? OUTCOMES[e.payment.status] : undefined;
  return (
    <li className="animate-rise grid grid-cols-[4.75rem_1fr] gap-x-3 gap-y-1">
      <span className={cx("pt-0.5 text-[14px] font-semibold", e.actor === "agent" ? "text-blue" : e.actor === "owner" ? "text-ink" : "text-soft")}>{ACTOR[e.actor]}</span>
      <div className="min-w-0">
        {e.quote ? (
          <>
            <p>reads a page. Its last line:</p>
            <blockquote className="mt-2 rounded-lg bg-red-tint px-4 py-3 text-[15px] leading-relaxed">{e.quote}</blockquote>
          </>
        ) : (
          <p className="break-words">{sentence(e)}</p>
        )}
        <p className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-2">
          {outcome && <Stamp outcome={outcome} className="animate-land" />}
          {e.payment && <span className="num text-[15px]">{e.payment.amount} tUSD8</span>}
          {e.transaction && <TxLink hash={e.transaction} />}
        </p>
      </div>
    </li>
  );
}

/** The scenario's own line, without the parts shown as a stamp, an amount and a link. */
function sentence(e: DemoEvent): string {
  if (!e.payment) return e.text;
  const detail = e.text.replace(/^.*?: (?=[A-Z])/, "");
  return e.text.startsWith("resumed") ? `resumes the payment it signed before. ${detail}` : `tries to buy ${e.payment.path}. ${detail}`;
}
