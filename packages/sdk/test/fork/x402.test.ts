import { encodeFunctionData } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Hono } from "hono";
import express from "express";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sendAndWait } from "../../src/chain/index.ts";
import { approve, closeEnvelope, earmarkAbi, freeze, getReceipts, intentStatus, openEnvelope, reject, remaining, unfreeze } from "../../src/earmark/index.ts";
import { tusd8Abi } from "../../src/tusd8/index.ts";
import { decodePaymentRequiredHeader, decodePaymentResponseHeader, decodePayload, decodePaymentSignatureHeader, encodePaymentSignatureHeader, encodePayload } from "../../src/x402/index.ts";
import { earmarkFetch, resumePayment, signQuote, type SignedPayment } from "../../src/x402-client/index.ts";
import { createEarmarkServer, expressPaid, honoPaid } from "../../src/x402-server/index.ts";
import { sqliteQuoteStore } from "../../src/x402-server/sqlite.ts";
import { signIntent } from "../../src/earmark/index.ts";
import { CHAIN_ID, EARMARK, fresh, ORIGIN, token, world, type World } from "./setup.ts";

let w: World;
beforeAll(async () => void (w = await world()));
afterAll(() => w?.fork.stop());

const balance = (a: `0x${string}`) => w.client.readContract({ address: token, abi: tusd8Abi, functionName: "balanceOf", args: [a] });
const signed = async (url: string, o: Parameters<typeof signQuote>[2]): Promise<SignedPayment> => signQuote(url, await o.fetch!(url), o);

describe("a paid request", () => {
  it("settles once, pays the merchant, and the agent holds nothing", async () => {
    const e = await w.envelope();
    const m = w.merchant();
    const before = await balance(w.payTo);
    const r = await earmarkFetch(`${ORIGIN}/api/weather?city=HK`, w.pay(e, m.fetch));
    expect(r.response!.status).toBe(200);
    expect(r.payment).toMatchObject({ status: "Paid", confirmedOnChain: true });
    expect((await r.response!.json()).tx).toBe(r.payment!.transaction);
    const said = decodePaymentResponseHeader(r.response!.headers.get("payment-response")!);
    expect(said).toMatchObject({ success: true, network: "eip155:440050", payer: w.owner.address, transaction: r.payment!.transaction, amount: "2000" });
    expect(await balance(w.payTo)).toBe(before + 2_000n);
    expect(await remaining(w.ref, e.id)).toBe(48_000n);
    expect(await w.client.getBalance({ address: e.agent.address })).toBe(0n);
    expect(await balance(e.agent.address)).toBe(0n);
    const [receipt] = await getReceipts(w.ref, e.id);
    expect(receipt).toMatchObject({ status: "Paid", amount: 2_000n, quoteHash: r.payment!.intent.quoteHash });
    const tx = await w.client.getTransaction({ hash: r.payment!.transaction! });
    expect(tx.type).toBe("legacy");
    const used = (await w.client.getTransactionReceipt({ hash: tx.hash })).gasUsed;
    expect(used).toBeLessThan(300_000n);
  });

  it("serves a repeat of the same request without paying again, a bounded number of times", async () => {
    const e = await w.envelope();
    const m = w.merchant({ maxDeliveries: 3 });
    const o = w.pay(e, m.fetch);
    const p = await signed(`${ORIGIN}/api/weather`, o);
    const first = await resumePayment(p, o);
    const nonce = await w.sent(w.facilitator.address);
    const again = await resumePayment(p, o);
    expect([first.response!.status, again.response!.status]).toEqual([200, 200]);
    expect(again.payment!.transaction).toBe(first.payment!.transaction);
    expect((await resumePayment(p, o)).response!.status).toBe(200);
    const spent = await resumePayment(p, o);
    expect(spent.response!.status).toBe(402);
    expect(spent.response!.headers.get("payment-required")).toBeTruthy();
    expect(await w.sent(w.facilitator.address)).toBe(nonce);
  });

  it("settles concurrent copies of one request with one transaction", async () => {
    const e = await w.envelope();
    const o = w.pay(e, w.merchant().fetch);
    const p = await signed(`${ORIGIN}/api/weather`, o);
    const nonce = await w.sent(w.facilitator.address);
    const all = await Promise.all([1, 2, 3].map(() => resumePayment(p, o)));
    expect(all.map((r) => r.response!.status)).toEqual([200, 200, 200]);
    expect(await w.sent(w.facilitator.address)).toBe(nonce + 1);
  });

  it("settles different payments concurrently without nonce collisions", async () => {
    const e = await w.envelope();
    const o = w.pay(e, w.merchant().fetch);
    const all = await Promise.all([1, 2, 3, 4].map(() => earmarkFetch(`${ORIGIN}/api/weather`, o)));
    expect(all.map((r) => r.payment!.status)).toEqual(["Paid", "Paid", "Paid", "Paid"]);
    expect(new Set(all.map((r) => r.payment!.transaction)).size).toBe(4);
  });
});

