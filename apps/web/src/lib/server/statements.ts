import "server-only";
import { zeroHash, type Hex } from "viem";
import { earmarkAbi, envelopeHistory, reasonText, taskHashFor, type LogPoint } from "@earmark/sdk/earmark";
import { TUSD8_ADDRESS, TUSD8_DECIMALS } from "@earmark/sdk/tusd8";
import { chain, DEPLOY_BLOCK, EARMARK } from "../config";
import { isSettled, type Proof, type Statement } from "../statement";
import { client, finalizedBlock, ref } from "./chain";
import { payeeNames, resourceNames } from "./catalog";
import { kv } from "./kv";
import { singleton } from "./singleton";

const FRESH_MS = 2_500;
/** A closed envelope only waits for finality, which takes over an hour. */
const CLOSED_MS = 30_000;
const KEEP = 300;
const MAX_RECEIPTS = 500n;

interface Entry {
  /** Fresh until then. Infinity while a read is in flight. */
  until: number;
  value: Promise<Statement | undefined>;
  /** The last statement read, kept while a newer one is read. */
  last?: { statement: Statement | undefined };
}

/**
 * An envelope's statement, or undefined if there is no such envelope. Concurrent readers share one read of the chain.
 * With `stale`, a statement read before is returned at once while a newer one is read in the background: for lists,
 * where a recent envelope that is waiting for finality would otherwise be read again, and waited for, every 30 s.
 */
export function statement(id: string, { stale = false }: { stale?: boolean } = {}): Promise<Statement | undefined> {
  const cache = singleton("statements", () => new Map<string, Entry>());
  let entry = cache.get(id);
  if (!entry || Date.now() >= entry.until) {
    const last = entry?.last;
    const next: Entry = { until: Infinity, value: slot(() => load(BigInt(id))), ...(last && { last }) };
    next.value.then(
      (s) => {
        next.last = { statement: s };
        next.until = Date.now() + (s && isSettled(s) ? 600_000 : s?.status === "Closed" ? CLOSED_MS : FRESH_MS);
      },
      () => {
        // A failed read is tried again by the next caller; a list keeps showing the last statement meanwhile.
        if (cache.get(id) !== next) return;
        if (last) cache.set(id, { until: 0, value: Promise.resolve(last.statement), last });
        else cache.delete(id);
      },
    );
    cache.delete(id);
    cache.set(id, next);
    if (cache.size > KEEP) cache.delete(cache.keys().next().value!);
    entry = next;
  }
  return stale && entry.until === Infinity && entry.last ? Promise.resolve(entry.last.statement) : entry.value;
}

/** At most three envelopes are read at once: the public RPC has an unpublished rate limit. */
async function slot<T>(work: () => Promise<T>): Promise<T> {
  const s = singleton("statementSlots", () => ({ free: 3, waiting: [] as (() => void)[] }));
  if (s.free > 0) s.free--;
  else await new Promise<void>((r) => s.waiting.push(r));
  try {
    return await work();
  } finally {
    const next = s.waiting.shift();
    if (next) next();
    else s.free++;
  }
}

