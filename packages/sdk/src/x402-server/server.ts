import { isAddressEqual, type Address, type Hex, type LocalAccount, type PublicClient } from "viem";
import { assertUsable, caip2 } from "../chain/index.ts";
import { canonicalJson, explain, hashIntent, hashQuote, randomBytes32, reasonText, resourceIdFor } from "../earmark/index.ts";
import {
  decodePayload,
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
  isPaymentPayload,
  MAX_HEADER_BYTES,
  parseExtra,
  PAYMENT_FLOW,
  SCHEME,
  TRANSFER_METHOD,
  type EarmarkExtra,
  type EarmarkOutcomeExtra,
  type PaymentRequirements,
  type SettleResponse,
} from "../x402/index.ts";
import { createFacilitator, type Settlement } from "./facilitator.ts";
import { clientIp, rateLimiter } from "./limits.ts";
import { memoryQuoteStore, type Quote, type QuoteStore } from "./store.ts";

export interface EarmarkServerConfig {
  client: PublicClient;
  chainId: number;
  earmark: Address;
  token: Address;
  /** Receives the payments. */
  payTo: Address;
  /** Pays the gas for `settle`. Needs tQDAY, never tUSD8. */
  facilitator: LocalAccount;
  /** The origin clients use, e.g. https://api.example.com. Request hosts and forwarded headers are ignored. */
  publicUrl: string;
  /** Submit payments the contract will refuse, so the refusal receipt exists on chain. Default true. */
  recordRefusals?: boolean;
  quoteTtlSeconds?: number;
  store?: QuoteStore;
  /** Header your host sets with the caller's IP, e.g. cf-connecting-ip. */
  trustedIpHeader?: string;
  perIpPerMinute?: number;
  perAgentPerMinute?: number;
  dailyTxLimit?: number;
  dailyRefusalLimit?: number;
  receiptTimeoutMs?: number;
  /** The same paid request may be repeated this often, so a lost response can be fetched again. */
  maxDeliveries?: number;
  redeliverySeconds?: number;
  onError?: (error: unknown) => void;
}

export interface PaidRoute {
  /** Price in token base units. */
  price: bigint;
  description?: string;
  mimeType?: string;
}

/** A settled payment. `transaction` + `logIndex` is the merchant's crediting key. */
export interface Payment {
  digest: Hex;
  envelopeId: bigint;
  owner: Address;
  amount: bigint;
  transaction: Hex;
  logIndex: number;
}

export type Processed =
  | { kind: "respond"; response: Response }
  | { kind: "paid"; payment: Payment; headers: Record<string, string>; delivered: () => Promise<void> };

const EXPOSE = { "access-control-expose-headers": "PAYMENT-REQUIRED, PAYMENT-RESPONSE", "cache-control": "no-store" };

