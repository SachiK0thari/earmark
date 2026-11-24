import { zeroHash, type Address, type Hex, type LocalAccount, type PublicClient } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { startFork } from "../../../../tools/anvil.ts";
import { connect } from "../../src/chain/index.ts";
import { deposit, earmarkDeployments, openEnvelope, resourceIdFor, type OpenEnvelope } from "../../src/earmark/index.ts";
import { TUSD8_ADDRESS } from "../../src/tusd8/index.ts";
import { createEarmarkServer, type EarmarkServerConfig } from "../../src/x402-server/index.ts";
import type { EarmarkFetchOptions } from "../../src/x402-client/index.ts";

export const CHAIN_ID = 440050;
export const EARMARK = earmarkDeployments[CHAIN_ID]!.address;
export const ORIGIN = "https://merchant.example";
export const token = TUSD8_ADDRESS;
export const anyResource = zeroHash;

export const fresh = () => privateKeyToAccount(generatePrivateKey());

export async function world() {
  const fork = await startFork();
  const { client } = await connect(fork.url);
  const rpc = (method: string, ...params: unknown[]) => client.request({ method, params } as never);
  const gas = (a: Address) => rpc("anvil_setBalance", a, "0xde0b6b3a7640000");
  const deal = (a: Address, amount: bigint) => rpc("anvil_dealERC20", a, token, `0x${amount.toString(16)}`);

  const owner = fresh();
  const facilitator = fresh();
  const payTo = fresh().address;
  await Promise.all([gas(owner.address), gas(facilitator.address)]);
  await deal(owner.address, 5_000_000n);
  const ref = { client, address: EARMARK };
  const asOwner = { ...ref, account: owner };
  await deposit(asOwner, token, 4_000_000n);

  /** Opens an envelope for a new agent that holds nothing. Scope: /api/weather, /api/fx and /api/report. */
  async function envelope(over: Partial<OpenEnvelope> = {}): Promise<{ id: bigint; agent: LocalAccount; opened: Hex }> {
    const agent = fresh();
    const { timestamp } = await client.getBlock();
    const { id, receipt } = await openEnvelope(asOwner, {
      agent: agent.address,
      taskHash: zeroHash,
      budget: 50_000n,
      maxPerPayment: 30_000n,
      approvalThreshold: 15_000n,
      expiresAt: timestamp + 3600n,
      scopes: ["/api/weather", "/api/fx", "/api/report"].map((p) => ({ payee: payTo, resourceId: resourceIdFor(ORIGIN + p) })),
      ...over,
    });
    return { id, agent, opened: receipt.transactionHash };
  }

  function merchant(over: Partial<EarmarkServerConfig> = {}) {
    const errors: unknown[] = [];
    const server = createEarmarkServer({
      client, chainId: CHAIN_ID, earmark: EARMARK, token, payTo, facilitator, publicUrl: ORIGIN,
      perIpPerMinute: 1000, perAgentPerMinute: 1000, onError: (e) => errors.push(e), ...over,
    });
    const prices: Record<string, bigint> = { "/api/weather": 2_000n, "/api/fx": 10_000n, "/api/leads": 10_000n, "/api/report": 20_000n };
    const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
      const request = new Request(input, { ...init, redirect: "follow" });
      const path = new URL(request.url).pathname;
      return server.protect({ price: prices[path]! }, (_r, p) => Response.json({ path, tx: p.transaction }))(request);
    }) as typeof fetch;
    return { server, errors, fetch: fetchImpl };
  }

  const pay = (e: { id: bigint; agent: LocalAccount }, f: typeof fetch, over: Partial<EarmarkFetchOptions> = {}): EarmarkFetchOptions => ({
    envelopeId: e.id, agent: e.agent, chainId: CHAIN_ID, earmark: EARMARK, token, maxAmount: 50_000n, payees: [payTo], client, fetch: f, retryDelayMs: 50, ...over,
  });
  const sent = (a: Address) => client.getTransactionCount({ address: a });

  return { fork, client, rpc, gas, deal, owner, asOwner, facilitator, payTo, ref, envelope, merchant, pay, sent };
}

export type World = Awaited<ReturnType<typeof world>>;
export type { Address, Hex, PublicClient };
