import { describe, expect, it } from "vitest";
import { zeroHash, type Address } from "viem";
import { resourceIdFor, taskHashFor } from "@earmark/sdk/earmark";
import { buildOpen, summarise, type EnvelopeForm } from "../src/lib/envelope-form.ts";

const OWNER: Address = "0x067a8388c9db5F25B184350DC9B92832a947cA82";
const AGENT: Address = "0x129Cba196e45C5244D8ce121A0643c64014C728E";
const PAYEE: Address = "0x59fe46674e4CEaA882f3c9Ab49b62dC5F96614aF";
const NOW = 1_795_000_000;
const good: EnvelopeForm = {
  task: "  Morning market brief ", agent: AGENT, budget: "0.2", maxPerPayment: "0.02", approvalThreshold: "", hours: 24,
  scopes: [{ payee: PAYEE, payeeName: "Demo Merchant", url: "https://m.example/api/weather", title: "Weather" }, { payee: PAYEE, payeeName: "Demo Merchant", url: "https://m.example/api/fx", title: "FX" }],
};
const build = (over: Partial<EnvelopeForm> = {}) => buildOpen({ ...good, ...over }, OWNER, NOW);
const errors = (over: Partial<EnvelopeForm>) => {
  const r = build(over);
  return "errors" in r ? Object.keys(r.errors) : [];
};

describe("buildOpen", () => {
  it("makes the exact arguments", () => {
    expect(build()).toEqual({
      args: {
        agent: AGENT, taskHash: taskHashFor("Morning market brief"), budget: 200_000n, maxPerPayment: 20_000n, approvalThreshold: 0n, expiresAt: BigInt(NOW + 86_400),
        scopes: [{ payee: PAYEE, resourceId: resourceIdFor("https://m.example/api/weather") }, { payee: PAYEE, resourceId: resourceIdFor("https://m.example/api/fx") }],
        taskURI: "data:text/plain,Morning%20market%20brief",
      },
    });
  });
  it.each<[string, Partial<EnvelopeForm>]>([
    ["task", { task: "  " }], ["task", { task: "x".repeat(281) }], ["task", { task: "\ud800" }],
    ["agent", { agent: "" }], ["agent", { agent: OWNER.toLowerCase() }], ["agent", { agent: "0x123" }],
    ["budget", { budget: "0" }], ["budget", { budget: "1e3" }], ["budget", { budget: "0.0000001" }], ["budget", { budget: "-1" }],
    ["maxPerPayment", { maxPerPayment: "0.3" }], ["approvalThreshold", { approvalThreshold: "abc" }],
    ["hours", { hours: 0 }], ["hours", { hours: 721 }], ["hours", { hours: NaN }],
    ["scopes", { scopes: [] }], ["scopes", { scopes: [{ ...good.scopes[0]!, payee: "0x1" }] }], ["scopes", { scopes: [{ ...good.scopes[0]!, url: "javascript:1" }] }],
    ["scopes", { scopes: Array.from({ length: 33 }, () => good.scopes[0]!) }],
  ])("refuses a bad %s", (field, over) => expect(errors(over)).toEqual([field]));
  it("keeps the longest choice inside the contract's 30 days", () => {
    const r = build({ hours: 720 });
    expect("args" in r && r.args.expiresAt).toBe(BigInt(NOW + 30 * 86_400 - 60));
  });
  it("allows anything at a payee only when no address is given", () => {
    const r = build({ scopes: [{ payee: PAYEE, payeeName: "", url: "", title: "" }] });
    expect("args" in r && r.args.scopes).toEqual([{ payee: PAYEE, resourceId: zeroHash }]);
  });
});

describe("summarise", () => {
  const when = () => "30 Nov 14:00";
  const say = (over: Partial<EnvelopeForm> = {}) => {
    const r = build(over);
    if (!("args" in r)) throw new Error("bad form");
    return summarise(r.args, (over.scopes ?? good.scopes) as EnvelopeForm["scopes"], when);
  };
  it("says what will be signed", () => {
    expect(say()).toBe("For the task “Morning market brief”, the agent 0x129C…728E may spend up to 0.2 tUSD8, at most 0.02 per payment, only on Weather at Demo Merchant and FX at Demo Merchant, until 30 Nov 14:00. Unspent money returns when the task closes.");
  });
  it("mentions approval only when it can happen", () => {
    expect(say({ approvalThreshold: "0.01" })).toContain("A payment above 0.01 waits for you.");
    expect(say({ approvalThreshold: "0.02" })).not.toContain("waits");
  });
  it("is loud about a whole payee", () => expect(say({ scopes: [{ payee: PAYEE, payeeName: "", url: "", title: "" }] })).toContain("only on anything at 0x59fe…14aF"));
  it("labels from the arguments, so a wrong label cannot hide another resource", () => {
    const r = build();
    if (!("args" in r)) throw new Error();
    const lying = [{ payee: PAYEE, payeeName: "Demo Merchant", url: "https://m.example/api/other", title: "Harmless" }];
    expect(summarise(r.args, lying, when)).not.toContain("Harmless");
  });
});
