"use client";
import { useEffect, useState } from "react";

/** A time in the reader's own zone. The server cannot know the zone, so it renders UTC until hydration. */
export function Time({ at, className }: { at: number; className?: string }) {
  const date = new Date(at * 1000);
  const [text, setText] = useState(`${date.toISOString().slice(0, 16).replace("T", " ")} UTC`);
  useEffect(() => setText(new Date(at * 1000).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" })), [at]);
  return (
    <time dateTime={date.toISOString()} title={date.toISOString()} className={className}>
      {text}
    </time>
  );
}

export function Countdown({ until }: { until: number }) {
  const [now, setNow] = useState<number>();
  useEffect(() => {
    const tick = () => setNow(Math.floor(Date.now() / 1000));
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, []);
  if (now === undefined) return <Time at={until} />;
  const s = Math.max(0, until - now);
  if (s === 0) return <>expired</>;
  const d = Math.floor(s / 86_400), h = Math.floor((s % 86_400) / 3600), m = Math.floor((s % 3600) / 60);
  return <span className="num">{d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m ${s % 60}s`}</span>;
}
