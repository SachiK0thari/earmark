import { defineConfig } from "vitest/config";

// Needs Foundry's anvil and the public RPC. Spends nothing.
export default defineConfig({ test: { include: ["test/fork/*.test.ts"], testTimeout: 180_000, hookTimeout: 120_000 } });
