/** The server's own code against a fork: statements, the deposit relayer and the live demo. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { signDeposit, freeBalance, getEnvelope, envelopeIdsOf } from "@earmark/sdk/earmark";
import { TUSD8_ADDRESS } from "@earmark/sdk/tusd8";
import { runScenario } from "@earmark/agent";
import { forkWorld } from "../../../agent/src/fork.ts";
import { createRelay, MIN_DEPOSIT } from "../../src/lib/server/relay.ts";
import type { DemoRun } from "../../src/lib/demo.ts";

type World = Awaited<ReturnType<typeof forkWorld>>;
let w: World;
let statements: typeof import("../../src/lib/server/statements.ts");
let demo: typeof import("../../src/lib/server/demo.ts");
const ref = () => ({ client: w.ctx.client, address: w.ctx.earmark });

beforeAll(async () => {
  w = await forkWorld(() => {});
  // Read when the modules load, as Next.js does at build time.
  Object.assign(process.env, {
    NEXT_PUBLIC_CHAIN_ID: "440050", NEXT_PUBLIC_RPC_URL: w.rpcUrl, MERCHANT_PUBLIC_URL: w.ctx.merchantUrl, MERCHANT_PAYEE_ADDRESS: w.ctx.payee,
    DEMO_OWNER_PRIVATE_KEY: w.ownerKey, DEMO_DAILY_TUSD8: "0.12", WEB_DB: ":memory:",
  });
  delete process.env.DEMO_OWNER_ACCOUNT;
  delete process.env.DEMO_OWNER_KEYSTORE;
  statements = await import("../../src/lib/server/statements.ts");
  demo = await import("../../src/lib/server/demo.ts");
});
afterAll(() => w?.stop());

describe("statements", () => {
  it("tell the whole story of a run, with names, reasons and proofs", async () => {
    const { envelopeId } = await runScenario("off-task", w.ctx);
    const s = (await statements.statement(envelopeId.toString()))!;
    expect(s).toMatchObject({
      id: envelopeId.toString(), status: "Closed", owner: w.ctx.owner.address, frozen: false, task: { text: "Morning market brief: Hong Kong weather and the USD/HKD rate" },
      totals: { setAside: "50000", spent: "0", refused: "20000", returned: "50000", remaining: "0", waiting: "0" },
    });
    expect(s.rows).toHaveLength(1);
    expect(s.rows[0]).toMatchObject({ status: "Refused", reason: "NotInScope", text: "Refused: /api/leads is not in this task's envelope.", resource: { path: "/api/leads" }, payeeName: "Earmark demo merchant" });
    expect(s.scopes.map((x) => [x.resource?.path, x.allowed])).toEqual([["/api/weather", true], ["/api/fx", true], ["/api/leads", false]]);
    expect(s.closed).toMatchObject({ refunded: "50000", by: w.ctx.owner.address });
    for (const p of [s.opened, s.closed!, s.rows[0]!.first]) {
      const receipt = await w.ctx.client.getTransactionReceipt({ hash: p.transaction });
      expect(receipt.logs.find((l) => l.logIndex === p.logIndex)?.address.toLowerCase()).toBe(w.ctx.earmark.toLowerCase());
    }
    expect(JSON.parse(JSON.stringify(s))).toEqual(s);
  });
  it("finds the next envelope from where the one before it opened", async () => {
    const one = await runScenario("happy", w.ctx);
    const two = await runScenario("happy", w.ctx);
    const first = (await statements.statement(one.envelopeId.toString()))!;
    const second = (await statements.statement(two.envelopeId.toString()))!;
    expect(BigInt(second.opened.block)).toBeGreaterThan(BigInt(first.opened.block));
    const receipt = await w.ctx.client.getTransactionReceipt({ hash: second.opened.transaction });
    expect(receipt.blockNumber.toString()).toBe(second.opened.block);
    expect(second.totals).toMatchObject({ setAside: "50000", spent: "12000", returned: "38000" });
  });
  it("lets a list show the last statement while a newer one is read", async () => {
    const { envelopeId } = await runScenario("off-task", w.ctx);
    const id = envelopeId.toString();
    const first = await statements.statement(id);
    const real = Date.now.bind(Date);
    const later = vi.spyOn(Date, "now").mockImplementation(() => real() + 3_600_000); // past every freshness window
    try {
      const t = real();
      const shown = await statements.statement(id, { stale: true });
      expect(real() - t).toBeLessThan(50); // no read of the chain waited for
      expect(shown).toEqual(first);
      expect(await statements.statement(id)).toMatchObject({ id, totals: { refused: "20000" } }); // the read it started
    } finally {
      later.mockRestore();
    }
  });
  it("reads a recorded run on Aevum the same way, and nothing for a number never used", async () => {
    expect(await statements.statement("3")).toMatchObject({ totals: { spent: "0", refused: "20000" }, rows: [{ reason: "NotInScope", resource: { path: "/api/leads", origin: "http://localhost:4021" } }], closed: { final: true } });
    expect(await statements.statement("99999999")).toBeUndefined();
  });
});

describe("relayer", () => {
  const CHAIN = 440050;
  async function setup(limits: object = {}) {
    const relayer = privateKeyToAccount(generatePrivateKey());
    const payer = privateKeyToAccount(generatePrivateKey());
    await w.rpc("anvil_setBalance", relayer.address, "0xde0b6b3a7640000");
    await w.rpc("anvil_dealERC20", payer.address, TUSD8_ADDRESS, "0xf4240");
    const relay = createRelay({ client: w.ctx.client, chainId: CHAIN, earmark: w.ctx.earmark, token: TUSD8_ADDRESS, account: relayer, perPayerPerMinute: 100, perIpPerMinute: 100, ...limits });
    const body = async (amount = MIN_DEPOSIT, over: Record<string, unknown> = {}) => {
      const { authorization: a, signature } = await signDeposit(payer, CHAIN, w.ctx.earmark, TUSD8_ADDRESS, amount);
      return { chainId: CHAIN, from: a.from, value: a.value.toString(), validAfter: "0", validBefore: a.validBefore.toString(), nonce: a.nonce, signature, ...over };
    };
    const sent = () => w.ctx.client.getTransactionCount({ address: relayer.address });
    return { relay, body, payer, sent };
  }

  it("deposits for an owner with no gas, once", async () => {
    const { relay, body, payer, sent } = await setup();
    const b = await body(50_000n);
    const [one, two] = await Promise.all([relay.deposit("1", b), relay.deposit("1", b)]);
    expect([one.status, two.status].sort()).toEqual([200, 409]);
    const { hash } = (one.status === 200 ? one : two).body as { hash: `0x${string}` };
    expect((await w.ctx.client.waitForTransactionReceipt({ hash })).type).toBe("legacy");
    await vi.waitFor(async () => expect(await freeBalance(ref(), payer.address)).toBe(50_000n));
    expect(await w.ctx.client.getBalance({ address: payer.address })).toBe(0n);
    expect(await relay.deposit("1", b)).toMatchObject({ status: 409 });
    expect(await sent()).toBe(1);
  });

  it("spends no gas on anything it should not submit", async () => {
    const { relay, body, sent } = await setup();
    const later = Math.floor(Date.now() / 1000) + 7_200;
    const stranger = privateKeyToAccount(generatePrivateKey());
    const cases: [unknown, RegExp][] = [
      [undefined, /Malformed/],
      [await body(MIN_DEPOSIT, { chainId: 44005 }), /chain 440050 only/],
      [await body(MIN_DEPOSIT, { from: "0x1" }), /Malformed/],
      [await body(MIN_DEPOSIT, { value: "-1" }), /Malformed/],
      [await body(MIN_DEPOSIT, { nonce: "0x12" }), /Malformed/],
      [await body(MIN_DEPOSIT, { validBefore: String(later) }), /too long/],
      [await body(MIN_DEPOSIT, { validBefore: "1" }), /expired/],
      [await body(MIN_DEPOSIT - 1n), /smallest/],
      [await body(MIN_DEPOSIT, { value: "999999" }), /does not match/],
      [await body(MIN_DEPOSIT, { from: stranger.address }), /does not match/],
      [await body(MIN_DEPOSIT, { signature: `0x${"00".repeat(65)}` }), /does not match/],
      [await body(50_000_000n), /Not enough tUSD8/],
    ];
    for (const [b, message] of cases) {
      const r = await relay.deposit("1", b as Record<string, unknown>);
      expect(r.status).toBe(400);
      expect((r.body as { error: string }).error).toMatch(message);
    }
    expect(await sent()).toBe(0);
  });

  it("limits callers, payers and the day", async () => {
    const a = await setup({ perIpPerMinute: 1 });
    expect((await a.relay.deposit("9", undefined)).status).toBe(400);
    expect((await a.relay.deposit("9", undefined)).status).toBe(429);
    const b = await setup({ perPayerPerMinute: 1 });
    expect((await b.relay.deposit("1", await b.body())).status).toBe(200);
    expect((await b.relay.deposit("2", await b.body())).status).toBe(429);
    const c = await setup({ dailyTxLimit: 0 });
    expect((await c.relay.deposit("1", await c.body())).status).toBe(503);
  });

  it("refuses a publicly known key on a real network", () => {
    const account = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
    expect(() => createRelay({ client: w.ctx.client, chainId: 44005, earmark: w.ctx.earmark, token: TUSD8_ADDRESS, account })).toThrow(/well-known/);
  });
});

describe("live demo", () => {
  const finished = async (id: string): Promise<DemoRun> => {
    await vi.waitFor(() => expect(["done", "failed"]).toContain(demo.demoRun(id)!.state), { timeout: 90_000, interval: 200 });
    return demo.demoRun(id)!;
  };
  const started = async (name: Parameters<typeof demo.startDemo>[0], ip: string) => {
    const r = await demo.startDemo(name, ip);
    if ("error" in r) throw new Error(r.error);
    return r;
  };

  it("runs one at a time with a new agent, waits for the visitor's approval, and stops at the day's budget", async () => {
    expect(await demo.demoStatus()).toEqual({ enabled: true });
    const a = await started("approval", "1");
    const b = await started("happy", "2");
    expect([a.joined, b.joined, b.run.id]).toEqual([false, true, a.run.id]);
    expect(demo.approveDemo(a.run.id)).toBe(false);
    await vi.waitFor(() => expect(demo.demoRun(a.run.id)!.state).toBe("waiting"), { timeout: 60_000, interval: 200 });
    expect(demo.approveDemo("nonsense")).toBe(false);
    expect(demo.approveDemo(a.run.id)).toBe(true);
    expect(demo.approveDemo(a.run.id)).toBe(false);
    const run = await finished(a.run.id);
    expect(run).toMatchObject({ state: "done", totals: { spent: "100000", returned: "20000" } });
    expect(run.events.filter((e) => e.payment).map((e) => e.payment!.status)).toEqual(["Queued", "Paid"]);
    expect(JSON.parse(JSON.stringify(run))).toEqual(run);
    const agents = new Set<string>();
    for (const id of (await envelopeIdsOf(ref(), w.ctx.owner.address)).slice(-2)) agents.add((await getEnvelope(ref(), id)).agent);
    expect(agents.size).toBe(2);

    const c = await started("over-budget", "1");
    await finished(c.run.id);
    const d = await started("over-budget", "3");
    await finished(d.run.id);
    // 0.1 + 0.01 + 0.01 of 0.12 is spent.
    expect(await demo.startDemo("happy", "4")).toMatchObject({ status: 503, error: expect.stringMatching(/budget is spent/) });
  });

  it("limits each visitor", async () => {
    for (let i = 0; i < 3; i++) await demo.startDemo("happy", "greedy");
    expect(await demo.startDemo("happy", "greedy")).toMatchObject({ status: 429 });
  });
});
