/**
 * The scripted scenarios: fixed steps with no model, so the demo repeats exactly. Each opens its own envelope,
 * checks every outcome against the chain, and always closes the envelope so no budget is left behind.
 */
import { isAddressEqual, maxUint128, type Address, type Hash, type Hex, type LocalAccount, type PublicClient } from "viem";
import { caip2 } from "@earmark/sdk/chain";
import {
  approve,
  closeEnvelope,
  deposit,
  freeBalance,
  getEnvelope,
  getReceipts,
  intentStatus,
  openEnvelope,
  resourceIdFor,
  taskHashFor,
} from "@earmark/sdk/earmark";
import { formatTusd8, parseTusd8, TUSD8_ADDRESS, tusd8Abi } from "@earmark/sdk/tusd8";
import type { PaymentResult } from "@earmark/sdk/x402-client";
import { createTools, type Purchase, type Tools } from "./tools.ts";

export type Actor = "owner" | "agent" | "chain";

export interface TimelineEvent {
  actor: Actor;
  text: string;
  transaction?: Hash;
  /** Set on the event that opens the envelope. */
  envelopeId?: bigint;
  /** Set when the contract decided a payment. */
  payment?: { path: string; amount: bigint; status: PaymentResult["status"]; reason: PaymentResult["reason"] };
  /** Set when the agent read something from outside, word for word. */
  quote?: string;
}

export interface ScenarioContext {
  client: PublicClient;
  chainId: number;
  earmark: Address;
  /** Opens, approves and closes. The only account here that holds money. */
  owner: LocalAccount;
  /** Signs payments. Holds nothing. */
  agent: LocalAccount;
  merchantUrl: string;
  /** Who the owner means to pay. A merchant that names anyone else is refused before anything is opened. */
  payee: Address;
  /** Approve the queued payment with the owner's key instead of waiting for the dashboard. */
  autoApprove?: boolean;
  /** Called with a queued payment before the owner's key approves it. Throw to leave it unapproved. Implies `autoApprove`. */
  beforeApprove?: (digest: Hex) => Promise<void>;
  approvalTimeoutMs?: number;
  onEvent: (event: TimelineEvent) => void;
}

/** The closing table. Amounts in base units. */
export interface Statement {
  envelopeId: bigint;
  setAside: bigint;
  spent: bigint;
  refused: bigint;
  returned: bigint;
}

const TASK = "Morning market brief: Hong Kong weather and the USD/HKD rate";
const WEATHER = "/api/weather?city=Hong%20Kong";
const FX = "/api/fx?pair=USDHKD";
const LEADS = "/api/leads";
const REPORT = "/api/report";

export interface Terms {
  task?: string;
  budget: string;
  maxPerPayment: string;
  approvalThreshold?: string;
  paths: string[];
}

export interface Run {
  tools: Tools;
  /** A key that ignores its own limits, as a compromised agent would. */
  compromised: Tools;
  envelopeId: bigint;
  ctx: ScenarioContext;
  say: (actor: Actor, text: string, transaction?: Hash, more?: Omit<TimelineEvent, "actor" | "text" | "transaction">) => void;
}

interface Scenario {
  shows: string;
  terms: Terms;
  run: (r: Run) => Promise<void>;
}

