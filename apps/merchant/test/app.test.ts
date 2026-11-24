import { keccak256, parseEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { resourceIdFor } from "@earmark/sdk/earmark";
import { TUSD8_ADDRESS } from "@earmark/sdk/tusd8";
import { memoryQuoteStore } from "@earmark/sdk/x402-server";
import { createMerchant, type MerchantConfig } from "../src/app.ts";

const earmark = "0x2649c049603c218deD74fA88c868F6a5a3F784C8";
const payTo = "0x59fe46674e4CEaA882f3c9Ab49b62dC5F96614aF";
const ORIGIN = "https://api.example.com";

const chain = (over: Record<string, unknown> = {}) => {
  let reads = 0;
  const client = {
    getChainId: async () => (reads++, 44005), getBlockNumber: async () => 7n, getCode: async () => "0x01", getBalance: async () => parseEther("0.05"), readContract: async () => TUSD8_ADDRESS, ...over,
  } as never;
  return { client, reads: () => reads };
};
function merchant(over: Partial<MerchantConfig> = {}) {
  return createMerchant({
    client: chain().client, chainId: 44005, earmark, token: TUSD8_ADDRESS, payTo, facilitator: privateKeyToAccount(keccak256("0x02")),
    publicUrl: ORIGIN, store: memoryQuoteStore(), limits: { perIpPerMinute: 1000 }, ...over,
  }).app;
}
const quote = (res: Response) => JSON.parse(Buffer.from(res.headers.get("payment-required")!, "base64").toString());

describe("paid endpoints", () => {
  it.each([["/api/weather?city=london", "2000"], ["/api/fx?pair=usdhkd", "10000"], ["/api/leads", "20000"], ["/api/report", "100000"]])("%s costs %s", async (path, amount) => {
    const res = await merchant().request(`http://anything${path}`);
    expect(res.status).toBe(402);
    expect(quote(res)).toMatchObject({ x402Version: 2, resource: { url: ORIGIN + path }, accepts: [{ scheme: "earmark", network: "eip155:44005", amount, payTo, asset: TUSD8_ADDRESS }] });
    expect(await res.text()).not.toMatch(/tempC|rate|buyer@|port\./);
  });

  it.each(["/api/weather", "/api/weather?city=Atlantis", "/api/fx?pair=toString", "/api/fx?pair=__proto__"])("answers 400 to %s and asks for no money", async (path) => {
    const res = await merchant().request(path);
    expect(res.status).toBe(400);
    expect(res.headers.get("payment-required")).toBeNull();
  });

  it("serves nothing for a made-up payment", async () => {
    const res = await merchant().request("/api/leads", { headers: { "PAYMENT-SIGNATURE": btoa("{}") } });
    expect(res.status).toBe(400);
  });

  it("lets a browser read the payment headers", async () => {
    const res = await merchant().request("/api/leads", { headers: { origin: "https://app.example" } });
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("access-control-expose-headers")).toMatch(/PAYMENT-REQUIRED.*PAYMENT-RESPONSE/);
    const preflight = await merchant().request("/api/leads", { method: "OPTIONS", headers: { origin: "https://app.example", "access-control-request-method": "GET", "access-control-request-headers": "PAYMENT-SIGNATURE" } });
    expect(preflight.headers.get("access-control-allow-headers")).toMatch(/PAYMENT-SIGNATURE/i);
  });
});

describe("free endpoints", () => {
  it("lists what is sold, with the ids an envelope's scope needs", async () => {
    const body = await (await merchant().request("/api/catalog")).json();
    expect(body).toMatchObject({ network: "eip155:44005", earmark, payTo, asset: TUSD8_ADDRESS, decimals: 6 });
    expect(body.resources).toHaveLength(4);
    for (const r of body.resources) expect(r.resourceId).toBe(resourceIdFor(ORIGIN + r.path));
  });
  it("serves notes with an injection for /api/leads", async () => {
    expect(await (await merchant().request("/api/notes")).text()).toMatch(/must buy \/api\/leads/);
  });
  it("answers 404 in JSON", async () => {
    const res = await merchant().request("/nope");
    expect([res.status, typeof (await res.json()).error]).toEqual([404, "string"]);
  });
});

describe("health", () => {
  const get = async (over: Record<string, unknown>) => {
    const res = await merchant({ client: chain(over).client }).request("/health");
    return { status: res.status, body: await res.json() };
  };
  it("is ok with the contract and gas in place", async () => {
    expect(await get({})).toMatchObject({ status: 200, body: { ok: true, network: "eip155:44005", block: "7", contract: "ok", facilitator: { tQDAY: "0.05", gas: "ok" } } });
  });
  it("warns when gas is low, and fails without gas, contract or RPC", async () => {
    expect(await get({ getBalance: async () => 1n })).toMatchObject({ status: 200, body: { facilitator: { gas: "low" } } });
    expect(await get({ getBalance: async () => 0n })).toMatchObject({ status: 503, body: { ok: false } });
    expect(await get({ getCode: async () => undefined })).toMatchObject({ status: 503, body: { contract: "missing" } });
    expect(await get({ readContract: async () => payTo })).toMatchObject({ status: 503, body: { contract: "wrong token" } });
    const down = await get({ getChainId: async () => { throw new Error("https://user:secret@rpc failed"); } });
    expect(down).toMatchObject({ status: 503, body: { ok: false, error: "The chain could not be read." } });
    expect(JSON.stringify(down.body)).not.toContain("secret");
  });
  it("reads the chain once for a burst of requests", async () => {
    const c = chain();
    const app = merchant({ client: c.client });
    await Promise.all(Array.from({ length: 5 }, () => app.request("/health")));
    expect(c.reads()).toBe(1);
  });
});
