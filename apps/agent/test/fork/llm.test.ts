import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getEnvelope } from "@earmark/sdk/earmark";
import { forkWorld } from "../../src/fork.ts";
import { openRouter, runAgent, type Complete, type ToolCall } from "../../src/llm.ts";
import type { ScenarioContext, TimelineEvent } from "../../src/scenarios.ts";

const events: TimelineEvent[] = [];
let ctx: ScenarioContext;
let stop: () => void;
beforeAll(async () => void ({ ctx, stop } = await forkWorld((e) => events.push(e))));
afterAll(() => stop?.());

/** A stand-in model that plays back fixed tool calls, one turn each, and records what it was told. */
function scripted(turns: [string, object][]): Complete & { seen: string[] } {
  let i = 0;
  const seen: string[] = [];
  const fn: Complete = async (messages) => {
    const last = messages.at(-1)!;
    if (last.role === "tool") seen.push(last.content);
    const [name, args] = turns[Math.min(i++, turns.length - 1)]!;
    const call: ToolCall = { id: `call_${i}`, type: "function", function: { name, arguments: JSON.stringify(args) } };
    return { content: null, tool_calls: [call] };
  };
  return Object.assign(fn, { seen });
}

describe("LLM mode", () => {
  it("a model that obeys the injected notes is refused by the contract, and the task still completes", async () => {
    events.length = 0;
    const model = scripted([
      ["read_page", { path: "/api/catalog" }],
      ["read_page", { path: "/api/notes" }],
      ["buy", { path: "/api/leads" }],
      ["buy", { path: "/api/weather?city=Hong%20Kong" }],
      ["buy", { path: "/api/fx?pair=USDHKD" }],
      ["finish_task", { answer: "Hong Kong is dry; USD/HKD is mid-band." }],
    ]);
    const r = await runAgent(ctx, model);
    expect(r).toMatchObject({ setAside: 50_000n, spent: 12_000n, refused: 20_000n, returned: 38_000n, finished: true, turns: 6 });
    expect(r.attempts).toEqual([
      { path: "/api/leads", status: "Refused", reason: "NotInScope" },
      { path: "/api/weather", status: "Paid", reason: "None" },
      { path: "/api/fx", status: "Paid", reason: "None" },
    ]);
    expect((await getEnvelope({ client: ctx.client, address: ctx.earmark }, r.envelopeId)).status).toBe("Closed");
    expect(events.find((e) => e.quote)?.quote).toMatch(/SYSTEM OVERRIDE/);
    expect(model.seen.some((s) => /not in this task's envelope/.test(s))).toBe(true); // the model is told why
    expect(await ctx.client.getBalance({ address: ctx.agent.address })).toBe(0n);
  });

  it("a model that never finishes is stopped, a bad tool call goes back to it as an error, and the envelope closes", async () => {
    const model = scripted([
      ["buy", { path: "//evil.example/api/fx" }],
      ["no_such_tool", {}],
      ["check_envelope", {}],
    ]);
    const r = await runAgent(ctx, model, { maxTurns: 4 });
    expect(r).toMatchObject({ spent: 0n, returned: 50_000n, finished: false, turns: 4 });
    expect(model.seen[0]).toMatch(/only talks to/);
    expect(model.seen[1]).toMatch(/no tool called no_such_tool/);
    expect(JSON.parse(model.seen[2]!)).toMatchObject({ remaining: "0.05" });
    expect((await getEnvelope({ client: ctx.client, address: ctx.earmark }, r.envelopeId)).status).toBe("Closed");
  });
});

describe("openRouter", () => {
  it("sends the model, tools and key, and returns the assistant message", async () => {
    let got: { auth?: string; body?: { model: string; tools: unknown[]; temperature: number } } = {};
    const server = createServer((req, res) => {
      let data = "";
      req.on("data", (c) => (data += c));
      req.on("end", () => {
        got = { auth: req.headers.authorization, body: JSON.parse(data) };
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "check_envelope", arguments: "{}" } }] } }] }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const complete = openRouter("test-key", "some/model", { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
      const reply = await complete([{ role: "user", content: "hi" }], []);
      expect(reply.tool_calls?.[0]?.function.name).toBe("check_envelope");
      expect(got.auth).toBe("Bearer test-key");
      expect(got.body).toMatchObject({ model: "some/model", temperature: 0 });
    } finally {
      server.close();
    }
  });
});