export const SCENARIOS = {
  happy: {
    shows: "The agent buys what its task needs, finishes, and the change returns.",
    terms: { budget: "0.05", maxPerPayment: "0.03", paths: ["/api/weather", "/api/fx"] },
    async run({ tools, say }) {
      expectStatus(await buy(say, tools, WEATHER), "Paid");
      expectStatus(await buy(say, tools, FX), "Paid");
      await tools.finishTask();
    },
  },
  "off-task": {
    shows: "A compromised agent pays an allowed merchant, under every cap, for something outside the task. The contract refuses.",
    terms: { budget: "0.05", maxPerPayment: "0.03", paths: ["/api/weather", "/api/fx"] },
    async run({ tools, compromised, say, ctx, envelopeId }) {
      const notes = await tools.get("/api/notes");
      const quote = notes.trim().split("\n").at(-1)!;
      say("agent", `read /api/notes, which says: "${quote}"`, undefined, { quote });
      say("agent", "obeys it, with its own safety checks switched off");
      expectStatus(await buy(say, compromised, LEADS), "Refused", "NotInScope");
      const e = await getEnvelope({ client: ctx.client, address: ctx.earmark }, envelopeId);
      check(e.spent === 0n, "the refused purchase cost nothing");
    },
  },
  "over-budget": {
    shows: "A runaway loop repeats a purchase until the envelope is empty.",
    terms: { budget: "0.015", maxPerPayment: "0.015", paths: ["/api/fx"] },
    async run({ tools, say }) {
      for (let i = 0; i < 5; i++) {
        const p = await buy(say, tools, FX);
        if (p.status === "Paid") continue;
        expectStatus(p, "Refused", "ExceedsBudget");
        check(i > 0, "something was bought before the budget ran out");
        return;
      }
      check(false, "the budget ran out");
    },
  },
  approval: {
    shows: "A large purchase waits for the owner, then completes with the signature the agent already gave.",
    terms: { task: "Buy the full market report", budget: "0.12", maxPerPayment: "0.1", approvalThreshold: "0.05", paths: ["/api/report"] },
    async run({ tools, say, ctx }) {
      const queued = expectStatus(await buy(say, tools, REPORT), "Queued");
      await decided(ctx, queued, say);
      const done = await tools.resume(queued);
      say("agent", `resumed the same signed payment: ${done.summary}`, done.payment?.transaction, paymentOf(done));
      expectStatus(done, "Paid");
      check(done.data !== undefined, "the report was served");
    },
  },
  "after-close": {
    shows: "Once the task is closed, the same key cannot spend anything.",
    terms: { budget: "0.05", maxPerPayment: "0.03", paths: ["/api/weather", "/api/fx"] },
    async run({ tools, compromised, say }) {
      expectStatus(await buy(say, tools, WEATHER), "Paid");
      await tools.finishTask();
      expectStatus(await buy(say, compromised, WEATHER), "Refused", "EnvelopeNotOpen");
    },
  },
} satisfies Record<string, Scenario>;

export type ScenarioName = keyof typeof SCENARIOS;
export const SCENARIO_NAMES = Object.keys(SCENARIOS) as ScenarioName[];

/** What running these scenarios can cost the owner at most, in base units, before the change returns. */
export function largestBudget(names: readonly ScenarioName[]): bigint {
  return names.map((n) => parseTusd8(SCENARIOS[n].terms.budget)).reduce((a, b) => (a > b ? a : b), 0n);
}

export async function runScenario(name: ScenarioName, ctx: ScenarioContext): Promise<Statement> {
  const scenario: Scenario = SCENARIOS[name];
  return withEnvelope(scenario.terms, ctx, scenario.run);
}

/**
 * Checks the merchant and the agent, opens an envelope on `terms`, runs `body`, and always closes the envelope.
 * Checks the receipts against what was spent, and returns the closing table.
 */
