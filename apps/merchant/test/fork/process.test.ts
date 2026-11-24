/** The merchant as a real process: what `pnpm merchant` runs, paid over a socket and killed without warning. */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, expect, it } from "vitest";
import { connect } from "@earmark/sdk/chain";
import { approve, deposit, earmarkDeployments, getReceipts, openEnvelope, resourceIdFor } from "@earmark/sdk/earmark";
import { parseTusd8, TUSD8_ADDRESS } from "@earmark/sdk/tusd8";
import { earmarkFetch, resumePayment, type EarmarkFetchOptions } from "@earmark/sdk/x402-client";
import { startFork, type Fork } from "../../../../tools/anvil.ts";

const APP = fileURLToPath(new URL("../..", import.meta.url));
const db = join(mkdtempSync(join(tmpdir(), "earmark-merchant-")), "quotes.db");
const fresh = () => privateKeyToAccount(generatePrivateKey());
const facilitatorKey = generatePrivateKey();
const facilitator = privateKeyToAccount(facilitatorKey);
const [owner, agent, payee] = [fresh(), fresh(), fresh().address];

let fork: Fork;
let origin: string;
let child: ChildProcess | undefined;
let options: EarmarkFetchOptions;
let ref: { client: EarmarkFetchOptions["client"] & object; address: `0x${string}` };

const freePort = () => new Promise<number>((resolve) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => {
    const { port } = s.address() as { port: number };
    s.close(() => resolve(port));
  });
});

async function start() {
  const port = new URL(origin).port;
  let log = "";
  child = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
    cwd: APP,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, AEVUM_RPC_URL: fork.url, FACILITATOR_PRIVATE_KEY: facilitatorKey, MERCHANT_PAYEE_ADDRESS: payee, MERCHANT_PUBLIC_URL: origin, MERCHANT_PORT: port, MERCHANT_DB: db },
  });
  child.stdout!.on("data", (d) => (log += d));
  child.stderr!.on("data", (d) => (log += d));
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error(`merchant exited: ${log}`);
    if ((await fetch(`${origin}/health`).catch(() => undefined))?.ok) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`merchant did not start: ${log}`);
}

const stop = (signal: NodeJS.Signals) => new Promise<number | null>((resolve) => {
  child!.once("exit", (code) => resolve(code));
  child!.kill(signal);
});

beforeAll(async () => {
  fork = await startFork();
  const { client, chain } = await connect(fork.url);
  const rpc = (method: string, ...params: unknown[]) => client.request({ method, params } as never);
  for (const a of [owner, facilitator]) await rpc("anvil_setBalance", a.address, "0xde0b6b3a7640000");
  await rpc("anvil_dealERC20", owner.address, TUSD8_ADDRESS, "0x4c4b40");
  const earmark = earmarkDeployments[chain.id]!.address;
  ref = { client, address: earmark };
  origin = `http://127.0.0.1:${await freePort()}`;
  await deposit({ ...ref, account: owner }, TUSD8_ADDRESS, parseTusd8("1"));
  const { timestamp } = await client.getBlock();
  const { id } = await openEnvelope({ ...ref, account: owner }, {
    agent: agent.address, taskHash: `0x${"11".repeat(32)}`, budget: parseTusd8("0.5"), maxPerPayment: parseTusd8("0.1"), approvalThreshold: parseTusd8("0.05"), expiresAt: timestamp + 3600n,
    scopes: ["/api/weather", "/api/report"].map((p) => ({ payee, resourceId: resourceIdFor(origin + p) })),
  });
  options = { envelopeId: id, agent, chainId: chain.id, earmark, token: TUSD8_ADDRESS, client, maxAmount: parseTusd8("0.1"), payees: [payee], retryDelayMs: 200 };
  await start();
});
afterAll(() => {
  child?.kill("SIGKILL");
  fork?.stop();
});

it("sells a resource over HTTP", async () => {
  expect((await fetch(`${origin}/api/weather?city=tokyo`)).status).toBe(402);
  const r = await earmarkFetch(`${origin}/api/weather?city=tokyo`, options);
  expect(r.response!.status).toBe(200);
  expect(r.payment).toMatchObject({ status: "Paid", confirmedOnChain: true });
  expect(await r.response!.json()).toMatchObject({ data: { city: "tokyo", tempC: 14 }, payment: { transaction: r.payment!.transaction } });
});

it("serves a payment approved while the merchant was dead", async () => {
  const queued = await earmarkFetch(`${origin}/api/report`, options);
  expect(queued.payment!.status).toBe("Queued");
  await stop("SIGKILL");
  const { outcome } = await approve({ ...ref, account: owner }, queued.payment!.digest);
  await start();
  const sent = await ref.client.getTransactionCount({ address: facilitator.address });
  const done = await resumePayment(queued.payment!, options);
  expect(done.response!.status).toBe(200);
  expect(done.payment).toMatchObject({ status: "Paid", transaction: outcome.transaction });
  expect(await ref.client.getTransactionCount({ address: facilitator.address })).toBe(sent);
});

it("pays once when killed while a payment is being settled", async () => {
  const rpc = (method: string, ...params: unknown[]) => ref.client.request({ method, params } as never);
  const before = (await getReceipts(ref, options.envelopeId)).length;
  const nonce = await ref.client.getTransactionCount({ address: facilitator.address });
  await rpc("evm_setAutomine", false);
  let saved: Parameters<typeof resumePayment>[0] | undefined;
  const attempt = earmarkFetch(`${origin}/api/weather?city=tokyo`, { ...options, retries: 0, onSigned: (p) => void (saved = p) });
  for (let i = 0; i < 100; i++) {
    if ((await ref.client.getTransactionCount({ address: facilitator.address, blockTag: "pending" })) > nonce) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  await stop("SIGKILL");
  expect((await attempt).response).toBeUndefined();
  await rpc("evm_mine");
  await rpc("evm_setAutomine", true);
  await start();
  const done = await resumePayment(saved!, options);
  expect([done.response!.status, done.payment!.status]).toEqual([200, "Paid"]);
  expect(await ref.client.getTransactionCount({ address: facilitator.address })).toBe(nonce + 1);
  expect(await getReceipts(ref, options.envelopeId)).toHaveLength(before + 1);
});

it("stops cleanly on SIGTERM", async () => {
  expect(await stop("SIGTERM")).toBe(0);
});