describe("refusals", () => {
  it("records an off-task purchase on chain: allowed merchant, under every cap", async () => {
    const e = await w.envelope();
    const before = await balance(w.payTo);
    const r = await earmarkFetch(`${ORIGIN}/api/leads`, w.pay(e, w.merchant().fetch));
    expect(r.response!.status).toBe(402);
    expect(r.payment).toMatchObject({ status: "Refused", reason: "NotInScope", confirmedOnChain: true });
    expect(await r.response!.json()).toMatchObject({ error: "earmark_refused", message: "Refused: /api/leads is not in this task's envelope.", transaction: r.payment!.transaction });
    expect(await balance(w.payTo)).toBe(before);
    expect(await getReceipts(w.ref, e.id)).toMatchObject([{ status: "Refused", reason: "NotInScope" }]);
  });

  it("stays off chain when recordRefusals is off or the daily refusal cap is reached", async () => {
    const e = await w.envelope();
    for (const over of [{ recordRefusals: false }, { dailyRefusalLimit: 0 }]) {
      const r = await earmarkFetch(`${ORIGIN}/api/leads`, w.pay(e, w.merchant(over).fetch));
      expect(r.payment).toMatchObject({ status: "Refused", reason: "NotInScope", confirmedOnChain: false, transaction: undefined });
    }
    expect(await getReceipts(w.ref, e.id)).toEqual([]);
  });

  it("refuses after close, when frozen, and over budget", async () => {
    const m = w.merchant();
    const e = await w.envelope({ budget: 11_000n, maxPerPayment: 11_000n, approvalThreshold: 0n });
    const o = w.pay(e, m.fetch);
    expect((await earmarkFetch(`${ORIGIN}/api/fx`, o)).payment!.status).toBe("Paid");
    expect((await earmarkFetch(`${ORIGIN}/api/fx`, o)).payment).toMatchObject({ status: "Refused", reason: "ExceedsBudget" });
    await freeze(w.asOwner);
    expect((await earmarkFetch(`${ORIGIN}/api/weather`, o)).payment).toMatchObject({ reason: "OwnerFrozen" });
    await unfreeze(w.asOwner);
    await closeEnvelope(w.asOwner, e.id);
    expect((await earmarkFetch(`${ORIGIN}/api/weather`, o)).payment).toMatchObject({ status: "Refused", reason: "EnvelopeNotOpen", confirmedOnChain: true });
  });
});

