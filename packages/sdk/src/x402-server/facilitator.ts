import { encodeFunctionData, isAddressEqual, type Address, type Hash, type Hex, type LocalAccount, type PublicClient } from "viem";
import { BroadcastUncertainError, findReceipt, isKnown, ReceiptTimeoutError, sendLegacy, waitForReceipt } from "../chain/index.ts";
import {
  earmarkAbi,
  findOutcome,
  fromEnum,
  getEnvelope,
  hashIntent,
  intentStatus,
  INTENT_STATUSES,
  outcomeFromLogs,
  REASONS,
  recoverIntentSigner,
  type IntentOutcome,
  type PaymentIntent,
  type Reason,
} from "../earmark/index.ts";
import { dailyCap, rateLimiter } from "./limits.ts";
import type { QuoteStore, Quote } from "./store.ts";

/** Gas limit for settle. The costliest path, queueing, measures 347k (test/fork/gas.test.ts). Unused gas is not charged. */
const SETTLE_GAS = 700_000n;
/** A pending transaction the node no longer knows may be replaced after this long. */
const PENDING_DROP_MS = 120_000;

export interface FacilitatorConfig {
  client: PublicClient;
  chainId: number;
  earmark: Address;
  account: LocalAccount;
  store: QuoteStore;
  /** Submit payments the contract will refuse, so that the refusal receipt exists on chain. */
  recordRefusals: boolean;
  perAgentPerMinute: number;
  dailyTxLimit: number;
  /** Refusals cost gas and earn nothing, so they get a smaller cap of their own. */
  dailyRefusalLimit: number;
  receiptTimeoutMs: number;
}

export type Settlement =
  | ({ kind: "outcome"; owner: Address } & Omit<IntentOutcome, "transaction" | "logIndex" | "blockNumber"> & { transaction?: Hash; logIndex?: number })
  | { kind: "pending"; owner: Address; transaction: Hash }
  | { kind: "error"; code: string; message: string; httpStatus: number; owner?: Address };

const fail = (code: string, message: string, httpStatus = 402, owner?: Address): Settlement => ({ kind: "error", code, message, httpStatus, owner });

/**
 * The in-process facilitator. Its key can do one thing: call `settle` on one contract with an intent the
 * envelope's agent signed, for a quote this server issued.
 */
