import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { encodeFunctionData, getAbiItem, zeroHash } from "viem";
import { aevumClient, aevumTestnet, findReceipt, getLogsChunked, isFinalized, sendAndWait, sendLegacy, waitForReceipt, ReceiptTimeoutError } from "../../src/chain/index.ts";
import { closeEnvelope, earmarkAbi, envelopeIdsOf, explain, freeBalance, getEnvelope, hashIntent, openEnvelope, relayDeposit, remaining, setScope, signDeposit, signIntent, topUp, withdraw, type PaymentIntent } from "../../src/earmark/index.ts";
import { assertTusd8, depositAuthorization, signTransferWithAuthorization, splitSignature, tusd8Abi } from "../../src/tusd8/index.ts";
import { CHAIN_ID, EARMARK, fresh, token, world, type World } from "./setup.ts";

let w: World;
beforeAll(async () => void (w = await world()));
afterAll(() => w?.fork.stop());

describe("chain", () => {
  it("assertTusd8 passes here and fails on the wrong chain or token", async () => {
    await assertTusd8(w.client, CHAIN_ID);
    await expect(assertTusd8(w.client, aevumTestnet.id)).rejects.toThrow(/on chain 440050/);
    await expect(assertTusd8(w.client, CHAIN_ID, fresh().address)).rejects.toThrow(/No contract/);
  });
  it("reads finality from the node's tag", async () => {
    expect(await isFinalized(w.client, 1n)).toBe(true);
    expect(await isFinalized(w.client, 10n ** 12n)).toBe(false);
  });
  it("reads logs across more than one chunk", async () => {
    const opened = await w.envelope();
    const head = await w.client.getBlockNumber();
    const logs = await getLogsChunked(w.client, { address: EARMARK, event: getAbiItem({ abi: earmarkAbi, name: "EnvelopeOpened" }), fromBlock: head - 1_000n, toBlock: head });
    expect(logs.map((l) => l.args.envelopeId)).toContain(opened.id);
    await expect(getLogsChunked(w.client, { address: EARMARK, event: getAbiItem({ abi: earmarkAbi, name: "EnvelopeOpened" }), fromBlock: 1n, step: 1001n })).rejects.toThrow(/step/);
  });
  it("broadcasts concurrent sends with consecutive nonces, and frees the nonce of a refused one", async () => {
    const a = fresh();
    await w.gas(a.address);
    const send = (value: bigint, gas = 21_000n) => sendLegacy({ client: w.client, account: a, to: w.payTo, value, gas });
    const [ok1, bad, ok2] = await Promise.allSettled([send(1n), send(10n ** 24n), send(2n)]);
    expect([ok1.status, bad.status, ok2.status]).toEqual(["fulfilled", "rejected", "fulfilled"]);
    for (const r of [ok1, ok2]) if (r.status === "fulfilled") expect((await waitForReceipt(w.client, r.value)).status).toBe("success");
    expect(await w.sent(a.address)).toBe(2);
  });
  it("reports a missing receipt instead of guessing", async () => {
    expect(await findReceipt(w.client, zeroHash)).toBeUndefined();
    await expect(waitForReceipt(w.client, zeroHash, 10)).rejects.toThrow(ReceiptTimeoutError);
  });
  it("connects only to known chains", () => expect(aevumClient("http://x").chain!.id).toBe(44005));
});

