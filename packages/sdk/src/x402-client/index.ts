import { isAddressEqual, type Address, type Hash, type Hex, type LocalAccount, type PublicClient } from "viem";
import { caip2 } from "../chain/index.ts";
import {
  findOutcome,
  hashIntent,
  hashQuote,
  intentStatus,
  randomBytes32,
  resourceIdFor,
  signIntent,
  type IntentOutcome,
  type IntentStatus,
  type PaymentIntent,
  type Reason,
} from "../earmark/index.ts";
import {
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
  encodePaymentSignatureHeader,
  encodePayload,
  isPaymentRequired,
  MAX_HEADER_BYTES,
  parseExtra,
  SCHEME,
  type EarmarkExtra,
  type EarmarkOutcomeExtra,
  type PaymentRequired,
  type PaymentRequirements,
} from "../x402/index.ts";

export interface EarmarkFetchOptions {
  envelopeId: bigint;
  /** The agent's key. It needs no funds and no gas. */
  agent: LocalAccount;
  chainId: number;
  earmark: Address;
  token: Address;
  /** The most this call may pay, in base units. */
  maxAmount: bigint;
  /** Payees this call may pay. Default: any (the envelope's scope still decides). */
  payees?: readonly Address[];
  /** Lets the client confirm outcomes on chain instead of trusting the server's word. Strongly advised. */
  client?: PublicClient;
  init?: RequestInit;
  /** Per attempt. Must leave the server time to settle. */
  timeoutMs?: number;
  /** Times the same signed payment is re-sent after a timeout or a pending settlement. */
  retries?: number;
  retryDelayMs?: number;
  fetch?: typeof fetch;
  /** Called before the signed payment leaves, so a caller can persist it and resume after a crash. */
  onSigned?: (payment: SignedPayment) => void | Promise<void>;
}

/** A signed payment. Resending it is always safe: the contract pays an intent once. */
export interface SignedPayment {
  url: string;
  header: string;
  digest: Hex;
  intent: PaymentIntent;
}

export interface PaymentResult extends SignedPayment {
  /** "Unknown" means no outcome could be established. Resume with the same payment, never a new one. */
  status: IntentStatus | "Pending" | "Unknown";
  reason: Reason;
  transaction?: Hash;
  /** True when `status` was read from the chain rather than taken from the server. */
  confirmedOnChain: boolean;
}

export interface EarmarkFetchResult {
  /** The server's last response. Undefined if every attempt timed out. */
  response?: Response;
  /** Undefined when the resource asked for no payment. */
  payment?: PaymentResult;
}

/** The server's quote is outside the caller's limits. Nothing was signed. */
export class QuoteRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QuoteRejectedError";
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MAX_QUOTE_SECONDS = 3600;

/** Fetches a URL, paying a 402 from an envelope if the quote is within the caller's own limits. */
export async function earmarkFetch(input: string | URL, o: EarmarkFetchOptions): Promise<EarmarkFetchResult> {
  const url = new URL(input).href;
  const first = await request(url, o);
  if (first.status !== 402) return { response: first };
  const payment = await signQuote(url, first, o);
  await first.body?.cancel();
  await o.onSigned?.(payment);
  return resumePayment(payment, o);
}

/**
 * Sends an already signed payment, again if need be, until it is decided. Use it to finish a queued payment
 * after approval, or after a crash or timeout. It never signs anything.
 */
export async function resumePayment(payment: SignedPayment, o: EarmarkFetchOptions): Promise<EarmarkFetchResult> {
  const retries = o.retries ?? 3;
  let response: Response | undefined;
  let said: Said | undefined;
  for (let attempt = 0; ; attempt++) {
    try {
      response = await request(payment.url, o, payment.header);
      said = outcomeHeader(response, payment.digest);
    } catch (error) {
      if (!isTransient(error)) throw error;
      response = undefined;
    }
    const retryable = !response || response.status >= 500 || response.status === 429 || said?.status === "Pending";
    if (!retryable || attempt >= retries) break;
    // The server may have settled although we never heard back. A refusal cannot change, so stop there.
    const status = await readStatus(payment, o);
    if (status === "Refused" || status === "Rejected") break;
    await response?.body?.cancel();
    await sleep((o.retryDelayMs ?? 1_000) * 2 ** attempt);
  }
  return { response, payment: await result(payment, said, o) };
}

interface Said {
  status: PaymentResult["status"];
  reason: Reason;
  transaction?: Hash;
}

async function result(payment: SignedPayment, said: Said | undefined, o: EarmarkFetchOptions): Promise<PaymentResult> {
  const onChain = await readStatus(payment, o);
  if (onChain !== undefined && onChain !== "None") {
    const outcome: IntentOutcome | undefined = await findOutcome({ client: o.client!, address: o.earmark }, payment.intent, payment.digest).catch(() => undefined);
    return { ...payment, status: onChain, reason: outcome?.reason ?? "None", transaction: outcome?.transaction, confirmedOnChain: true };
  }
  // The chain has no record: a server claiming a decided outcome is not believed, except a refusal it chose not to record.
  if (onChain === "None" && said && (said.status === "Paid" || said.status === "Queued")) {
    return { ...payment, status: "Unknown", reason: "None", confirmedOnChain: false };
  }
  return { ...payment, status: said?.status ?? "Unknown", reason: said?.reason ?? "None", transaction: said?.transaction, confirmedOnChain: false };
}

