/** Regenerates vectors.json, which the Vitest and Solidity (contracts/test/Vectors.t.sol) suites both check. */
import { writeFileSync } from "node:fs";
import { keccak256, stringToBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { canonicalJson, hashIntent, hashQuote, resourceIdFor, signIntent, taskHashFor } from "../src/earmark/index.ts";

const chainId = 44005;
const earmark = "0x2649c049603c218deD74fA88c868F6a5a3F784C8";
const agent = privateKeyToAccount(keccak256(stringToBytes("earmark test vector agent")));
const url = "https://api.example.com/api/weather?city=Hong%20Kong";
const accepted = {
  scheme: "earmark",
  network: "eip155:44005",
  asset: "0x456569838f1d43009A91ebA4263147Afd7233483",
  amount: "2000",
  payTo: "0x59fe46674e4CEaA882f3c9Ab49b62dC5F96614aF",
  maxTimeoutSeconds: 300,
  extra: {
    assetTransferMethod: "earmark-intent",
    paymentFlow: "upfront",
    earmark,
    resourceId: resourceIdFor(url),
    quoteId: `0x${"11".repeat(32)}`,
    quoteExpiry: 1_800_000_300,
    name: "tUSD8",
    version: "2",
  },
} as const;
const intent = {
  envelopeId: 7n,
  payee: accepted.payTo,
  amount: 2000n,
  resourceId: resourceIdFor(url),
  quoteHash: hashQuote(url, accepted),
  nonce: `0x${"22".repeat(32)}`,
  validAfter: 0n,
  validBefore: 1_800_000_300n,
} as const;
const task = "Compare the weather in Hong Kong with the USD/HKD rate";

writeFileSync(
  new URL("vectors.json", import.meta.url),
  JSON.stringify(
    {
      chainId,
      earmark,
      agent: agent.address,
      url,
      resource: "https://api.example.com/api/weather",
      accepted,
      canonicalQuote: canonicalJson({ url, accepted }),
      task,
      taskHash: taskHashFor(task),
      intent: { ...intent, envelopeId: 7, amount: 2000, validAfter: 0, validBefore: 1_800_000_300 },
      digest: hashIntent(chainId, earmark, intent),
      signature: await signIntent(agent, chainId, earmark, intent),
    },
    null,
    2,
  ) + "\n",
);