describe("earmark", () => {
  it("signs the digest the contract computes", async () => {
    const intent: PaymentIntent = { envelopeId: 3n, payee: w.payTo, amount: 7n, resourceId: zeroHash, quoteHash: `0x${"ab".repeat(32)}`, nonce: `0x${"cd".repeat(32)}`, validAfter: 1n, validBefore: 2n };
    const onChain = await w.client.readContract({ address: EARMARK, abi: earmarkAbi, functionName: "hashIntent", args: [intent] });
    expect(hashIntent(CHAIN_ID, EARMARK, intent)).toBe(onChain);
    expect(await signIntent(fresh(), CHAIN_ID, EARMARK, intent)).toHaveLength(132);
  });

  it("deposits with a signature from an owner that has no gas, once", async () => {
    const payer = fresh();
    await w.deal(payer.address, 30_000n);
    const s = await signDeposit(payer, CHAIN_ID, EARMARK, token, 30_000n);
    const relayer = { ...w.ref, account: w.facilitator };
    await relayDeposit(relayer, s);
    expect(await freeBalance(w.ref, payer.address)).toBe(30_000n);
    expect(await w.client.getBalance({ address: payer.address })).toBe(0n);
    await expect(relayDeposit(relayer, s).catch((e) => Promise.reject(new Error(explain(e))))).rejects.toThrow(/already used/);
    const fine = await signDeposit(payer, CHAIN_ID, EARMARK, token, 2n);
    const forged = { ...fine, authorization: { ...fine.authorization, value: 1n } };
    await expect(relayDeposit(relayer, forged).catch((e) => Promise.reject(new Error(explain(e))))).rejects.toThrow(/does not match/);
  });

  it("moves tUSD8 with a transfer signed by a wallet that has no gas, exactly once", async () => {
    const payer = fresh();
    const to = fresh().address;
    await w.deal(payer.address, 9n);
    const a = depositAuthorization(payer.address, to, 9n);
    const { v, r, s } = splitSignature(await signTransferWithAuthorization(payer, CHAIN_ID, a));
    const call = { abi: tusd8Abi, functionName: "transferWithAuthorization", args: [a.from, a.to, a.value, a.validAfter, a.validBefore, a.nonce, v, r, s] } as const;
    const send = () => sendAndWait({ client: w.client, account: w.owner, to: token, data: encodeFunctionData(call), gas: 200_000n });
    await send();
    expect(await w.client.readContract({ address: token, abi: tusd8Abi, functionName: "balanceOf", args: [to] })).toBe(9n);
    expect(await w.client.getBalance({ address: payer.address })).toBe(0n);
    await expect(send()).rejects.toThrow(/reverted/);
    await expect(signTransferWithAuthorization(w.owner, CHAIN_ID, a)).rejects.toThrow(/Only `from`/);
  });

  it("runs an envelope's life and returns the change", async () => {
    const free = await freeBalance(w.ref, w.owner.address);
    const e = await w.envelope();
    expect(await freeBalance(w.ref, w.owner.address)).toBe(free - 50_000n);
    await topUp(w.asOwner, e.id, 10_000n);
    await setScope(w.asOwner, e.id, { payee: w.payTo, resourceId: zeroHash }, true);
    expect(await remaining(w.ref, e.id)).toBe(60_000n);
    expect(await getEnvelope(w.ref, e.id)).toMatchObject({ status: "Open", agent: e.agent.address, budget: 60_000n, spent: 0n });
    expect(await envelopeIdsOf(w.ref, w.owner.address)).toContain(e.id);
    await closeEnvelope(w.asOwner, e.id);
    expect((await getEnvelope(w.ref, e.id)).status).toBe("Closed");
    expect(await freeBalance(w.ref, w.owner.address)).toBe(free);
    const to = fresh().address;
    await withdraw(w.asOwner, 5n, to);
    expect(await w.client.readContract({ address: token, abi: tusd8Abi, functionName: "balanceOf", args: [to] })).toBe(5n);
  });

  it("fails a doomed write before sending it, in plain language", async () => {
    const nonce = await w.sent(w.owner.address);
    const doomed = openEnvelope(w.asOwner, { agent: w.owner.address, taskHash: zeroHash, budget: 1n, maxPerPayment: 1n, expiresAt: 10n ** 10n, scopes: [] });
    await expect(doomed.catch((e) => Promise.reject(new Error(explain(e))))).rejects.toThrow("The agent must be a different address from the owner.");
    expect(await w.sent(w.owner.address)).toBe(nonce);
  });
});
