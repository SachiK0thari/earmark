import { afterAll, beforeAll, expect, it } from "vitest";
import { earmarkFetch } from "../../src/x402-client/index.ts";
import { ORIGIN, world, type World } from "./setup.ts";

let w: World;
beforeAll(async () => void (w = await world()));
afterAll(() => w?.fork.stop());

it("settle stays well under the facilitator's fixed gas limit on every path", async () => {
  const gas: Record<string, bigint> = {};
  for (const [path, status] of [["weather", "Paid"], ["leads", "Refused"], ["report", "Queued"]] as const) {
    const e = await w.envelope();
    const r = await earmarkFetch(`${ORIGIN}/api/${path}`, w.pay(e, w.merchant().fetch));
    expect(r.payment!.status).toBe(status);
    gas[status] = (await w.client.getTransactionReceipt({ hash: r.payment!.transaction! })).gasUsed;
  }
  console.log("settle gas, first payment of an envelope", gas);
  for (const used of Object.values(gas)) expect(used).toBeLessThan(500_000n);
});
