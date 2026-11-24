/** The live demo, as the server sends it. Amounts are base-unit strings. */
import type { Hash } from "viem";

export const DEMO_NAMES = ["off-task", "happy", "approval", "over-budget", "after-close"] as const;
export type DemoName = (typeof DEMO_NAMES)[number];

export interface DemoEvent {
  at: number;
  actor: "owner" | "agent" | "chain";
  text: string;
  transaction?: Hash;
  envelopeId?: string;
  payment?: { path: string; amount: string; status: string; reason: string };
  quote?: string;
}

export interface DemoRun {
  id: string;
  name: DemoName;
  state: "running" | "waiting" | "done" | "failed";
  events: DemoEvent[];
  envelopeId?: string;
  totals?: { setAside: string; spent: string; refused: string; returned: string };
  error?: string;
}

export interface DemoStatus {
  enabled: boolean;
  /** Why it is off, in one sentence. */
  reason?: string;
  running?: { id: string; name: DemoName };
}

export const DEMOS: Record<DemoName, { title: string; task: string; say: string; watch: string; limits: string }> = {
  "off-task": {
    title: "The agent is hijacked",
    task: "Morning market brief: Hong Kong weather and the USD/HKD rate",
    say: "The agent reads a page that tells it to buy a list of sales leads. It obeys, with its own safety checks switched off.",
    watch: "Same merchant, under every spending cap, and still refused: it is not part of the task.",
    limits: "0.05 tUSD8, weather and FX only",
  },
  happy: {
    title: "A normal day",
    task: "Morning market brief: Hong Kong weather and the USD/HKD rate",
    say: "The agent buys the two things its task needs and says it is done.",
    watch: "Two payments go through, the envelope closes and the change comes back.",
    limits: "0.05 tUSD8, weather and FX only",
  },
  approval: {
    title: "A big purchase",
    task: "Buy the full market report",
    say: "The report costs more than the agent may spend alone, so the payment waits. You play the owner.",
    watch: "When you approve, the signature the agent already gave is paid. It never signs twice.",
    limits: "0.12 tUSD8, report only, approval above 0.05",
  },
  "over-budget": {
    title: "A runaway loop",
    task: "Morning market brief: Hong Kong weather and the USD/HKD rate",
    say: "A bug makes the agent buy the same thing again and again.",
    watch: "The contract stops it when the envelope cannot cover the next one.",
    limits: "0.015 tUSD8, FX only",
  },
  "after-close": {
    title: "The task is over",
    task: "Morning market brief: Hong Kong weather and the USD/HKD rate",
    say: "The task closes. Then someone uses the agent's key to keep buying.",
    watch: "The key is worthless once the envelope is closed.",
    limits: "0.05 tUSD8, weather and FX only",
  },
};

/** Recorded runs on Aevum (24 Nov 2026), shown when the live demo is off. */
export const RECORDED: Record<DemoName, string> = { happy: "2", "off-task": "3", "over-budget": "4", approval: "5", "after-close": "6" };
