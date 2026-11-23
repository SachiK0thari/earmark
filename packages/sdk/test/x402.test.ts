import { describe, expect, it } from "vitest";
import { keccak256, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hashQuote, resourceIdFor, type PaymentIntent } from "../src/earmark/index.ts";
import { TUSD8_ADDRESS } from "../src/tusd8/index.ts";
import { earmarkFetch, QuoteRejectedError, type EarmarkFetchOptions } from "../src/x402-client/index.ts";
import { decodePayload, decodePaymentRequiredHeader, decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader, encodePaymentSignatureHeader, encodePayload } from "../src/x402/index.ts";
import { clientIp, rateLimiter } from "../src/x402-server/limits.ts";
import { createEarmarkServer, memoryQuoteStore, type Quote } from "../src/x402-server/index.ts";

const agent = privateKeyToAccount(keccak256("0x02"));
const earmark = "0x2649c049603c218deD74fA88c868F6a5a3F784C8";
const payTo = "0x59fe46674e4CEaA882f3c9Ab49b62dC5F96614aF";
const url = "https://api.example.com/api/fx?pair=USDHKD";
const later = () => Math.floor(Date.now() / 1000) + 300;

const accepted = (over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  scheme: "earmark", network: "eip155:44005" as const, asset: TUSD8_ADDRESS, amount: "10000", payTo, maxTimeoutSeconds: 300,
  ...over,
  extra: { assetTransferMethod: "earmark-intent", paymentFlow: "upfront", earmark, resourceId: resourceIdFor(url), quoteId: `0x${"33".repeat(32)}`, quoteExpiry: later(), name: "tUSD8", version: "2", ...extra },
});
const challenge = (accepts: unknown[], resource = url) =>
  new Response("{}", { status: 402, headers: { "PAYMENT-REQUIRED": encodePaymentRequiredHeader({ x402Version: 2, error: "pay", resource: { url: resource }, accepts } as never) } });
const options = (over: Partial<EarmarkFetchOptions> = {}): EarmarkFetchOptions => ({
  envelopeId: 1n, agent, chainId: 44005, earmark, token: TUSD8_ADDRESS, maxAmount: 10_000n, payees: [payTo], retryDelayMs: 1, ...over,
});
/** A scripted server: one step per request. Records the signed headers it receives. */
function scripted(...steps: ((signed: string | null) => Response | Promise<Response>)[]) {
  const seen: (string | null)[] = [];
  const impl = async (_url: unknown, init?: RequestInit) => {
    const signed = new Headers(init?.headers).get("payment-signature");
    seen.push(signed);
    return steps[Math.min(seen.length, steps.length) - 1]!(signed);
  };
  return { fetch: impl as typeof fetch, seen };
}

const intent: PaymentIntent = { envelopeId: 2n ** 256n - 1n, payee: payTo, amount: 5n, resourceId: keccak256("0x01"), quoteHash: keccak256("0x02"), nonce: keccak256("0x03"), validAfter: 0n, validBefore: 2n ** 64n - 1n };
const signature: Hex = `0x${"ab".repeat(65)}`;

describe("wire format", () => {
  it("round-trips a payload through the PAYMENT-SIGNATURE header", () => {
    const header = encodePaymentSignatureHeader({ x402Version: 2, accepted: accepted(), payload: encodePayload({ intent, signature }) });
    expect(decodePayload(decodePaymentSignatureHeader(header).payload)).toEqual({ intent, signature });
  });
  it.each([
    ["envelopeId", "-1"], ["envelopeId", "0x1"], ["envelopeId", (2n ** 256n).toString()], ["amount", 5], ["amount", "01"],
    ["validBefore", (2n ** 64n).toString()], ["payee", "0x12"], ["nonce", "0x12"], ["quoteHash", null],
  ])("rejects a malformed %s (%s)", (field, value) => {
    const good = encodePayload({ intent, signature }) as { intent: object };
    expect(decodePayload({ ...good, intent: { ...good.intent, [field]: value } })).toBeUndefined();
  });
  it("rejects a malformed signature or a missing intent", () => {
    expect(decodePayload({ ...encodePayload({ intent, signature }), signature: "0x12" })).toBeUndefined();
    expect(decodePayload({ signature })).toBeUndefined();
  });
});

