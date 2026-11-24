/**
 * An envelope's whole history with the transaction behind every step, read from the contract alone: no indexer
 * and no explorer API. Receipts name their block. The other blocks (opened, topped up, queued, closed) are found
 * by searching the contract's past state, which the Aevum RPC serves, since each of those values only ever grows.
 */
import { formatLog, numberToHex, pad, parseEventLogs, type Address, type Hash, type Hex, type RpcLog } from "viem";
import { earmarkAbi } from "./abi.ts";
import type { Envelope, EarmarkRef, Receipt, Scope } from "./client.ts";
import { ENVELOPE_STATUSES, fromEnum, INTENT_STATUSES, REASONS } from "./text.ts";

export interface LogPoint {
  transaction: Hash;
  logIndex: number;
  blockNumber: bigint;
}

export interface ReceiptHistory extends Receipt {
  digest: Hex;
  /** The log that first recorded this attempt. */
  first: LogPoint;
  /** The owner's later decision, for a payment that was queued. */
  decision?: LogPoint & { status: "Paid" | "Refused" | "Rejected" };
}

export interface EnvelopeHistory {
  id: bigint;
  /** The block everything here was read at. */
  block: bigint;
  envelope: Envelope;
  opened: LogPoint & { budget: bigint; taskURI: string; scopes: Scope[] };
  topUps: (LogPoint & { amount: bigint })[];
  receipts: ReceiptHistory[];
  closed?: LogPoint & { spent: bigint; refunded: bigint; closedBy: Address };
}

/** Remembers found blocks between calls. A stale entry is ignored: the logs are read again every time. */
export interface BlockCache {
  get(key: string): bigint | undefined;
  set(key: string, block: bigint): void;
}

type EventLog = ReturnType<typeof parseEventLogs<typeof earmarkAbi, true>>[number];
const isAt = (block: bigint) => (l: EventLog) => l.blockNumber === block;
const point = (l: EventLog): LogPoint => ({ transaction: l.transactionHash!, logIndex: l.logIndex!, blockNumber: l.blockNumber! });

export async function envelopeHistory(
  ref: EarmarkRef,
  id: bigint,
  o: { fromBlock: bigint; toBlock?: bigint; cache?: BlockCache },
): Promise<EnvelopeHistory | undefined> {
  const head = o.toBlock ?? (await ref.client.getBlockNumber({ cacheTime: 0 }));
  const envelopeAt = (block: bigint) => retry(() => ref.client.readContract({ address: ref.address, abi: earmarkAbi, functionName: "getEnvelope", args: [id], blockNumber: block }));
  const countAt = (block: bigint) => retry(() => ref.client.readContract({ address: ref.address, abi: earmarkAbi, functionName: "receiptCount", args: [id], blockNumber: block }));

  const now = await envelopeAt(head);
  if (now.status === 0) return undefined;
  const envelope: Envelope = { ...now, status: fromEnum(ENVELOPE_STATUSES, now.status) };

  const logs = new LogReader(ref, id);
  const find = async (key: string, lo: bigint, test: (block: bigint) => Promise<boolean>, has: (logs: EventLog[]) => boolean): Promise<bigint> => {
    const known = o.cache?.get(key);
    if (known !== undefined && known <= head) {
      await logs.load([known]);
      if (has(logs.all.filter(isAt(known)))) return known;
    }
    const block = await firstBlock(lo, head, test);
    o.cache?.set(key, block);
    return block;
  };

  const [receipts, openBlock] = await Promise.all([
    receiptsAt(ref, id, head),
    find("opened", o.fromBlock, async (b) => (await envelopeAt(b)).status !== 0, (l) => l.some((x) => x.eventName === "EnvelopeOpened")),
  ]);
  await logs.load([openBlock, ...receipts.map((r) => r.blockNumber)]);

  const openedLog = logs.all.find((l) => l.eventName === "EnvelopeOpened");
  if (openedLog?.eventName !== "EnvelopeOpened") throw new Error(`No EnvelopeOpened event for envelope ${id} in block ${openBlock}`);

  // Top-ups: the budget only grows, so each step up is one search.
  const findTopUps = async () => {
    const blocks: bigint[] = [];
    for (let budget = openedLog.args.budget, from = openBlock; budget < envelope.budget; ) {
      const above = budget;
      const block = await find(`topUp:${above}`, from, async (b) => (await envelopeAt(b)).budget > above, (l) => l.some((x) => x.eventName === "EnvelopeToppedUp"));
      blocks.push(block);
      budget = (await envelopeAt(block)).budget;
      from = block;
    }
    return blocks;
  };
  // A queued receipt is re-stamped with the block of the owner's decision, so its first block has to be found.
  const decidedIn = new Set(logs.all.filter((l) => l.eventName === "PaymentApproved" || l.eventName === "PaymentRejected").map((l) => l.blockNumber));
  const findQueued = () =>
    Promise.all(receipts.flatMap((r, i) =>
      decidedIn.has(r.blockNumber)
        ? [find(`receipt:${i}`, openBlock, async (b) => (await countAt(b)) > BigInt(i), (l) => l.some((x) => x.eventName === "PaymentQueued"))]
        : []));
  const findClose = async () =>
    envelope.status === "Closed"
      ? [await find("closed", openBlock, async (b) => (await envelopeAt(b)).status === 2, (l) => l.some((x) => x.eventName === "EnvelopeClosed"))]
      : [];
  await logs.load((await Promise.all([findTopUps(), findQueued(), findClose()])).flat());

  // Receipts are appended in log order, and an attempt is appended by exactly one of three events, unless that
  // event concludes an owner's approval of one appended earlier.
  const decisions = new Map<Hex, NonNullable<ReceiptHistory["decision"]>>();
  const appended: { log: EventLog; digest: Hex }[] = [];
  const approved = new Set<Hex>();
  for (const l of logs.all) {
    switch (l.eventName) {
      case "PaymentApproved":
        approved.add(l.args.digest);
        break;
      case "PaymentQueued":
        appended.push({ log: l, digest: l.args.digest });
        break;
      case "PaymentRejected":
        decisions.set(l.args.digest, { status: "Rejected", ...point(l) });
        break;
      case "PaymentExecuted":
      case "PaymentRefused":
        if (approved.has(l.args.digest)) decisions.set(l.args.digest, { status: l.eventName === "PaymentExecuted" ? "Paid" : "Refused", ...point(l) });
        else appended.push({ log: l, digest: l.args.digest });
        break;
    }
  }
  if (appended.length !== receipts.length) throw new Error(`Envelope ${id} has ${receipts.length} receipts but ${appended.length} events at block ${head}`);

  const closedLog = logs.all.find((l) => l.eventName === "EnvelopeClosed");
  return {
    id,
    block: head,
    envelope,
    opened: {
      ...point(openedLog),
      budget: openedLog.args.budget,
      taskURI: openedLog.args.taskURI,
      scopes: logs.all.flatMap((l) => (l.eventName === "ScopeSet" && l.transactionHash === openedLog.transactionHash ? [{ payee: l.args.payee, resourceId: l.args.resourceId }] : [])),
    },
    topUps: logs.all.flatMap((l) => (l.eventName === "EnvelopeToppedUp" ? [{ ...point(l), amount: l.args.amount }] : [])),
    receipts: receipts.map((r, i) => {
      const { log, digest } = appended[i]!;
      const decision = decisions.get(digest);
      return { ...r, digest, first: point(log), ...(decision && { decision }) };
    }),
    ...(closedLog?.eventName === "EnvelopeClosed" && { closed: { ...point(closedLog), spent: closedLog.args.spent, refunded: closedLog.args.refunded, closedBy: closedLog.args.closedBy } }),
  };
}

