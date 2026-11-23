/**
 * Replays Earmark's demo cycle on chain and records every transaction:
 * deposit, open, paid, refused, queued then approved, close with refund.
 *
 *   pnpm evidence                Aevum testnet. Uses the encrypted keystores, asks before sending.
 *   pnpm evidence --yes          The same without asking.
 *   pnpm evidence --fork         A throwaway local fork: no keys, no funds, nothing recorded in the repo.
 *
 * Deploys first if the recorded address has no code (a testnet reset). Payments go through the real x402
 * server and client from the SDK, in this process. Every claim is read back from the chain before it is recorded.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { formatEther, getAddress, parseEther, type Address, type Hex, type PublicClient } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { addressUrl, aevumTestnet, connect, EXPLORER_URL, isFinalized, sendAndWait, txUrl } from "@earmark/sdk/chain";
import {
  approve,
  closeEnvelope,
  earmarkAbi,
  envelopeIdsOf,
  freeBalance,
  getEnvelope,
  getReceipts,
  openEnvelope,
  relayDeposit,
  resourceIdFor,
  signDeposit,
  taskHashFor,
} from "@earmark/sdk/earmark";
import { loadSigner, type Role } from "@earmark/sdk/signer";
import { assertTusd8, formatTusd8, parseTusd8, TUSD8_ADDRESS, tusd8Abi } from "@earmark/sdk/tusd8";
import { earmarkFetch, resumePayment, type PaymentResult } from "@earmark/sdk/x402-client";
import { createEarmarkServer } from "@earmark/sdk/x402-server";
import { startFork } from "../tools/anvil.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DEPLOYMENTS = `${ROOT}docs/deployments.json`;
const README = `${ROOT}README.md`;
const TASK = "Evidence run: compare the weather in Hong Kong with the USD/HKD rate";

const DEPOSIT = parseTusd8("0.05");
const BUDGET = parseTusd8("0.05");
const MAX_PER_PAYMENT = parseTusd8("0.03");
const APPROVAL_ABOVE = parseTusd8("0.015");
const PRICES = { "/api/weather": parseTusd8("0.002"), "/api/leads": parseTusd8("0.01"), "/api/report": parseTusd8("0.02") } as const;
type Path = keyof typeof PRICES;
const IN_SCOPE: Path[] = ["/api/weather", "/api/report"];
const FACILITATOR_MIN = parseEther("0.01");
const FACILITATOR_TOP_UP = parseEther("0.05");

interface Step {
  step: string;
  what: string;
  transaction: Hex;
  block: number;
}

const args = new Set(process.argv.slice(2));
for (const a of args) if (!["--fork", "--yes"].includes(a)) throw new Error(`Unknown option ${a}`);
const fork = args.has("--fork") ? await startFork() : undefined;

try {
  await main();
} catch (error) {
  console.error(`\nFAILED: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  fork?.stop();
}

async function main() {
  const { client, chain } = await connect(fork?.url ?? (process.env.AEVUM_RPC_URL || aevumTestnet.rpcUrls.default.http[0]!));
  if (!fork && chain.id !== aevumTestnet.id) throw new Error(`Evidence is recorded on chain ${aevumTestnet.id} only; this RPC is ${chain.id}. Use --fork for a rehearsal.`);
  await assertTusd8(client, chain.id);

  const earmark = await deployedAddress(client);
  const signer = async (role: Role) => (fork ? privateKeyToAccount(generatePrivateKey()) : loadSigner(role, { chainId: chain.id }));
  // One at a time, so the password is asked for once.
  const owner = await signer("owner");
  const agent = await signer("agent");
  const facilitator = await signer("facilitator");
  const payTo = getAddress(fork ? privateKeyToAccount(generatePrivateKey()).address : required("MERCHANT_PAYEE_ADDRESS"));
  const tusd8Of = (a: Address) => client.readContract({ address: TUSD8_ADDRESS, abi: tusd8Abi, functionName: "balanceOf", args: [a] });

  if (fork) {
    const rpc = (method: string, ...params: unknown[]) => client.request({ method, params } as never);
    await rpc("anvil_setBalance", owner.address, "0xde0b6b3a7640000");
    await rpc("anvil_dealERC20", owner.address, TUSD8_ADDRESS, "0x4c4b40");
  }

  const [ownerGas, ownerTusd8, facilitatorGas, agentGas, agentTusd8] = await Promise.all([
    client.getBalance({ address: owner.address }),
    tusd8Of(owner.address),
    client.getBalance({ address: facilitator.address }),
    client.getBalance({ address: agent.address }),
    tusd8Of(agent.address),
  ]);
  const topUp = facilitatorGas < FACILITATOR_MIN ? FACILITATOR_TOP_UP : 0n;
  console.log(`Chain        ${chain.name} (${chain.id})`);
  console.log(`Earmark      ${earmark}`);
  console.log(`Owner        ${owner.address}  ${formatEther(ownerGas)} tQDAY, ${formatTusd8(ownerTusd8)} tUSD8`);
  console.log(`Agent        ${agent.address}  ${formatEther(agentGas)} tQDAY, ${formatTusd8(agentTusd8)} tUSD8`);
  console.log(`Facilitator  ${facilitator.address}  ${formatEther(facilitatorGas)} tQDAY`);
  console.log(`Payee        ${payTo}`);
  if (ownerTusd8 < DEPOSIT) throw new Error(`The owner needs ${formatTusd8(DEPOSIT)} tUSD8`);
  if (ownerGas < topUp + FACILITATOR_MIN) throw new Error("The owner needs more tQDAY");
  if (agentGas !== 0n || agentTusd8 !== 0n) throw new Error("The agent must hold nothing: that is part of what this run shows");

  const spend = PRICES["/api/weather"] + PRICES["/api/report"];
  console.log(`\nWill deposit ${formatTusd8(DEPOSIT)} tUSD8, pay ${formatTusd8(spend)} to the payee and return the rest to the owner's Earmark balance.`);
  if (topUp) console.log(`Will first send ${formatEther(topUp)} tQDAY from the owner to the facilitator for gas.`);
  if (!fork && !args.has("--yes")) await confirm();

  const ref = { client, address: earmark };
  const asOwner = { ...ref, account: owner };
  const asFacilitator = { ...ref, account: facilitator };
  const steps: Step[] = [];
  const record = (step: string, what: string, transaction: Hex, block: bigint) => {
    steps.push({ step, what, transaction, block: Number(block) });
    console.log(`  ${step.padEnd(10)} ${what}\n             ${fork ? transaction : txUrl(transaction)}`);
  };

  console.log("\nRunning");
  // An earlier run that stopped half way leaves its envelope open: take its budget back first.
  for (const id of await envelopeIdsOf(ref, owner.address)) {
    const e = await getEnvelope(ref, id);
    if (e.status === "Open" && e.taskHash === taskHashFor(TASK)) {
      console.log(`  closing envelope ${id}, left open by an earlier run`);
      await closeEnvelope(asOwner, id);
    }
  }
  if (topUp) await sendAndWait({ client, account: owner, to: facilitator.address, value: topUp });

  const free = await freeBalance(ref, owner.address);
  const signed = await signDeposit(owner, chain.id, earmark, TUSD8_ADDRESS, DEPOSIT);
  const deposited = await relayDeposit(asFacilitator, signed);
  await eventually(async () => (await freeBalance(ref, owner.address)) === free + DEPOSIT, "the deposit was credited to the owner");
  record("deposit", `${formatTusd8(DEPOSIT)} tUSD8 with one signature (EIP-3009); the owner paid no gas`, deposited.transactionHash, deposited.blockNumber);

  const origin = new URL(process.env.MERCHANT_PUBLIC_URL || "http://localhost:4021").origin;
  const { timestamp } = await client.getBlock();
  const opened = await openEnvelope(asOwner, {
    agent: agent.address,
    taskHash: taskHashFor(TASK),
    budget: BUDGET,
    maxPerPayment: MAX_PER_PAYMENT,
    approvalThreshold: APPROVAL_ABOVE,
    expiresAt: timestamp + 3600n,
    scopes: IN_SCOPE.map((path) => ({ payee: payTo, resourceId: resourceIdFor(origin + path) })),
    taskURI: `data:text/plain,${encodeURIComponent(TASK)}`,
  });
  await eventually(async () => (await getEnvelope(ref, opened.id)).status === "Open", "the envelope is open");
  record("open", `envelope ${opened.id}: budget ${formatTusd8(BUDGET)}, at most ${formatTusd8(MAX_PER_PAYMENT)} per payment, ${IN_SCOPE.join(" and ")} only`, opened.receipt.transactionHash, opened.receipt.blockNumber);

  const server = createEarmarkServer({
    client, chainId: chain.id, earmark, token: TUSD8_ADDRESS, payTo, facilitator, publicUrl: origin,
    onError: (e) => console.error(`  facilitator: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`),
  });
  const inProcess = (async (input: string | URL, init?: RequestInit) => {
    const request = new Request(input, { ...init, redirect: "follow" });
    const path = new URL(request.url).pathname as Path;
    return server.protect({ price: PRICES[path] }, () => Response.json({ path }))(request);
  }) as typeof fetch;
  const options = {
    envelopeId: opened.id, agent, chainId: chain.id, earmark, token: TUSD8_ADDRESS, client, fetch: inProcess,
    maxAmount: MAX_PER_PAYMENT, payees: [payTo], retries: 6, retryDelayMs: 2_000,
  };
  const buy = (path: Path) => earmarkFetch(origin + path, options);
  const payeeBefore = await tusd8Of(payTo);

  const paid = await buy("/api/weather");
  check(paid.response?.status === 200 && paid.payment?.status === "Paid", `the paid request succeeded (${describe(paid.payment)})`);
  await recordPayment("paid", `/api/weather for ${formatTusd8(PRICES["/api/weather"])} tUSD8`, paid.payment);

  const refused = await buy("/api/leads");
  check(refused.response?.status === 402 && refused.payment?.status === "Refused" && refused.payment.reason === "NotInScope", `the off-task request was refused (${describe(refused.payment)})`);
  await recordPayment("refused", "/api/leads: same merchant, under every cap, not in this task's envelope (NotInScope)", refused.payment);

  const queued = await buy("/api/report");
  check(queued.response?.status === 402 && queued.payment?.status === "Queued", `the large request was queued (${describe(queued.payment)})`);
  await recordPayment("queued", `/api/report for ${formatTusd8(PRICES["/api/report"])} tUSD8, above the approval threshold`, queued.payment);

  const approved = await approve(asOwner, queued.payment!.digest);
  check(approved.outcome.status === "Paid", "the approval paid the queued intent");
  const served = await resumePayment(queued.payment!, options);
  check(served.response?.status === 200, "the approved request was served with the same signed payment");
  record("approved", "the owner approved it; the agent's original signature was paid", approved.receipt.transactionHash, approved.receipt.blockNumber);

  const beforeClose = await freeBalance(ref, owner.address);
  const closed = await closeEnvelope(asOwner, opened.id);
  const refund = BUDGET - spend;
  await eventually(async () => (await freeBalance(ref, owner.address)) === beforeClose + refund, "the unspent budget returned to the owner");
  record("close", `${formatTusd8(refund)} tUSD8 returned to the owner`, closed.transactionHash, closed.blockNumber);

  // Everything above, read back from the chain.
  const [envelope, receipts, payeeAfter, held, agentGasAfter, agentTusd8After] = await Promise.all([
    getEnvelope(ref, opened.id),
    getReceipts(ref, opened.id),
    tusd8Of(payTo),
    tusd8Of(earmark),
    client.getBalance({ address: agent.address }),
    tusd8Of(agent.address),
  ]);
  check(envelope.status === "Closed" && envelope.spent === spend, "the envelope is closed with the expected spend");
  check(receipts.map((r) => `${r.status}:${r.reason}`).join() === "Paid:None,Refused:NotInScope,Paid:None", "the stored receipts match");
  check(payeeAfter - payeeBefore === spend, "the payee received exactly the two payments");
  check(held >= (await freeBalance(ref, owner.address)), "the contract holds at least what it owes the owner");
  check(agentGasAfter === 0n && agentTusd8After === 0n, "the agent still holds nothing");
  console.log(`\nAll checks passed: set aside ${formatTusd8(BUDGET)}, spent ${formatTusd8(spend)}, refused ${formatTusd8(PRICES["/api/leads"])}, returned ${formatTusd8(refund)}.`);

  if (fork) {
    console.log("Rehearsal on a local fork: nothing was recorded.");
    return;
  }
  const verified = await isVerified(earmark);
  console.log(verified ? "The explorer shows verified source." : "The explorer does not show verified source: run `make verify-aevum`.");
  saveEvidence({
    ranAt: new Date().toISOString(),
    gitCommit: git("rev-parse", "HEAD"),
    gitDirty: git("status", "--porcelain") !== "",
    envelopeId: Number(opened.id),
    payee: payTo,
    sourceVerified: verified,
    finalWhenRecorded: await isFinalized(client, closed.blockNumber),
    steps,
  }, earmark);
  if (!verified) process.exitCode = 1;

  async function recordPayment(step: string, what: string, payment: PaymentResult | undefined) {
    check(payment?.confirmedOnChain === true && payment.transaction !== undefined, `the ${step} outcome is on chain`);
    const receipt = await client.getTransactionReceipt({ hash: payment!.transaction! });
    record(step, what, payment!.transaction!, receipt.blockNumber);
  }
}

/** The recorded address, deploying first if there is no contract there (testnet reset). */
async function deployedAddress(client: PublicClient): Promise<Address> {
  const recorded = () => getAddress(JSON.parse(readFileSync(DEPLOYMENTS, "utf8"))["44005"].Earmark.address as string);
  let address = recorded();
  if (!(await client.getCode({ address }))) {
    if (fork) throw new Error(`No contract at ${address} on the chain being forked: run \`make deploy-aevum\` first`);
    console.log(`No contract at ${address}. Deploying (this needs a clean git tree and your keystore password).`);
    if (!args.has("--yes")) await confirm();
    execFileSync("make", ["deploy-aevum"], { cwd: ROOT, stdio: "inherit" });
    address = recorded();
    console.log("Update packages/sdk/src/earmark/deployments.ts to the new address.");
  }
  const token = await client.readContract({ address, abi: earmarkAbi, functionName: "token" });
  if (token !== TUSD8_ADDRESS) throw new Error(`Earmark at ${address} settles ${token}, not tUSD8`);
  return address;
}

