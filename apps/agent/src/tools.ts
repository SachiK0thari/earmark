/** The agent's tools. They hold one key, which has no funds and no gas; the contract decides what it may buy. */
import type { Address, LocalAccount, PublicClient } from "viem";
import { getEnvelope, reasonText, remaining, type Envelope } from "@earmark/sdk/earmark";
import { earmarkFetch, resumePayment, type EarmarkFetchOptions, type PaymentResult, type SignedPayment } from "@earmark/sdk/x402-client";

export interface AgentSession {
  client: PublicClient;
  chainId: number;
  earmark: Address;
  token: Address;
  agent: LocalAccount;
  envelopeId: bigint;
  /** The only origin the tools will talk to. */
  merchantOrigin: string;
  /** The agent's own limits: a first line of defence, checked before it signs. */
  maxAmount: bigint;
  payees?: readonly Address[];
  /** Asks the owner to close the task. The agent has no gas, so it cannot send the transaction itself. */
  requestClose: () => Promise<void>;
  onSigned?: (payment: SignedPayment) => void;
}

export interface Purchase {
  url: string;
  status: PaymentResult["status"] | "NotPaid";
  /** What happened, in plain language. */
  summary: string;
  /** The resource, when it was paid for and served. */
  data?: unknown;
  payment?: PaymentResult;
}

export function createTools(s: AgentSession) {
  const ref = { client: s.client, address: s.earmark };
  const options: EarmarkFetchOptions = {
    envelopeId: s.envelopeId, agent: s.agent, chainId: s.chainId, earmark: s.earmark, token: s.token, client: s.client,
    maxAmount: s.maxAmount, payees: s.payees, retries: 5, retryDelayMs: 1_000, onSigned: s.onSigned,
  };

  function resolve(target: string): string {
    const url = new URL(target, s.merchantOrigin);
    if (url.origin !== s.merchantOrigin) throw new Error(`This agent only talks to ${s.merchantOrigin}`);
    return url.href;
  }

  async function purchase(url: string, r: Awaited<ReturnType<typeof earmarkFetch>>): Promise<Purchase> {
    const { response, payment } = r;
    const body: unknown = await response?.json().catch(() => undefined);
    if (!payment) {
      const error = (body as { error?: string } | undefined)?.error;
      return { url, status: "NotPaid", summary: response?.ok ? "No payment was asked for." : (error ?? `The merchant answered ${response?.status ?? "nothing"}.`), data: response?.ok ? body : undefined };
    }
    const path = new URL(url).pathname;
    const served = payment.status === "Paid" && response?.ok === true;
    const summary =
      payment.status === "Paid" ? (served ? "Paid and served." : "Paid, but the merchant has not served it. Resume the same payment.")
      : payment.status === "Queued" ? "Waiting for the owner's approval."
      : payment.status === "Refused" || payment.status === "Rejected" ? reasonText(payment.reason, { resource: path, amount: payment.intent.amount })
      : payment.status === "Pending" ? "Submitted, not confirmed yet. Resume the same payment."
      : ((body as { message?: string } | undefined)?.message ?? "The outcome is not known. Resume the same payment, never pay again.");
    return { url, status: payment.status, summary, data: served ? body : undefined, payment };
  }

  return {
    /** Fetches something free. */
    async get(target: string): Promise<string> {
      const res = await fetch(resolve(target), { redirect: "error", signal: AbortSignal.timeout(20_000) });
      if (res.status === 402) throw new Error("This resource must be bought");
      if (!res.ok) throw new Error(`The merchant answered ${res.status}`);
      return res.text();
    },
    /** Buys one resource from the envelope. A refusal is final. */
    async buy(target: string): Promise<Purchase> {
      const url = resolve(target);
      return purchase(url, await earmarkFetch(url, options));
    },
    /** Finishes a payment that was queued or unconfirmed. Signs nothing. */
    async resume(p: SignedPayment): Promise<Purchase> {
      return purchase(p.url, await resumePayment(p, options));
    },
    async envelopeStatus(): Promise<Envelope & { remaining: bigint }> {
      const [envelope, left] = await Promise.all([getEnvelope(ref, s.envelopeId), remaining(ref, s.envelopeId)]);
      return { ...envelope, remaining: left };
    },
    finishTask: () => s.requestClose(),
  };
}

export type Tools = ReturnType<typeof createTools>;
