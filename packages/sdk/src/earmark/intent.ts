import {
  hashTypedData,
  keccak256,
  recoverAddress,
  stringToBytes,
  toHex,
  type Address,
  type Hex,
  type LocalAccount,
} from "viem";
import { canonicalJson } from "./canonical.ts";

/** What an agent signs: one payment, bound to one envelope, one resource and one price quote. */
export interface PaymentIntent {
  envelopeId: bigint;
  payee: Address;
  amount: bigint;
  resourceId: Hex;
  quoteHash: Hex;
  nonce: Hex;
  /** Valid from this timestamp (inclusive). */
  validAfter: bigint;
  /** Valid until this timestamp (exclusive). */
  validBefore: bigint;
}

export const paymentIntentTypes = {
  PaymentIntent: [
    { name: "envelopeId", type: "uint256" },
    { name: "payee", type: "address" },
    { name: "amount", type: "uint256" },
    { name: "resourceId", type: "bytes32" },
    { name: "quoteHash", type: "bytes32" },
    { name: "nonce", type: "bytes32" },
    { name: "validAfter", type: "uint64" },
    { name: "validBefore", type: "uint64" },
  ],
} as const;

export function earmarkDomain(chainId: number, earmark: Address) {
  return { name: "Earmark", version: "1", chainId, verifyingContract: earmark } as const;
}

export function intentTypedData(chainId: number, earmark: Address, message: PaymentIntent) {
  return { domain: earmarkDomain(chainId, earmark), types: paymentIntentTypes, primaryType: "PaymentIntent" as const, message };
}

/** The digest the contract keys an intent by. Computed locally, no RPC. */
export function hashIntent(chainId: number, earmark: Address, intent: PaymentIntent): Hex {
  return hashTypedData(intentTypedData(chainId, earmark, intent));
}

/** Signs an intent with the agent's key. Needs no RPC, no gas and no funds. */
export function signIntent(agent: LocalAccount, chainId: number, earmark: Address, intent: PaymentIntent): Promise<Hex> {
  return agent.signTypedData(intentTypedData(chainId, earmark, intent));
}

export function recoverIntentSigner(chainId: number, earmark: Address, intent: PaymentIntent, signature: Hex): Promise<Address> {
  return recoverAddress({ hash: hashIntent(chainId, earmark, intent), signature });
}

export function randomBytes32(): Hex {
  return toHex(crypto.getRandomValues(new Uint8Array(32)));
}

const utf8Hash = (text: string): Hex => keccak256(stringToBytes(text));

/** keccak256(utf8(origin + pathname)): what an envelope's scope names. The query string is not part of it. */
export function resourceIdFor(url: string | URL): Hex {
  const u = new URL(url);
  return utf8Hash(u.origin + u.pathname);
}

/** keccak256(utf8(task statement)). */
export function taskHashFor(statement: string): Hex {
  return utf8Hash(statement);
}

/** keccak256(utf8(RFC 8785 JSON of { url, accepted })): binds an intent to the exact price quote it pays. */
export function hashQuote(url: string, accepted: unknown): Hex {
  return utf8Hash(canonicalJson({ url, accepted }));
}
