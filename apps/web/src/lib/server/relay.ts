// The relayer behind gasless deposits. Rails and their order adapted from web/src/app/api/relay/route.ts in
// qday-io/aevum-starter-kit @ e87bcff (MIT, PQA Labs).
import { BaseError, encodeFunctionData, isAddress, isHex, recoverTypedDataAddress, isAddressEqual, size, type Address, type Hex, type LocalAccount, type PublicClient } from "viem";
import { assertUsable, sendLegacy } from "@earmark/sdk/chain";
import { earmarkAbi, explain } from "@earmark/sdk/earmark";
import { dailyCap, rateLimiter } from "@earmark/sdk/limits";
import { formatTusd8, receiveAuthorizationTypedData, splitSignature } from "@earmark/sdk/tusd8";

const MAX_WINDOW_SECONDS = 3600n;
const IN_FLIGHT_MS = 120_000;
/** Each deposit costs the relayer gas, so dust is refused. */
export const MIN_DEPOSIT = 10_000n;

export interface RelayConfig {
  client: PublicClient;
  chainId: number;
  earmark: Address;
  token: Address;
  account: LocalAccount;
  perIpPerMinute?: number;
  perPayerPerMinute?: number;
  dailyTxLimit?: number;
  onError?: (error: unknown) => void;
}

export interface RelayReply {
  status: number;
  body: { hash: Hex } | { error: string };
}

const isUint = (v: unknown): v is string => typeof v === "string" && /^\d{1,78}$/.test(v);
const is32 = (v: unknown): v is Hex => typeof v === "string" && isHex(v) && size(v) === 32;

/** Counters live in this process's memory: run one process. It only ever calls depositWithAuthorization on one contract. */
export function createRelay(c: RelayConfig) {
  assertUsable(c.account.address, c.chainId);
  const ipLimited = rateLimiter(c.perIpPerMinute ?? 10);
  const payerLimited = rateLimiter(c.perPayerPerMinute ?? 3);
  const cap = dailyCap(c.dailyTxLimit ?? 500);
  const inFlight = new Map<string, number>();
  const fail = (error: string, status = 400): RelayReply => ({ status, body: { error } });

  /** Checks cost nothing until the last two, which read the chain and then spend gas. */
  async function deposit(ip: string, body: Record<string, unknown> | undefined): Promise<RelayReply> {
    if (ipLimited(`ip:${ip}`)) return fail("Too many requests. Wait a minute.", 429);
    if (!body) return fail("Malformed deposit request.");
    if (body.chainId !== c.chainId) return fail(`This relayer works on chain ${c.chainId} only.`);
    const { from, value, validAfter, validBefore, nonce, signature } = body;
    if (typeof from !== "string" || !isAddress(from) || !isUint(value) || !isUint(validAfter) || !isUint(validBefore) || !is32(nonce) || typeof signature !== "string" || !isHex(signature) || size(signature) !== 65) {
      return fail("Malformed deposit request.");
    }
    const now = BigInt(Math.floor(Date.now() / 1000));
    if (BigInt(validBefore) > now + MAX_WINDOW_SECONDS) return fail("The signature's window is too long (at most one hour).");
    if (BigInt(validBefore) <= now) return fail("The authorization expired before it was submitted. Nothing was charged. Sign again.");
    if (BigInt(value) < MIN_DEPOSIT) return fail(`The smallest gasless deposit is ${formatTusd8(MIN_DEPOSIT)} tUSD8.`);
    const authorization = { from, to: c.earmark, value: BigInt(value), validAfter: BigInt(validAfter), validBefore: BigInt(validBefore), nonce };
    let signer: Address;
    try {
      signer = await recoverTypedDataAddress({ ...receiveAuthorizationTypedData(c.chainId, c.token, authorization), signature });
    } catch {
      return fail("The signature does not match this deposit. Sign again.");
    }
    if (!isAddressEqual(signer, from)) return fail("The signature does not match this deposit. Sign again.");
    // After the signature, so that nobody can use up another payer's allowance.
    if (payerLimited(`payer:${from.toLowerCase()}`)) return fail("Too many deposits from this address. Wait a minute.", 429);

    const key = `${from.toLowerCase()}:${nonce.toLowerCase()}`;
    for (const [k, at] of inFlight) if (Date.now() - at > IN_FLIGHT_MS) inFlight.delete(k);
    if (inFlight.has(key)) return fail("This deposit is already being submitted.", 409);
    inFlight.set(key, Date.now());
    try {
      if (cap.reached()) throw new Refused("The relayer reached its daily limit. Use a normal deposit.", 503);
      const { v, r, s } = splitSignature(signature);
      const call = { abi: earmarkAbi, functionName: "depositWithAuthorization", args: [from, authorization.value, authorization.validAfter, authorization.validBefore, nonce, v, r, s] } as const;
      await c.client.simulateContract({ ...call, address: c.earmark, account: c.account });
      const hash = await sendLegacy({ client: c.client, account: c.account, to: c.earmark, data: encodeFunctionData(call) });
      cap.count();
      return { status: 200, body: { hash } };
    } catch (error) {
      inFlight.delete(key);
      if (error instanceof Refused) return fail(error.message, error.status);
      c.onError?.(error);
      // Out of gas here means the relayer, not the owner.
      if (error instanceof BaseError && /insufficient funds/i.test(error.message)) return fail("The relayer is out of gas. Use a normal deposit.", 503);
      return fail(explain(error));
    }
  }
  return { address: c.account.address, deposit };
}

export type Relay = ReturnType<typeof createRelay>;

class Refused extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}
