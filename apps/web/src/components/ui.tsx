import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { addressLink, txLink } from "@/lib/config";

export const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(" ");

const BUTTON = "inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-[15px] font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed text-center";
const BUTTON_KIND = {
  primary: "bg-blue text-on-accent hover:bg-blue-dark",
  plain: "bg-card text-ink border border-line hover:border-soft",
  danger: "bg-card text-red border border-red/40 hover:bg-red-tint",
};
export type ButtonKind = keyof typeof BUTTON_KIND;

export function Button({ kind = "primary", className, ...p }: ComponentProps<"button"> & { kind?: ButtonKind }) {
  return <button type="button" {...p} className={cx(BUTTON, BUTTON_KIND[kind], className)} />;
}
export function ButtonLink({ kind = "primary", className, ...p }: ComponentProps<typeof Link> & { kind?: ButtonKind }) {
  return <Link {...p} className={cx(BUTTON, BUTTON_KIND[kind], className)} />;
}

export function Card({ className, ...p }: ComponentProps<"div">) {
  return <div {...p} className={cx("rounded-xl border border-line bg-card", className)} />;
}

export function External({ href, children, className }: { href?: string; children: ReactNode; className?: string }) {
  if (!href) return <span className={className}>{children}</span>;
  return (
    <a href={href} target="_blank" rel="noreferrer" className={cx("link", className)}>
      {children}
    </a>
  );
}

const short = (hex: string) => `${hex.slice(0, 6)}…${hex.slice(-4)}`;
export function TxLink({ hash }: { hash: string }) {
  const href = txLink(hash);
  return (
    <External href={href} className="whitespace-nowrap text-[13px]">
      transaction <span className="num">{short(hash)}</span>
      {href && <><span aria-hidden> ↗</span><span className="sr-only"> (opens the Aevum explorer)</span></>}
    </External>
  );
}
export function AddressLink({ address, full }: { address: string; full?: boolean }) {
  return (
    <External href={addressLink(address)} className="num text-[13px] break-all">
      <span title={address}>{full ? address : short(address)}</span>
    </External>
  );
}

export type Outcome = "Paid" | "Refused" | "Rejected" | "Queued" | "Void";
const STAMP: Record<Outcome, [string, string]> = {
  Paid: ["Paid", "text-green"],
  Refused: ["Refused", "text-red"],
  Rejected: ["Rejected", "text-red"],
  Queued: ["Waiting", "text-amber"],
  Void: ["Void", "text-soft"],
};
export function Stamp({ outcome, className }: { outcome: Outcome; className?: string }) {
  const [label, tone] = STAMP[outcome];
  return <span className={cx("stamp text-[13px]", tone, className)}>{label}</span>;
}

export function Notice({ tone = "info", children, className }: { tone?: "info" | "warn" | "bad" | "good"; children: ReactNode; className?: string }) {
  const tones = { info: "bg-blue-tint text-ink", warn: "bg-amber-tint text-ink", bad: "bg-red-tint text-ink", good: "bg-green-tint text-ink" };
  return <div role={tone === "bad" ? "alert" : "status"} className={cx("rounded-lg px-4 py-3 text-[15px] leading-relaxed", tones[tone], className)}>{children}</div>;
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cx("animate-pulse rounded-md bg-rule", className)} />;
}

export function Shell({ children, className }: { children: ReactNode; className?: string }) {
  return <main className={cx("mx-auto w-full max-w-5xl px-4 sm:px-6 py-8 sm:py-12", className)}>{children}</main>;
}