export function createEarmarkServer(config: EarmarkServerConfig) {
  assertUsable(config.facilitator.address, config.chainId);
  const origin = new URL(config.publicUrl).origin;
  const network = caip2(config.chainId);
  const store = config.store ?? memoryQuoteStore();
  const ttl = config.quoteTtlSeconds ?? 300;
  const maxDeliveries = config.maxDeliveries ?? 5;
  const redeliverySeconds = config.redeliverySeconds ?? 600;
  const ipLimited = rateLimiter(config.perIpPerMinute ?? 60);
  const facilitator = createFacilitator({
    client: config.client,
    chainId: config.chainId,
    earmark: config.earmark,
    account: config.facilitator,
    store,
    recordRefusals: config.recordRefusals ?? true,
    perAgentPerMinute: config.perAgentPerMinute ?? 20,
    dailyTxLimit: config.dailyTxLimit ?? 500,
    dailyRefusalLimit: config.dailyRefusalLimit ?? 100,
    receiptTimeoutMs: config.receiptTimeoutMs ?? 45_000,
  });

  /** The URL as clients see it: our public origin with the request's path and query. */
  function publicHref(requestUrl: string): string {
    const u = new URL(requestUrl, origin);
    return new URL(u.pathname + u.search, origin).href;
  }

  async function challenge(url: string, route: PaidRoute, error: string): Promise<Response> {
    const expiresAt = Math.floor(Date.now() / 1000) + ttl;
    const id = randomBytes32();
    const extra: EarmarkExtra = {
      assetTransferMethod: TRANSFER_METHOD,
      paymentFlow: PAYMENT_FLOW,
      earmark: config.earmark,
      resourceId: resourceIdFor(url),
      quoteId: id,
      quoteExpiry: expiresAt,
      name: "tUSD8",
      version: "2",
    };
    const accepted: PaymentRequirements = {
      scheme: SCHEME,
      network,
      asset: config.token,
      amount: route.price.toString(),
      payTo: config.payTo,
      maxTimeoutSeconds: ttl,
      extra: { ...extra },
    };
    await store.add({ id, url, accepted, hash: hashQuote(url, accepted), expiresAt, deliveries: 0 });
    const required = {
      x402Version: 2,
      error,
      resource: { url, ...(route.description && { description: route.description }), ...(route.mimeType && { mimeType: route.mimeType }) },
      accepts: [accepted],
    };
    return json(402, { error }, { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(required) });
  }

  /** Runs the payment part of one request. On "paid", the caller serves the resource and adds `headers`. */
  async function process(request: Request, route: PaidRoute): Promise<Processed> {
    try {
      return await processUnsafe(request, route);
    } catch (error) {
      config.onError?.(error);
      const message = explain(error);
      // Out of gas here means the facilitator's wallet, not the payer's.
      const text = /not enough tQDAY/i.test(message) ? "The merchant's facilitator is out of gas." : "The payment could not be processed. Retry with the same PAYMENT-SIGNATURE.";
      return respond(json(500, { error: text }));
    }
  }

  async function processUnsafe(request: Request, route: PaidRoute): Promise<Processed> {
    const url = publicHref(request.url);
    if (ipLimited(clientIp(request.headers, config.trustedIpHeader))) {
      return respond(json(429, { error: "Too many requests. Wait a minute." }, { "retry-after": "60" }));
    }
    const header = request.headers.get("payment-signature");
    if (!header) return respond(await challenge(url, route, "PAYMENT-SIGNATURE header is required"));

    let payload: unknown;
    try {
      if (header.length > MAX_HEADER_BYTES) throw new Error("too long");
      payload = decodePaymentSignatureHeader(header);
    } catch {
      return respond(json(400, { error: "invalid_payload" }));
    }
    if (!isPaymentPayload(payload)) return respond(json(400, { error: "invalid_payload" }));
    const extra = parseExtra(payload.accepted);
    const decoded = decodePayload(payload.payload);
    if (!extra || !decoded) return respond(json(400, { error: "invalid_payload" }));
    const { intent, signature } = decoded;

    const quote = await store.get(extra.quoteId.toLowerCase() as Hex);
    if (!quote || quote.url !== url || canonicalJson(quote.accepted) !== canonicalJson(payload.accepted)) {
      return respond(await challenge(url, route, "This quote was not issued here for this resource"));
    }
    const mismatch =
      !isAddressEqual(intent.payee, config.payTo) ? "payee"
      : intent.amount !== BigInt(quote.accepted.amount) ? "amount"
      : intent.resourceId !== extra.resourceId ? "resourceId"
      : intent.quoteHash !== quote.hash ? "quoteHash"
      : undefined;
    const digest = hashIntent(config.chainId, config.earmark, intent);
    if (mismatch) {
      return respond(settleFailure(402, { errorReason: "invalid_payment_requirements", errorMessage: `The signed intent's ${mismatch} does not match the quote.`, transaction: "", status: "None", reason: "None", digest }));
    }

    const result = await facilitator.settle(quote, intent, signature);
    return result.kind === "outcome" && result.status === "Paid" && result.transaction !== undefined && result.logIndex !== undefined
      ? paid(quote.id, url, route, digest, intent.envelopeId, intent.amount, { owner: result.owner, transaction: result.transaction, logIndex: result.logIndex })
      : respond(unpaid(result, digest, url, intent.amount));
  }

  async function paid(quoteId: Hex, url: string, route: PaidRoute, digest: Hex, envelopeId: bigint, amount: bigint, s: { owner: Address; transaction: Hex; logIndex: number }): Promise<Processed> {
    const quote = (await store.get(quoteId)) as Quote;
    const now = Math.floor(Date.now() / 1000);
    if (quote.deliveries >= maxDeliveries || (quote.firstDeliveredAt !== undefined && now - quote.firstDeliveredAt > redeliverySeconds)) {
      return respond(await challenge(url, route, "This payment was already used. Pay again for another request"));
    }
    const extra: EarmarkOutcomeExtra = { status: "Paid", reason: "None", digest, logIndex: s.logIndex };
    const response: SettleResponse = { success: true, transaction: s.transaction, network, payer: s.owner, amount: amount.toString(), extra: { ...extra } };
    return {
      kind: "paid",
      payment: { digest, envelopeId, amount, ...s },
      headers: { ...EXPOSE, "PAYMENT-RESPONSE": encodePaymentResponseHeader(response) },
      delivered: async () => {
        const current = (await store.get(quoteId)) ?? quote;
        await store.update(quoteId, { deliveries: current.deliveries + 1, firstDeliveredAt: current.firstDeliveredAt ?? Math.floor(Date.now() / 1000) });
      },
    };
  }

  function unpaid(r: Settlement, digest: Hex, url: string, amount: bigint): Response {
    if (r.kind === "pending") {
      return settleFailure(402, { errorReason: "settlement_pending", errorMessage: "Broadcast, not confirmed yet. Retry with the same PAYMENT-SIGNATURE.", transaction: r.transaction, payer: r.owner, status: "Pending", reason: "None", digest });
    }
    if (r.kind === "error") {
      return settleFailure(r.httpStatus, { errorReason: r.code, errorMessage: r.message, transaction: "", payer: r.owner, status: "None", reason: "None", digest });
    }
    const queued = r.status === "Queued";
    return settleFailure(402, {
      errorReason: queued ? "earmark_queued" : r.status === "Rejected" ? "earmark_rejected" : "earmark_refused",
      errorMessage: queued
        ? "Waiting for the owner's approval. Retry with the same PAYMENT-SIGNATURE once it is approved."
        : reasonText(r.reason, { resource: new URL(url).pathname, amount }),
      transaction: r.transaction ?? "",
      payer: r.owner,
      status: r.status,
      reason: r.reason,
      digest,
      logIndex: r.logIndex,
    });
  }

  function settleFailure(
    status: number,
    { status: outcome, reason, digest, logIndex, ...r }: Pick<SettleResponse, "errorReason" | "errorMessage" | "payer" | "transaction"> & EarmarkOutcomeExtra,
  ): Response {
    const extra: EarmarkOutcomeExtra = { status: outcome, reason, digest, ...(logIndex !== undefined && { logIndex }) };
    const response: SettleResponse = { success: false, network, ...r, extra: { ...extra } };
    return json(status, { error: r.errorReason, message: r.errorMessage, transaction: r.transaction || undefined }, { "PAYMENT-RESPONSE": encodePaymentResponseHeader(response) });
  }

  /** Wraps a handler: it runs only after the payment is settled on chain. */
  function protect(route: PaidRoute, handler: (request: Request, payment: Payment) => Response | Promise<Response>) {
    return async (request: Request): Promise<Response> => {
      const result = await process(request, route);
      if (result.kind === "respond") return result.response;
      let response: Response;
      try {
        response = await handler(request, result.payment);
      } catch (error) {
        config.onError?.(error);
        // Paid but not served. Not counted as delivered, so the same request can be retried.
        response = json(500, { error: "The resource failed after payment. Retry with the same PAYMENT-SIGNATURE." });
      }
      if (response.ok) await result.delivered();
      const out = new Response(response.body, response);
      for (const [k, v] of Object.entries(result.headers)) out.headers.set(k, v);
      return out;
    };
  }

  return { process, protect, facilitator: facilitator.address, network, scheme: SCHEME };
}

export type EarmarkServer = ReturnType<typeof createEarmarkServer>;

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...EXPOSE, ...headers } });
}

const respond = (response: Response): Processed => ({ kind: "respond", response });
