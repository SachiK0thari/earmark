/**
 * viem errors by name instead of `instanceof`: an app often has its own copy of viem next to this SDK's, and an
 * error from one copy is not an instance of the other's class.
 */
export interface ViemError extends Error {
  shortMessage?: string;
  details?: string;
  code?: number;
}

/** The first error in the `cause` chain with this name. */
export function findCause(error: unknown, name: string): ViemError | undefined {
  for (let e = error, depth = 0; e instanceof Error && depth < 20; e = e.cause, depth++) if (e.name === name) return e;
  return undefined;
}

/** The first error in the `cause` chain with this JSON-RPC or wallet (EIP-1193) code. */
export function findCode(error: unknown, code: number): boolean {
  for (let e = error, depth = 0; typeof e === "object" && e !== null && depth < 20; e = (e as { cause?: unknown }).cause, depth++) if ((e as { code?: unknown }).code === code) return true;
  return false;
}

export const isViemError = (error: unknown): error is ViemError & { shortMessage: string } => error instanceof Error && typeof (error as ViemError).shortMessage === "string";
