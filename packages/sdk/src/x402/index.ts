/**
 * The `earmark` x402 v2 scheme: shared by the server and the client.
 * Types and header encoders come from @x402/core 2.32.0. The scheme has its own name on purpose: a stock
 * `exact` client shown an unknown transfer method would sign a plain transfer from its own wallet.
 */
import { PaymentPayloadV2Schema, PaymentRequiredV2Schema } from "@x402/core/schemas";
import type { PaymentPayload, PaymentRequired, PaymentRequirements } from "@x402/core/types";
import { getAddress, isAddress, isHex, size, type Address, type Hex } from "viem";
import type { IntentStatus, PaymentIntent, Reason } from "../earmark/index.ts";

export { decodePaymentRequiredHeader, decodePaymentResponseHeader, decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader, encodePaymentSignatureHeader } from "@x402/core/http";
export type { PaymentPayload, PaymentRequired, PaymentRequirements, SettleResponse } from "@x402/core/types";

export const SCHEME = "earmark";
export const TRANSFER_METHOD = "earmark-intent";
/** The payment is settled before the resource is served (x402 v2 section 6.1), so it must be declared. */
export const PAYMENT_FLOW = "upfront";

/** Longest PAYMENT-* header either side will decode. */
export const MAX_HEADER_BYTES = 16_384;

/** `extra` of an `earmark` payment requirement. */
export interface EarmarkExtra {
  assetTransferMethod: typeof TRANSFER_METHOD;
  paymentFlow: typeof PAYMENT_FLOW;
  earmark: Address;
  resourceId: Hex;
  quoteId: Hex;
  /** Unix seconds. */
  quoteExpiry: number;
  name: "tUSD8";
  version: "2";
}

/** `extra` of the settle response: the on-chain outcome behind the x402 result. */
export interface EarmarkOutcomeExtra {
  status: IntentStatus | "Pending";
  reason: Reason;
  digest: Hex;
  logIndex?: number;
}

export interface EarmarkPayload {
  intent: PaymentIntent;
  signature: Hex;
}

const isBytes32 = (v: unknown): v is Hex => typeof v === "string" && isHex(v) && size(v) === 32;
const isUint = (v: unknown, max: bigint): v is string => typeof v === "string" && /^(0|[1-9]\d{0,77})$/.test(v) && BigInt(v) <= max;
const U256 = 2n ** 256n - 1n;
const U64 = 2n ** 64n - 1n;

export function encodePayload({ intent, signature }: EarmarkPayload): Record<string, unknown> {
  return {
    signature,
    intent: {
      ...intent,
      envelopeId: intent.envelopeId.toString(),
      amount: intent.amount.toString(),
      validAfter: intent.validAfter.toString(),
      validBefore: intent.validBefore.toString(),
    },
  };
}

/** Parses the scheme payload of a PaymentPayload. Returns undefined if any field is malformed. */
export function decodePayload(payload: Record<string, unknown>): EarmarkPayload | undefined {
  const { signature, intent: raw } = payload;
  if (typeof signature !== "string" || !isHex(signature) || size(signature) !== 65) return undefined;
  if (!raw || typeof raw !== "object") return undefined;
  const i = raw as Record<string, unknown>;
  if (
    !isUint(i.envelopeId, U256) || !isUint(i.amount, U256) || !isUint(i.validAfter, U64) || !isUint(i.validBefore, U64) ||
    !isBytes32(i.resourceId) || !isBytes32(i.quoteHash) || !isBytes32(i.nonce) ||
    typeof i.payee !== "string" || !isAddress(i.payee, { strict: false })
  ) {
    return undefined;
  }
  return {
    signature,
    intent: {
      envelopeId: BigInt(i.envelopeId),
      payee: getAddress(i.payee),
      amount: BigInt(i.amount),
      resourceId: i.resourceId.toLowerCase() as Hex,
      quoteHash: i.quoteHash.toLowerCase() as Hex,
      nonce: i.nonce.toLowerCase() as Hex,
      validAfter: BigInt(i.validAfter),
      validBefore: BigInt(i.validBefore),
    },
  };
}

/** The `earmark` extra of a requirement, or undefined if it is not one we understand. */
export function parseExtra(accepted: PaymentRequirements): EarmarkExtra | undefined {
  const e = accepted.extra as Record<string, unknown> | undefined;
  if (
    accepted.scheme !== SCHEME || !e || e.assetTransferMethod !== TRANSFER_METHOD || e.paymentFlow !== PAYMENT_FLOW ||
    typeof e.earmark !== "string" || !isAddress(e.earmark, { strict: false }) || !isBytes32(e.resourceId) || !isBytes32(e.quoteId) ||
    !Number.isSafeInteger(e.quoteExpiry)
  ) {
    return undefined;
  }
  return e as unknown as EarmarkExtra;
}

// The schemas check shape only. Their output is discarded: the quote hash must cover what was actually
// sent, including any field a schema would strip.
export function isPaymentPayload(value: unknown): value is PaymentPayload {
  return PaymentPayloadV2Schema.safeParse(value).success;
}

export function isPaymentRequired(value: unknown): value is PaymentRequired {
  return PaymentRequiredV2Schema.safeParse(value).success;
}