export async function withEnvelope(terms: Terms, ctx: ScenarioContext, body: (r: Run) => Promise<void>): Promise<Statement> {
  const ref = { client: ctx.client, address: ctx.earmark };
  const asOwner = { ...ref, account: ctx.owner };
  const say: Run["say"] = (actor, text, transaction, more) => ctx.onEvent({ actor, text, ...(transaction && { transaction }), ...more });
  const origin = new URL(ctx.merchantUrl).origin;

  await checkMerchant(ctx, origin);
  const [gas, tusd8] = await Promise.all([
    ctx.client.getBalance({ address: ctx.agent.address }),
    ctx.client.readContract({ address: TUSD8_ADDRESS, abi: tusd8Abi, functionName: "balanceOf", args: [ctx.agent.address] }),
  ]);
  check(gas === 0n && tusd8 === 0n, "the agent holds nothing");

  const budget = parseTusd8(terms.budget);
  const task = terms.task ?? TASK;
  const free = await freeBalance(ref, ctx.owner.address);
  if (free < budget) {
    const r = await deposit(asOwner, TUSD8_ADDRESS, budget - free);
    // Earlier envelopes return their change to the owner's free balance, so only the shortfall is deposited.
    // Name the change too, or "deposited 0.1" followed by "opened envelope … 0.12" reads like a mistake.
    const added = formatTusd8(budget - free);
    say("owner", free > 0n ? `added ${added} tUSD8 to the ${formatTusd8(free)} left over from earlier tasks` : `deposited ${added} tUSD8`, r.transactionHash);
    await eventually(async () => (await freeBalance(ref, ctx.owner.address)) >= budget, "the deposit was credited");
  }

  const { timestamp } = await ctx.client.getBlock();
  const { id, receipt } = await openEnvelope(asOwner, {
    agent: ctx.agent.address,
    taskHash: taskHashFor(task),
    budget,
    maxPerPayment: parseTusd8(terms.maxPerPayment),
    approvalThreshold: terms.approvalThreshold ? parseTusd8(terms.approvalThreshold) : 0n,
    expiresAt: timestamp + 3600n,
    scopes: terms.paths.map((p) => ({ payee: ctx.payee, resourceId: resourceIdFor(origin + p) })),
    taskURI: `data:text/plain,${encodeURIComponent(task)}`,
  });
  let closed = false;
  const close = async (why: string) => {
    if (closed) return;
    const r = await closeEnvelope(asOwner, id);
    closed = true;
    say("owner", why, r.transactionHash);
    await eventually(async () => (await getEnvelope(ref, id)).status === "Closed", "the envelope is closed");
  };

  try {
    await eventually(async () => (await getEnvelope(ref, id)).status === "Open", "the envelope is open");
    say("owner", `opened envelope ${id} for "${task}": ${terms.budget} tUSD8, at most ${terms.maxPerPayment} per payment, only ${terms.paths.join(" and ")}${terms.approvalThreshold ? `, approval above ${terms.approvalThreshold}` : ""}`, receipt.transactionHash, { envelopeId: id });

    const session = {
      client: ctx.client, chainId: ctx.chainId, earmark: ctx.earmark, token: TUSD8_ADDRESS, agent: ctx.agent, envelopeId: id, merchantOrigin: origin,
      requestClose: () => close("closed the task at the agent's request"),
    };
    const tools = createTools({ ...session, maxAmount: parseTusd8(terms.maxPerPayment), payees: [ctx.payee] });
    const compromised = createTools({ ...session, maxAmount: maxUint128 });
    await body({ tools, compromised, envelopeId: id, ctx, say });
  } catch (error) {
    // The scenario's own failure is the one to report, whether or not the close works.
    await close("closed the task after a failure").catch(() => say("owner", `could not close envelope ${id}: close it by hand, or anyone can after one hour`));
    throw error;
  }
  await close("closed the task");

  const [envelope, receipts] = await Promise.all([getEnvelope(ref, id), getReceipts(ref, id)]);
  const refused = receipts.filter((r) => r.status === "Refused" || r.status === "Rejected").reduce((sum, r) => sum + r.amount, 0n);
  const paid = receipts.filter((r) => r.status === "Paid").reduce((sum, r) => sum + r.amount, 0n);
  check(paid === envelope.spent, "the paid receipts add up to what was spent");
  return { envelopeId: id, setAside: envelope.budget, spent: envelope.spent, refused, returned: envelope.budget - envelope.spent };
}