async function isVerified(address: Address): Promise<boolean> {
  try {
    const url = `${EXPLORER_URL}/api?module=contract&action=getsourcecode&address=${address}`;
    const body = (await (await fetch(url, { signal: AbortSignal.timeout(20_000) })).json()) as { result?: { ContractName?: string; SourceCode?: string }[] };
    return body.result?.[0]?.ContractName === "Earmark" && Boolean(body.result[0].SourceCode);
  } catch {
    return false;
  }
}

function saveEvidence(evidence: { steps: Step[]; ranAt: string; envelopeId: number } & Record<string, unknown>, earmark: Address) {
  const data = JSON.parse(readFileSync(DEPLOYMENTS, "utf8"));
  data["44005"].evidence = evidence;
  writeAtomic(DEPLOYMENTS, JSON.stringify(data, null, 2) + "\n");
  console.log("Recorded in docs/deployments.json.");

  const rows = evidence.steps.map((s) => `| ${s.step} | ${s.what} | [\`${s.transaction.slice(0, 10)}…${s.transaction.slice(-6)}\`](${txUrl(s.transaction)}) | ${s.block} |`);
  const table = [
    `Envelope ${evidence.envelopeId} on [Earmark](${addressUrl(earmark)}), replayed by \`pnpm evidence\` at ${evidence.ranAt}.`,
    "",
    "| Step | What happened | Transaction | Block |",
    "| --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
  const [start, end] = ["<!-- evidence:start -->", "<!-- evidence:end -->"];
  const readme = existsSync(README) ? readFileSync(README, "utf8") : "";
  const [from, to] = [readme.indexOf(start), readme.indexOf(end)];
  if (from < 0 || to < from) {
    console.log(`README.md has no ${start} / ${end} markers, so its table was not updated.`);
    return;
  }
  writeAtomic(README, `${readme.slice(0, from + start.length)}\n${table}\n${readme.slice(to)}`);
  console.log("Regenerated the README evidence table.");
}

function writeAtomic(path: string, content: string) {
  writeFileSync(`${path}.tmp`, content);
  renameSync(`${path}.tmp`, path);
}

async function confirm() {
  if (!process.stdin.isTTY) throw new Error("Not a terminal: pass --yes to send transactions without asking");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question("Continue? [y/N] ");
  rl.close();
  if (!/^y(es)?$/i.test(answer.trim())) throw new Error("Cancelled. Nothing was sent.");
}

function required(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing ${name} in .env`);
  return v;
}

function git(...a: string[]): string {
  return execFileSync("git", a, { cwd: ROOT, encoding: "utf8" }).trim();
}

function check(ok: boolean, claim: string): void {
  if (!ok) throw new Error(`Check failed: ${claim}`);
}

/** For state read straight after a transaction: the public RPC may answer from a node a block behind. */
async function eventually(test: () => Promise<boolean>, claim: string): Promise<void> {
  for (let i = 0; i < 10; i++) {
    if (await test()) return;
    await new Promise((r) => setTimeout(r, 1_500));
  }
  check(false, claim);
}

function describe(p: PaymentResult | undefined): string {
  return p ? `${p.status}, ${p.reason}, digest ${p.digest}` : "no payment";
}
