import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { approve, envelopeIdsOf, getEnvelope } from "@earmark/sdk/earmark";
import { forkWorld } from "../../src/fork.ts";
import { runScenario, type ScenarioContext, type ScenarioName, type TimelineEvent } from "../../src/scenarios.ts";
import { createTools } from "../../src/tools.ts";

const events: TimelineEvent[] = [];
let ctx: ScenarioContext;
let stop: () => void;
beforeAll(async () => void ({ ctx, stop } = await forkWorld((e) => events.push(e))));
afterAll(() => stop?.());
const ref = () => ({ client: ctx.client, address: ctx.earmark });

describe("scenarios", () => {
  it.each<[ScenarioName, object]>([
    ["happy", { setAside: 50_000n, spent: 12_000n, refused: 0n, returned: 38_000n }],
    ["off-task", { spent: 0n, refused: 20_000n, returned: 50_000n }],
    ["over-budget", { spent: 10_000n, refused: 10_000n, returned: 5_000n }],
    ["approval", { spent: 100_000n, refused: 0n, returned: 20_000n }],
    ["after-close", { spent: 2_000n, refused: 2_000n, returned: 48_000n }],
  ])("%s", async (name, statement) => {
    events.length = 0;
    const s = await runScenario(name, ctx);
    expect(s).toMatchObject(statement);
    expect((await getEnvelope(ref(), s.envelopeId)).status).toBe("Closed");
    for (const e of events.filter((e) => /^buy|opened|closed/.test(e.text))) expect(e.transaction).toMatch(/^0x[0-9a-f]{64}$/);
    expect(await ctx.client.getBalance({ address: ctx.agent.address })).toBe(0n);
    // A top-up names the change it adds to, so it adds up to the envelope's budget.
    for (const e of events.filter((e) => /^(deposited|added)/.test(e.text))) {
      expect(e.text).toMatch(/^deposited [\d.]+ tUSD8$|^added [\d.]+ tUSD8 to the [\d.]+ left over from earlier tasks$/);
      expect(e.transaction).toMatch(/^0x[0-9a-f]{64}$/);
    }
  });

  it("approval waits for an owner who approves elsewhere", async () => {
    const onEvent = (e: TimelineEvent) => {
      const digest = /approve payment (0x[0-9a-f]{64})/.exec(e.text)?.[1];
      if (digest) void approve({ ...ref(), account: ctx.owner }, digest as `0x${string}`);
    };
    expect(await runScenario("approval", { ...ctx, autoApprove: false, approvalTimeoutMs: 30_000, onEvent })).toMatchObject({ spent: 100_000n });
  });
});

describe("when something is wrong", () => {
  const opened = async () => (await envelopeIdsOf(ref(), ctx.owner.address)).length;
  it("opens nothing for a merchant that names another payee, or is not there, or an agent with money", async () => {
    const before = await opened();
    await expect(runScenario("happy", { ...ctx, payee: ctx.owner.address })).rejects.toThrow(/expected address/);
    await expect(runScenario("happy", { ...ctx, merchantUrl: "http://127.0.0.1:9" })).rejects.toThrow(/No merchant/);
    await expect(runScenario("happy", { ...ctx, agent: ctx.owner })).rejects.toThrow(/agent holds nothing/);
    expect(await opened()).toBe(before);
  });
  it("closes the envelope when a step fails, and reports the step", async () => {
    await expect(runScenario("approval", { ...ctx, autoApprove: false, approvalTimeoutMs: 0 })).rejects.toThrow(/did not decide in time/);
    const ids = await envelopeIdsOf(ref(), ctx.owner.address);
    expect((await getEnvelope(ref(), ids.at(-1)!)).status).toBe("Closed");
  });
  it("tools talk to one origin only", async () => {
    const tools = createTools({ ...ctx, token: ctx.earmark, agent: privateKeyToAccount(generatePrivateKey()), envelopeId: 1n, merchantOrigin: ctx.merchantUrl, maxAmount: 1n, requestClose: async () => {} });
    await expect(tools.get("http://169.254.169.254/latest")).rejects.toThrow(/only talks to/);
    await expect(tools.buy("//evil.example/api/fx")).rejects.toThrow(/only talks to/);
    await expect(tools.get("/api/leads")).rejects.toThrow(/must be bought/);
  });
});
