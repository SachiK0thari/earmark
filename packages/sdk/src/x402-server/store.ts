import type { Hash, Hex } from "viem";
import type { PaymentRequirements } from "../x402/index.ts";

/** A price this server offered, and the one intent it was redeemed with. */
export interface Quote {
  id: Hex;
  url: string;
  accepted: PaymentRequirements;
  hash: Hex;
  /** Unix seconds. */
  expiresAt: number;
  /** The intent bound to this quote. A quote is never redeemed with a second one. */
  digest?: Hex;
  /** A broadcast settlement whose receipt has not been seen yet. */
  pending?: { hash: Hash; at: number };
  /** The merchant's crediting key: one payment is one (transaction, logIndex). */
  settlement?: { transaction: Hash; logIndex: number };
  firstDeliveredAt?: number;
  deliveries: number;
}

/**
 * Where quotes live. The default is this process's memory, which a restart empties: a payment that was
 * queued or in flight then needs a store that survives: `sqliteQuoteStore` from "@earmark/sdk/x402-server/sqlite",
 * or your own database. `bind` must be atomic.
 */
export interface QuoteStore {
  add(quote: Quote): Promise<void>;
  get(id: Hex): Promise<Quote | undefined>;
  /** Binds the quote to `digest`. False if it is bound to another one. */
  bind(id: Hex, digest: Hex): Promise<boolean>;
  update(id: Hex, patch: Partial<Pick<Quote, "pending" | "settlement" | "firstDeliveredAt" | "deliveries">>): Promise<void>;
}

export const MAX_UNBOUND = 10_000;
export const UNBOUND_GRACE_SECONDS = 600;
export const BOUND_TTL_SECONDS = 31 * 86_400; // longer than any envelope can stay open

export function memoryQuoteStore(maxUnbound = MAX_UNBOUND): QuoteStore {
  const unbound = new Map<Hex, Quote>(); // insertion order, so the first is the oldest
  const bound = new Map<Hex, Quote>();
  const prune = () => {
    const now = Date.now() / 1000;
    for (const [id, q] of unbound) {
      if (unbound.size <= maxUnbound && q.expiresAt + UNBOUND_GRACE_SECONDS > now) break;
      unbound.delete(id);
    }
    for (const [id, q] of bound) {
      if (q.expiresAt + BOUND_TTL_SECONDS > now) break;
      bound.delete(id);
    }
  };
  return {
    async add(quote) {
      unbound.set(quote.id, { ...quote });
      prune();
    },
    async get(id) {
      const q = bound.get(id) ?? unbound.get(id);
      return q && { ...q };
    },
    async bind(id, digest) {
      const existing = bound.get(id);
      if (existing) return existing.digest === digest;
      const q = unbound.get(id);
      if (!q) return false;
      unbound.delete(id);
      bound.set(id, { ...q, digest });
      return true;
    },
    async update(id, patch) {
      const q = bound.get(id);
      if (q) Object.assign(q, patch);
    },
  };
}
