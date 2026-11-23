// Adapted from qday-io/aevum-starter-kit packages/aevum/src/logs.ts @ e87bcff (MIT, PQA Labs).
// Change: the default step is 900 blocks, below Aevum's 1,000-block limit.
import type { AbiEvent, Address, GetLogsReturnType, PublicClient } from "viem";

/** Largest block range a single eth_getLogs call may cover on Aevum. */
export const MAX_LOG_RANGE = 1000n;

export interface ChunkedLogsArgs<E extends AbiEvent> {
  address: Address;
  event: E;
  args?: Record<string, unknown>;
  fromBlock: bigint;
  toBlock?: bigint;
  /** Blocks per request. Aevum rejects more than 1,000. */
  step?: bigint;
  onProgress?: (done: bigint, total: bigint) => void;
}

/** eth_getLogs over any range, one request of at most `step` blocks at a time. */
export async function getLogsChunked<E extends AbiEvent>(
  client: PublicClient,
  { address, event, args, fromBlock, toBlock, step = 900n, onProgress }: ChunkedLogsArgs<E>,
): Promise<GetLogsReturnType<E>> {
  if (step < 1n || step > MAX_LOG_RANGE) throw new Error(`step must be between 1 and ${MAX_LOG_RANGE}`);
  const end = toBlock ?? (await client.getBlockNumber());
  const total = end >= fromBlock ? end - fromBlock + 1n : 0n;
  const out: unknown[] = [];
  for (let start = fromBlock; start <= end; start += step) {
    const stop = start + step - 1n > end ? end : start + step - 1n;
    out.push(...(await client.getLogs({ address, event, args, fromBlock: start, toBlock: stop } as never)));
    onProgress?.(stop - fromBlock + 1n, total);
  }
  return out as GetLogsReturnType<E>;
}