export function createFacilitator(c: FacilitatorConfig) {
  const ref = { client: c.client, address: c.earmark };
  const agentLimited = rateLimiter(c.perAgentPerMinute);
  const payments = dailyCap(c.dailyTxLimit);
  const refusals = dailyCap(c.dailyRefusalLimit);
  const inFlight = new Map<Hex, Promise<Settlement>>();

  /** Settles an intent already checked against its quote. Concurrent calls for one intent share one result. */
  function settle(quote: Quote, intent: PaymentIntent, signature: Hex): Promise<Settlement> {
    const digest = hashIntent(c.chainId, c.earmark, intent);
    const running = inFlight.get(digest);
    if (running) return running;
    const run = settleOnce(quote, intent, signature, digest).finally(() => inFlight.delete(digest));
    inFlight.set(digest, run);
    return run;
  }

  async function settleOnce(stale: Quote, intent: PaymentIntent, signature: Hex, digest: Hex): Promise<Settlement> {
    const [status, envelope] = await Promise.all([intentStatus(ref, digest), getEnvelope(ref, intent.envelopeId)]);
    const signer = await recoverIntentSigner(c.chainId, c.earmark, intent, signature).catch(() => undefined);
    // An unknown envelope has the zero agent, which no signature recovers to.
    if (!signer || !isAddressEqual(signer, envelope.agent)) {
      return fail("invalid_earmark_signature", "The payment is not signed by this envelope's agent.");
    }
    const owner = envelope.owner;

    const now = Math.floor(Date.now() / 1000);
    if (status === "None" && !stale.digest) {
      if (now >= stale.expiresAt) return fail("quote_expired", "The quote expired. Ask for a new one.", 402, owner);
      if (agentLimited(signer)) return fail("rate_limited", "Too many payments from this agent. Wait a minute.", 429, owner);
    }
    if (!(await c.store.bind(stale.id, digest))) {
      return fail("quote_redeemed", "This quote was already used with another payment.", 402, owner);
    }
    const quote = (await c.store.get(stale.id)) ?? stale; // re-read: a previous attempt may have updated it

    if (status !== "None") return decided(quote, intent, digest, status, owner);

    if (quote.pending) {
      const receipt = await findReceipt(c.client, quote.pending.hash);
      if (receipt?.status === "success") {
        const outcome = outcomeFromLogs(receipt.logs, c.earmark, digest);
        if (outcome) return credited(quote, owner, outcome);
      }
      if (!receipt && (Date.now() - quote.pending.at < PENDING_DROP_MS || (await isKnown(c.client, quote.pending.hash)))) {
        return { kind: "pending", owner, transaction: quote.pending.hash };
      }
      // Mined and reverted, or dropped: it is safe to submit again, and the contract pays an intent only once.
      await c.store.update(quote.id, { pending: undefined });
    }
    return submit(quote, intent, signature, digest, owner);
  }

  async function submit(quote: Quote, intent: PaymentIntent, signature: Hex, digest: Hex, owner: Address): Promise<Settlement> {
    const call = { address: c.earmark, abi: earmarkAbi, functionName: "settle", args: [intent, signature] } as const;
    let predicted: { refused: boolean; reason: Reason };
    try {
      const { result } = await c.client.simulateContract({ ...call, account: c.account, gas: SETTLE_GAS });
      predicted = { refused: fromEnum(INTENT_STATUSES, result[0]) === "Refused", reason: fromEnum(REASONS, result[1]) };
    } catch (error) {
      // Someone else may have relayed it between our read and now.
      const status = await intentStatus(ref, digest);
      if (status !== "None") return decided(quote, intent, digest, status, owner);
      throw error;
    }
    if (predicted.refused && !c.recordRefusals) {
      return { kind: "outcome", owner, status: "Refused", reason: predicted.reason };
    }
    if (payments.reached()) return fail("facilitator_daily_limit", "The facilitator reached its daily limit.", 503, owner);
    if (predicted.refused) {
      if (refusals.reached()) return { kind: "outcome", owner, status: "Refused", reason: predicted.reason };
      refusals.count();
    }
    payments.count();

    let hash: Hash;
    try {
      hash = await sendLegacy({
        client: c.client,
        account: c.account,
        to: c.earmark,
        data: encodeFunctionData(call),
        gas: SETTLE_GAS,
        onHash: (h) => c.store.update(quote.id, { pending: { hash: h, at: Date.now() } }),
      });
    } catch (error) {
      if (error instanceof BroadcastUncertainError) return { kind: "pending", owner, transaction: error.hash };
      await c.store.update(quote.id, { pending: undefined }); // the node refused it, so nothing is in flight
      throw error;
    }
    try {
      const receipt = await waitForReceipt(c.client, hash, c.receiptTimeoutMs);
      const outcome = receipt.status === "success" ? outcomeFromLogs(receipt.logs, c.earmark, digest) : undefined;
      if (outcome) return credited(quote, owner, outcome);
    } catch (error) {
      if (error instanceof ReceiptTimeoutError) return { kind: "pending", owner, transaction: hash };
      throw error;
    }
    // Our transaction reverted. The usual cause is that someone else relayed the same intent first.
    await c.store.update(quote.id, { pending: undefined });
    const status = await intentStatus(ref, digest);
    if (status !== "None") return decided(quote, intent, digest, status, owner);
    return fail("invalid_transaction_state", "The settlement transaction reverted. Nothing was paid.", 402, owner);
  }

  /** An intent the contract already decided: never sends a transaction. */
  async function decided(quote: Quote, intent: PaymentIntent, digest: Hex, status: IntentOutcome["status"], owner: Address): Promise<Settlement> {
    if (status === "Paid" && quote.settlement) return { kind: "outcome", owner, status, reason: "None", ...quote.settlement };
    const outcome = await findOutcome(ref, intent, digest);
    if (!outcome) return fail("unexpected_settle_error", "The payment is recorded on chain but its transaction could not be read. Retry.", 503, owner);
    return credited(quote, owner, outcome);
  }

  async function credited(quote: Quote, owner: Address, outcome: IntentOutcome): Promise<Settlement> {
    await c.store.update(quote.id, {
      pending: undefined,
      ...(outcome.status === "Paid" && { settlement: { transaction: outcome.transaction, logIndex: outcome.logIndex } }),
    });
    const { status, reason, transaction, logIndex } = outcome;
    return { kind: "outcome", owner, status, reason, transaction, logIndex };
  }

  return { settle, address: c.account.address };
}
