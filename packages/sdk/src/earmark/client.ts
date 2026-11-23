import {
  encodeFunctionData,
  parseEventLogs,
  type Address,
  type Hash,
  type Hex,
  type LocalAccount,
  type PublicClient,
  type TransactionReceipt,
} from "viem";
import { sendAndWait } from "../chain/index.ts";
import {
  depositAuthorization,
  signReceiveWithAuthorization,
  splitSignature,
  tusd8Abi,
  type DepositAuthorization,
} from "../tusd8/index.ts";
import { earmarkAbi } from "./abi.ts";
import type { PaymentIntent } from "./intent.ts";
import {
  ENVELOPE_STATUSES,
  fromEnum,
  INTENT_STATUSES,
  REASONS,
  type EnvelopeStatus,
  type IntentStatus,
  type Reason,
} from "./text.ts";

export interface EarmarkRef {
  client: PublicClient;
  address: Address;
}

export interface Envelope {
  owner: Address;
  agent: Address;
  taskHash: Hex;
  budget: bigint;
  spent: bigint;
  maxPerPayment: bigint;
  approvalThreshold: bigint;
  openedAt: bigint;
  expiresAt: bigint;
  status: EnvelopeStatus;
}

export interface Receipt {
  payee: Address;
  amount: bigint;
  resourceId: Hex;
  quoteHash: Hex;
  timestamp: bigint;
  blockNumber: bigint;
  status: IntentStatus;
  reason: Reason;
}

/** What happened to one intent, and the transaction and log that say so. */
export interface IntentOutcome {
  status: IntentStatus;
  reason: Reason;
  transaction: Hash;
  logIndex: number;
  blockNumber: bigint;
}

// ---- reads

const read = ({ client, address }: EarmarkRef) => ({ client, at: { address, abi: earmarkAbi } as const });

export async function getEnvelope(ref: EarmarkRef, id: bigint): Promise<Envelope> {
  const { client, at } = read(ref);
  const e = await client.readContract({ ...at, functionName: "getEnvelope", args: [id] });
  return { ...e, status: fromEnum(ENVELOPE_STATUSES, e.status) };
}

export function remaining(ref: EarmarkRef, id: bigint): Promise<bigint> {
  const { client, at } = read(ref);
  return client.readContract({ ...at, functionName: "remaining", args: [id] });
}

export function freeBalance(ref: EarmarkRef, owner: Address): Promise<bigint> {
  const { client, at } = read(ref);
  return client.readContract({ ...at, functionName: "freeBalance", args: [owner] });
}

export async function envelopeIdsOf(ref: EarmarkRef, owner: Address): Promise<readonly bigint[]> {
  const { client, at } = read(ref);
  return client.readContract({ ...at, functionName: "envelopeIdsOf", args: [owner] });
}

export async function intentStatus(ref: EarmarkRef, digest: Hex): Promise<IntentStatus> {
  const { client, at } = read(ref);
  return fromEnum(INTENT_STATUSES, await client.readContract({ ...at, functionName: "intentStatus", args: [digest] }));
}

/** All of an envelope's receipts, oldest first. */
export async function getReceipts(ref: EarmarkRef, id: bigint, pageSize = 100n): Promise<Receipt[]> {
  const { client, at } = read(ref);
  const out: Receipt[] = [];
  for (;;) {
    const page = await client.readContract({ ...at, functionName: "getReceipts", args: [id, BigInt(out.length), pageSize] });
    out.push(...page.map((r) => ({ ...r, status: fromEnum(INTENT_STATUSES, r.status), reason: fromEnum(REASONS, r.reason) })));
    if (BigInt(page.length) < pageSize) return out;
  }
}

// ---- outcomes

const OUTCOME_EVENTS = ["PaymentExecuted", "PaymentRefused", "PaymentQueued", "PaymentRejected"] as const;
type OutcomeLog = Parameters<typeof parseEventLogs>[0]["logs"][number];

/** The decisive event for `digest` among some logs, ignoring logs from any other contract. */
export function outcomeFromLogs(logs: readonly OutcomeLog[], earmark: Address, digest: Hex): IntentOutcome | undefined {
  const own = logs.filter((l) => l.address.toLowerCase() === earmark.toLowerCase());
  for (const log of parseEventLogs({ abi: earmarkAbi, eventName: [...OUTCOME_EVENTS], logs: own })) {
    if (log.args.digest !== digest) continue;
    const at = { transaction: log.transactionHash!, logIndex: log.logIndex!, blockNumber: log.blockNumber! };
    switch (log.eventName) {
      case "PaymentExecuted":
        return { status: "Paid", reason: "None", ...at };
      case "PaymentRefused":
        return { status: "Refused", reason: fromEnum(REASONS, log.args.reason), ...at };
      case "PaymentQueued":
        return { status: "Queued", reason: "None", ...at };
      case "PaymentRejected":
        return { status: "Rejected", reason: "RejectedByOwner", ...at };
    }
  }
  return undefined;
}

/**
 * Finds the transaction that decided an intent without scanning: the stored receipt names the block,
 * so only that block's logs are read. Works whoever relayed the payment or approved it.
 */
export async function findOutcome(
  ref: EarmarkRef,
  intent: Pick<PaymentIntent, "envelopeId" | "quoteHash">,
  digest: Hex,
): Promise<IntentOutcome | undefined> {
  const receipts = await getReceipts(ref, intent.envelopeId);
  for (const r of receipts.reverse()) {
    if (r.quoteHash !== intent.quoteHash) continue;
    const logs = await ref.client.getLogs({ address: ref.address, fromBlock: r.blockNumber, toBlock: r.blockNumber });
    const outcome = outcomeFromLogs(logs, ref.address, digest);
    if (outcome) return outcome;
  }
  return undefined;
}