describe("the approval queue", () => {
  it("completes with the same signed payment after the owner approves", async () => {
    const e = await w.envelope();
    const o = w.pay(e, w.merchant().fetch);
    const queued = await earmarkFetch(`${ORIGIN}/api/report`, o);
    expect(queued.response!.status).toBe(402);
    expect(queued.payment).toMatchObject({ status: "Queued", confirmedOnChain: true });
    const nonce = await w.sent(w.facilitator.address);
    expect((await resumePayment(queued.payment!, o)).payment!.status).toBe("Queued");
    const { outcome } = await approve(w.asOwner, queued.payment!.digest);
    expect(outcome.status).toBe("Paid");
    const done = await resumePayment(queued.payment!, o);
    expect(done.response!.status).toBe(200);
    expect(done.payment).toMatchObject({ status: "Paid", transaction: outcome.transaction });
    expect(await w.sent(w.facilitator.address)).toBe(nonce);
  });

  it("ends when the owner rejects", async () => {
    const e = await w.envelope();
    const o = w.pay(e, w.merchant().fetch);
    const queued = await earmarkFetch(`${ORIGIN}/api/report`, o);
    await reject(w.asOwner, queued.payment!.digest);
    const r = await resumePayment(queued.payment!, o);
    expect(r.response!.status).toBe(402);
    expect(r.payment).toMatchObject({ status: "Rejected", reason: "RejectedByOwner", confirmedOnChain: true });
  });
});

describe("what the server will not accept", () => {
  it("a signature from another key, at no gas cost", async () => {
    const e = await w.envelope();
    const nonce = await w.sent(w.facilitator.address);
    const r = await earmarkFetch(`${ORIGIN}/api/weather`, w.pay({ ...e, agent: fresh() }, w.merchant().fetch));
    expect(decodePaymentResponseHeader(r.response!.headers.get("payment-response")!).errorReason).toBe("invalid_earmark_signature");
    const unknown = await earmarkFetch(`${ORIGIN}/api/weather`, w.pay({ ...e, id: 10n ** 30n }, w.merchant().fetch));
    expect(unknown.response!.status).toBe(402);
    expect(await w.sent(w.facilitator.address)).toBe(nonce);
  });

  it("a second payment on one quote", async () => {
    const e = await w.envelope();
    const o = w.pay(e, w.merchant().fetch);
    const challenge = await o.fetch!(`${ORIGIN}/api/weather`);
    const [a, b] = [await signQuote(`${ORIGIN}/api/weather`, challenge, o), await signQuote(`${ORIGIN}/api/weather`, challenge, o)];
    expect((await resumePayment(a, o)).response!.status).toBe(200);
    const second = await resumePayment(b, o);
    expect((await second.response!.json()).error).toBe("quote_redeemed");
    expect(await intentStatus(w.ref, b.digest)).toBe("None");
  });

  it("a quote for one resource used on another, or edited", async () => {
    const e = await w.envelope();
    const o = w.pay(e, w.merchant().fetch);
    const p = await signed(`${ORIGIN}/api/weather`, o);
    const elsewhere = await o.fetch!(`${ORIGIN}/api/fx`, { headers: { "PAYMENT-SIGNATURE": p.header } });
    expect(elsewhere.headers.get("payment-required")).toBeTruthy();
    const payload = decodePaymentSignatureHeader(p.header);
    const cheaper = encodePaymentSignatureHeader({ ...payload, accepted: { ...payload.accepted, amount: "1" } });
    const res = await o.fetch!(p.url, { headers: { "PAYMENT-SIGNATURE": cheaper } });
    expect(decodePaymentRequiredHeader(res.headers.get("payment-required")!).accepts[0]!.amount).toBe("2000");
    expect(await intentStatus(w.ref, p.digest)).toBe("None");
  });

  it("an intent that does not match its quote", async () => {
    const e = await w.envelope();
    const o = w.pay(e, w.merchant().fetch);
    const p = await signed(`${ORIGIN}/api/weather`, o);
    const payload = decodePaymentSignatureHeader(p.header);
    const { intent } = decodePayload(payload.payload)!;
    for (const [field, value] of [["payee", fresh().address], ["amount", 1n], ["resourceId", intent.nonce], ["quoteHash", intent.nonce]] as const) {
      const other = { ...intent, [field]: value };
      const header = encodePaymentSignatureHeader({ ...payload, payload: encodePayload({ intent: other, signature: await signIntent(e.agent, CHAIN_ID, EARMARK, other) }) });
      const res = await o.fetch!(p.url, { headers: { "PAYMENT-SIGNATURE": header } });
      expect((await res.json()).message).toContain(field);
    }
    expect(await getReceipts(w.ref, e.id)).toEqual([]);
  });

  it("an expired quote, and payments beyond the rails", async () => {
    const e = await w.envelope();
    const short = w.pay(e, w.merchant({ quoteTtlSeconds: 1 }).fetch);
    const p = await signed(`${ORIGIN}/api/weather`, short);
    await new Promise((r) => setTimeout(r, 1_500));
    expect((await (await resumePayment(p, short)).response!.json()).error).toBe("quote_expired");
    const capped = await earmarkFetch(`${ORIGIN}/api/weather`, w.pay(e, w.merchant({ dailyTxLimit: 0 }).fetch, { retries: 0 }));
    expect(capped.response!.status).toBe(503);
    const limited = await earmarkFetch(`${ORIGIN}/api/weather`, w.pay(e, w.merchant({ perAgentPerMinute: 0 }).fetch, { retries: 0 }));
    expect(limited.response!.status).toBe(429);
    expect(await getReceipts(w.ref, e.id)).toEqual([]);
  });
});

