import { readFileSync } from "node:fs";
import { BaseError, ContractFunctionRevertedError, encodeErrorResult, keccak256, stringToBytes, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import {
  canonicalJson,
  earmarkAbi,
  earmarkDeployments,
  ENVELOPE_STATUSES,
  explain,
  fromEnum,
  hashIntent,
  hashQuote,
  INTENT_STATUSES,
  REASONS,
  reasonText,
  recoverIntentSigner,
  resourceIdFor,
  taskHashFor,
} from "../src/earmark/index.ts";
import vectors from "./vectors.json" with { type: "json" };

const intent = {
  ...vectors.intent,
  payee: vectors.intent.payee as Hex,
  resourceId: vectors.intent.resourceId as Hex,
  quoteHash: vectors.intent.quoteHash as Hex,
  nonce: vectors.intent.nonce as Hex,
  envelopeId: BigInt(vectors.intent.envelopeId),
  amount: BigInt(vectors.intent.amount),
  validAfter: BigInt(vectors.intent.validAfter),
  validBefore: BigInt(vectors.intent.validBefore),
};
const earmark = vectors.earmark as Hex;

describe("fixed vectors (also checked by contracts/test/Vectors.t.sol)", () => {
  it("quote hash, resource id and task hash", () => {
    expect(canonicalJson({ accepted: vectors.accepted, url: vectors.url })).toBe(vectors.canonicalQuote);
    expect(hashQuote(vectors.url, vectors.accepted)).toBe(vectors.intent.quoteHash);
    expect(resourceIdFor(vectors.url)).toBe(vectors.intent.resourceId);
    expect(resourceIdFor(vectors.url)).toBe(keccak256(stringToBytes(vectors.resource)));
    expect(taskHashFor(vectors.task)).toBe(vectors.taskHash);
  });

  it("intent digest and signer", async () => {
    expect(hashIntent(vectors.chainId, earmark, intent)).toBe(vectors.digest);
    expect(await recoverIntentSigner(vectors.chainId, earmark, intent, vectors.signature as Hex)).toBe(vectors.agent);
  });

  it("every field changes the digest", () => {
    const other = { envelopeId: 8n, payee: earmark, amount: 1n, resourceId: intent.nonce, quoteHash: intent.nonce, nonce: intent.quoteHash, validAfter: 1n, validBefore: 1n };
    const digests = Object.entries(other).map(([k, v]) => hashIntent(vectors.chainId, earmark, { ...intent, [k]: v }));
    expect(new Set([...digests, vectors.digest]).size).toBe(9);
    expect(hashIntent(440050, earmark, intent)).not.toBe(vectors.digest);
  });
});

describe("canonical JSON (RFC 8785)", () => {
  it("sorts keys at every depth by UTF-16 code unit and keeps array order", () => {
    expect(canonicalJson({ b: [3, { z: 1, a: 2 }], a: null, "€": 1, "\r": 2, "1": 3, "😀": 4, "\ufb33": 5 })).toBe(
      '{"\\r":2,"1":3,"a":null,"b":[3,{"a":2,"z":1}],"€":1,"😀":4,"\ufb33":5}',
    );
  });
  it("uses ECMAScript number and string forms", () => {
    expect(canonicalJson([333333333.33333329, 1e30, 4.5, 2e-3, 1e-27, -0])).toBe("[333333333.3333333,1e+30,4.5,0.002,1e-27,0]");
    expect(canonicalJson("€$\u000f\nA'B\"\\\\\"/")).toBe('"€$\\u000f\\nA\'B\\"\\\\\\\\\\"/"');
  });
  it.each([NaN, Infinity, undefined, 1n, () => 1, new Date(), "\ud800", [undefined], { a: undefined }])("rejects %s", (v) => {
    expect(() => canonicalJson(v)).toThrow(TypeError);
  });
  it("rejects sparse arrays", () => expect(() => canonicalJson(new Array(2))).toThrow(TypeError));
});

describe("resource ids", () => {
  it("ignore the query, not the origin or path", () => {
    const id = resourceIdFor("https://a.example/x?y=1");
    expect(resourceIdFor("https://a.example:443/x#z")).toBe(id);
    expect(resourceIdFor("http://a.example/x")).not.toBe(id);
    expect(resourceIdFor("https://a.example/x/")).not.toBe(id);
  });
});

describe("enums and text", () => {
  it("match IEarmark.sol", () => {
    const source = readFileSync(new URL("../../../contracts/src/interfaces/IEarmark.sol", import.meta.url), "utf8");
    const solidity = (name: string) =>
      new RegExp(`enum ${name} \\{([^}]*)\\}`).exec(source)![1]!.split(",").map((s) => s.trim()).filter(Boolean);
    expect(solidity("Reason")).toEqual([...REASONS]);
    expect(solidity("IntentStatus")).toEqual([...INTENT_STATUSES]);
    expect(solidity("EnvelopeStatus")).toEqual([...ENVELOPE_STATUSES]);
    expect(() => fromEnum(REASONS, 99)).toThrow();
  });

  it("has a sentence for every reason", () => {
    for (const r of REASONS) expect(reasonText(r)).toMatch(/\.$/);
    expect(reasonText("NotInScope", { resource: "/api/leads" })).toBe("Refused: /api/leads is not in this task's envelope.");
    expect(reasonText("ExceedsPerPayment", { amount: 20_000n, maxPerPayment: 10_000n })).toBe("Refused: 0.02 tUSD8 is above the limit per payment (0.01 tUSD8).");
  });

  const reverted = (data: Hex) => new BaseError("x", { cause: new ContractFunctionRevertedError({ abi: earmarkAbi, data, functionName: "settle" }) });
  it("explains every contract error", () => {
    const errors = earmarkAbi.filter((e) => e.type === "error" && !/^(ECDSA|EIP712|SafeERC20|Address|FailedInnerCall|InvalidShortString|StringTooLong|ReentrancyGuard)/.test(e.name));
    expect(errors.length).toBeGreaterThanOrEqual(19);
    for (const e of errors) {
      const args = (e as { inputs: readonly unknown[] }).inputs.map(() => 1n);
      const text = explain(reverted(encodeErrorResult({ abi: earmarkAbi, errorName: (e as { name: string }).name, args } as never)));
      expect(text, (e as { name: string }).name).not.toBe("x");
    }
  });

  const stringRevert = (reason: string) =>
    reverted(encodeErrorResult({ abi: [{ type: "error", name: "Error", inputs: [{ type: "string", name: "m" }] }], errorName: "Error", args: [reason] }));
  it.each([
    ["FiatTokenV2: invalid signature", /does not match/],
    ["FiatTokenV2: authorization is expired", /expired/],
    ["ERC20: transfer amount exceeds balance", /Not enough tUSD8/],
    ["FiatTokenV2: authorization is used or canceled", /already used/],
    ["FiatTokenV2: caller must be the payee", /only be submitted/],
    ["something new", /something new/],
  ])("explains the token revert %s", (reason, text) => expect(explain(stringRevert(reason))).toMatch(text));
});

describe("errors from another copy of viem", () => {
  // Same shape and names, different classes.
  const foreign = (name: string, over: object = {}, cause?: unknown) => Object.assign(new Error("long text. Version: viem@x", { cause }), { name, shortMessage: "Short text.", ...over });
  it.each<[unknown, RegExp]>([
    [foreign("ContractFunctionExecutionError", {}, foreign("ContractFunctionRevertedError", { data: { errorName: "NotEnvelopeOwner" } })), /Only the envelope's owner/],
    [foreign("X", {}, foreign("ContractFunctionRevertedError", { reason: "ERC20: transfer amount exceeds balance" })), /Not enough tUSD8/],
    [foreign("TransactionExecutionError", {}, foreign("UserRejectedRequestError", { code: 4001 })), /You cancelled/],
    [foreign("UnauthorizedProviderError", { code: 4100 }), /refused to let this site/],
    [foreign("X", {}, { code: 4100 }), /refused to let/],
    [foreign("X"), /^Short text\.$/],
    [new Error("plain"), /^plain$/],
    ["text", /Something went wrong/],
  ])("are explained %#", (error, text) => expect(explain(error)).toMatch(text));
  it("does not loop on a circular cause", () => {
    const e = foreign("A");
    e.cause = e;
    expect(explain(e)).toBe("Short text.");
  });
});

describe("deployments", () => {
  it("match docs/deployments.json", () => {
    const recorded = JSON.parse(readFileSync(new URL("../../../docs/deployments.json", import.meta.url), "utf8"));
    for (const id of [44005, 440050]) {
      expect(earmarkDeployments[id]!.address).toBe(recorded["44005"].Earmark.address);
      expect(earmarkDeployments[id]!.deployBlock).toBe(BigInt(recorded["44005"].Earmark.deployBlock));
    }
  });
});