// ---- writes (server-side accounts; a browser wallet uses `earmarkAbi` directly)

export interface EarmarkWriter extends EarmarkRef {
  account: LocalAccount;
}

/** Simulates first, so a doomed transaction fails with a decoded reason and costs nothing. */
async function write(w: EarmarkWriter, functionName: string, args: readonly unknown[]): Promise<TransactionReceipt> {
  const call = { address: w.address, abi: earmarkAbi, functionName, args } as never;
  await w.client.simulateContract({ ...(call as object), account: w.account } as never);
  return sendAndWait({ client: w.client, account: w.account, to: w.address, data: encodeFunctionData(call) });
}

/** Deposits with an ERC-20 approval (the approval is sent only if needed). The owner pays gas. */
export async function deposit(w: EarmarkWriter, token: Address, amount: bigint): Promise<TransactionReceipt> {
  const allowance = await w.client.readContract({ address: token, abi: tusd8Abi, functionName: "allowance", args: [w.account.address, w.address] });
  if (allowance < amount) {
    await sendAndWait({
      client: w.client,
      account: w.account,
      to: token,
      data: encodeFunctionData({ abi: tusd8Abi, functionName: "approve", args: [w.address, amount] }),
    });
  }
  return write(w, "deposit", [amount]);
}

export interface SignedDeposit {
  authorization: DepositAuthorization;
  signature: Hex;
}

/** The owner's half of a gasless deposit: one signature, no transaction. */
export async function signDeposit(owner: LocalAccount, chainId: number, earmark: Address, token: Address, amount: bigint): Promise<SignedDeposit> {
  const authorization = depositAuthorization(owner.address, earmark, amount);
  return { authorization, signature: await signReceiveWithAuthorization(owner, chainId, authorization, token) };
}

/** The relayer's half: anyone may submit; the contract always credits the signer. */
export function relayDeposit(w: EarmarkWriter, { authorization: a, signature }: SignedDeposit): Promise<TransactionReceipt> {
  const { v, r, s } = splitSignature(signature);
  return write(w, "depositWithAuthorization", [a.from, a.value, a.validAfter, a.validBefore, a.nonce, v, r, s]);
}

/** Signs a deposit and posts it to a relayer, which pays the gas. Returns the relayer's transaction hash. */
export async function depositGasless(
  owner: LocalAccount,
  o: { chainId: number; earmark: Address; token: Address; amount: bigint; relayerUrl: string; fetch?: typeof fetch },
): Promise<Hash> {
  const { authorization: a, signature } = await signDeposit(owner, o.chainId, o.earmark, o.token, o.amount);
  const res = await (o.fetch ?? fetch)(o.relayerUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      chainId: o.chainId,
      from: a.from,
      value: a.value.toString(),
      validAfter: a.validAfter.toString(),
      validBefore: a.validBefore.toString(),
      nonce: a.nonce,
      signature,
    }),
  });
  const body = (await res.json().catch(() => ({}))) as { hash?: Hash; error?: string };
  if (!res.ok || !body.hash) throw new Error(body.error ?? `The relayer answered ${res.status}`);
  return body.hash;
}

export interface Scope {
  payee: Address;
  /** 0x00…00 allows any resource at the payee. */
  resourceId: Hex;
}

export interface OpenEnvelope {
  agent: Address;
  taskHash: Hex;
  budget: bigint;
  maxPerPayment: bigint;
  /** Payments above this wait for the owner. 0 disables the queue. */
  approvalThreshold?: bigint;
  expiresAt: bigint;
  scopes: readonly Scope[];
  taskURI?: string;
}

export async function openEnvelope(w: EarmarkWriter, o: OpenEnvelope): Promise<{ id: bigint; receipt: TransactionReceipt }> {
  const receipt = await write(w, "openEnvelope", [
    o.agent, o.taskHash, o.budget, o.maxPerPayment, o.approvalThreshold ?? 0n, o.expiresAt, o.scopes, o.taskURI ?? "",
  ]);
  const own = receipt.logs.filter((l) => l.address.toLowerCase() === w.address.toLowerCase());
  const [opened] = parseEventLogs({ abi: earmarkAbi, eventName: "EnvelopeOpened", logs: own });
  if (!opened) throw new Error(`No EnvelopeOpened event in ${receipt.transactionHash}`);
  return { id: opened.args.envelopeId, receipt };
}

export const topUp = (w: EarmarkWriter, id: bigint, amount: bigint) => write(w, "topUp", [id, amount]);
export const setScope = (w: EarmarkWriter, id: bigint, scope: Scope, allowed: boolean) => write(w, "setScope", [id, scope, allowed]);
export const closeEnvelope = (w: EarmarkWriter, id: bigint) => write(w, "closeEnvelope", [id]);
export const withdraw = (w: EarmarkWriter, amount: bigint, to: Address) => write(w, "withdraw", [amount, to]);
export const freeze = (w: EarmarkWriter) => write(w, "freeze", []);
export const unfreeze = (w: EarmarkWriter) => write(w, "unfreeze", []);
export const reject = (w: EarmarkWriter, digest: Hex) => write(w, "reject", [digest]);

/**
 * Approves a queued intent. The contract re-checks the limits and records a refusal instead of reverting,
 * so read `outcome`: a successful transaction does not by itself mean paid.
 */
export async function approve(w: EarmarkWriter, digest: Hex): Promise<{ outcome: IntentOutcome; receipt: TransactionReceipt }> {
  const receipt = await write(w, "approve", [digest]);
  const outcome = outcomeFromLogs(receipt.logs, w.address, digest);
  if (!outcome) throw new Error(`No outcome event in ${receipt.transactionHash}`);
  return { outcome, receipt };
}