/** All receipts, read at one block so that they agree with the rest of the history. */
async function receiptsAt(ref: EarmarkRef, id: bigint, block: bigint, pageSize = 100n): Promise<Receipt[]> {
  const out: Receipt[] = [];
  for (;;) {
    const page = await retry(() => ref.client.readContract({ address: ref.address, abi: earmarkAbi, functionName: "getReceipts", args: [id, BigInt(out.length), pageSize], blockNumber: block }));
    out.push(...page.map((r) => ({ ...r, status: fromEnum(INTENT_STATUSES, r.status), reason: fromEnum(REASONS, r.reason) })));
    if (BigInt(page.length) < pageSize) return out;
  }
}

/** The contract's events about one envelope, in chain order. Nearby blocks share a request. */
class LogReader {
  all: EventLog[] = [];
  readonly #ref: EarmarkRef;
  readonly #topic: Hex;
  readonly #loaded = new Set<bigint>();
  constructor(ref: EarmarkRef, id: bigint) {
    this.#ref = ref;
    this.#topic = pad(numberToHex(id), { size: 32 });
  }

  async load(blocks: readonly bigint[]): Promise<void> {
    const wanted = [...new Set(blocks)].filter((b) => !this.#loaded.has(b)).sort((a, b) => (a < b ? -1 : 1));
    while (wanted.length > 0) {
      const from = wanted[0]!;
      let to = from;
      while (wanted.length > 0 && wanted[0]! < from + 900n) to = wanted.shift()!;
      const raw = await retry(() => this.#ref.client.request({
        method: "eth_getLogs",
        params: [{ address: this.#ref.address, topics: [null, this.#topic], fromBlock: numberToHex(from), toBlock: numberToHex(to) }],
      }) as Promise<RpcLog[]>);
      for (let b = from; b <= to; b++) this.#loaded.add(b);
      const known = new Set(this.all.map((l) => `${l.transactionHash}:${l.logIndex}`));
      // The topic filter is the node's work; the address is checked again here.
      const own = raw.filter((l) => l.address.toLowerCase() === this.#ref.address.toLowerCase()).map((l) => formatLog(l));
      this.all.push(...parseEventLogs({ abi: earmarkAbi, logs: own }).filter((l) => !known.has(`${l.transactionHash}:${l.logIndex}`)));
    }
    this.all.sort((a, b) => (a.blockNumber === b.blockNumber ? a.logIndex! - b.logIndex! : a.blockNumber! < b.blockNumber! ? -1 : 1));
  }
}

/** The first block in [lo, hi] where `test` holds, given that it holds at `hi` and never stops holding. */
export async function firstBlock(lo: bigint, hi: bigint, test: (block: bigint) => Promise<boolean>): Promise<bigint> {
  // Three probes a round: half the round trips of a binary search, without flooding the RPC.
  while (lo < hi) {
    const span = hi - lo;
    const probes = [...new Set([lo + span / 4n, lo + span / 2n, lo + (span * 3n) / 4n])];
    const results = await Promise.all(probes.map(test));
    const i = results.indexOf(true);
    if (i === -1) lo = probes.at(-1)! + 1n;
    else {
      hi = probes[i]!;
      if (i > 0) lo = probes[i - 1]! + 1n;
    }
  }
  return lo;
}

/** The public RPC may answer from a node a block or two behind the one that named the block. */
async function retry<T>(read: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await read();
    } catch (error) {
      if (i === 3) throw error;
      await new Promise((r) => setTimeout(r, 500 * (i + 1)));
    }
  }
}