describe("earmarkFetch refuses quotes outside the caller's limits", () => {
  it.each([
    ["price above the limit", accepted({ amount: "10001" }), /above this call's limit/],
    ["zero price", accepted({ amount: "0" }), /not valid/],
    ["decimal price", accepted({ amount: "1.5" }), /not valid/],
    ["another token", accepted({ asset: payTo }), /another token/],
    ["another payee", accepted({ payTo: earmark }), /not a payee/],
    ["another network", accepted({ network: "eip155:1" }), /offers no "earmark"/],
    ["stock exact scheme", accepted({ scheme: "exact" }), /offers no "earmark"/],
    ["another Earmark contract", accepted({}, { earmark: payTo }), /another Earmark contract/],
    ["another resource's id", accepted({}, { resourceId: keccak256("0x09") }), /resource id/],
    ["an unknown payment flow", accepted({}, { paymentFlow: "escrow" }), /not ones this client understands/],
    ["an expired quote", accepted({}, { quoteExpiry: 1 }), /expired/],
  ])("%s", async (_name, requirement, message) => {
    const s = scripted(() => challenge([requirement]));
    await expect(earmarkFetch(url, options({ fetch: s.fetch }))).rejects.toThrow(message);
    expect(s.seen).toEqual([null]); // nothing signed ever left
  });
  it("a quote for another URL, or no usable header", async () => {
    await expect(earmarkFetch(url, options({ fetch: scripted(() => challenge([accepted()], "https://evil.example/")).fetch }))).rejects.toThrow(QuoteRejectedError);
    await expect(earmarkFetch(url, options({ fetch: scripted(() => new Response("", { status: 402 })).fetch }))).rejects.toThrow(QuoteRejectedError);
    await expect(earmarkFetch(url, options({ fetch: scripted(() => new Response("", { status: 402, headers: { "PAYMENT-REQUIRED": "!!" } })).fetch }))).rejects.toThrow(QuoteRejectedError);
  });
  it("passes a free resource through untouched", async () => {
    const r = await earmarkFetch(url, options({ fetch: scripted(() => new Response("free")).fetch }));
    expect(await r.response!.text()).toBe("free");
    expect(r.payment).toBeUndefined();
  });
});

describe("earmarkFetch never signs twice", () => {
  const timeout = () => {
    throw new DOMException("timed out", "TimeoutError");
  };
  const pending = (signed: string | null) => {
    const digest = "0x";
    void signed;
    return new Response("{}", { status: 402, headers: { "PAYMENT-RESPONSE": encodePaymentResponseHeader({ success: false, errorReason: "settlement_pending", transaction: "0x1", network: "eip155:44005", extra: { status: "Pending", reason: "None", digest } }) } });
  };
  it("re-sends the same header after timeouts, network errors and 5xx", async () => {
    const s = scripted(() => challenge([accepted()]), timeout, () => { throw new TypeError("fetch failed"); }, () => new Response("", { status: 500 }), () => new Response("paid"));
    const r = await earmarkFetch(url, options({ fetch: s.fetch, retries: 3 }));
    expect(await r.response!.text()).toBe("paid");
    expect(s.seen.length).toBe(5);
    expect(new Set(s.seen.slice(1)).size).toBe(1);
  });
  it("reports Unknown, with the payment to resume, when every attempt times out", async () => {
    const s = scripted(() => challenge([accepted()]), timeout);
    let saved: string | undefined;
    const r = await earmarkFetch(url, options({ fetch: s.fetch, retries: 1, onSigned: (p) => void (saved = p.header) }));
    expect(r.response).toBeUndefined();
    expect(r.payment).toMatchObject({ status: "Unknown", confirmedOnChain: false, header: saved });
  });
  it("ignores an outcome for a different intent", async () => {
    const r = await earmarkFetch(url, options({ fetch: scripted(() => challenge([accepted()]), pending).fetch, retries: 0 }));
    expect(r.payment!.status).toBe("Unknown");
  });
  it("does not retry a caller's own abort", async () => {
    const s = scripted(() => challenge([accepted()]), () => { throw new DOMException("aborted", "AbortError"); });
    await expect(earmarkFetch(url, options({ fetch: s.fetch }))).rejects.toThrow("aborted");
    expect(s.seen.length).toBe(2);
  });
  it("signs the quote it was shown, for its own URL, and refuses redirects", async () => {
    const shown = accepted();
    let redirect: string | undefined;
    const s = scripted(() => challenge([shown]), () => new Response("ok"));
    const r = await earmarkFetch(url, options({ fetch: (async (u: string, init: RequestInit) => ((redirect = init.redirect), s.fetch(u, init))) as typeof fetch }));
    expect(redirect).toBe("error");
    expect(r.payment!.intent).toMatchObject({ payee: payTo, amount: 10_000n, resourceId: resourceIdFor(url), quoteHash: hashQuote(url, shown), validAfter: 0n });
    expect(decodePaymentSignatureHeader(s.seen[1]!).accepted).toEqual(shown);
  });
});

describe("server challenge", () => {
  const server = createEarmarkServer({
    client: {} as never, chainId: 44005, earmark, token: TUSD8_ADDRESS, payTo, facilitator: agent, publicUrl: "https://api.example.com", perIpPerMinute: 3,
  });
  const get = server.protect({ price: 10_000n, description: "FX" }, () => new Response("secret"));

  it("issues a 402 for its public origin, whatever host the request claims", async () => {
    const res = await get(new Request("http://evil.example/api/fx?pair=USDHKD"));
    expect(res.status).toBe(402);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const required = decodePaymentRequiredHeader(res.headers.get("payment-required")!);
    expect(required.resource.url).toBe(url);
    expect(required.accepts[0]).toMatchObject({ scheme: "earmark", network: "eip155:44005", amount: "10000", payTo, extra: { paymentFlow: "upfront", resourceId: resourceIdFor(url) } });
  });
  it("answers 400 to malformed payments, then 429", async () => {
    const bad = (h: string) => get(new Request(url, { headers: { "PAYMENT-SIGNATURE": h } }));
    expect((await bad("%%%")).status).toBe(400);
    expect((await bad(btoa("{}"))).status).toBe(400);
    expect((await bad(btoa("{}"))).status).toBe(429);
  });
  it("refuses an anvil facilitator off local chains", () => {
    const anvil = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
    expect(() => createEarmarkServer({ client: {} as never, chainId: 44005, earmark, token: TUSD8_ADDRESS, payTo, facilitator: anvil, publicUrl: url })).toThrow(/anvil/);
  });
});

describe("rails", () => {
  it("rate limits per bucket", () => {
    const limited = rateLimiter(2);
    expect([limited("a"), limited("a"), limited("a"), limited("b")]).toEqual([false, false, true, false]);
  });
  it("never trusts the first X-Forwarded-For entry", () => {
    const h = new Headers({ "x-forwarded-for": "1.1.1.1, 9.9.9.9", "cf-connecting-ip": "8.8.8.8" });
    expect(clientIp(h)).toBe("9.9.9.9");
    expect(clientIp(h, "cf-connecting-ip")).toBe("8.8.8.8");
    expect(clientIp(new Headers())).toBe("unknown");
  });
  it("binds a quote once and evicts only unredeemed quotes", async () => {
    const store = memoryQuoteStore(2);
    const quote = (n: number): Quote => ({ id: keccak256(new Uint8Array([n])), url, accepted: accepted(), hash: "0x", expiresAt: later(), deliveries: 0 });
    const [a, b, c, d] = [1, 2, 3, 4].map(quote) as [Quote, Quote, Quote, Quote];
    await store.add(a);
    expect(await store.bind(a.id, "0x01")).toBe(true);
    expect(await store.bind(a.id, "0x01")).toBe(true);
    expect(await store.bind(a.id, "0x02")).toBe(false);
    for (const q of [b, c, d]) await store.add(q);
    expect(await store.get(a.id)).toBeTruthy();
    expect(await store.get(b.id)).toBeUndefined();
    expect(await store.get(d.id)).toBeTruthy();
    expect(await store.bind(b.id, "0x03")).toBe(false);
  });
});