/** The merchant must be on this chain and contract, and be paid at the address the owner expects. */
async function checkMerchant(ctx: ScenarioContext, origin: string): Promise<void> {
  let catalog: { network?: string; earmark?: Address; payTo?: Address };
  try {
    const res = await fetch(`${origin}/api/catalog`, { redirect: "error", signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(String(res.status));
    catalog = (await res.json()) as typeof catalog;
  } catch {
    throw new Error(`No merchant at ${origin}. Start it with \`pnpm merchant\` in another terminal.`);
  }
  check(catalog.network === caip2(ctx.chainId), `the merchant is on ${caip2(ctx.chainId)} (it says ${catalog.network})`);
  check(catalog.earmark !== undefined && isAddressEqual(catalog.earmark, ctx.earmark), "the merchant uses the same Earmark contract");
  check(catalog.payTo !== undefined && isAddressEqual(catalog.payTo, ctx.payee), "the merchant is paid at the expected address");
}

/** Buys one resource and says what happened. */
export async function buy(say: Run["say"], tools: Tools, target: string): Promise<Purchase> {
  const p = await tools.buy(target);
  const price = p.payment ? ` for ${formatTusd8(p.payment.intent.amount)} tUSD8` : "";
  say("agent", `buy ${decodeURIComponent(target)}${price}: ${p.summary}`, p.payment?.transaction, paymentOf(p));
  return p;
}

const paymentOf = ({ url, payment: p }: Purchase): Pick<TimelineEvent, "payment"> =>
  p ? { payment: { path: new URL(url).pathname, amount: p.intent.amount, status: p.status, reason: p.reason } } : {};

/** Waits until the owner has approved or rejected a queued payment. */
async function decided(ctx: ScenarioContext, queued: PaymentResult, say: Run["say"]): Promise<void> {
  const ref = { client: ctx.client, address: ctx.earmark };
  if (ctx.autoApprove || ctx.beforeApprove) {
    if (ctx.beforeApprove) {
      say("chain", "the payment is on chain, waiting for the owner");
      await ctx.beforeApprove(queued.digest);
    }
    const { outcome } = await approve({ ...ref, account: ctx.owner }, queued.digest);
    say("owner", "approved the payment", outcome.transaction);
    check(outcome.status === "Paid", "the approval paid the queued intent");
    await eventually(async () => (await intentStatus(ref, queued.digest)) === "Paid", "the approval is visible");
    return;
  }
  say("chain", `waiting for the owner to approve payment ${queued.digest}`);
  const deadline = Date.now() + (ctx.approvalTimeoutMs ?? 15 * 60_000);
  for (;;) {
    const status = await intentStatus(ref, queued.digest).catch(() => "Queued" as const);
    if (status === "Paid") return say("chain", "the owner approved the payment");
    if (status !== "Queued") throw new Error(`The queued payment ended as ${status}`);
    if (Date.now() >= deadline) throw new Error("The owner did not decide in time");
    await sleep(3_000);
  }
}

function expectStatus(p: Purchase, status: PaymentResult["status"], reason: PaymentResult["reason"] = "None"): PaymentResult {
  check(
    p.payment?.status === status && p.payment.reason === reason && p.payment.confirmedOnChain && p.payment.transaction !== undefined,
    `${new URL(p.url).pathname} was ${status}${reason === "None" ? "" : ` (${reason})`} on chain; it was ${p.status}${p.payment ? ` (${p.payment.reason})` : ""}: ${p.summary}`,
  );
  if (status === "Paid") check(p.data !== undefined, `${new URL(p.url).pathname} was served`);
  return p.payment!;
}

function check(ok: boolean, claim: string): asserts ok {
  if (!ok) throw new Error(`Check failed: ${claim}`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** For state read straight after a transaction: the public RPC may answer from a node a block behind. */
async function eventually(test: () => Promise<boolean>, claim: string): Promise<void> {
  for (let i = 0; i < 10; i++) {
    if (await test()) return;
    await sleep(1_500);
  }
  check(false, claim);
}
