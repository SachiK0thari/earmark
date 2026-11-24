import { describe, expect, it } from "vitest";
import { taskHashFor } from "@earmark/sdk/earmark";
import { exportRows, isSettled, toCsv, type Proof, type Statement } from "../src/lib/statement.ts";
import { isEnvelopeId, taskText } from "../src/lib/server/statements.ts";
import { sqliteKv } from "../src/lib/server/kv.ts";

const proof = (block: string, logIndex = 0, final = false): Proof => ({ transaction: `0x${block.padStart(64, "0")}`, logIndex, block, at: 1_795_000_000 + Number(block), final, ...(final && { finalAt: 1_795_009_999 }) });
const PAYEE = "0x59fe46674e4CEaA882f3c9Ab49b62dC5F96614aF" as const;
const base: Statement = {
  chainId: 44005, earmark: PAYEE, token: PAYEE, decimals: 6, id: "7", readAtBlock: "99", readAt: 1, finalizedBlock: "50", owner: "0x067a8388c9db5F25B184350DC9B92832a947cA82", agent: "0x129Cba196e45C5244D8ce121A0643c64014C728E",
  task: { hash: "0x" }, status: "Closed", frozen: false, openedAt: 1, expiresAt: 2, maxPerPayment: "1", approvalThreshold: "0",
  totals: { setAside: "10", spent: "3", refused: "2", returned: "7", remaining: "0", waiting: "0" }, scopes: [],
  rows: [
    { digest: "0xq", status: "Paid", reason: "None", text: "", amount: "3", payee: PAYEE, resourceId: "0xr", quoteHash: "0x", first: proof("12"), decision: proof("30", 2, true) },
    { digest: "0xb", status: "Refused", reason: "NotInScope", text: "", amount: "2", payee: PAYEE, resourceId: "0xr", resource: { path: "/a,b", origin: "https://m.example" }, quoteHash: "0x", first: proof("20", 0, true) },
  ],
  opened: { ...proof("10", 0, true), amount: "8" }, topUps: [{ ...proof("15"), amount: "2" }], closed: { ...proof("40"), refunded: "7", by: PAYEE },
};

describe("exports", () => {
  const rows = exportRows(base);
  it("lists every event in chain order with its own hash", () => {
    expect(rows.map((r) => [r.kind, r.block_number, r.amount_base_units])).toEqual([["opened", "10", "8"], ["payment", "12", "3"], ["topped_up", "15", "2"], ["payment", "20", "2"], ["closed_and_refunded", "40", "7"]]);
  });
  it("keeps seen and final apart, and takes a queued payment's finality from its decision", () => {
    expect(rows[1]).toMatchObject({ intent_digest: "0xq", first_seen_time: new Date((1_795_000_012) * 1000).toISOString(), final_time: new Date(1_795_009_999_000).toISOString(), decision_block_number: "30", decision_log_index: 2 });
    expect(rows[4]!.final_time).toBeNull();
  });
  it("writes CSV that a spreadsheet cannot run or misread", () => {
    const csv = toCsv([{ ...rows[0]!, resource: '=HYPERLINK("x")' }, rows[3]!]);
    const lines = csv.trimEnd().split("\r\n");
    expect(lines[0]).toMatch(/^kind,status,reason,intent_digest,amount_base_units,decimals,chain_id,token_address,transaction_hash,log_index,block_number,payer,agent,payee/);
    expect(lines[1]).toContain(`"'=HYPERLINK(""x"")"`);
    expect(lines[2]).toContain('"https://m.example/a,b"');
  });
  it("is settled only when everything is final", () => {
    expect(isSettled(base)).toBe(false);
    const done = { ...base, closed: { ...base.closed!, final: true } };
    expect(isSettled(done)).toBe(true);
    expect(isSettled({ ...done, rows: [{ ...base.rows[0]!, decision: undefined, status: "Queued" }] })).toBe(false);
  });
});

describe("task text", () => {
  const uri = (t: string) => `data:text/plain,${encodeURIComponent(t)}`;
  it("is shown only when it matches the hash on chain", () => {
    expect(taskText(uri("Buy fx: 100%"), taskHashFor("Buy fx: 100%"))).toEqual({ text: "Buy fx: 100%" });
    expect(taskText(uri("Buy fx"), taskHashFor("Buy leads"))).toEqual({});
  });
  it("never throws on what a stranger wrote", () => {
    for (const u of ["", "https://x", "data:text/html,<b>", "data:text/plain,%E0%A4%A", `data:text/plain,${"a".repeat(9_000)}`]) expect(taskText(u, taskHashFor("x"))).toEqual({});
  });
});

it("envelope ids are plain numbers", () => {
  expect(["1", "42", "999999999999"].every(isEnvelopeId)).toBe(true);
  expect(["0", "01", "-1", "1e3", "1.0", "0x1", " 1", "1\n", "1234567890123", "../1", ""].some(isEnvelopeId)).toBe(false);
});

it("remembers and overwrites", () => {
  const kv = sqliteKv(":memory:");
  expect(kv.get("a")).toBeUndefined();
  kv.set("a", "1");
  kv.set("a", "2");
  expect(kv.get("a")).toBe("2");
});
