import { mkdtempSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keccak256, type Hex } from "viem";
import { describe, expect, it, vi } from "vitest";
import { memoryQuoteStore, type Quote } from "../src/x402-server/index.ts";
import { sqliteQuoteStore } from "../src/x402-server/sqlite.ts";

const now = () => Math.floor(Date.now() / 1000);
const quote = (n: number, over: Partial<Quote> = {}): Quote => ({
  id: keccak256(new Uint8Array([n])),
  url: "https://api.example.com/api/fx?pair=USDHKD",
  accepted: { scheme: "earmark", network: "eip155:44005", asset: "0x01", amount: "10000", payTo: "0x02", maxTimeoutSeconds: 300, extra: { quoteExpiry: 5, nested: { b: [1, "é"], a: null } } },
  hash: "0xaa",
  expiresAt: now() + 300,
  deliveries: 0,
  ...over,
});
const file = () => join(mkdtempSync(join(tmpdir(), "earmark-store-")), "sub", "quotes.db");
const D1: Hex = "0x01";
const D2: Hex = "0x02";

describe.each([
  ["memory", (max?: number) => memoryQuoteStore(max)],
  ["sqlite", (max?: number) => sqliteQuoteStore(file(), max)],
])("%s store", (_name, open) => {
  it("returns exactly the quote that was added", async () => {
    const store = open();
    const q = quote(1);
    await store.add(q);
    expect(await store.get(q.id)).toEqual(q);
    expect(await store.get(quote(2).id)).toBeUndefined();
  });

  it("binds a quote to one intent", async () => {
    const store = open();
    const q = quote(1);
    await store.add(q);
    expect(await Promise.all([store.bind(q.id, D1), store.bind(q.id, D2)])).toEqual([true, false]);
    expect(await store.bind(q.id, D1)).toBe(true);
    expect(await store.bind(quote(2).id, D1)).toBe(false);
    expect((await store.get(q.id))!.digest).toBe(D1);
  });

  it("updates only the fields named, and clears pending", async () => {
    const store = open();
    const q = quote(1);
    await store.add(q);
    await store.bind(q.id, D1);
    await store.update(q.id, { pending: { hash: "0xbb", at: 1_700_000_000_123 } });
    await store.update(q.id, { deliveries: 1, firstDeliveredAt: 7 });
    expect(await store.get(q.id)).toMatchObject({ pending: { hash: "0xbb", at: 1_700_000_000_123 }, deliveries: 1, firstDeliveredAt: 7 });
    await store.update(q.id, { pending: undefined, settlement: { transaction: "0xcc", logIndex: 0 } });
    const after = (await store.get(q.id))!;
    expect(after.pending).toBeUndefined();
    expect(after).toMatchObject({ settlement: { transaction: "0xcc", logIndex: 0 }, deliveries: 1 });
    await store.update(q.id, {});
    expect(await store.get(q.id)).toEqual(after);
  });

  it("evicts the oldest unredeemed quotes beyond the cap, never a bound one", async () => {
    const store = open(2);
    const [a, b, c, d] = [1, 2, 3, 4].map((n) => quote(n)) as [Quote, Quote, Quote, Quote];
    await store.add(a);
    await store.bind(a.id, D1);
    for (const q of [b, c, d]) await store.add(q);
    expect(await store.get(a.id)).toBeTruthy();
    expect(await store.get(b.id)).toBeUndefined();
    expect(await store.get(c.id)).toBeTruthy();
    expect(await store.get(d.id)).toBeTruthy();
    expect(await store.bind(b.id, D2)).toBe(false);
  });

  it("drops an unredeemed quote after its grace, and a bound one only after 31 days", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const store = open();
      const [loose, bound] = [quote(1), quote(2)];
      await store.add(loose);
      await store.add(bound);
      await store.bind(bound.id, D1);
      vi.advanceTimersByTime(800_000); // expired 500 s ago: still inside the grace
      await store.add(quote(3));
      expect(await store.get(loose.id)).toBeTruthy();
      vi.advanceTimersByTime(30 * 86_400_000);
      await store.add(quote(4));
      expect(await store.get(loose.id)).toBeUndefined();
      expect(await store.get(bound.id)).toBeTruthy();
      vi.advanceTimersByTime(2 * 86_400_000);
      await store.add(quote(5));
      expect(await store.get(bound.id)).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("sqlite store", () => {
  it("survives a restart", async () => {
    const path = file();
    const first = sqliteQuoteStore(path);
    const [a, b] = [quote(1), quote(2)];
    await first.add(a);
    await first.add(b);
    await first.bind(a.id, D1);
    await first.update(a.id, { pending: { hash: "0xbb", at: 5 } });
    first.close();
    const second = sqliteQuoteStore(path);
    expect(await second.get(a.id)).toEqual({ ...a, digest: D1, pending: { hash: "0xbb", at: 5 } });
    expect(await second.get(b.id)).toEqual(b);
    expect(await second.bind(a.id, D2)).toBe(false);
    second.close();
  });

  it("binds once across two open handles", async () => {
    const path = file();
    const [x, y] = [sqliteQuoteStore(path), sqliteQuoteStore(path)];
    const q = quote(1);
    await x.add(q);
    expect(await Promise.all([x.bind(q.id, D1), y.bind(q.id, D2)])).toEqual([true, false]);
    expect((await y.get(q.id))!.digest).toBe(D1);
  });

  it("refuses a file written by another version", () => {
    const path = file();
    sqliteQuoteStore(path).close();
    const db = new DatabaseSync(path);
    db.exec("PRAGMA user_version = 99");
    db.close();
    expect(() => sqliteQuoteStore(path)).toThrow(/version 99/);
  });
});