async function readStatus(payment: SignedPayment, o: EarmarkFetchOptions): Promise<IntentStatus | undefined> {
  if (!o.client) return undefined;
  return intentStatus({ client: o.client, address: o.earmark }, payment.digest).catch(() => undefined);
}

async function request(url: string, o: EarmarkFetchOptions, header?: string): Promise<Response> {
  const headers = new Headers(o.init?.headers);
  if (header) headers.set("PAYMENT-SIGNATURE", header);
  const timeout = AbortSignal.timeout(o.timeoutMs ?? 60_000);
  const signal = o.init?.signal ? AbortSignal.any([o.init.signal, timeout]) : timeout;
  // A redirect would carry the payment to a URL the quote does not name.
  return (o.fetch ?? fetch)(url, { ...o.init, headers, signal, redirect: "error" });
}

/** Timeouts and network failures may be retried. A caller's own abort may not. */
function isTransient(error: unknown): boolean {
  return error instanceof TypeError || (error instanceof DOMException && error.name === "TimeoutError");
}

function outcomeHeader(response: Response, digest: Hex): Said | undefined {
  const header = response.headers.get("payment-response");
  if (!header || header.length > MAX_HEADER_BYTES) return undefined;
  try {
    const r = decodePaymentResponseHeader(header);
    const extra = r.extra as EarmarkOutcomeExtra | undefined;
    if (extra?.digest !== digest) return undefined;
    return { status: extra.status, reason: extra.reason, transaction: (r.transaction || undefined) as Hash | undefined };
  } catch {
    return undefined;
  }
}

/** Checks a 402 against the caller's limits and signs an intent for it. Throws QuoteRejectedError otherwise. */
export async function signQuote(url: string, response: Response, o: EarmarkFetchOptions): Promise<SignedPayment> {
  const { required, accepted, extra } = pickQuote(url, response, o);
  const now = Math.floor(Date.now() / 1000);
  const intent: PaymentIntent = {
    envelopeId: o.envelopeId,
    payee: accepted.payTo as Address,
    amount: BigInt(accepted.amount),
    resourceId: resourceIdFor(url), // ours, not the server's
    quoteHash: hashQuote(url, accepted),
    nonce: randomBytes32(),
    validAfter: 0n, // valid at once, so clock drift cannot reject it
    validBefore: BigInt(Math.min(extra.quoteExpiry, now + MAX_QUOTE_SECONDS)),
  };
  const signature = await signIntent(o.agent, o.chainId, o.earmark, intent);
  const header = encodePaymentSignatureHeader({
    x402Version: 2,
    resource: required.resource,
    accepted,
    payload: encodePayload({ intent, signature }),
    ...(required.extensions && { extensions: required.extensions }),
  });
  return { url, header, digest: hashIntent(o.chainId, o.earmark, intent), intent };
}

function pickQuote(url: string, response: Response, o: EarmarkFetchOptions): { required: PaymentRequired; accepted: PaymentRequirements; extra: EarmarkExtra } {
  const reject = (why: string): never => {
    throw new QuoteRejectedError(why);
  };
  const header = response.headers.get("payment-required");
  if (!header || header.length > MAX_HEADER_BYTES) return reject("The 402 response carries no usable PAYMENT-REQUIRED header.");
  let required: unknown;
  try {
    required = decodePaymentRequiredHeader(header);
  } catch {
    return reject("The PAYMENT-REQUIRED header is malformed.");
  }
  if (!isPaymentRequired(required)) return reject("The PAYMENT-REQUIRED header is malformed.");
  if (required.resource.url !== url) return reject(`The quote is for ${required.resource.url}, not ${url}.`);

  const network = caip2(o.chainId);
  const accepted = required.accepts.find((a) => a.scheme === SCHEME && a.network === network);
  if (!accepted) return reject(`The server offers no "${SCHEME}" payment on ${network}.`);
  const extra = parseExtra(accepted);
  if (!extra) return reject("The quote's terms are not ones this client understands.");
  if (accepted.asset.toLowerCase() !== o.token.toLowerCase()) return reject(`The quote asks for another token: ${accepted.asset}.`);
  if (extra.earmark.toLowerCase() !== o.earmark.toLowerCase()) return reject(`The quote names another Earmark contract: ${extra.earmark}.`);
  if (extra.resourceId.toLowerCase() !== resourceIdFor(url)) return reject("The quote's resource id is not this URL's.");
  if (!/^[1-9]\d{0,38}$/.test(accepted.amount)) return reject(`The quote's amount is not valid: ${accepted.amount}.`);
  if (BigInt(accepted.amount) > o.maxAmount) return reject(`The price (${accepted.amount}) is above this call's limit (${o.maxAmount}).`);
  if (!/^0x[0-9a-fA-F]{40}$/.test(accepted.payTo)) return reject("The quote's payee is not an address.");
  if (o.payees && !o.payees.some((p) => isAddressEqual(p, accepted.payTo as Address))) return reject(`${accepted.payTo} is not a payee this call allows.`);
  if (extra.quoteExpiry <= Math.floor(Date.now() / 1000)) return reject("The quote has already expired.");
  return { required, accepted, extra };
}
