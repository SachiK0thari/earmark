import {
  keccak256,
  RpcRequestError,
  TransactionNotFoundError,
  TransactionReceiptNotFoundError,
  BaseError,
  type Hash,
  type Hex,
  type LocalAccount,
  type PublicClient,
  type TransactionReceipt,
  type Address,
} from "viem";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The node could not be reached while broadcasting, so the transaction may or may not be in flight. */
export class BroadcastUncertainError extends Error {
  readonly hash: Hash;
  constructor(hash: Hash, cause: unknown) {
    super(`Broadcast of ${hash} was not acknowledged. Check for its receipt before sending anything again.`, { cause });
    this.name = "BroadcastUncertainError";
    this.hash = hash;
  }
}

/** The transaction was broadcast but no receipt appeared in time. */
export class ReceiptTimeoutError extends Error {
  readonly hash: Hash;
  constructor(hash: Hash) {
    super(`No receipt for ${hash} yet. It may still confirm.`);
    this.name = "ReceiptTimeoutError";
    this.hash = hash;
  }
}

export interface LegacyCall {
  client: PublicClient;
  account: LocalAccount;
  to: Address;
  data?: Hex;
  value?: bigint;
  /** Gas limit. Default: estimate plus 25%. */
  gas?: bigint;
  /** Called with the locally computed hash before anything is broadcast. */
  onHash?: (hash: Hash) => void | Promise<void>;
}

// Signing and broadcasting are separate steps here so that the hash is known first, which is why viem's
// sendTransaction and its nonceManager are not used. Broadcasts are serialised per account: otherwise a send
// the node refuses would strand a concurrent one that already took the next nonce. The next nonce is the
// node's pending count, or one past our last accepted broadcast while the node is still catching up.
const queues = new Map<string, Promise<unknown>>();
const lastAccepted = new Map<string, { nonce: number; at: number }>();
const CATCH_UP_MS = 30_000;

function serialised<T>(key: string, job: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).then(job, job);
  queues.set(key, run.catch(() => {}));
  return run;
}

/**
 * Signs and broadcasts a legacy (type 0) transaction and returns its hash.
 * Never sends twice: the hash is known before broadcast, so an unacknowledged send is looked up, not repeated.
 */
export async function sendLegacy({ client, account, to, data, value, gas, onHash }: LegacyCall): Promise<Hash> {
  const chainId = client.chain?.id ?? (await client.getChainId());
  const gasLimit = gas ?? ((await client.estimateGas({ account, to, data, value })) * 125n) / 100n;
  const key = `${chainId}:${account.address.toLowerCase()}`;
  return serialised(key, async () => {
    const [gasPrice, pending] = await Promise.all([
      client.getGasPrice(),
      client.getTransactionCount({ address: account.address, blockTag: "pending" }),
    ]);
    const last = lastAccepted.get(key);
    const nonce = last && Date.now() - last.at < CATCH_UP_MS ? Math.max(pending, last.nonce + 1) : pending;
    const raw = await account.signTransaction({ type: "legacy", chainId, nonce, gasPrice, gas: gasLimit, to, data, value });
    const hash = keccak256(raw);
    await onHash?.(hash);
    try {
      await client.sendRawTransaction({ serializedTransaction: raw });
    } catch (error) {
      if (!(await acknowledged(client, hash, error))) throw new BroadcastUncertainError(hash, error);
    }
    lastAccepted.set(key, { nonce, at: Date.now() });
    return hash;
  });
}

/** True if the node has the transaction after all. Rethrows when the node definitely refused it. */
async function acknowledged(client: PublicClient, hash: Hash, error: unknown): Promise<boolean> {
  const rpc = error instanceof BaseError ? error.walk((e) => e instanceof RpcRequestError) : null;
  if (rpc instanceof RpcRequestError) {
    if (/already known|already exists|known transaction/i.test(rpc.details ?? "")) return true;
    if (await isKnown(client, hash).catch(() => false)) return true;
    throw error;
  }
  for (let i = 0; i < 5; i++) {
    await sleep(1_000);
    if (await isKnown(client, hash).catch(() => false)) return true;
  }
  return false;
}

/** Whether the node knows a transaction, pending or mined. */
export async function isKnown(client: PublicClient, hash: Hash): Promise<boolean> {
  try {
    await client.getTransaction({ hash });
    return true;
  } catch (e) {
    if (e instanceof TransactionNotFoundError) return false;
    throw e;
  }
}

/** The receipt, or undefined while it does not exist. */
export async function findReceipt(client: PublicClient, hash: Hash): Promise<TransactionReceipt | undefined> {
  try {
    return await client.getTransactionReceipt({ hash });
  } catch (e) {
    if (e instanceof TransactionReceiptNotFoundError) return undefined;
    throw e;
  }
}

/** Polls for a receipt. Read failures are retried until the deadline. */
export async function waitForReceipt(client: PublicClient, hash: Hash, timeoutMs = 60_000): Promise<TransactionReceipt> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const receipt = await findReceipt(client, hash).catch(() => undefined);
    if (receipt) return receipt;
    if (Date.now() >= deadline) throw new ReceiptTimeoutError(hash);
    await sleep(Math.min(1_000, Math.max(50, client.pollingInterval)));
  }
}

/** Sends a legacy transaction, waits for it, and throws if it reverted. */
export async function sendAndWait(call: LegacyCall): Promise<TransactionReceipt> {
  const hash = await sendLegacy(call);
  const receipt = await waitForReceipt(call.client, hash);
  if (receipt.status !== "success") throw new Error(`Transaction ${hash} reverted in block ${receipt.blockNumber}`);
  return receipt;
}

/** "Payment final": the block is at or below the node's `finalized` tag. Until then it is "payment seen". */
export async function isFinalized(client: PublicClient, blockNumber: bigint): Promise<boolean> {
  const block = await client.getBlock({ blockTag: "finalized" });
  return block.number !== null && blockNumber <= block.number;
}
