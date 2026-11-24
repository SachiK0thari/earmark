import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { encodeFunctionData, zeroHash } from "viem";
import { sendAndWait } from "../../src/chain/index.ts";
import { approve, closeEnvelope, earmarkAbi, earmarkDeployments, envelopeHistory, firstBlock, randomBytes32, reject, setScope, signIntent, topUp, type PaymentIntent } from "../../src/earmark/index.ts";
import { CHAIN_ID, EARMARK, fresh, world, type World } from "./setup.ts";

let w: World;
beforeAll(async () => void (w = await world()));
afterAll(() => w?.fork.stop());
const fromBlock = earmarkDeployments[CHAIN_ID]!.deployBlock;

async function settle(e: { id: bigint; agent: Awaited<ReturnType<World["envelope"]>>["agent"] }, amount: bigint, payee = w.payTo) {
  const { timestamp } = await w.client.getBlock();
  const intent: PaymentIntent = { envelopeId: e.id, payee, amount, resourceId: zeroHash, quoteHash: randomBytes32(), nonce: randomBytes32(), validAfter: 0n, validBefore: timestamp + 600n };
  const signature = await signIntent(e.agent, CHAIN_ID, EARMARK, intent);
  const r = await sendAndWait({ client: w.client, account: w.facilitator, to: EARMARK, gas: 600_000n, data: encodeFunctionData({ abi: earmarkAbi, functionName: "settle", args: [intent, signature] }) });
  return { tx: r.transactionHash, digest: await w.client.readContract({ address: EARMARK, abi: earmarkAbi, functionName: "hashIntent", args: [intent] }) };
}

describe("envelopeHistory", () => {
  it("finds the transaction behind every step, including decisions made in another order than the requests", async () => {
    const e = await w.envelope({ approvalThreshold: 5_000n });
    const other = await w.envelope({ approvalThreshold: 5_000n });
    await setScope(w.asOwner, e.id, { payee: w.payTo, resourceId: zeroHash }, true);
    await setScope(w.asOwner, other.id, { payee: w.payTo, resourceId: zeroHash }, true);
    const paid = await settle(e, 1_000n);
    const q1 = await settle(e, 6_000n);
    await settle(other, 2_000n);
    const q2 = await settle(e, 7_000n);
    const up1 = await topUp(w.asOwner, e.id, 3_000n);
    const refused = await settle(e, 1n, fresh().address);
    const a2 = await approve(w.asOwner, q2.digest);
    const r1 = await reject(w.asOwner, q1.digest);
    const q3 = await settle(e, 8_000n);
    const q4 = await settle(e, 9_000n);
    const up2 = await topUp(w.asOwner, e.id, 4_000n);

    const open = (await envelopeHistory(w.ref, e.id, { fromBlock }))!;
    expect(open.closed).toBeUndefined();
    expect(open.receipts.map((r) => r.status)).toEqual(["Paid", "Rejected", "Paid", "Refused", "Queued", "Queued"]);

    const close = await closeEnvelope(w.asOwner, e.id);
    const a3 = await approve(w.asOwner, q3.digest);

    const memory = new Map<string, bigint>();
    const cache = { get: (k: string) => memory.get(k), set: (k: string, b: bigint) => void memory.set(k, b) };
    const h = (await envelopeHistory(w.ref, e.id, { fromBlock, cache }))!;
    expect(h.opened).toMatchObject({ transaction: e.opened, budget: 50_000n });
    expect(h.topUps.map((t) => [t.transaction, t.amount])).toEqual([[up1.transactionHash, 3_000n], [up2.transactionHash, 4_000n]]);
    expect(h.receipts.map((r) => [r.digest, r.status, r.reason, r.first.transaction, r.decision?.transaction])).toEqual([
      [paid.digest, "Paid", "None", paid.tx, undefined],
      [q1.digest, "Rejected", "RejectedByOwner", q1.tx, r1.transactionHash],
      [q2.digest, "Paid", "None", q2.tx, a2.receipt.transactionHash],
      [refused.digest, "Refused", "NotInScope", refused.tx, undefined],
      [q3.digest, "Refused", "EnvelopeNotOpen", q3.tx, a3.receipt.transactionHash],
      [q4.digest, "Queued", "None", q4.tx, undefined],
    ]);
    expect(h.closed).toMatchObject({ transaction: close.transactionHash, spent: 8_000n, refunded: 49_000n, closedBy: w.owner.address });

    expect(memory.size).toBeGreaterThan(4);
    expect(await envelopeHistory(w.ref, e.id, { fromBlock, toBlock: h.block, cache })).toEqual(h);
    // A wrong remembered block (a reorg, a bad file) is noticed and searched for again.
    for (const k of memory.keys()) memory.set(k, h.block);
    expect(await envelopeHistory(w.ref, e.id, { fromBlock, toBlock: h.block, cache })).toEqual(h);

    expect((await envelopeHistory(w.ref, other.id, { fromBlock }))!.receipts).toHaveLength(1);
  });

  it("is undefined for an envelope that does not exist", async () => {
    expect(await envelopeHistory(w.ref, 10n ** 9n, { fromBlock })).toBeUndefined();
  });

  it("firstBlock finds every boundary", async () => {
    for (let n = 1; n <= 12; n++) for (let at = 1; at <= n; at++) expect(await firstBlock(1n, BigInt(n), async (b) => b >= BigInt(at))).toBe(BigInt(at));
  });
});
