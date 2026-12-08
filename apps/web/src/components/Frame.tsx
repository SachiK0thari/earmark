import Link from "next/link";
import { EARMARK, networkName, REPO_URL, chain } from "@/lib/config";
import { ThemeToggle } from "./ThemeToggle";
import { AddressLink, External } from "./ui";

export function Mark() {
  return (
    <svg viewBox="0 0 32 24" className="h-6 w-8" aria-hidden>
      <rect x="1" y="1" width="30" height="22" rx="3" className="fill-card stroke-ink" strokeWidth="2" />
      <path d="M2 3l14 10L30 3" fill="none" className="stroke-ink" strokeWidth="2" strokeLinejoin="round" />
      <path d="M6 23l3-4M14 23l3-4M22 23l3-4" className="stroke-red" strokeWidth="2.4" />
      <path d="M10 23l3-4M18 23l3-4M26 23l3-4" className="stroke-blue" strokeWidth="2.4" />
    </svg>
  );
}

export function Header() {
  return (
    <header className="border-b border-line bg-card">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 sm:px-6">
        <Link href="/" className="flex items-center gap-2.5 text-lg font-bold tracking-tight">
          <Mark /> Earmark
        </Link>
        <nav aria-label="Main" className="order-last flex w-full gap-5 text-[15px] font-medium sm:order-none sm:w-auto">
          <Link href="/demo" className="hover:text-blue">Live demo</Link>
          <Link href="/app" className="hover:text-blue">Your envelopes</Link>
          <Link href="/#recent" className="hover:text-blue">Statements</Link>
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <span className="rounded-full border border-line px-3 py-1 text-[13px] text-soft">
            {networkName} <span className="num">{chain.id}</span>
          </span>
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}

export function Footer() {
  return (
    <footer className="mt-8 border-t border-line">
      <div className="mx-auto flex max-w-5xl flex-col gap-2 px-4 py-8 text-[14px] text-soft sm:px-6">
        <p>
          Contract <AddressLink address={EARMARK} full /> on {networkName}. <External href={REPO_URL}>Source</External>.
        </p>
        <p>Testnet only: tUSD8 and tQDAY have no value. Based on Aevum Starter Kit (MIT, PQA Labs).</p>
      </div>
    </footer>
  );
}