async function load(id: bigint): Promise<Statement | undefined> {
  const store = kv();
  const c = client();
  // Anyone can open an envelope and fill it with refusals, so a page's work is bounded.
  const count = await c.readContract({ address: EARMARK, abi: earmarkAbi, functionName: "receiptCount", args: [id] });
  if (count > MAX_RECEIPTS) throw new Error(`Envelope ${id} has ${count} receipts, more than a page can show`);
  // Envelope ids are given out in order, so this one was opened no earlier than the one before it.
  const before = id > 1n ? store.get(`block:${id - 1n}:opened`) : undefined;
  const h = await envelopeHistory(ref(), id, {
    fromBlock: before === undefined ? DEPLOY_BLOCK : BigInt(before),
    cache: {
      get: (key) => {
        const v = store.get(`block:${id}:${key}`);
        return v === undefined ? undefined : BigInt(v);
      },
      set: (key, block) => store.set(`block:${id}:${key}`, block.toString()),
    },
  });
  if (!h) return undefined;
  const e = h.envelope;

  const resourceIds = new Map<string, { payee: typeof e.owner; resourceId: Hex }>();
  for (const s of [...h.opened.scopes, ...h.receipts]) resourceIds.set(`${s.payee}:${s.resourceId}`, { payee: s.payee, resourceId: s.resourceId });
  const scopeList = [...resourceIds.values()];
  const [finalized, names, payees, frozen, keys] = await Promise.all([
    finalizedBlock(),
    resourceNames(),
    payeeNames(),
    c.readContract({ address: EARMARK, abi: earmarkAbi, functionName: "frozen", args: [e.owner] }),
    Promise.all(scopeList.map((s) => c.readContract({ address: EARMARK, abi: earmarkAbi, functionName: "scopeKey", args: [s.payee, s.resourceId] }))),
  ]);
  const allowed = await Promise.all(keys.map((k) => c.readContract({ address: EARMARK, abi: earmarkAbi, functionName: "inScope", args: [id, k] })));

  const nowSeconds = Math.floor(Date.now() / 1000);
  const proof = async (p: LogPoint): Promise<Proof> => {
    const final = p.blockNumber <= finalized;
    const base = { transaction: p.transaction, logIndex: p.logIndex, block: p.blockNumber.toString(), at: await blockTime(p.blockNumber, final), final };
    if (!final) return base;
    const key = `final:${p.transaction}:${p.logIndex}`;
    const seen = store.get(key);
    if (seen === undefined) store.set(key, String(nowSeconds));
    return { ...base, finalAt: Number(seen ?? nowSeconds) };
  };

  const closed = e.status === "Closed";
  const sum = (status: string) => h.receipts.filter((r) => r.status === status).reduce((n, r) => n + r.amount, 0n);
  const left = e.budget - e.spent;
  const named = (payee: string, resourceId: Hex) => {
    const payeeName = payees.get(payee.toLowerCase());
    const resource = names.get(resourceId);
    return { ...(payeeName && { payeeName }), ...(resource && { resource }) };
  };

  return {
    chainId: chain.id,
    earmark: EARMARK,
    token: TUSD8_ADDRESS,
    decimals: TUSD8_DECIMALS,
    id: id.toString(),
    readAtBlock: h.block.toString(),
    readAt: nowSeconds,
    finalizedBlock: finalized.toString(),
    owner: e.owner,
    agent: e.agent,
    task: { hash: e.taskHash, ...taskText(h.opened.taskURI, e.taskHash) },
    status: closed ? "Closed" : Number(e.expiresAt) <= nowSeconds ? "Expired" : "Open",
    frozen,
    openedAt: Number(e.openedAt),
    expiresAt: Number(e.expiresAt),
    maxPerPayment: e.maxPerPayment.toString(),
    approvalThreshold: e.approvalThreshold.toString(),
    totals: {
      setAside: e.budget.toString(),
      spent: e.spent.toString(),
      refused: (sum("Refused") + sum("Rejected")).toString(),
      returned: (closed ? left : 0n).toString(),
      remaining: (closed ? 0n : left).toString(),
      waiting: (closed ? 0n : sum("Queued")).toString(),
    },
    scopes: scopeList.map((s, i) => ({ ...s, ...named(s.payee, s.resourceId), anyResource: s.resourceId === zeroHash, allowed: allowed[i]! })),
    rows: await Promise.all(
      h.receipts.map(async (r) => ({
        digest: r.digest,
        status: r.status as Exclude<typeof r.status, "None">,
        reason: r.reason,
        text: rowText(r.status, r.reason, closed, r.amount, e.maxPerPayment, names.get(r.resourceId)?.path, r.decision !== undefined),
        amount: r.amount.toString(),
        payee: r.payee,
        ...named(r.payee, r.resourceId),
        resourceId: r.resourceId,
        quoteHash: r.quoteHash,
        first: await proof(r.first),
        ...(r.decision && { decision: await proof(r.decision) }),
      })),
    ),
    opened: { ...(await proof(h.opened)), amount: h.opened.budget.toString() },
    topUps: await Promise.all(h.topUps.map(async (t) => ({ ...(await proof(t)), amount: t.amount.toString() }))),
    ...(h.closed && { closed: { ...(await proof(h.closed)), refunded: h.closed.refunded.toString(), by: h.closed.closedBy } }),
  };
}

function rowText(status: string, reason: Parameters<typeof reasonText>[0], closed: boolean, amount: bigint, maxPerPayment: bigint, resource: string | undefined, decided: boolean): string {
  if (status === "Paid") return decided ? "Waited for the owner, then paid with the agent's original signature." : "Inside every limit. Paid.";
  if (status === "Queued") return closed ? "Void: the task closed before the owner decided. It can never be paid." : "Above the approval threshold. Waiting for the owner.";
  return reasonText(reason, { amount, maxPerPayment, ...(resource && { resource }) });
}

/** The task statement, only when it is the text whose hash the contract stores. */
export function taskText(uri: string, hash: Hex): { text?: string } {
  const match = /^data:text\/plain(?:;charset=utf-8)?,(.*)$/i.exec(uri.slice(0, 8_000));
  if (!match) return {};
  try {
    const text = decodeURIComponent(match[1]!);
    return taskHashFor(text) === hash ? { text } : {};
  } catch {
    return {};
  }
}

async function blockTime(block: bigint, final: boolean): Promise<number> {
  const key = `time:${block}`;
  const known = kv().get(key);
  if (known !== undefined) return Number(known);
  const recent = singleton("blockTimes", () => new Map<bigint, Promise<number>>());
  let time = recent.get(block);
  if (!time) {
    time = client().getBlock({ blockNumber: block }).then((b) => Number(b.timestamp));
    time.catch(() => recent.delete(block));
    recent.set(block, time);
    if (recent.size > 500) recent.delete(recent.keys().next().value!);
  }
  if (final) kv().set(key, String(await time));
  return time;
}

export async function envelopeCount(): Promise<number> {
  return Number(await client().readContract({ address: EARMARK, abi: earmarkAbi, functionName: "envelopeCount", args: [] }));
}

/** An id as it may appear in a URL. Anything else is not looked up. */
export const isEnvelopeId = (id: string) => /^[1-9]\d{0,11}$/.test(id);
