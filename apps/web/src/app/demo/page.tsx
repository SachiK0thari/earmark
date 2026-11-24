import type { Metadata } from "next";
import { connection } from "next/server";
import { Demo } from "@/components/Demo";
import { Shell } from "@/components/ui";
import { DEMO_NAMES, type DemoName } from "@/lib/demo";
import { demoStatus } from "@/lib/server/demo";

export const metadata: Metadata = { title: "Live demo", description: "Watch a contract refuse a hijacked agent, with real transactions and no wallet." };

export default async function Page({ searchParams }: { searchParams: Promise<{ run?: string | string[] }> }) {
  await connection();
  const { run } = await searchParams;
  const first = DEMO_NAMES.find((n) => n === run) ?? "off-task";
  return (
    <Shell>
      <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">Try to misuse an agent’s budget</h1>
      <p className="mt-3 max-w-[62ch] text-lg text-soft">
        Pick a situation and run it. You need no wallet: a small demo account opens a real envelope, a brand-new agent key spends from it, and the contract decides every payment.
      </p>
      <Demo first={first satisfies DemoName} status={await demoStatus()} />
    </Shell>
  );
}
