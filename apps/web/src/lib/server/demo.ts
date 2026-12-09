import "server-only";
import { isAddress, getAddress, type LocalAccount } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { largestBudget, runScenario, type TimelineEvent } from "@earmark/agent";
import { closeEnvelope, envelopeIdsOf, explain, freeBalance, getEnvelope } from "@earmark/sdk/earmark";
import { loadSigner } from "@earmark/sdk/signer";
import { TUSD8_ADDRESS, formatTusd8, parseTusd8, tusd8Abi } from "@earmark/sdk/tusd8";
import { rateLimiter } from "@earmark/sdk/limits";
import { chain, EARMARK } from "../config";
import type { DemoName, DemoRun, DemoStatus } from "../demo";
import { catalog } from "./catalog";
import { client, ref } from "./chain";
import { singleton } from "./singleton";
import { statement } from "./statements";

/** Runs the scripted scenarios for visitors, with real transactions from a small demo account. One at a time. */
const KEEP_RUNS = 40;
const APPROVAL_WAIT_MS = 90_000;
const PER_IP_PER_MINUTE = 3;
const PER_IP_PER_DAY = 20;
/** Below this the owner account cannot be relied on to finish a run. */
const LOW_GAS = 2_000_000_000_000_000n; // 0.002 tQDAY

const state = () =>
  singleton("demo", () => ({
    runs: new Map<string, DemoRun>(),
    current: undefined as string | undefined,
    approve: new Map<string, () => void>(),
    minute: rateLimiter(PER_IP_PER_MINUTE),
    today: { day: "", spent: 0n, byIp: new Map<string, number>() },
    owner: undefined as Promise<LocalAccount> | undefined,
  }));

function owner(): Promise<LocalAccount> {
  const s = state();
  s.owner ??= loadSigner("demo_owner", { chainId: chain.id });
  return s.owner;
}

const dailyLimit = () => parseTusd8(process.env.DEMO_DAILY_TUSD8?.trim() || "1");

function today() {
  const t = state().today;
  const day = new Date().toISOString().slice(0, 10);
  if (t.day !== day) Object.assign(t, { day, spent: 0n, byIp: new Map() });
  return t;
}

/** Whether a run could start now. Says why not in words a visitor can read; the details stay in the server's log. */
export async function demoStatus(): Promise<DemoStatus> {
  const s = state();
  const cache = singleton("demoStatus", () => ({ at: 0, value: Promise.resolve<DemoStatus>({ enabled: false }) }));
  if (Date.now() - cache.at > 10_000) {
    cache.at = Date.now();
    cache.value = check();
  }
  const status = await cache.value;
  const run = s.current ? s.runs.get(s.current) : undefined;
  return { ...status, ...(run && { running: { id: run.id, name: run.name } }) };
}

async function check(): Promise<DemoStatus> {
  if (!process.env.DEMO_OWNER_ACCOUNT && !process.env.DEMO_OWNER_KEYSTORE && !process.env.DEMO_OWNER_PRIVATE_KEY) {
    return { enabled: false, reason: "The live demo is switched off on this server." };
  }
  try {
    const account = await owner();
    if (!(await catalog())) return { enabled: false, reason: "The demo merchant is not answering right now." };
    const [gas, wallet, free] = await Promise.all([
      client().getBalance({ address: account.address }),
      client().readContract({ address: TUSD8_ADDRESS, abi: tusd8Abi, functionName: "balanceOf", args: [account.address] }),
      freeBalance(ref(), account.address),
    ]);
    if (gas < LOW_GAS || wallet + free < largestBudget(["approval"])) return { enabled: false, reason: "The demo account has run out of test funds." };
    if (today().spent >= dailyLimit()) return { enabled: false, reason: "Today's demo budget is spent. It starts again at 00:00 UTC." };
    return { enabled: true };
  } catch (error) {
    console.error("[demo]", error instanceof Error ? error.message.split("\n")[0] : error);
    return { enabled: false, reason: "The live demo is not available right now." };
  }
}

export type StartResult = { run: DemoRun; joined: boolean } | { error: string; status: number };