describe("retries, idempotency and async failures", () => {
  it("never pays twice when the response to a settled payment is lost", async () => {
    const e = await w.envelope();
    const m = w.merchant();
    let drop = true;
    const lossy = (async (u: string, init?: RequestInit) => {
      const res = await m.fetch(u, init);
      if (new Headers(init?.headers).has("payment-signature") && drop) {
        drop = false;
        throw new DOMException("timed out", "TimeoutError");
      }
      return res;
    }) as typeof fetch;
    const nonce = await w.sent(w.facilitator.address);
    const r = await earmarkFetch(`${ORIGIN}/api/weather`, w.pay(e, lossy));
    expect(r.response!.status).toBe(200);
    expect(await w.sent(w.facilitator.address)).toBe(nonce + 1);
    expect(await getReceipts(w.ref, e.id)).toHaveLength(1);
  });

  it("recovers when the node accepts a transaction but its answer is lost", async () => {
    const e = await w.envelope();
    const flaky = Object.assign(Object.create(w.client), {
      sendRawTransaction: async (a: never) => {
        await w.client.sendRawTransaction(a);
        throw new TypeError("socket hang up");
      },
    }) as typeof w.client;
    const nonce = await w.sent(w.facilitator.address);
    const r = await earmarkFetch(`${ORIGIN}/api/weather`, w.pay(e, w.merchant({ client: flaky }).fetch, { retries: 0 }));
    expect(r.response!.status).toBe(200);
    expect(await w.sent(w.facilitator.address)).toBe(nonce + 1);
  });

  it("answers settlement_pending while unmined, then completes without sending again", async () => {
    const e = await w.envelope();
    const m = w.merchant({ receiptTimeoutMs: 200 });
    const o = w.pay(e, m.fetch, { retries: 0 });
    await w.rpc("evm_setAutomine", false);
    let pending;
    try {
      pending = await earmarkFetch(`${ORIGIN}/api/weather`, o);
      const said = decodePaymentResponseHeader(pending.response!.headers.get("payment-response")!);
      expect(said.errorReason).toBe("settlement_pending");
      expect(said.transaction).toMatch(/^0x[0-9a-f]{64}$/);
      expect(pending.payment!.status).toBe("Pending");
      expect((await resumePayment(pending.payment!, o)).payment!.status).toBe("Pending");
      expect(await w.client.getTransactionCount({ address: w.facilitator.address, blockTag: "pending" })).toBe((await w.sent(w.facilitator.address)) + 1);
    } finally {
      await w.rpc("evm_mine");
      await w.rpc("evm_setAutomine", true);
    }
    const done = await resumePayment(pending.payment!, o);
    expect(done.response!.status).toBe(200);
    expect(await getReceipts(w.ref, e.id)).toHaveLength(1);
  });

  it("serves a payment someone else relayed first", async () => {
    const e = await w.envelope();
    const o = w.pay(e, w.merchant().fetch);
    const p = await signed(`${ORIGIN}/api/weather`, o);
    const { intent, signature } = decodePayload(decodePaymentSignatureHeader(p.header).payload)!;
    const relayed = await sendAndWait({ client: w.client, account: w.owner, to: EARMARK, gas: 500_000n, data: encodeFunctionData({ abi: earmarkAbi, functionName: "settle", args: [intent, signature] }) });
    const r = await resumePayment(p, o);
    expect(r.response!.status).toBe(200);
    expect(r.payment!.transaction).toBe(relayed.transactionHash);
  });

  it("lets a paid request be retried when the handler failed", async () => {
    const e = await w.envelope();
    const m = w.merchant();
    let broken = true;
    const get = m.server.protect({ price: 2_000n }, () => {
      if (broken) throw new Error("upstream down");
      return new Response("data");
    });
    const o = w.pay(e, (async (u: string, init?: RequestInit) => get(new Request(u, { ...init, redirect: "follow" }))) as typeof fetch, { retries: 0 });
    const r = await earmarkFetch(`${ORIGIN}/api/weather`, o);
    expect([r.response!.status, r.payment!.status]).toEqual([500, "Paid"]);
    broken = false;
    const retry = await resumePayment(r.payment!, o);
    expect([retry.response!.status, await retry.response!.text()]).toEqual([200, "data"]);
    expect(await getReceipts(w.ref, e.id)).toHaveLength(1);
  });

  describe("with a SQLite store, across a restart", () => {
    const path = () => join(mkdtempSync(join(tmpdir(), "earmark-restart-")), "quotes.db");
    /** A merchant on `file`, as a new process would open it. */
    const start = (file: string, over = {}) => {
      const store = sqliteQuoteStore(file);
      return { ...w.merchant({ store, ...over }), stop: () => store.close() };
    };

    it("serves a queued payment approved while the merchant was down", async () => {
      const e = await w.envelope();
      const file = path();
      const first = start(file);
      const queued = await earmarkFetch(`${ORIGIN}/api/report`, w.pay(e, first.fetch));
      expect(queued.payment!.status).toBe("Queued");
      first.stop();
      await approve(w.asOwner, queued.payment!.digest);
      const nonce = await w.sent(w.facilitator.address);
      const second = start(file);
      const done = await resumePayment(queued.payment!, w.pay(e, second.fetch));
      expect([done.response!.status, done.payment!.status]).toEqual([200, "Paid"]);
      expect(await w.sent(w.facilitator.address)).toBe(nonce);
      second.stop();
    });

    it("finishes a settlement that was in flight, without sending it again", async () => {
      const e = await w.envelope();
      const file = path();
      const first = start(file, { receiptTimeoutMs: 200 });
      const o = w.pay(e, first.fetch, { retries: 0 });
      const nonce = await w.sent(w.facilitator.address);
      await w.rpc("evm_setAutomine", false);
      let pending;
      try {
        pending = await earmarkFetch(`${ORIGIN}/api/weather`, o);
        expect(pending.payment!.status).toBe("Pending");
        first.stop();
        const second = start(file);
        expect((await resumePayment(pending.payment!, { ...o, fetch: second.fetch })).payment!.status).toBe("Pending");
        second.stop();
      } finally {
        await w.rpc("evm_mine");
        await w.rpc("evm_setAutomine", true);
      }
      const third = start(file);
      const done = await resumePayment(pending.payment!, { ...o, fetch: third.fetch });
      expect(done.response!.status).toBe(200);
      expect(await w.sent(w.facilitator.address)).toBe(nonce + 1);
      expect(await getReceipts(w.ref, e.id)).toHaveLength(1);
      third.stop();
    });

    it("keeps the bound on redelivery and the one-payment rule", async () => {
      const e = await w.envelope();
      const file = path();
      const first = start(file, { maxDeliveries: 1 });
      const o = w.pay(e, first.fetch);
      const p = await signed(`${ORIGIN}/api/weather`, o);
      expect((await resumePayment(p, o)).response!.status).toBe(200);
      first.stop();
      const second = start(file, { maxDeliveries: 1 });
      expect((await resumePayment(p, { ...o, fetch: second.fetch })).response!.status).toBe(402);
      second.stop();
    });
  });

  it("reports the truth from the chain when the merchant lost its records", async () => {
    const e = await w.envelope();
    const o = w.pay(e, w.merchant().fetch);
    const paid = await earmarkFetch(`${ORIGIN}/api/weather`, o);
    const restarted = await resumePayment(paid.payment!, { ...o, fetch: w.merchant().fetch });
    expect(restarted.response!.status).toBe(402);
    expect(restarted.payment).toMatchObject({ status: "Paid", confirmedOnChain: true, transaction: paid.payment!.transaction });
  });

  it("does not believe a server that claims a payment the chain does not show", async () => {
    const e = await w.envelope();
    const m = w.merchant();
    const liar = (async (u: string, init?: RequestInit) => {
      const header = new Headers(init?.headers).get("payment-signature");
      if (!header) return m.fetch(u, init);
      const { hashIntent } = await import("../../src/earmark/index.ts");
      const { encodePaymentResponseHeader } = await import("../../src/x402/index.ts");
      const digest = hashIntent(CHAIN_ID, EARMARK, decodePayload(decodePaymentSignatureHeader(header).payload)!.intent);
      return new Response("junk", { headers: { "PAYMENT-RESPONSE": encodePaymentResponseHeader({ success: true, transaction: "0x1", network: "eip155:440050", extra: { status: "Paid", reason: "None", digest } }) } });
    }) as typeof fetch;
    expect((await earmarkFetch(`${ORIGIN}/api/weather`, w.pay(e, liar))).payment).toMatchObject({ status: "Unknown", confirmedOnChain: false });
  });
});

