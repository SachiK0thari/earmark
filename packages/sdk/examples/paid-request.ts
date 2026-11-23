/** One paid request, start to finish, using only the SDK: pnpm --filter @earmark/sdk example */
import { connect, txUrl } from "@earmark/sdk/chain";
import { deposit, earmarkDeployments, openEnvelope, resourceIdFor, taskHashFor } from "@earmark/sdk/earmark";
import { loadSigner } from "@earmark/sdk/signer";
import { TUSD8_ADDRESS as token, parseTusd8 } from "@earmark/sdk/tusd8";
import { earmarkFetch } from "@earmark/sdk/x402-client";
import { createEarmarkServer } from "@earmark/sdk/x402-server";

const { client, chain } = await connect(process.env.AEVUM_RPC_URL ?? "https://rpc-test.qday.info");
const earmark = earmarkDeployments[chain.id]!.address;
const owner = await loadSigner("owner", { chainId: chain.id }); // holds tUSD8
const agent = await loadSigner("agent", { chainId: chain.id }); // holds nothing
const facilitator = await loadSigner("facilitator", { chainId: chain.id }); // the merchant's gas wallet
const payTo = process.env.MERCHANT_PAYEE_ADDRESS as `0x${string}`;
const url = "https://merchant.example/api/weather";

// The owner earmarks 0.01 tUSD8 for one task: this payee, this resource, one hour.
await deposit({ client, address: earmark, account: owner }, token, parseTusd8("0.01"));
const { id } = await openEnvelope({ client, address: earmark, account: owner }, {
  agent: agent.address, taskHash: taskHashFor("Check the weather"), budget: parseTusd8("0.01"), maxPerPayment: parseTusd8("0.005"),
  expiresAt: BigInt(Math.floor(Date.now() / 1000) + 3600), scopes: [{ payee: payTo, resourceId: resourceIdFor(url) }],
});

// The merchant puts a price on a handler, and the agent pays it.
const server = createEarmarkServer({ client, chainId: chain.id, earmark, token, payTo, facilitator, publicUrl: url });
const merchant = server.protect({ price: parseTusd8("0.002") }, () => Response.json({ weather: "fine" }));
const { response, payment } = await earmarkFetch(url, {
  envelopeId: id, agent, chainId: chain.id, earmark, token, client, maxAmount: parseTusd8("0.005"),
  fetch: async (input, init) => merchant(new Request(input, { ...init, redirect: "follow" })), // drop this line for a real server
});
console.log(response?.status, await response?.json(), payment?.status, txUrl(payment?.transaction ?? ""));