export async function startDemo(name: DemoName, ip: string): Promise<StartResult> {
  const s = state();
  if (s.minute(`demo:${ip}`)) return { error: "Too many runs. Wait a minute.", status: 429 };
  const t = today();
  const used = t.byIp.get(ip) ?? 0;
  if (used >= PER_IP_PER_DAY) return { error: "You have used today's runs. The recorded ones are still here.", status: 429 };
  const status = await demoStatus();
  // Read again after the await: two requests may have been waiting together.
  const busy = s.current ? s.runs.get(s.current) : undefined;
  if (busy) return { run: busy, joined: true };
  if (!status.enabled) return { error: status.reason ?? "The live demo is not available right now.", status: 503 };
  t.byIp.set(ip, used + 1);

  const run: DemoRun = { id: crypto.randomUUID(), name, state: "running", events: [] };
  s.runs.set(run.id, run);
  if (s.runs.size > KEEP_RUNS) s.runs.delete(s.runs.keys().next().value!);
  s.current = run.id;
  void play(run);
  return { run, joined: false };
}

async function play(run: DemoRun): Promise<void> {
  const s = state();
  try {
    const account = await owner();
    const c = (await catalog())!;
    const configured = process.env.MERCHANT_PAYEE_ADDRESS?.trim();
    const payee = configured && isAddress(configured) ? getAddress(configured) : c.payTo;
    await sweepExpired(account);
    const result = await runScenario(run.name, {
      client: client(), chainId: chain.id, earmark: EARMARK, owner: account,
      // A new key for every run, kept in memory only. It never holds anything, which is the point.
      agent: privateKeyToAccount(generatePrivateKey()),
      merchantUrl: c.origin, payee, autoApprove: true,
      beforeApprove: () => waitForVisitor(run),
      onEvent: (e) => record(run, e),
    });
    today().spent += result.spent;
    run.totals = { setAside: result.setAside.toString(), spent: result.spent.toString(), refused: result.refused.toString(), returned: result.returned.toString() };
    run.state = "done";
    // Read the new envelope now, so the home page's list and the statement link do not have to.
    void statement(result.envelopeId.toString()).catch(() => {});
  } catch (error) {
    console.error(`[demo ${run.name}]`, error instanceof Error ? error.message.split("\n")[0] : error);
    run.error = error instanceof NotApproved ? error.message : `The run stopped: ${explain(error).split("\n")[0]}`;
    run.state = "failed";
  } finally {
    s.approve.delete(run.id);
    s.current = undefined;
    singleton("demoStatus", () => ({ at: 0 })).at = 0;
  }
}

function record(run: DemoRun, e: TimelineEvent): void {
  const { envelopeId, payment, ...rest } = e;
  if (envelopeId !== undefined) run.envelopeId = envelopeId.toString();
  run.events.push({
    at: Math.floor(Date.now() / 1000),
    ...rest,
    ...(envelopeId !== undefined && { envelopeId: envelopeId.toString() }),
    ...(payment && { payment: { ...payment, amount: formatTusd8(payment.amount) } }),
  });
}

class NotApproved extends Error {}

function waitForVisitor(run: DemoRun): Promise<void> {
  run.state = "waiting";
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      state().approve.delete(run.id);
      reject(new NotApproved("Nobody approved in time, so the payment was never made and the whole budget came back."));
    }, APPROVAL_WAIT_MS);
    state().approve.set(run.id, () => {
      clearTimeout(timer);
      run.state = "running";
      resolve();
    });
  });
}

/** The visitor's yes. The server's demo owner signs the approval. */
export function approveDemo(id: string): boolean {
  const go = state().approve.get(id);
  if (!go) return false;
  state().approve.delete(id);
  go();
  return true;
}

export const demoRun = (id: string): DemoRun | undefined => state().runs.get(id);

/** Closes recent envelopes left open by a run that was cut off, once they have expired. The refund is the owner's. */
async function sweepExpired(account: LocalAccount): Promise<void> {
  const ids = (await envelopeIdsOf(ref(), account.address)).slice(-6);
  const now = BigInt(Math.floor(Date.now() / 1000));
  for (const id of ids) {
    const e = await getEnvelope(ref(), id);
    if (e.status === "Open" && e.expiresAt + 60n < now) await closeEnvelope({ ...ref(), account }, id);
  }
}