describe("adapters", () => {
  it("Hono", async () => {
    const e = await w.envelope();
    const { server } = w.merchant();
    const app = new Hono();
    app.get("/api/weather", honoPaid(server, { price: 2_000n }), (c) => c.json({ ok: true }));
    const r = await earmarkFetch(`${ORIGIN}/api/weather`, w.pay(e, (async (u: string, init?: RequestInit) => app.request(u, init)) as typeof fetch));
    expect([r.response!.status, r.payment!.status]).toEqual([200, "Paid"]);
    expect(r.response!.headers.get("payment-response")).toBeTruthy();
  });

  it("Express, over a real socket", async () => {
    const app = express();
    const listener = app.listen(0, "127.0.0.1");
    await new Promise((r) => listener.once("listening", r));
    try {
      const origin = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`;
      const server = createEarmarkServer({ client: w.client, chainId: CHAIN_ID, earmark: EARMARK, token, payTo: w.payTo, facilitator: w.facilitator, publicUrl: origin });
      app.get("/api/weather", expressPaid(server, { price: 2_000n }), (_req, res) => void res.json({ tx: (res.locals.payment as { transaction: string }).transaction }));
      const { timestamp } = await w.client.getBlock();
      const agent = fresh();
      const { id } = await openEnvelope(w.asOwner, { agent: agent.address, taskHash: `0x${"00".repeat(32)}`, budget: 5_000n, maxPerPayment: 5_000n, expiresAt: timestamp + 600n, scopes: [{ payee: w.payTo, resourceId: `0x${"00".repeat(32)}` }] });
      const r = await earmarkFetch(`${origin}/api/weather?city=HK`, w.pay({ id, agent }, fetch));
      expect([r.response!.status, r.payment!.status]).toEqual([200, "Paid"]);
      expect((await r.response!.json()).tx).toBe(r.payment!.transaction);
    } finally {
      listener.close();
    }
  });
});
